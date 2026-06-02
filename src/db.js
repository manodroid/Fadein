// db.js – multi‑barber version with password hashing
const Database = require('better-sqlite3');
const path     = require('path');
const crypto   = require('crypto');

const db = new Database(path.join(__dirname, 'barber.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

// ── Password Hashing Helper ──────────────────────────────────────────────
function hashPassword(password) {
  return crypto.createHash('sha256').update(password).digest('hex');
}

// ── Schema ───────────────────────────────────────────────────────────────
db.exec(`
  CREATE TABLE IF NOT EXISTS barbers (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    slug            TEXT    NOT NULL UNIQUE,
    name            TEXT    NOT NULL,
    password        TEXT    NOT NULL,
    phone           TEXT    DEFAULT '',
    start_hour      INTEGER DEFAULT 9,
    end_hour        INTEGER DEFAULT 19,
    slot_interval   INTEGER DEFAULT 15,
    default_off_day INTEGER DEFAULT 1,
    active          INTEGER DEFAULT 1
  );

  CREATE TABLE IF NOT EXISTS services (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    barber_id  INTEGER NOT NULL REFERENCES barbers(id),
    name       TEXT    NOT NULL,
    dur_min    INTEGER NOT NULL,
    buffer_min INTEGER NOT NULL DEFAULT 10,
    price      REAL    NOT NULL,
    active     INTEGER DEFAULT 1
  );

  CREATE INDEX IF NOT EXISTS idx_services_barber ON services(barber_id);

  CREATE TABLE IF NOT EXISTS clients (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    name        TEXT    NOT NULL,
    phone       TEXT    NOT NULL UNIQUE,
    saved       INTEGER DEFAULT 0,
    blacklisted INTEGER DEFAULT 0,
    no_shows    INTEGER DEFAULT 0,
    notes       TEXT    DEFAULT '',
    first_seen  TEXT    DEFAULT (datetime('now','localtime'))
  );

  CREATE TABLE IF NOT EXISTS bookings (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    client_id      INTEGER NOT NULL,
    service_id     INTEGER NOT NULL,
    slot           TEXT    NOT NULL,
    status         TEXT    DEFAULT 'confirmed',
    flagged_noshow INTEGER DEFAULT 0,
    created_at     TEXT    DEFAULT (datetime('now','localtime')),
    FOREIGN KEY (client_id)  REFERENCES clients(id),
    FOREIGN KEY (service_id) REFERENCES services(id)
  );

  CREATE UNIQUE INDEX IF NOT EXISTS idx_active_slot
    ON bookings(slot) WHERE status = 'confirmed';

  CREATE TABLE IF NOT EXISTS blocked_slots (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    barber_id  INTEGER NOT NULL REFERENCES barbers(id),
    date       TEXT    NOT NULL,
    start_time TEXT    NOT NULL,
    end_time   TEXT    NOT NULL
  );

  CREATE TABLE IF NOT EXISTS blocked_days (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    barber_id INTEGER NOT NULL REFERENCES barbers(id),
    date      TEXT    NOT NULL,
    reason    TEXT    DEFAULT '',
    UNIQUE(barber_id, date)
  );

  CREATE TABLE IF NOT EXISTS day_summary (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    barber_id      INTEGER NOT NULL REFERENCES barbers(id),
    date           TEXT    NOT NULL,
    total_bookings INTEGER DEFAULT 0,
    total_revenue  REAL    DEFAULT 0,
    total_noshows  INTEGER DEFAULT 0,
    closed         INTEGER DEFAULT 0,
    UNIQUE(barber_id, date)
  );

  CREATE TABLE IF NOT EXISTS push_subscriptions (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    endpoint     TEXT    NOT NULL UNIQUE,
    subscription TEXT    NOT NULL
  );
`);

// ── Seed data ────────────────────────────────────────────────────────
// Seed barbers from environment variables (passwords come from .env)
if (db.prepare('SELECT COUNT(*) AS c FROM barbers').get().c === 0) {
  const saidPwd = process.env.BARBER_SAID_PASSWORD || 'said123';
  const bobePwd = process.env.BARBER_BOBE_PASSWORD || 'bobe456';

  db.prepare('INSERT INTO barbers (slug, name, password, phone) VALUES (?,?,?,?)')
    .run('said', 'Said', hashPassword(saidPwd), process.env.BARBER_SAID_PHONE || '0691111111');
  db.prepare('INSERT INTO barbers (slug, name, password, phone) VALUES (?,?,?,?)')
    .run('bobe', 'Bobe', hashPassword(bobePwd), process.env.BARBER_BOBE_PHONE || '0692222222');
}

// Seed services for each barber
if (db.prepare('SELECT COUNT(*) AS c FROM services').get().c === 0) {
  const barbers = db.prepare('SELECT id FROM barbers').all();
  const ins = db.prepare(
    'INSERT INTO services (barber_id, name, dur_min, buffer_min, price) VALUES (?, ?, ?, ?, ?)'
  );
  const services = [
    ['Prerje flokesh',       30, 10, 1500],
    ['Prerje + Mjeker',      45, 10, 2000],
    ['Vetem Mjeker',         20, 10, 1000],
    ['Femije (nen 12 vjec)', 20, 10, 1000]
  ];
  for (const barber of barbers) {
    for (const s of services) {
      ins.run(barber.id, ...s);
    }
  }
}

// ── Helpers ──────────────────────────────────────────────────────────
const p = n => String(n).padStart(2, '0');
const fmt = d => `${d.getFullYear()}-${p(d.getMonth()+1)}-${p(d.getDate())}`;

// ── Prepared statements (cached) ─────────────────────────────────────
const stmts = {
  barberBySlug:       db.prepare('SELECT * FROM barbers WHERE slug = ? AND active = 1'),
  barberById:         db.prepare('SELECT * FROM barbers WHERE id = ?'),
  allServices:        db.prepare('SELECT * FROM services WHERE barber_id = ? AND active = 1 ORDER BY id'),
  minServiceTotal:    db.prepare('SELECT MIN(dur_min + buffer_min) AS m FROM services WHERE barber_id = ? AND active = 1'),
  findClient:         db.prepare('SELECT * FROM clients WHERE phone = ?'),
  insertClient:       db.prepare('INSERT INTO clients (name, phone) VALUES (?, ?)'),
  clientById:         db.prepare('SELECT * FROM clients WHERE id = ?'),
  bookingById:        db.prepare(`SELECT b.*, s.name AS service, s.price, s.dur_min, s.buffer_min,
                                  c.name AS client_name, c.phone, c.no_shows, c.saved, c.blacklisted
                           FROM bookings b
                           JOIN services s ON b.service_id = s.id
                           JOIN clients  c ON b.client_id  = c.id
                           WHERE b.id = ?`),
  activeBooking:      db.prepare(`SELECT b.*, s.name AS service, s.price
                           FROM bookings b JOIN services s ON b.service_id = s.id
                           WHERE b.id = ? AND b.client_id = ? AND b.status = 'confirmed'`),
  insertBooking:      db.prepare('INSERT INTO bookings (client_id, service_id, slot) VALUES (?, ?, ?)'),
  cancelBooking:      db.prepare("UPDATE bookings SET status = 'cancelled' WHERE id = ?"),
  rearrangeBooking:   db.prepare('UPDATE bookings SET slot = ?, service_id = ? WHERE id = ?'),
  slotExists:         db.prepare("SELECT 1 FROM bookings WHERE slot = ? AND status = 'confirmed'"),
  bookingsByDateAndBarber: db.prepare(`SELECT b.id, b.slot, b.flagged_noshow,
                                  c.id AS client_id, c.name, c.phone, c.saved, c.no_shows, c.blacklisted,
                                  s.name AS service, s.price, s.dur_min
                           FROM bookings b
                           JOIN clients  c ON b.client_id  = c.id
                           JOIN services s ON b.service_id = s.id
                           WHERE date(b.slot) = ? AND s.barber_id = ? AND b.status = 'confirmed'
                           ORDER BY b.slot`),
  dayRevenueByBarber: db.prepare(`SELECT COALESCE(SUM(s.price), 0) AS total, COUNT(*) AS count
                           FROM bookings b JOIN services s ON b.service_id = s.id
                           WHERE date(b.slot) = ? AND s.barber_id = ? AND b.status = 'confirmed'`),
  bookedRangesByBarber: db.prepare(`SELECT b.slot AS slot_start, (s.dur_min + s.buffer_min) AS total_min
                           FROM bookings b JOIN services s ON b.service_id = s.id
                           WHERE b.status = 'confirmed' AND s.barber_id = ?
                             AND date(b.slot) >= ? AND date(b.slot) <= ?`),
  blockedSlotsByBarber:  db.prepare('SELECT start_time, end_time FROM blocked_slots WHERE barber_id = ? AND date = ?'),
  blockedDaysByBarber:   db.prepare('SELECT date FROM blocked_days WHERE barber_id = ?'),
  blockedDaysAllByBarber: db.prepare('SELECT * FROM blocked_days WHERE barber_id = ? ORDER BY date'),
  daySummaryByBarber: db.prepare('SELECT * FROM day_summary WHERE barber_id = ? AND date = ?'),
  insertDaySummary:   db.prepare(`INSERT INTO day_summary (barber_id, date, total_bookings, total_revenue, total_noshows, closed)
                           VALUES (?, ?, ?, ?, ?, 1)
                           ON CONFLICT(barber_id, date) DO UPDATE SET
                             total_bookings = excluded.total_bookings,
                             total_revenue  = excluded.total_revenue,
                             total_noshows  = excluded.total_noshows,
                             closed         = 1`),
  allClients:         db.prepare(`SELECT c.*,
                                  (SELECT COUNT(*) FROM bookings b WHERE b.client_id = c.id AND b.status = 'confirmed') AS total_visits
                           FROM clients c
                           WHERE c.blacklisted = 0
                           ORDER BY c.saved ASC, c.no_shows DESC, c.first_seen DESC`),
  blacklistedClients: db.prepare(`SELECT c.*,
                                  (SELECT COUNT(*) FROM bookings b WHERE b.client_id = c.id AND b.status = 'confirmed') AS total_visits
                           FROM clients c
                           WHERE c.blacklisted = 1
                           ORDER BY c.first_seen DESC`),
  newClientsCount:    db.prepare('SELECT COUNT(*) AS c FROM clients WHERE saved = 0 AND blacklisted = 0'),
  saveClient:         db.prepare('UPDATE clients SET saved = 1 WHERE id = ?'),
  blacklist:          db.prepare('UPDATE clients SET blacklisted = 1, saved = 0 WHERE id = ?'),
  unblacklist:        db.prepare('UPDATE clients SET blacklisted = 0 WHERE id = ?'),
  resetNoShows:       db.prepare('UPDATE clients SET no_shows = 0 WHERE id = ?'),
  updateNotes:        db.prepare('UPDATE clients SET notes = ? WHERE id = ?'),
  flagNoshow:         db.prepare('UPDATE bookings SET flagged_noshow = ? WHERE id = ?'),
  incNoShow:          db.prepare('UPDATE clients SET no_shows = no_shows + 1 WHERE id = ?'),
  autoBlacklist:      db.prepare('UPDATE clients SET blacklisted = 1 WHERE id = ? AND no_shows >= 3'),
  monthRevenueByBarber: db.prepare(`SELECT COALESCE(SUM(s.price), 0) AS total, COUNT(*) AS count
                           FROM bookings b JOIN services s ON b.service_id = s.id
                           WHERE date(b.slot) >= ? AND date(b.slot) <= ? AND b.status = 'confirmed'
                             AND s.barber_id = ?`),
  monthNewClients:     db.prepare('SELECT COUNT(*) AS c FROM clients WHERE date(first_seen) >= ? AND date(first_seen) <= ?'),
  monthNoShowsByBarber: db.prepare(`SELECT COUNT(*) AS c FROM bookings b JOIN services s ON b.service_id = s.id
                           WHERE date(b.slot) >= ? AND date(b.slot) <= ? AND b.status = 'confirmed' AND b.flagged_noshow = 1
                             AND s.barber_id = ?`),
  monthTopService:     db.prepare(`SELECT s.name, COUNT(*) AS cnt
                           FROM bookings b JOIN services s ON b.service_id = s.id
                           WHERE date(b.slot) >= ? AND date(b.slot) <= ? AND b.status = 'confirmed' AND s.barber_id = ?
                           GROUP BY s.id ORDER BY cnt DESC LIMIT 1`),
  monthBusiestDay:     db.prepare(`SELECT strftime('%w', b.slot) AS dow, COUNT(*) AS cnt
                           FROM bookings b JOIN services s ON b.service_id = s.id
                           WHERE date(b.slot) >= ? AND date(b.slot) <= ? AND b.status = 'confirmed' AND s.barber_id = ?
                           GROUP BY dow ORDER BY cnt DESC LIMIT 1`),
  savePush:           db.prepare(`INSERT INTO push_subscriptions (endpoint, subscription) VALUES (?, ?)
                           ON CONFLICT(endpoint) DO UPDATE SET subscription = excluded.subscription`),
  allPush:            db.prepare('SELECT subscription FROM push_subscriptions'),
  removePush:         db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?'),
};

// ── Exports ─────────────────────────────────────────────────────────
module.exports = {
  getBarberBySlug(slug)      { return stmts.barberBySlug.get(slug); },
  getBarberById(id)          { return stmts.barberById.get(id); },
  getServices(barberId)      { return stmts.allServices.all(barberId); },
  getMinServiceTotal(barberId) { return stmts.minServiceTotal.get(barberId)?.m || 30; },
  findClient(phone)          { return stmts.findClient.get(phone.trim()); },
  upsertClient(name, phone) {
    const existing = this.findClient(phone);
    if (existing) return existing;
    const { lastInsertRowid } = stmts.insertClient.run(name.trim(), phone.trim());
    return stmts.clientById.get(lastInsertRowid);
  },
  checkPhone(phone) {
    const client = this.findClient(phone);
    if (!client) return { status: 'ok' };
    if (client.blacklisted) return { status: 'blacklisted' };
    if (client.no_shows >= 2) return { status: 'locked' };
    const now   = new Date();
    const start = fmt(now);
    const end   = fmt(new Date(now.getTime() + 4 * 86400000));
    const booking = db.prepare(`
      SELECT b.id, b.slot, s.name AS service, s.price
      FROM   bookings b JOIN services s ON b.service_id = s.id
      WHERE  b.client_id = ? AND b.status = 'confirmed'
        AND  date(b.slot) >= ? AND date(b.slot) <= ?
      ORDER  BY b.slot ASC LIMIT 1
    `).get(client.id, start, end);
    if (booking) return { status: 'has_booking', booking, noShows: client.no_shows };
    return { status: 'ok', noShows: client.no_shows };
  },
  getBookedRanges(from, to, barberId)    { return stmts.bookedRangesByBarber.all(barberId, from, to); },
  getBlockedSlots(date, barberId)        { return stmts.blockedSlotsByBarber.all(barberId, date); },
  getBlockedDays(barberId)               { return stmts.blockedDaysByBarber.all(barberId).map(r => r.date); },
  isSlotTaken(slot)                      { return !!stmts.slotExists.get(slot); },
  isRangeFree(slot, totalMin, barberId) {
    const slotMs   = new Date(slot.replace(' ', 'T')).getTime();
    const slotEnd  = slotMs + totalMin * 60000;
    const bookings = db.prepare(`
      SELECT b.slot, (s.dur_min + s.buffer_min) AS total_min
      FROM   bookings b JOIN services s ON b.service_id = s.id
      WHERE  b.status = 'confirmed' AND s.barber_id = ? AND date(b.slot) = ?
    `).all(barberId, slot.slice(0, 10));
    return !bookings.some(b => {
      const bStart = new Date(b.slot.replace(' ', 'T')).getTime();
      const bEnd   = bStart + b.total_min * 60000;
      return slotMs < bEnd && slotEnd > bStart;
    });
  },
  createBooking({ client_id, service_id, slot }) {
    const r = stmts.insertBooking.run(client_id, service_id, slot);
    return stmts.bookingById.get(r.lastInsertRowid);
  },
  getBookingById(id)                     { return stmts.bookingById.get(id); },
  getActiveBookingByPhone(phone, bookingId) {
    const client = this.findClient(phone);
    if (!client) return null;
    return stmts.activeBooking.get(bookingId, client.id);
  },
  cancelBooking(id)                      { stmts.cancelBooking.run(id); },
  rearrangeBooking(bookingId, newSlot, serviceId) {
    stmts.rearrangeBooking.run(newSlot, serviceId, bookingId);
    return this.getBookingById(bookingId);
  },
  getBookingsByDateAndBarber(date, barberId) { return stmts.bookingsByDateAndBarber.all(date, barberId); },
  getDayRevenue(date, barberId)          { return stmts.dayRevenueByBarber.get(date, barberId); },
  getDaySummary(date, barberId)          { return stmts.daySummaryByBarber.get(barberId, date); },
  setNoShowFlag(bookingId, flagged)      { stmts.flagNoshow.run(flagged ? 1 : 0, bookingId); },
  closeDay(date, barberId) {
    const existing = stmts.daySummaryByBarber.get(barberId, date);
    if (existing?.closed) return existing;
    const flagged = db.prepare(`
      SELECT b.client_id
      FROM   bookings b JOIN services s ON b.service_id = s.id
      WHERE  date(b.slot) = ? AND s.barber_id = ? AND b.status = 'confirmed' AND b.flagged_noshow = 1
    `).all(date, barberId);
    const revenue = this.getDayRevenue(date, barberId);
    db.transaction(() => {
      for (const row of flagged) {
        stmts.incNoShow.run(row.client_id);
        stmts.autoBlacklist.run(row.client_id);
      }
      stmts.insertDaySummary.run(barberId, date, revenue.count, revenue.total, flagged.length);
    })();
    return stmts.daySummaryByBarber.get(barberId, date);
  },
  getMonthStats(year, month, barberId) {
    const from = `${year}-${p(month)}-01`;
    const to   = `${year}-${p(month)}-31`;
    const rev = stmts.monthRevenueByBarber.get(from, to, barberId);
    const newClients = stmts.monthNewClients.get(from, to).c;
    const noShows = stmts.monthNoShowsByBarber.get(from, to, barberId).c;
    const topService = stmts.monthTopService.get(from, to, barberId);
    const busiest = stmts.monthBusiestDay.get(from, to, barberId);
    const DAYS = ['E Diel','E Hene','E Marte','E Merkure','E Enjte','E Premte','E Shtune'];
    return {
      total:      rev.total,
      count:      rev.count,
      newClients,
      noShows,
      topService: topService?.name || '—',
      busiest:    busiest ? DAYS[Number(busiest.dow)] : '—'
    };
  },
  getAllClients()                        { return stmts.allClients.all(); },
  getBlacklistedClients()                { return stmts.blacklistedClients.all(); },
  countNewClients()                      { return stmts.newClientsCount.get().c; },
  saveClient(id)                         { stmts.saveClient.run(id); },
  blacklistClient(id)                    { stmts.blacklist.run(id); },
  unblacklistClient(id)                  { stmts.unblacklist.run(id); },
  resetNoShows(id)                       { stmts.resetNoShows.run(id); },
  updateNotes(id, notes)                 { stmts.updateNotes.run(notes || '', id); },
  getBlockedDaysList(barberId)           { return stmts.blockedDaysAllByBarber.all(barberId); },
  blockDay(barberId, date, reason)       { db.prepare('INSERT OR IGNORE INTO blocked_days (barber_id, date, reason) VALUES (?, ?, ?)').run(barberId, date, reason); },
  unblockDay(barberId, date)             { db.prepare('DELETE FROM blocked_days WHERE barber_id = ? AND date = ?').run(barberId, date); },
  getBlockedSlotsList(barberId, date)    { return db.prepare('SELECT * FROM blocked_slots WHERE barber_id = ? AND date = ? ORDER BY start_time').all(barberId, date); },
  blockSlot(barberId, date, startTime, endTime) { db.prepare('INSERT INTO blocked_slots (barber_id, date, start_time, end_time) VALUES (?, ?, ?, ?)').run(barberId, date, startTime, endTime); },
  unblockSlot(id)                        { db.prepare('DELETE FROM blocked_slots WHERE id = ?').run(id); },
  savePushSub(endpoint, sub)             { stmts.savePush.run(endpoint, JSON.stringify(sub)); },
  getAllPushSubs()                       { return stmts.allPush.all().map(r => JSON.parse(r.subscription)); },
  removePushSub(endpoint)                { stmts.removePush.run(endpoint); },
};
