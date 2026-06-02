// public/app.js – Client-side booking logic
(function() {
  'use strict';

  const slug = window.BARBER_SLUG || 'said';
  const api = (url, opts = {}) => {
    const fullUrl = `/${slug}${url}`;
    return fetch(fullUrl, { ...opts, credentials: 'same-origin' })
      .then(r => {
        if (!r.ok) return r.json().then(d => { throw new Error(d.error || 'Error'); });
        return r.json();
      })
      .catch(err => { throw new Error(err.message); });
  };

  let state = {
    phone: localStorage.getItem('phone') || '',
    name: localStorage.getItem('name') || '',
    selectedDate: null,
    selectedSlot: null,
    selectedService: null,
    services: [],
    slots: []
  };

  const $ = id => document.getElementById(id);

  // ── Initialization ──────────────────────────────────────────────
  async function init() {
    try {
      const config = await api('/api/config');
      $('barber-name').textContent = config.shopName;
    } catch (e) {
      console.error('Failed to load config:', e);
    }

    // Restore saved values
    if (state.phone) $('phone-input').value = state.phone.replace(/^\+\d{3}/, '');
    if (state.name) $('name-input').value = state.name;

    // Load services
    loadServices();

    // Event listeners
    $('country-code').addEventListener('change', validatePhone);
    $('phone-input').addEventListener('input', validatePhone);
    $('name-input').addEventListener('input', () => {
      state.name = $('name-input').value.trim();
    });

    // Push notifications setup (optional)
    if ('serviceWorker' in navigator && 'PushManager' in window) {
      navigator.serviceWorker.register('/sw.js').catch(e => console.log('SW error:', e));
    }
  }

  // ── Step Navigation ────────────────────────────────────────────
  window.nextStep = async function() {
    const currentStep = document.querySelector('.step:not(.hidden)');
    const currentId = currentStep.id;

    if (currentId === 'step-phone') {
      if (!validatePhone()) return;
      state.phone = $('country-code').value + $('phone-input').value;
      state.name = $('name-input').value.trim();
      if (!state.name) { alert('Futni emrin'); return; }

      // Save to localStorage
      localStorage.setItem('phone', state.phone);
      localStorage.setItem('name', state.name);

      // Check existing booking
      try {
        const check = await api('/api/check-phone', { method: 'GET' });
        if (check.status === 'has_booking') {
          const b = check.booking;
          showMessage(`error`, `Ju keni një rezervim të aktive: ${b.service} në ${b.slot.slice(11,16)}`);
          return;
        }
        if (check.status === 'blacklisted') {
          showMessage(`error`, `Ky numër nuk mund të bëjë rezervime`);
          return;
        }
        if (check.status === 'locked') {
          showMessage(`warning`, `Duhet të hiqni 2 mungesat para se të bëni një rezervim të ri`);
          return;
        }
      } catch (e) {
        console.error('Check phone error:', e);
      }

      showStep('step-date');
      renderCalendar();
      loadEarliestSlots();
    } else if (currentId === 'step-date') {
      if (!state.selectedDate) { alert('Zgjidh datën'); return; }
      showStep('step-service');
      loadSlots();
    } else if (currentId === 'step-service') {
      if (!state.selectedSlot || !state.selectedService) { alert('Zgjidh shërbimin dhe orën'); return; }
      showStep('step-confirmation');
      showConfirmation();
    }
  };

  window.prevStep = function() {
    const currentStep = document.querySelector('.step:not(.hidden)');
    const currentId = currentStep.id;

    if (currentId === 'step-date') showStep('step-phone');
    else if (currentId === 'step-service') showStep('step-date');
    else if (currentId === 'step-confirmation') showStep('step-service');
  };

  function showStep(id) {
    document.querySelectorAll('.step').forEach(s => s.classList.add('hidden'));
    $(id).classList.remove('hidden');
  }

  // ── Phone Validation ────────────────────────────────────────────
  function validatePhone() {
    const phone = $('phone-input').value.trim();
    const error = $('phone-error');

    if (!phone) {
      error.textContent = 'Futni numrin';
      return false;
    }

    // Validate based on country code
    const code = $('country-code').value;
    let valid = false;

    if (code === '+355') {
      // Albania: 9 digits, no repeated patterns
      valid = /^\d{9}$/.test(phone) && !isRepeatedDigits(phone);
    } else if (code === '+383') {
      // Kosovo: 9 digits
      valid = /^\d{9}$/.test(phone) && !isRepeatedDigits(phone);
    } else if (code === '+389') {
      // Macedonia: 8 digits
      valid = /^\d{8}$/.test(phone) && !isRepeatedDigits(phone);
    }

    if (valid) {
      error.textContent = '';
      return true;
    }
    error.textContent = 'Numri nuk është valid';
    return false;
  }

  function isRepeatedDigits(s) {
    // Reject all same digits: 111111111
    if (/^(\d)\1+$/.test(s)) return true;
    // Reject sequential: 123456789
    if (/^(0(?=1)|1(?=2)|2(?=3)|3(?=4)|4(?=5)|5(?=6)|6(?=7)|7(?=8)|8(?=9))+$/.test(s)) return true;
    return false;
  }

  // ── Calendar Rendering ─────────────────────────────────────────
  function renderCalendar() {
    const cal = $('calendar');
    const now = new Date();
    const year = now.getFullYear();
    const month = now.getMonth();

    // Generate 2 weeks
    const dates = [];
    for (let i = 0; i < 14; i++) {
      const d = new Date(year, month, now.getDate() + i);
      dates.push(d);
    }

    const weekdays = ['Su', 'M', 'Tu', 'W', 'Th', 'F', 'Sa'];
    let html = '<div class="weekdays">';
    weekdays.forEach(d => { html += `<div class="weekday">${d}</div>`; });
    html += '</div><div class="dates">';

    dates.forEach(d => {
      const dateStr = d.toISOString().slice(0, 10);
      const dayOfWeek = d.getDay();
      const isSelected = state.selectedDate === dateStr ? 'selected' : '';
      const isDisabled = dayOfWeek === 1 ? 'disabled' : ''; // 1 = Monday (off-day example)
      html += `<button class="date-btn ${isSelected} ${isDisabled}" data-date="${dateStr}" onclick="selectDate(this)">${d.getDate()}</button>`;
    });
    html += '</div>';
    cal.innerHTML = html;
  }

  window.selectDate = function(btn) {
    if (btn.classList.contains('disabled')) return;
    document.querySelectorAll('.date-btn').forEach(b => b.classList.remove('selected'));
    btn.classList.add('selected');
    state.selectedDate = btn.dataset.date;
    $('date-continue-btn').disabled = false;
  };

  // ── Earliest Slots ──────────────────────────────────────────────
  async function loadEarliestSlots() {
    try {
      const earliest = await api('/api/slots/earliest');
      const container = $('earliest-slots');
      container.innerHTML = earliest.map(slot => 
        `<button class="slot-btn" onclick="selectEarliestSlot('${slot}')">${slot.slice(0,10)} ${slot.slice(11,16)}</button>`
      ).join('');
    } catch (e) {
      console.error('Load earliest error:', e);
    }
  }

  window.selectEarliestSlot = function(slot) {
    state.selectedDate = slot.slice(0, 10);
    renderCalendar(); // Highlight selected date
    loadSlots(slot);
    $('date-continue-btn').disabled = false;
  };

  // ── Services ────────────────────────────────────────────────────
  async function loadServices() {
    try {
      state.services = await api('/api/services');
      const select = $('service-select');
      select.innerHTML = '<option value="">-- Zgjidh shërbim --</option>' + 
        state.services.map(s => `<option value="${s.id}">${s.name} (${s.dur_min} min) - ${s.price} L</option>`).join('');
    } catch (e) {
      console.error('Load services error:', e);
    }
  }

  window.updateSlots = function() {
    state.selectedSlot = null;
    const serviceId = +$('service-select').value;
    state.selectedService = state.services.find(s => s.id === serviceId);
    $('service-continue-btn').disabled = true;
    loadSlots();
  };

  // ── Slots ───────────────────────────────────────────────────────
  async function loadSlots(specificSlot = null) {
    try {
      const response = await api('/api/slots' + (specificSlot ? `?week=${specificSlot.slice(0,10)}` : ''));
      state.slots = response;
      renderSlots(specificSlot);
    } catch (e) {
      showMessage('error', 'Nuk mund të ngarkohen orat');
    }
  }

  function renderSlots(highlightSlot = null) {
    const container = $('slots-container');
    const serviceId = +$('service-select').value;
    const filteredSlots = state.slots.filter(s => s.slot.startsWith(state.selectedDate));

    if (filteredSlots.length === 0) {
      container.innerHTML = '<p style="grid-column: 1/-1; text-align: center; color: var(--muted);">Asnjë orar i disponueshëm</p>';
      return;
    }

    container.innerHTML = filteredSlots.map(slot => {
      const isAvail = slot.available;
      const isSelected = state.selectedSlot === slot.slot ? 'selected' : '';
      const isHighlighted = highlightSlot && slot.slot.startsWith(highlightSlot.slice(0,10)) && slot.slot === highlightSlot ? 'selected' : '';
      return `<button class="slot ${isSelected} ${isHighlighted} ${!isAvail ? 'unavailable' : ''}" 
                onclick="${isAvail ? `selectSlot('${slot.slot}')` : ''}">${slot.slot.slice(11,16)}</button>`;
    }).join('');
  }

  window.selectSlot = function(slot) {
    state.selectedSlot = slot;
    document.querySelectorAll('.slot').forEach(s => s.classList.remove('selected'));
    event.target.classList.add('selected');
    $('service-continue-btn').disabled = false;
  };

  // ── Confirmation ────────────────────────────────────────────────
  function showConfirmation() {
    const service = state.services.find(s => s.id === state.selectedService?.id);
    $('confirm-name').textContent = state.name;
    $('confirm-phone').textContent = state.phone;
    $('confirm-service').textContent = service ? service.name : '—';
    $('confirm-slot').textContent = state.selectedSlot;
    $('confirm-price').textContent = (service ? service.price : 0) + ' L';
  }

  window.newBooking = async function() {
    try {
      const res = await api('/api/book', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: state.name,
          phone: state.phone,
          slot: state.selectedSlot,
          service_id: state.selectedService.id
        })
      });

      if (res.success) {
        // Reset state
        state.selectedDate = null;
        state.selectedSlot = null;
        state.selectedService = null;
        showStep('step-phone');
        showMessage('success', 'Rezervimi u krye me sukses!');
      }
    } catch (e) {
      showMessage('error', e.message);
    }
  };

  // ── Messages ────────────────────────────────────────────────────
  function showMessage(type, text) {
    const msg = document.createElement('div');
    msg.className = `message ${type}`;
    msg.textContent = text;
    document.querySelector('.container').insertBefore(msg, document.querySelector('#booking-screen'));
    setTimeout(() => msg.remove(), 5000);
  }

  // Initialize on load
  init();
})();
