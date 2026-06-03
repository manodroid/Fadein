// server.js – multi‑barber version with password hashing
process.env.TZ = 'Europe/Tirane';

require('dotenv').config();
const express  = require('express');
const session  = require('express-session');
const webpush  = require('web-push');
const crypto   = require('crypto');
const db       = require('./db');
const path     = require('path');

const app  = express();
const PORT = process.env.PORT || 3000;

// ── Helpers ─────────────────────────────────────────────────────────
const pad     = n => String(n).padStart(2, '0');
const fmtDate = d => `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`;
const fmtSlot = d => `${fmtDate(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;

const ok     = (res, data)          => res.json(data);
const error  = (res, code, msg)    => res.status(code).json({ error: msg });
const bad    = (res, msg)          => error(res, 400, msg);
const conflict = (res, msg)        => error(res, 409, msg);

// ── Password Hashing ────────────────────────────────────────────────
function hashPassword(password) {
  return crypto.createHash('sha256').update(password).digest('hex');
}

function verifyPassword(inputPassword, hashedPassword) {
  return hashPassword(inputPassword) === hashedPassword;
}

// ── Config from env ─────────────────────────────────────────────────
const {
  VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY,
  ADMIN_EMAIL = 'admin@barber.local',
  SESSION_SECRET = 'change-this-secret'
} = process.env;

// ── Push notifications (optional) ───────────────────────────────────
let pushEnabled = false;
if (VAPID_PUBLIC_KEY && VAPID_PRIVATE_KEY) {
  webpush.setVapidDetails(`mailto:${ADMIN_EMAIL}`, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY);
  pushEnabled = true;
} else console.warn('Push notifications disabled.');

async function sendPush(title, body) {
  if (!pushEnabled) return;
  const payload = JSON.stringify({ title, body });
  const subs = db.getAllPushSubs();
  await Promise.allSettled(subs.map(sub =>
    webpush.sendNotification(sub, payload).catch(e => {
      if (e.statusCode === 410) db.removePushSub(sub.endpoint);
    })
  ));
}

// ── Middleware ───────────────────────────────────────────────────────
app.use(express.json());
app.use(express.static(path.join(__dirname, '..', 'public')));
app.use(session({
  secret: SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  cookie: { maxAge: 14 * 60 * 60 * 1000 }
}));

// Middleware to extract barber slug from URL
app.use('/:slug', (req, res, next) => {
  const barber = db.getBarberBySlug(req.params.slug);
  if (!barber || !barber.active) {
    if (req.path === '/favicon.ico' || req.path.startsWith('/api/') || req.path === '/admin') {
      return next();
    }
    return res.status(404).send('Barber not found');
  }
  req.barber = barber;
  next();
});

// ── Global routes (no barber context) ────────────────────────────────
app.get('/api/config', (_, res) => ok(res, { shopName: 'FadeIn', phone: '' }));

// ── Barber‑specific public booking routes ────────────────────────────
app.get('/:slug/api/config', (req, res) => {
  ok(res, { shopName: req.barber.name, phone: req.barber.phone });
});

app.get('/:slug/api/services', (req, res) => {
  ok(res, db.getServices(req.barber.id));
});

// Slot generation helpers
function getMonday(date) {
  const d = new Date(date);
  d.setDate(d.getDate() - (d.getDay() || 7) + 1);
  d.setHours(0,0,0,0);
  return d;
}

function slotsForDate(dateStr, bookedRanges, blockedRanges, blockedDaySet, barber) {
  if (blockedDaySet.has(dateStr)) return [];
  const base = new Date(dateStr + 'T00:00:00');
  if (new Date(base).getDay() === barber.default_off_day) return [];

  const slots = [];
  const now = Date.now();
  const endOfDay = new Date(dateStr + `T${pad(barber.end_hour)}:00:00`).getTime();

  for (let h = barber.start_hour; h < barber.end_hour; h++) {
    for (let m = 0; m < 60; m += barber.slot_interval) {
      const slotDate = new Date(base);
      slotDate.setHours(h, m, 0, 0);
      const startMs = slotDate.getTime();
      const endMs   = startMs + (db.getMinServiceTotal(barber.id) * 60000);
      if (startMs <= now || endMs > endOfDay) continue;

      const blocked = blockedRanges.some(r => {
        const bStart = new Date(dateStr + 'T' + r.start_time).getTime();
        const bEnd   = new Date(dateStr + 'T' + r.end_time).getTime();
        return startMs < bEnd && endMs > bStart;
      });
      if (blocked) continue;

      const taken = bookedRanges.some(b => {
        const bStart = new Date(b.slot_start.replace(' ', 'T')).getTime();
        const bEnd   = bStart + b.total_min * 60000;
        return startMs < bEnd && endMs > bStart;
      });
      slots.push({ slot: fmtSlot(slotDate), available: !taken });
    }
  }
  return slots;
}

function buildSlotData(from, to, barberId) {
  const booked = db.getBookedRanges(from, to, barberId);
  const blockedDaySet = new Set(db.getBlockedDays(barberId));
  const allDates = [];
  const blocked = {};
  const cur = new Date(from + 'T00:00');
  const end = new Date(to   + 'T00:00');
  while (cur <= end) {
    const d = fmtDate(cur);
    allDates.push(d);
    blocked[d] = db.getBlockedSlots(d, barberId);
    cur.setDate(cur.getDate() + 1);
  }
  return { booked, blockedDaySet, allDates, blocked };
}

app.get('/:slug/api/slots', (req, res) => {
  const barberId = req.barber.id;
  const monday = getMonday(req.query.week ? new Date(req.query.week) : new Date());
  const sunday = new Date(monday); sunday.setDate(monday.getDate() + 6);
  const { booked, blockedDaySet, allDates, blocked } = buildSlotData(fmtDate(monday), fmtDate(sunday), barberId);
  const result = allDates.flatMap(d => slotsForDate(d, booked, blocked[d]||[], blockedDaySet, req.barber));
  ok(res, result);
});

app.get('/:slug/api/slots/earliest', (req, res) => {
  const barberId = req.barber.id;
  const today = new Date();
  const twoWeeks = new Date(today); twoWeeks.setDate(today.getDate() + 14);
  const { booked, blockedDaySet, allDates, blocked } = buildSlotData(fmtDate(today), fmtDate(twoWeeks), barberId);
  const earliest = [];
  for (const d of allDates) {
    if (earliest.length >= 3) break;
    for (const s of slotsForDate(d, booked, blocked[d]||[], blockedDaySet, req.barber)) {
      if (s.available) {
        earliest.push(s.slot);
        if (earliest.length >= 3) break;
      }
    }
  }
  ok(res, earliest);
});

app.get('/:slug/api/check-phone', (req, res) => {
  const phone = (req.query.phone || '').trim();
  if (!phone) return bad(res, 'Phone required.');
  ok(res, db.checkPhone(phone));
});

app.post('/:slug/api/book', async (req, res) => {
  const { name, phone, slot, service_id } = req.body;
  if (!name?.trim() || !phone?.trim() || !slot || !service_id)
    return bad(res, 'Te gjitha fushat jane te detyrueshme.');

  const client = db.upsertClient(name, phone);
  if (client.blacklisted) return error(res, 403, 'Ky numer nuk mund te beje rezervime.');
  if (client.no_shows >= 2) return error(res, 403, 'locked');

  const check = db.checkPhone(phone);
  if (check.status === 'has_booking')
    return conflict(res, { error: 'has_booking', booking: check.booking });

  const service = db.getServices(req.barber.id).find(s => s.id === +service_id);
  if (!service) return bad(res, 'Sherbimi nuk u gjet.');
  if (!db.isRangeFree(slot, service.dur_min + service.buffer_min, req.barber.id))
    return conflict(res, 'Ky orar sapo u mor. Ju lutem zgjidhni nje tjeter.');

  const booking = db.createBooking({ client_id: client.id, service_id: +service_id, slot });
  await sendPush('Rezervim i ri', `${booking.client_name} — ${slot.slice(11,16)} (${booking.service})`);
  ok(res, {
    success: true,
    booking: {
      id: booking.id, slot: booking.slot, service: booking.service,
      price: booking.price, name: booking.client_name, phone: booking.phone
    }
  });
});

app.post('/:slug/api/cancel', async (req, res) => {
  const { phone, booking_id } = req.body;
  if (!phone || !booking_id) return bad(res, 'Te dhena te pamjaftueshme.');
  const booking = db.getActiveBookingByPhone(phone, booking_id);
  if (!booking) return error(res, 404, 'Rezervimi nuk u gjet.');
  db.cancelBooking(booking_id);
  await sendPush('Rezervim u anulua', `${booking.client_name} — ${booking.slot.slice(11,16)} (${booking.service})`);
  ok(res, { success: true });
});

app.post('/:slug/api/rearrange', async (req, res) => {
  const { phone, booking_id, new_slot, service_id } = req.body;
  if (!phone || !booking_id || !new_slot || !service_id)
    return bad(res, 'Te dhena te pamjaftueshme.');

  const existing = db.getActiveBookingByPhone(phone, booking_id);
  if (!existing) return error(res, 404, 'Rezervimi nuk u gjet.');

  const service = db.getServices(req.barber.id).find(s => s.id === +service_id);
  if (!service) return bad(res, 'Sherbimi nuk u gjet.');

  db.cancelBooking(booking_id);
  if (!db.isRangeFree(new_slot, service.dur_min + service.buffer_min, req.barber.id)) {
    const client = db.findClient(phone);
    db.createBooking({ client_id: client.id, service_id: existing.service_id, slot: existing.slot });
    return conflict(res, 'Ky orar sapo u mor. Ju lutem zgjidhni nje tjeter.');
  }

  const client = db.findClient(phone);
  const newBooking = db.createBooking({ client_id: client.id, service_id: +service_id, slot: new_slot });
  await sendPush('Rezervim u ndryshua', `${newBooking.client_name} — ${new_slot.slice(11,16)} (${newBooking.service})`);
  ok(res, {
    success: true,
    booking: { id: newBooking.id, slot: newBooking.slot, service: newBooking.service, price: newBooking.price }
  });
});

// ── Admin routes per barber ──────────────────────────────────────────
app.get('/:slug/admin', (req, res) => {
  res.sendFile(path.join(__dirname, '..', 'public', 'admin.html'));
});

app.post('/:slug/api/admin/login', (req, res) => {
  // FIXED: Use password hashing
  console.log('Login attempt:', req.body.password, req.barber.password);
  console.log('Hashed input:', hashPassword(req.body.password));

  console.log('Login attempt – body password:', req.body.password);
console.log('Barber object:', req.barber);
console.log('Stored password:', req.barber ? req.barber.password : 'undefined');
  if (verifyPassword(req.body.password, req.barber.password)) {
    req.session.isAdmin = true;
    req.session.barberId = req.barber.id;
    req.session.barberSlug = req.barber.slug;
    return ok(res, { success: true, vapidKey: VAPID_PUBLIC_KEY || null });
  } else {
  error(res, 401, 'Fjalekalimi i gabuar.');
  }
});

app.post('/:slug/api/admin/logout', (req, res) =>
  req.session.destroy(() => ok(res, { success: true }))
);

// Middleware to protect admin routes
const isAdmin = (req, res, next) =>
  req.session.isAdmin && req.session.barberId === req.barber.id
    ? next()
    : error(res, 401, 'Jo i autentifikuar.');

app.get('/:slug/api/admin/bookings', isAdmin, (req, res) => {
  const date = req.query.date || fmtDate(new Date());
  ok(res, db.getBookingsByDateAndBarber(date, req.barber.id));
});

app.get('/:slug/api/admin/revenue', isAdmin, (req, res) => {
  const date = req.query.date || fmtDate(new Date());
  ok(res, db.getDayRevenue(date, req.barber.id));
});

app.delete('/:slug/api/admin/bookings/:id', isAdmin, async (req, res) => {
  const booking = db.getBookingById(+req.params.id);
  if (booking) {
    db.cancelBooking(booking.id);
    await sendPush('Rezervim u fshi', `${booking.client_name} — ${booking.slot.slice(11,16)}`);
  }
  ok(res, { success: true });
});

app.patch('/:slug/api/admin/bookings/:id/noshow', isAdmin, (req, res) => {
  db.setNoShowFlag(+req.params.id, req.body.flagged);
  ok(res, { success: true });
});

app.post('/:slug/api/admin/close-day', isAdmin, (req, res) => {
  const date = req.body.date || fmtDate(new Date());
  const summary = db.closeDay(date, req.barber.id);
  ok(res, { success: true, summary });
});

app.get('/:slug/api/admin/day-summary', isAdmin, (req, res) => {
  const date = req.query.date || fmtDate(new Date());
  ok(res, db.getDaySummary(date, req.barber.id) || { closed: false });
});

app.get('/:slug/api/admin/month-stats', isAdmin, (req, res) => {
  const now = new Date();
  ok(res, db.getMonthStats(
    +req.query.year  || now.getFullYear(),
    +req.query.month || now.getMonth() + 1,
    req.barber.id
  ));
});

app.get('/:slug/api/admin/clients', isAdmin, (_, res) => {
  ok(res, {
    clients:     db.getAllClients(),
    blacklisted: db.getBlacklistedClients(),
    newCount:    db.countNewClients()
  });
});

app.post('/:slug/api/admin/clients/:id/save', isAdmin, (req, res) => {
  db.saveClient(+req.params.id);
  ok(res, { success: true });
});

app.post('/:slug/api/admin/clients/:id/blacklist', isAdmin, (req, res) => {
  db.blacklistClient(+req.params.id);
  ok(res, { success: true });
});

app.post('/:slug/api/admin/clients/:id/unblacklist', isAdmin, (req, res) => {
  db.unblacklistClient(+req.params.id);
  ok(res, { success: true });
});

app.post('/:slug/api/admin/clients/:id/reset-noshows', isAdmin, (req, res) => {
  db.resetNoShows(+req.params.id);
  ok(res, { success: true });
});

app.patch('/:slug/api/admin/clients/:id/notes', isAdmin, (req, res) => {
  db.updateNotes(+req.params.id, req.body.notes);
  ok(res, { success: true });
});

// Schedule management
app.get('/:slug/api/admin/blocked-days', isAdmin, (req, res) => {
  ok(res, db.getBlockedDaysList(req.barber.id));
});

app.post('/:slug/api/admin/blocked-days', isAdmin, (req, res) => {
  db.blockDay(req.barber.id, req.body.date, req.body.reason || '');
  ok(res, { success: true });
});

app.delete('/:slug/api/admin/blocked-days/:date', isAdmin, (req, res) => {
  db.unblockDay(req.barber.id, req.params.date);
  ok(res, { success: true });
});

app.get('/:slug/api/admin/blocked-slots', isAdmin, (req, res) => {
  ok(res, db.getBlockedSlotsList(req.barber.id, req.query.date));
});

app.post('/:slug/api/admin/blocked-slots', isAdmin, (req, res) => {
  db.blockSlot(req.barber.id, req.body.date, req.body.start_time, req.body.end_time);
  ok(res, { success: true });
});

app.delete('/:slug/api/admin/blocked-slots/:id', isAdmin, (req, res) => {
  db.unblockSlot(+req.params.id);
  ok(res, { success: true });
});

// Push subscription (admin only)
app.post('/:slug/api/admin/push-subscribe', isAdmin, (req, res) => {
  if (!req.body?.endpoint) return bad(res, 'Invalid subscription.');
  db.savePushSub(req.body.endpoint, req.body);
  ok(res, { success: true });
});

// ── Serve booking page for any barber slug ──
app.get('/:slug', (req, res) => {
  res.sendFile(path.join(__dirname, '..', 'public', 'index.html'));
});

// Global error handler
app.use((err, req, res, _) => {
  console.error(err);
  res.status(500).json({ error: 'Gabim i brendshem.' });
});

app.get('/debug/:slug', (req, res) => {
  const barber = db.getBarberBySlug(req.params.slug);
  if (!barber) return res.json({ error: 'Barber not found' });
  res.json({ slug: barber.slug, password: barber.password });
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`\n✂  Barber App – Multi‑Barber`);
  console.log(`   Said  → http://localhost:${PORT}/said`);
  console.log(`   Bobe  → http://localhost:${PORT}/bobe`);
  console.log(`   Push  → ${pushEnabled ? 'enabled' : 'disabled'}\n`);
});
