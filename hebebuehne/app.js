/* Hebebühne – einfacher gemeinsamer Buchungskalender
 * Daten liegen in Supabase (siehe supabase.sql), Zugriff nur über PIN-geschützte Funktionen.
 */
(() => {
  'use strict';

  const SUPABASE_URL = 'https://morrzzgbyowlauhkfmdg.supabase.co';
  const SUPABASE_KEY = 'sb_publishable_h0Ya2fAHKnQ6J2QL8Ny3LA_SBqFp-XZ';

  const PEOPLE = [
    { id: 'patrick', name: 'Patrick' },
    { id: 'jannik', name: 'Jannik' },
    { id: 'justin', name: 'Justin' },
    { id: 'max', name: 'Max' },
  ];
  const ADMIN = { id: 'admin', name: 'Admin' };
  const PERSON = Object.fromEntries([...PEOPLE, ADMIN].map(p => [p.id, p]));
  const img = id => (id === 'admin' ? 'img/admin.png' : `img/${id}.jpg`);

  const DURATIONS = [
    { k: '30', min: 30, label: '30 min' },
    { k: '60', min: 60, label: '1 h' },
    { k: '90', min: 90, label: '1,5 h' },
    { k: '120', min: 120, label: '2 h' },
    { k: '180', min: 180, label: '3 h' },
    { k: '240', min: 240, label: '4 h' },
    { k: 'day', label: 'Ganzer Tag' },
    { k: 'multi', label: 'Mehrere Tage' },
  ];

  const MONTHS = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
  const WD = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
  const WD_LONG = ['Sonntag', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag'];

  const LS_PIN = 'hebebuehne.pin';
  const LS_ME = 'hebebuehne.me';
  const LS_ROLE = 'hebebuehne.role';

  const $ = id => document.getElementById(id);

  const state = {
    pin: localStorage.getItem(LS_PIN) || '',
    me: localStorage.getItem(LS_ME) || '',
    role: localStorage.getItem(LS_ROLE) || 'user',
    month: startOfMonth(new Date()),
    sel: ymd(new Date()),
    bookings: [],
    loadSeq: 0,
    add: { person: '', dur: '60', confirmed: false },
  };

  /* ───────────── Datums-Helfer (lokale Zeit) ───────────── */
  function pad(n) { return String(n).padStart(2, '0'); }
  function ymd(d) { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
  function parseYmd(s) { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); }
  function addDays(d, n) { const x = new Date(d); x.setDate(x.getDate() + n); return x; }
  function startOfMonth(d) { return new Date(d.getFullYear(), d.getMonth(), 1); }
  function hm(d) { return `${pad(d.getHours())}:${pad(d.getMinutes())}`; }
  function short(d) { return `${WD[d.getDay()]} ${d.getDate()}.${d.getMonth() + 1}.`; }
  function gridStart(month) { const off = (month.getDay() + 6) % 7; return addDays(month, -off); }
  function overlaps(b, from, to) { return b.s < to && b.e > from; }

  /* ───────────── Supabase ───────────── */
  class PinError extends Error {}

  async function rpc(fn, body) {
    let res;
    try {
      res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${fn}`, {
        method: 'POST',
        headers: { apikey: SUPABASE_KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    } catch {
      throw new Error('Keine Verbindung. Bist du online?');
    }
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { /* ignore */ }
    if (!res.ok) {
      const msg = (data && (data.message || data.hint)) || text || `Fehler ${res.status}`;
      if (/FALSCHE_PIN/.test(msg)) throw new PinError('Falsche PIN');
      throw new Error(msg);
    }
    return data;
  }

  const toBooking = r => ({
    id: r.id, person: r.person, title: r.titel || '', allDay: !!r.ganztags,
    s: new Date(r.start_at), e: new Date(r.end_at),
  });

  async function fetchRange(from, to) {
    const rows = await rpc('hb_list', { p_pin: state.pin, p_von: from.toISOString(), p_bis: to.toISOString() });
    return (rows || []).map(toBooking);
  }

  /* ───────────── Bildschirme ───────────── */
  function show(id) {
    for (const s of document.querySelectorAll('.screen')) s.hidden = s.id !== id;
  }

  const isAdmin = () => state.role === 'admin';

  function start() {
    if (!state.pin) return showPin();
    if (isAdmin()) state.me = 'admin';
    else if (!PERSON[state.me] || state.me === 'admin') return showWho();
    showMain();
  }

  function logout(msg) {
    state.pin = '';
    state.role = 'user';
    state.bookings = [];
    localStorage.removeItem(LS_PIN);
    localStorage.removeItem(LS_ROLE);
    if (localStorage.getItem(LS_ME) === 'admin') localStorage.removeItem(LS_ME);
    state.me = localStorage.getItem(LS_ME) || '';
    showPin(msg);
  }

  function showPin(msg) {
    show('screen-pin');
    $('pin-error').hidden = !msg;
    $('pin-error').textContent = msg || '';
    $('pin-input').value = '';
    setTimeout(() => $('pin-input').focus(), 50);
  }

  $('pin-form').addEventListener('submit', async e => {
    e.preventDefault();
    const pin = $('pin-input').value.trim();
    if (!pin) return;
    const btn = e.submitter || $('pin-form').querySelector('button');
    btn.disabled = true;
    try {
      state.pin = pin;
      state.role = (await rpc('hb_role', { p_pin: pin })) === 'admin' ? 'admin' : 'user';
      localStorage.setItem(LS_PIN, pin);
      localStorage.setItem(LS_ROLE, state.role);
      start();
    } catch (err) {
      state.pin = '';
      showPin(err instanceof PinError ? 'Falsche PIN' : err.message);
    } finally {
      btn.disabled = false;
    }
  });

  function showWho() {
    show('screen-who');
    const grid = $('who-grid');
    grid.replaceChildren(...PEOPLE.map(p => {
      const b = document.createElement('button');
      b.type = 'button';
      b.innerHTML = `<img src="${img(p.id)}" alt="">`;
      b.append(p.name);
      b.addEventListener('click', () => {
        state.me = p.id;
        localStorage.setItem(LS_ME, p.id);
        start();
      });
      return b;
    }));
  }

  function showMain() {
    show('screen-main');
    $('me-btn').innerHTML = `<img src="${img(state.me)}" alt="${PERSON[state.me].name}">`;
    $('me-btn').setAttribute('aria-label', isAdmin() ? 'Admin abmelden' : 'Person wechseln');
    $('admin-badge').hidden = !isAdmin();
    render();
    load();
  }

  $('me-btn').addEventListener('click', () => {
    if (!isAdmin()) return showWho();
    if (confirm('Als Admin abmelden?')) logout();
  });
  $('other-pin').addEventListener('click', () => logout());

  /* ───────────── Laden ───────────── */
  async function load() {
    const seq = ++state.loadSeq;
    const gs = gridStart(state.month);
    const now = new Date();
    const from = new Date(Math.min(gs, addDays(now, -1)));
    const to = new Date(Math.max(addDays(gs, 42), addDays(now, 1)));
    try {
      const list = await fetchRange(from, to);
      if (seq !== state.loadSeq) return;
      state.bookings = list;
      $('load-error').hidden = true;
      render();
    } catch (err) {
      if (seq !== state.loadSeq) return;
      if (err instanceof PinError) return logout('PIN wurde geändert – bitte neu eingeben');
      $('load-error').textContent = err.message;
      $('load-error').hidden = false;
    }
  }

  /* ───────────── Darstellung ───────────── */
  function onDay(date) {
    const from = parseYmd(date);
    const to = addDays(from, 1);
    return state.bookings.filter(b => overlaps(b, from, to)).sort((a, b) => a.s - b.s);
  }

  function timeLabel(b, date) {
    const day = parseYmd(date);
    const next = addDays(day, 1);
    if (b.allDay) {
      const last = addDays(b.e, -1);
      return ymd(b.s) === ymd(last) ? 'Ganzer Tag' : `Ganztags · ${short(b.s)} – ${short(last)}`;
    }
    const s = b.s < day ? `ab ${short(b.s)} ${hm(b.s)}` : hm(b.s);
    const e = b.e > next ? `bis ${short(b.e)} ${hm(b.e)}` : hm(b.e);
    return `${s} – ${e}`;
  }

  function renderStatus() {
    const now = new Date();
    const cur = state.bookings.find(b => overlaps(b, now, new Date(+now + 1)));
    const el = $('now-status');
    el.classList.toggle('busy', !!cur);
    if (cur) {
      const until = ymd(cur.e) === ymd(now) ? hm(cur.e) : (cur.allDay ? short(addDays(cur.e, -1)) : `${short(cur.e)} ${hm(cur.e)}`);
      el.innerHTML = '<span class="dot"></span>';
      el.append(`Gerade belegt: ${PERSON[cur.person]?.name || cur.person} bis ${until}`);
    } else {
      el.innerHTML = '<span class="dot"></span>Gerade frei';
    }
  }

  function render() {
    const m = state.month;
    $('month-title').textContent = `${MONTHS[m.getMonth()]} ${m.getFullYear()}`;
    const gs = gridStart(m);
    const today = ymd(new Date());
    const cells = [];
    for (let i = 0; i < 42; i++) {
      const d = addDays(gs, i);
      const key = ymd(d);
      const list = onDay(key);
      const cell = document.createElement('button');
      cell.type = 'button';
      cell.className = 'day';
      if (d.getMonth() !== m.getMonth()) cell.classList.add('other');
      if (key === today) cell.classList.add('today');
      if (key < today) cell.classList.add('past');
      if (key === state.sel) cell.classList.add('sel');
      if (list.some(b => b.allDay)) cell.classList.add('allday');
      const num = document.createElement('span');
      num.className = 'num';
      num.textContent = d.getDate();
      cell.append(num);
      if (list.length) {
        const faces = document.createElement('span');
        faces.className = 'faces';
        const people = [...new Set(list.map(b => b.person))];
        for (const p of people.slice(0, 2)) {
          const im = document.createElement('img');
          im.src = img(p); im.alt = '';
          faces.append(im);
        }
        if (people.length > 2) {
          const more = document.createElement('span');
          more.className = 'more';
          more.textContent = `+${people.length - 2}`;
          faces.append(more);
        }
        cell.append(faces);
      }
      cell.setAttribute('aria-label', `${d.getDate()}. ${MONTHS[d.getMonth()]}, ${list.length} Einträge`);
      cell.addEventListener('click', () => {
        state.sel = key;
        if (d.getMonth() !== m.getMonth()) { state.month = startOfMonth(d); load(); }
        render();
      });
      cells.push(cell);
    }
    $('grid').replaceChildren(...cells);
    renderDay();
    renderStatus();
  }

  function renderDay() {
    const d = parseYmd(state.sel);
    const isToday = state.sel === ymd(new Date());
    $('day-title').textContent = `${isToday ? 'Heute, ' : ''}${WD_LONG[d.getDay()]} ${d.getDate()}. ${MONTHS[d.getMonth()]}`;
    const list = onDay(state.sel);
    const items = list.map(b => {
      const li = document.createElement('li');
      const p = PERSON[b.person];
      li.innerHTML = `<img src="${img(b.person)}" alt=""><div class="info"><div class="time"></div><div class="title"></div><div class="who"></div></div>`;
      li.querySelector('.time').textContent = timeLabel(b, state.sel);
      li.querySelector('.title').textContent = b.title || 'Hebebühne belegt';
      li.querySelector('.who').textContent = p ? p.name : b.person;
      if (isAdmin() || b.person === state.me) {
        const del = document.createElement('button');
        del.type = 'button';
        del.className = 'del';
        del.textContent = 'Löschen';
        del.addEventListener('click', () => removeBooking(b));
        li.append(del);
      }
      return li;
    });
    if (!items.length) {
      const li = document.createElement('li');
      li.className = 'empty free';
      li.textContent = 'Frei – noch kein Eintrag.';
      items.push(li);
    }
    $('day-list').replaceChildren(...items);
  }

  $('prev-month').addEventListener('click', () => moveMonth(-1));
  $('next-month').addEventListener('click', () => moveMonth(1));
  $('month-title').addEventListener('click', () => {
    state.month = startOfMonth(new Date());
    state.sel = ymd(new Date());
    render(); load();
  });

  function moveMonth(n) {
    state.month = new Date(state.month.getFullYear(), state.month.getMonth() + n, 1);
    const sel = parseYmd(state.sel);
    if (sel.getMonth() !== state.month.getMonth() || sel.getFullYear() !== state.month.getFullYear()) {
      const today = new Date();
      state.sel = (today.getMonth() === state.month.getMonth() && today.getFullYear() === state.month.getFullYear())
        ? ymd(today) : ymd(state.month);
    }
    render(); load();
  }

  // Wischen links/rechts für Monatswechsel
  (() => {
    let x0 = null, y0 = null;
    const g = $('grid');
    g.addEventListener('touchstart', e => { x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; }, { passive: true });
    g.addEventListener('touchend', e => {
      if (x0 === null) return;
      const dx = e.changedTouches[0].clientX - x0, dy = e.changedTouches[0].clientY - y0;
      if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) moveMonth(dx < 0 ? 1 : -1);
      x0 = null;
    });
  })();

  async function removeBooking(b) {
    if (!confirm(`„${b.title || 'Eintrag'}“ wirklich löschen?`)) return;
    try {
      const ok = await rpc('hb_delete', { p_pin: state.pin, p_id: b.id, p_person: state.me });
      toast(ok ? 'Gelöscht' : 'Nicht gefunden');
      load();
    } catch (err) {
      toast(err.message);
    }
  }

  /* ───────────── Eintragen ───────────── */
  const dlg = $('add-dialog');

  function buildAdd() {
    const people = isAdmin() ? [ADMIN, ...PEOPLE] : PEOPLE;
    $('add-person').replaceChildren(...people.map(p => {
      const b = document.createElement('button');
      b.type = 'button';
      b.dataset.id = p.id;
      b.innerHTML = `<img src="${img(p.id)}" alt="">`;
      b.append(p.name);
      b.addEventListener('click', () => { state.add.person = p.id; syncAdd(); });
      return b;
    }));
    $('add-dur').replaceChildren(...DURATIONS.map(d => {
      const b = document.createElement('button');
      b.type = 'button';
      b.dataset.k = d.k;
      b.textContent = d.label;
      b.addEventListener('click', () => { state.add.dur = d.k; syncAdd(); });
      return b;
    }));
  }

  function defaultTime(date) {
    if (date !== ymd(new Date())) return '09:00';
    const n = new Date();
    const mins = Math.ceil((n.getHours() * 60 + n.getMinutes()) / 15) * 15;
    if (mins >= 24 * 60) return '23:45';
    return `${pad(Math.floor(mins / 60))}:${pad(mins % 60)}`;
  }

  function openAdd() {
    buildAdd();
    state.add = { person: state.me, dur: state.add.dur || '60', confirmed: false };
    $('add-title').value = '';
    $('add-date').value = state.sel;
    $('add-end-date').value = ymd(addDays(parseYmd(state.sel), 1));
    $('add-time').value = defaultTime(state.sel);
    $('add-error').hidden = true;
    syncAdd();
    dlg.showModal();
  }

  function formRange() {
    const date = $('add-date').value;
    if (!date) return null;
    const dur = DURATIONS.find(d => d.k === state.add.dur);
    const day = parseYmd(date);
    if (dur.k === 'day') return { s: day, e: addDays(day, 1), allDay: true };
    if (dur.k === 'multi') {
      const endDate = $('add-end-date').value;
      if (!endDate || endDate < date) return null;
      return { s: day, e: addDays(parseYmd(endDate), 1), allDay: true };
    }
    const t = $('add-time').value;
    if (!t) return null;
    const [h, mi] = t.split(':').map(Number);
    const s = new Date(day.getFullYear(), day.getMonth(), day.getDate(), h, mi);
    return { s, e: new Date(+s + dur.min * 60000), allDay: false };
  }

  function rangeText(r) {
    if (r.allDay) {
      const last = addDays(r.e, -1);
      return ymd(r.s) === ymd(last) ? `${short(r.s)} · ganzer Tag` : `${short(r.s)} – ${short(last)} · ganztags`;
    }
    return ymd(r.s) === ymd(r.e) || (r.e.getHours() === 0 && r.e.getMinutes() === 0 && ymd(addDays(r.s, 1)) === ymd(r.e))
      ? `${short(r.s)} · ${hm(r.s)} – ${hm(r.e)}`
      : `${short(r.s)} ${hm(r.s)} – ${short(r.e)} ${hm(r.e)}`;
  }

  function conflictsOf(r, list) {
    return list.filter(b => overlaps(b, r.s, r.e));
  }

  function conflictText(cs) {
    return '⚠ Überschneidung mit: ' + cs.map(b => `${PERSON[b.person]?.name || b.person} (${b.allDay ? 'ganztags' : hm(b.s) + '–' + hm(b.e)})`).join(', ');
  }

  function syncAdd() {
    for (const b of $('add-person').children) b.classList.toggle('on', b.dataset.id === state.add.person);
    for (const b of $('add-dur').children) b.classList.toggle('on', b.dataset.k === state.add.dur);
    const multi = state.add.dur === 'multi';
    const timed = !['day', 'multi'].includes(state.add.dur);
    $('add-time-wrap').hidden = !timed;
    $('add-end-wrap').hidden = !multi;
    $('add-date-lbl').textContent = multi ? 'Von' : 'Datum';
    state.add.confirmed = false;
    $('add-save').textContent = 'Speichern';

    const r = formRange();
    $('add-summary').textContent = r ? rangeText(r) : (multi ? 'Bis-Datum muss nach dem Von-Datum liegen' : '–');
    const cs = r ? conflictsOf(r, state.bookings) : [];
    $('add-conflict').hidden = !cs.length;
    $('add-conflict').textContent = cs.length ? conflictText(cs) : '';
  }

  for (const id of ['add-date', 'add-time', 'add-end-date']) $(id).addEventListener('input', syncAdd);
  $('add-date').addEventListener('change', () => {
    const d = $('add-date').value;
    if (d && $('add-end-date').value < d) $('add-end-date').value = d;
    syncAdd();
  });

  $('add-form').addEventListener('submit', async e => {
    e.preventDefault();
    const r = formRange();
    const err = $('add-error');
    err.hidden = true;
    if (!r) { err.textContent = 'Bitte Datum und Zeit prüfen.'; err.hidden = false; return; }
    const btn = $('add-save');
    btn.disabled = true;
    try {
      if (!state.add.confirmed) {
        const fresh = await fetchRange(r.s, r.e);
        const cs = conflictsOf(r, fresh);
        if (cs.length) {
          $('add-conflict').textContent = conflictText(cs);
          $('add-conflict').hidden = false;
          state.add.confirmed = true;
          btn.textContent = 'Trotzdem speichern';
          return;
        }
      }
      await rpc('hb_add', {
        p_pin: state.pin, p_person: state.add.person, p_titel: $('add-title').value.trim(),
        p_start: r.s.toISOString(), p_end: r.e.toISOString(), p_ganztags: r.allDay,
      });
      dlg.close();
      state.sel = ymd(r.s);
      state.month = startOfMonth(r.s);
      toast('Eingetragen ✓');
      render();
      load();
    } catch (ex) {
      err.textContent = ex.message;
      err.hidden = false;
    } finally {
      btn.disabled = false;
    }
  });

  $('add-btn').addEventListener('click', openAdd);
  dlg.querySelector('[data-close]').addEventListener('click', () => dlg.close());
  dlg.addEventListener('click', e => { if (e.target === dlg) dlg.close(); });

  /* ───────────── Sonstiges ───────────── */
  let toastTimer;
  function toast(msg) {
    const t = $('toast');
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, 2500);
  }

  // Aktualisieren, wenn die App wieder geöffnet wird, und jede Minute
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && !$('screen-main').hidden) load();
  });
  setInterval(() => {
    if (document.visibilityState === 'visible' && !$('screen-main').hidden) load();
  }, 60000);

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }

  start();
})();
