(function() {
  'use strict';
  const slug = window.BARBER_SLUG || '';
  const $ = id => document.getElementById(id);
  const api = (url, opts = {}) => {
    return fetch(`/${slug}${url}`, { ...opts, credentials: 'same-origin' }).then(r => {
      if (r.status === 401) { showLogin(); throw new Error('Unauthorized'); }
      if (!r.ok) return r.json().then(d => { throw new Error(d.error || 'Gabim'); });
      return r.json();
    });
  };

  let currentTab = 'bookings';

  function showLogin() { $('login-screen').classList.remove('hidden'); $('admin-ui').classList.add('hidden'); }
  function showAdmin()  { $('login-screen').classList.add('hidden'); $('admin-ui').classList.remove('hidden'); }
  function setActiveTab(tab) {
    document.querySelectorAll('.nav-tabs button').forEach(b => b.classList.remove('active'));
    document.querySelector(`[data-tab="${tab}"]`).classList.add('active');
    ['bookings','clients','schedule','stats'].forEach(t => $(`tab-${t}`).classList.add('hidden'));
    $(`tab-${tab}`).classList.remove('hidden');
    currentTab = tab;
  }

  function setDefaultDates() {
    const today = new Date().toISOString().slice(0,10);
    $('bookings-date').value = today;
    $('schedule-date').value = today;
    const now = new Date();
    $('stats-year').value = now.getFullYear();
    $('stats-month').value = now.getMonth() + 1;
  }

  // Login
  $('login-btn').addEventListener('click', async () => {
    $('login-error').style.display = 'none';
    try {
      const res = await fetch(`/${slug}/api/admin/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: $('login-pass').value }),
        credentials: 'same-origin'
      });
      if (!res.ok) {
        const d = await res.json();
        $('login-error').textContent = d.error || 'Gabim';
        $('login-error').style.display = 'block';
        return;
      }
      showAdmin();
      const cfg = await api('/api/config');
      $('barber-name').textContent = cfg.shopName;
      loadCurrentTab();
    } catch (e) {
      $('login-error').textContent = 'Problem me rrjetin';
      $('login-error').style.display = 'block';
    }
  });

  $('logout-btn').addEventListener('click', async () => {
    await api('/api/admin/logout', { method: 'POST' }).catch(()=>{});
    showLogin();
  });

  $('nav-tabs').addEventListener('click', e => {
    const btn = e.target.closest('button');
    if (btn) {
      setActiveTab(btn.dataset.tab);
      loadCurrentTab();
    }
  });

  function loadCurrentTab() {
    if (currentTab === 'bookings') loadBookings();
    else if (currentTab === 'clients') loadClients();
    else if (currentTab === 'schedule') loadSchedule();
    else if (currentTab === 'stats') loadStats();
  }

  // Bookings
  async function loadBookings() {
    const date = $('bookings-date').value;
    try {
      const [bookings, summary] = await Promise.all([
        api(`/api/admin/bookings?date=${date}`),
        api(`/api/admin/day-summary?date=${date}`)
      ]);
      renderBookings(bookings, summary);
    } catch (e) {}
  }

  function renderBookings(bookings, summary) {
    const tbody = $('bookings-tbody');
    if (!bookings.length) {
      tbody.innerHTML = '<tr><td colspan="6" style="text-align:center; color:var(--muted);">Asnjë rezervim</td></tr>';
      $('revenue-display').textContent = 'Të ardhura: 0 L';
      $('booking-count').textContent = '0 rezervime';
    } else {
      let total = 0;
      tbody.innerHTML = bookings.map(b => {
        total += b.price;
        const noshowFlag = b.flagged_noshow ? '<span class="badge badge-red">No-Show</span>' : '';
        return `<tr>
          <td>${b.slot.slice(11,16)}</td>
          <td>${esc(b.name)}<br><small style="color:var(--muted);">${esc(b.phone)}</small></td>
          <td>${esc(b.service)}</td>
          <td>${Number(b.price).toLocaleString()} L</td>
          <td>${noshowFlag}</td>
          <td class="flex-row">
            <button class="icon-btn noshow-btn" data-id="${b.id}" data-flagged="${b.flagged_noshow ? 1 : 0}" title="Toggle No-Show">⚠️</button>
            <button class="icon-btn cancel-btn" data-id="${b.id}" title="Anulo">❌</button>
          </td>
        </tr>`;
      }).join('');
      $('revenue-display').textContent = `Të ardhura: ${total.toLocaleString()} L`;
      $('booking-count').textContent = `${bookings.length} rezervime`;
    }
    const summDiv = $('day-summary-info');
    if (summary && summary.closed) {
      summDiv.classList.remove('hidden');
      summDiv.innerHTML = `<strong>Dita e mbyllur:</strong> ${summary.total_bookings} rezervime, ${summary.total_revenue.toLocaleString()} L, ${summary.total_noshows} no-shows.`;
    } else {
      summDiv.classList.add('hidden');
    }
  }

  $('bookings-tbody').addEventListener('click', async e => {
    const btn = e.target.closest('button');
    if (!btn) return;
    if (btn.classList.contains('cancel-btn')) {
      if (!confirm('Anulo rezervimin?')) return;
      const id = btn.dataset.id;
      try {
        await api(`/api/admin/bookings/${id}`, { method: 'DELETE' });
        loadBookings();
      } catch {}
    } else if (btn.classList.contains('noshow-btn')) {
      const id = btn.dataset.id;
      const flagged = btn.dataset.flagged === '1' ? 0 : 1;
      try {
        await api(`/api/admin/bookings/${id}/noshow`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ flagged })
        });
        loadBookings();
      } catch {}
    }
  });

  $('load-bookings').addEventListener('click', loadBookings);
  $('bookings-date').addEventListener('change', loadBookings);

  $('close-day-btn').addEventListener('click', async () => {
    if (!confirm('Mbyll ditën? Kjo do të rrisë numrin e mungesave për klientët e shënuar si no-show.')) return;
    try {
      await api('/api/admin/close-day', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ date: $('bookings-date').value })
      });
      loadBookings();
    } catch {}
  });

  // Clients
  async function loadClients(search = '') {
    try {
      const data = await api('/api/admin/clients');
      const clients = data.clients || [];
      const filtered = search ? clients.filter(c => 
        (c.name || '').toLowerCase().includes(search.toLowerCase()) ||
        (c.phone || '').includes(search)
      ) : clients;
      renderClients(filtered);
    } catch {}
  }

  function renderClients(clients) {
    const tbody = $('clients-tbody');
    if (!clients.length) {
      tbody.innerHTML = '<tr><td colspan="7" style="text-align:center; color:var(--muted);">Asnjë klient</td></tr>';
      return;
    }
    tbody.innerHTML = clients.map(c => {
      let statusBadge = '';
      if (c.blacklisted) statusBadge = '<span class="badge badge-red">Bllokuar</span>';
      else if (c.saved) statusBadge = '<span class="badge badge-green">I ruajtur</span>';
      return `<tr>
        <td>${esc(c.name)}</td>
        <td>${esc(c.phone)}</td>
        <td>${c.total_visits || 0}</td>
        <td>${c.no_shows || 0} ${c.no_shows >= 2 ? '<span class="badge badge-amber">⚠️</span>' : ''}</td>
        <td>${statusBadge}</td>
        <td><input type="text" class="notes-input" data-id="${c.id}" value="${esc(c.notes || '')}" placeholder="Shto shënim..."></td>
        <td class="flex-row">
          ${!c.blacklisted ? `<button class="btn-sm btn-outline save-btn" data-id="${c.id}">💾</button>
          <button class="btn-sm btn-danger blacklist-btn" data-id="${c.id}">🚫</button>` : 
          `<button class="btn-sm unblacklist-btn" data-id="${c.id}">✅</button>`}
          <button class="btn-sm reset-btn" data-id="${c.id}">🔄</button>
        </td>
      </tr>`;
    }).join('');
  }

  $('clients-tbody').addEventListener('click', async e => {
    const btn = e.target.closest('button');
    if (!btn) return;
    const id = btn.dataset.id;
    if (btn.classList.contains('save-btn')) {
      try { await api(`/api/admin/clients/${id}/save`, { method: 'POST' }); loadClients(); } catch {}
    } else if (btn.classList.contains('blacklist-btn')) {
      if (!confirm('Blloko klientin?')) return;
      try { await api(`/api/admin/clients/${id}/blacklist`, { method: 'POST' }); loadClients(); } catch {}
    } else if (btn.classList.contains('unblacklist-btn')) {
      try { await api(`/api/admin/clients/${id}/unblacklist`, { method: 'POST' }); loadClients(); } catch {}
    } else if (btn.classList.contains('reset-btn')) {
      try { await api(`/api/admin/clients/${id}/reset-noshows`, { method: 'POST' }); loadClients(); } catch {}
    }
  });

  $('clients-tbody').addEventListener('change', async e => {
    if (e.target.classList.contains('notes-input')) {
      const id = e.target.dataset.id;
      const notes = e.target.value;
      try { await api(`/api/admin/clients/${id}/notes`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ notes }) }); } catch {}
    }
  });

  $('client-search').addEventListener('input', e => loadClients(e.target.value));
  $('load-clients').addEventListener('click', () => loadClients($('client-search').value));

  // Schedule
  async function loadSchedule() {
    const date = $('schedule-date').value;
    try {
      const [blockedDays, blockedSlots] = await Promise.all([
        api('/api/admin/blocked-days'),
        api(`/api/admin/blocked-slots?date=${date}`)
      ]);
      renderBlockedDays(blockedDays);
      renderBlockedSlots(blockedSlots, date);
    } catch {}
  }

  function renderBlockedDays(days) {
    const list = $('blocked-days-list');
    if (!days || !days.length) {
      list.innerHTML = '<li style="color:var(--muted);">Asnjë ditë e bllokuar</li>';
      return;
    }
    list.innerHTML = days.map(d => `
      <li class="flex-row" style="justify-content:space-between; padding:0.2rem 0;">
        <span>${d.date} ${d.reason ? `- ${esc(d.reason)}` : ''}</span>
        <button class="icon-btn unblock-day-btn" data-date="${d.date}">❌</button>
      </li>`).join('');
  }

  function renderBlockedSlots(slots, date) {
    const list = $('blocked-slots-list');
    if (!slots || !slots.length) {
      list.innerHTML = `<li style="color:var(--muted);">Asnjë slot i bllokuar për ${date}</li>`;
      return;
    }
    list.innerHTML = slots.map(s => `
      <li class="flex-row" style="justify-content:space-between; padding:0.2rem 0;">
        <span>${s.start_time} - ${s.end_time}</span>
        <button class="icon-btn unblock-slot-btn" data-id="${s.id}">❌</button>
      </li>`).join('');
  }

  $('block-day-btn').addEventListener('click', async () => {
    const date = $('block-day-input').value;
    const reason = $('block-day-reason').value;
    if (!date) return alert('Zgjidh datën');
    try {
      await api('/api/admin/blocked-days', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ date, reason })
      });
      loadSchedule();
    } catch {}
  });

  $('block-slot-btn').addEventListener('click', async () => {
    const date = $('schedule-date').value;
    const start = $('block-slot-start').value;
    const end = $('block-slot-end').value;
    if (!date || !start || !end) return alert('Plotëso të gjitha fushat');
    try {
      await api('/api/admin/blocked-slots', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ date, start_time: start, end_time: end })
      });
      loadSchedule();
    } catch {}
  });

  $('blocked-days-list').addEventListener('click', async e => {
    const btn = e.target.closest('.unblock-day-btn');
    if (!btn) return;
    try {
      await api(`/api/admin/blocked-days/${btn.dataset.date}`, { method: 'DELETE' });
      loadSchedule();
    } catch {}
  });

  $('blocked-slots-list').addEventListener('click', async e => {
    const btn = e.target.closest('.unblock-slot-btn');
    if (!btn) return;
    try {
      await api(`/api/admin/blocked-slots/${btn.dataset.id}`, { method: 'DELETE' });
      loadSchedule();
    } catch {}
  });

  $('load-schedule').addEventListener('click', loadSchedule);
  $('schedule-date').addEventListener('change', loadSchedule);

  // Stats
  async function loadStats() {
    const month = $('stats-month').value;
    const year = $('stats-year').value;
    try {
      const data = await api(`/api/admin/month-stats?year=${year}&month=${month}`);
      $('stats-container').innerHTML = `
        <p><strong>Totali:</strong> ${Number(data.total).toLocaleString()} L (${data.count} rezervime)</p>
        <p><strong>Klientë të rinj:</strong> ${data.newClients}</p>
        <p><strong>No-shows:</strong> ${data.noShows}</p>
        <p><strong>Shërbimi më i kërkuar:</strong> ${esc(data.topService)}</p>
        <p><strong>Dita më e ngarkuar:</strong> ${esc(data.busiest)}</p>
      `;
    } catch {}
  }
  $('load-stats').addEventListener('click', loadStats);

  function esc(s) { return String(s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;'); }

  // Initial session check
  async function checkSession() {
    try {
      const cfg = await api('/api/config');
      $('barber-name').textContent = cfg.shopName;
      await api('/api/admin/clients');
      showAdmin();
      setDefaultDates();
      loadBookings();
    } catch {
      showLogin();
    }
  }

  setDefaultDates();
  checkSession();
})();