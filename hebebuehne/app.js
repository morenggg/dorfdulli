/* Hebebühne & Halle – gemeinsamer Kalender
 * Daten liegen in Supabase (siehe supabase.sql).
 *  - App-Modus (/hebebuehne/): PIN nötig, Schalter zwischen „Hebebühne“ und „Halle“, eintragen/löschen.
 *  - Öffentlich (/halle/, <body data-mode="public">): nur Halle ansehen, zusagen, übernehmen –
 *    ohne PIN und ohne Schalter (die Hebebühne taucht dort nicht auf).
 */
(() => {
  'use strict';

  const SUPABASE_URL = 'https://morrzzgbyowlauhkfmdg.supabase.co';
  const SUPABASE_KEY = 'sb_publishable_h0Ya2fAHKnQ6J2QL8Ny3LA_SBqFp-XZ';

  const PUBLIC = document.body.dataset.mode === 'public';
  const ASSETS = document.body.dataset.assets || '';

  const PEOPLE = [
    { id: 'patrick', name: 'Patrick' },
    { id: 'jannik', name: 'Jannik' },
    { id: 'justin', name: 'Justin' },
    { id: 'max', name: 'Max' },
  ];
  const ADMIN = { id: 'admin', name: 'Admin' };
  const PERSON = Object.fromEntries([...PEOPLE, ADMIN].map(p => [p.id, p]));
  const img = id => ASSETS + (id === 'admin' ? 'img/admin.png' : `img/${id}.jpg`);

  const CALS = {
    hebebuehne: {
      name: 'Hebebühne', empty: 'Frei – noch kein Eintrag.', untitled: 'Hebebühne belegt',
      placeholder: 'z. B. Ölwechsel, Reifen wechseln', titleRequired: false, addTitle: 'Hebebühne eintragen',
    },
    halle: {
      name: 'Halle', empty: 'Keine Termine.', untitled: 'Termin',
      placeholder: 'z. B. Bergfest, Grillabend', titleRequired: true, addTitle: 'Hallen-Termin eintragen',
    },
  };

  const DURATIONS = [
    { k: '30', min: 30, label: '30 min' },
    { k: '60', min: 60, label: '1 h' },
    { k: '90', min: 90, label: '1,5 h' },
    { k: '120', min: 120, label: '2 h' },
    { k: '180', min: 180, label: '3 h' },
    { k: '240', min: 240, label: '4 h' },
    { k: 'until', label: 'Bis Uhrzeit' },
    { k: 'day', label: 'Ganzer Tag' },
    { k: 'multi', label: 'Mehrere Tage' },
  ];

  const MONTHS = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
  const WD = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
  const WD_LONG = ['Sonntag', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag'];

  const LS_PIN = 'hebebuehne.pin';
  const LS_ME = 'hebebuehne.me';
  const LS_ROLE = 'hebebuehne.role';
  const LS_CAL = 'hebebuehne.cal';
  const LS_NAME = 'halle.name';

  const $ = id => document.getElementById(id);
  const on = (id, ev, fn) => { const el = $(id); if (el) el.addEventListener(ev, fn); };

  const state = {
    pin: localStorage.getItem(LS_PIN) || '',
    me: localStorage.getItem(LS_ME) || '',
    role: localStorage.getItem(LS_ROLE) || 'user',
    cal: PUBLIC ? 'halle' : (CALS[localStorage.getItem(LS_CAL)] ? localStorage.getItem(LS_CAL) : 'hebebuehne'),
    month: startOfMonth(new Date()),
    sel: ymd(new Date()),
    bookings: [],
    loadSeq: 0,
    add: { person: '', dur: '60', confirmed: false },
    jumped: false,
    comments: {},        // buchung_id -> [Kommentare]
    cmOpen: null,        // Eintrag, dessen Kommentare gerade offen sind
    giphyKey: undefined, // undefined = noch nicht geladen, '' = nicht hinterlegt
  };
  const cal = () => CALS[state.cal];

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
      if (/ERST_ZUSAGEN/.test(msg)) throw new Error('Erst zusagen, dann übernehmen.');
      if (/NAME_FEHLT/.test(msg)) throw new Error('Bitte Namen eingeben.');
      if (/TERMIN_FEHLT/.test(msg)) throw new Error('Termin gibt es nicht mehr.');
      if (/VOLL/.test(msg)) throw new Error('Liste ist voll.');
      if (/NUR_ADMIN/.test(msg)) throw new Error('Das darf nur der Admin.');
      throw new Error(msg);
    }
    return data;
  }

  const toBooking = r => ({
    id: r.id, person: r.person || '', title: r.titel || '', allDay: !!r.ganztags,
    s: new Date(r.start_at), e: new Date(r.end_at),
    zusagen: r.zusagen || [], items: r.mitbringen || [],
  });

  async function fetchRange(from, to) {
    const range = { p_von: from.toISOString(), p_bis: to.toISOString() };
    if (PUBLIC) return ((await rpc('halle_list', range)) || []).map(toBooking);
    const calName = state.cal;
    const [rows, extra] = await Promise.all([
      rpc('hb_list', { p_pin: state.pin, ...range, p_kalender: calName }),
      calName === 'halle' ? rpc('halle_list', range) : Promise.resolve([]),
    ]);
    const byId = Object.fromEntries((extra || []).map(x => [x.id, x]));
    return (rows || []).map(r => toBooking({ ...r, ...(byId[r.id] ? { zusagen: byId[r.id].zusagen, mitbringen: byId[r.id].mitbringen } : {}) }));
  }

  /* ───────────── Bildschirme ───────────── */
  function show(id) {
    for (const s of document.querySelectorAll('.screen')) s.hidden = s.id !== id;
  }

  const isAdmin = () => !PUBLIC && state.role === 'admin';

  function start() {
    if (PUBLIC) return showMain();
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

  on('pin-form', 'submit', async e => {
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
    $('who-grid').replaceChildren(...PEOPLE.map(p => {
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
    if (!PUBLIC) {
      $('me-btn').innerHTML = `<img src="${img(state.me)}" alt="${PERSON[state.me].name}">`;
      $('me-btn').setAttribute('aria-label', isAdmin() ? 'Admin abmelden' : 'Person wechseln');
      $('admin-badge').hidden = !isAdmin();
    }
    applyCal();
    render();
    load();
  }

  on('me-btn', 'click', () => {
    if (!isAdmin()) return showWho();
    if (confirm('Als Admin abmelden?')) logout();
  });
  on('other-pin', 'click', () => logout());

  /* ───────────── Kalender-Schalter ───────────── */
  function applyCal() {
    document.body.classList.toggle('cal-halle', state.cal === 'halle');
    $('cal-name').textContent = cal().name;
    document.title = PUBLIC ? 'Halle – Termine' : cal().name;
    const sw = $('cal-switch');
    if (!sw) return; // öffentliche Halle-Seite hat keinen Schalter
    sw.setAttribute('aria-checked', String(state.cal === 'halle'));
    for (const x of sw.querySelectorAll('.slot')) x.classList.toggle('on', x.dataset.cal === state.cal);
  }

  // Kippschalter: Tipp wechselt zwischen Hebebühne und Halle
  on('cal-switch', 'click', () => {
    const target = state.cal === 'halle' ? 'hebebuehne' : 'halle';
    state.cal = target;
    localStorage.setItem(LS_CAL, target);
    state.bookings = [];
    applyCal();
    render();
    load();
  });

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
      await loadComments(list, seq);
      if (seq !== state.loadSeq) return;
      $('load-error').hidden = true;
      if (PUBLIC && !state.jumped) {
        // Öffentlich: direkt den nächsten Termin zeigen
        state.jumped = true;
        const now = new Date();
        const next = list.filter(b => b.e > now).sort((a, b) => a.s - b.s)[0];
        if (!onDay(state.sel).length && next) {
          const day = next.s > now ? next.s : now;
          state.sel = ymd(day);
          if (startOfMonth(day).getTime() !== state.month.getTime()) {
            state.month = startOfMonth(day);
            render();
            return load();
          }
        }
      }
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

  function untilText(b, now) {
    if (ymd(b.e) === ymd(now)) return hm(b.e);
    return b.allDay ? short(addDays(b.e, -1)) : `${short(b.e)} ${hm(b.e)}`;
  }

  function renderStatus() {
    const now = new Date();
    const cur = state.bookings.find(b => overlaps(b, now, new Date(+now + 1)));
    const el = $('now-status');
    el.classList.toggle('busy', !!cur);
    el.innerHTML = '<span class="dot"></span>';
    if (state.cal === 'hebebuehne') {
      el.append(cur ? `Gerade belegt: ${PERSON[cur.person]?.name || cur.person} bis ${untilText(cur, now)}` : 'Gerade frei');
      return;
    }
    if (cur) {
      el.append(`Jetzt: ${cur.title || cal().untitled} bis ${untilText(cur, now)}`);
      return;
    }
    const next = state.bookings.filter(b => b.s > now).sort((a, b) => a.s - b.s)[0];
    el.classList.add('idle');
    el.append(next
      ? `Nächster Termin: ${short(next.s)}${next.allDay ? '' : ' ' + hm(next.s)} · ${next.title || cal().untitled}`
      : 'Keine anstehenden Termine');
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
        const marks = document.createElement('span');
        if (state.cal === 'hebebuehne') {
          marks.className = 'faces';
          const people = [...new Set(list.map(b => b.person))];
          for (const p of people.slice(0, 2)) {
            const im = document.createElement('img');
            im.src = img(p); im.alt = '';
            marks.append(im);
          }
          if (people.length > 2) {
            const more = document.createElement('span');
            more.className = 'more';
            more.textContent = `+${people.length - 2}`;
            marks.append(more);
          }
        } else {
          marks.className = 'dots';
          for (let k = 0; k < Math.min(list.length, 3); k++) marks.append(document.createElement('i'));
        }
        cell.append(marks);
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
    // Nicht neu zeichnen, während jemand in der Mitbringliste tippt
    const ae = document.activeElement;
    if (!(ae && ae.tagName === 'INPUT' && $('day-list').contains(ae))) renderDay();
    renderStatus();
  }

  function renderDay() {
    const d = parseYmd(state.sel);
    const isToday = state.sel === ymd(new Date());
    $('day-title').textContent = `${isToday ? 'Heute, ' : ''}${WD_LONG[d.getDay()]} ${d.getDate()}. ${MONTHS[d.getMonth()]}`;
    const items = onDay(state.sel).map(b => {
      const li = document.createElement('li');
      const p = PERSON[b.person];
      li.innerHTML = `<div class="info"><div class="time"></div><div class="title"></div><div class="who"></div></div>`;
      if (p) {
        const im = document.createElement('img');
        im.src = img(b.person); im.alt = '';
        li.prepend(im);
      }
      li.querySelector('.time').textContent = timeLabel(b, state.sel);
      li.querySelector('.title').textContent = b.title || cal().untitled;
      const who = li.querySelector('.who');
      if (p) who.textContent = `eingetragen von ${p.name}`; else who.remove();
      if (!PUBLIC && (isAdmin() || b.person === state.me)) {
        const del = document.createElement('button');
        del.type = 'button';
        del.className = 'del';
        del.textContent = 'Löschen';
        del.addEventListener('click', () => removeBooking(b));
        li.append(del);
      }
      if (state.cal === 'halle') li.append(extras(b));
      if (commentsEnabled()) li.append(commentBar(b));
      return li;
    });
    if (!items.length) {
      const li = document.createElement('li');
      li.className = 'empty free';
      li.textContent = cal().empty;
      items.push(li);
    }
    $('day-list').replaceChildren(...items);
    renderNameLine();
  }

  /* ───────────── Halle: Zusagen & Mitbringliste ───────────── */
  const sameName = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();
  const usesPersonName = () => !PUBLIC && !isAdmin() && PERSON[state.me];

  function myName() {
    if (usesPersonName()) return PERSON[state.me].name;
    return localStorage.getItem(LS_NAME) || '';
  }

  function askName() {
    const d = $('name-dialog');
    $('name-input').value = localStorage.getItem(LS_NAME) || '';
    return new Promise(resolve => {
      const done = () => {
        d.removeEventListener('close', done);
        const v = d.returnValue === 'ok' ? $('name-input').value.trim().slice(0, 40) : '';
        if (v) localStorage.setItem(LS_NAME, v);
        resolve(v || null);
      };
      d.returnValue = '';
      d.addEventListener('close', done);
      d.showModal();
      setTimeout(() => $('name-input').focus(), 50);
    });
  }

  on('name-form', 'submit', e => {
    e.preventDefault();
    if (!$('name-input').value.trim()) return;
    $('name-dialog').close('ok');
  });
  if ($('name-dialog')) {
    $('name-dialog').querySelector('[data-close]').addEventListener('click', () => $('name-dialog').close());
  }

  function renderNameLine() {
    const el = $('name-line');
    if (!el) return;
    const name = localStorage.getItem(LS_NAME);
    el.hidden = !(state.cal === 'halle' && !usesPersonName() && name);
    if (el.hidden) return;
    el.textContent = `Du sagst zu als: ${name} · `;
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'link-btn inline';
    b.textContent = 'Name ändern';
    b.addEventListener('click', async () => { await askName(); render(); });
    el.append(b);
  }

  async function act(fn) {
    try { await fn(); } catch (err) { toast(err.message); }
    load();
  }

  function el(tag, cls, text) {
    const x = document.createElement(tag);
    if (cls) x.className = cls;
    if (text != null) x.textContent = text;
    return x;
  }

  function extras(b) {
    const box = el('div', 'extras');
    const name = myName();
    const joined = !!name && b.zusagen.some(n => sameName(n, name));
    const past = b.e < new Date();

    // Zusagen
    const rsvp = el('div', 'rsvp');
    const head = el('div', 'x-head');
    head.append(el('span', 'x-label', `Zusagen (${b.zusagen.length})`));
    if (!past) {
      const btn = el('button', joined ? 'pill pill-off' : 'pill', joined ? 'Absagen' : 'Ich bin dabei');
      btn.type = 'button';
      btn.addEventListener('click', () => act(async () => {
        if (joined) {
          if (!confirm('Zusage zurücknehmen?')) return;
          await rpc('halle_absagen', { p_buchung: b.id, p_name: name });
          toast('Abgesagt');
        } else {
          const n = name || await askName();
          if (!n) return;
          await rpc('halle_zusagen', { p_buchung: b.id, p_name: n });
          toast('Zugesagt ✓');
        }
      }));
      head.append(btn);
    }
    rsvp.append(head);
    const names = el('div', 'names');
    if (b.zusagen.length) {
      b.zusagen.forEach((n, i) => {
        if (i) names.append(' · ');
        names.append(el('span', name && sameName(n, name) ? 'me' : '', n));
      });
    } else {
      names.textContent = 'Noch keine Zusagen.';
      names.classList.add('muted');
    }
    rsvp.append(names);
    box.append(rsvp);

    // Mitbringen
    if (b.items.length || !PUBLIC) {
      const bring = el('div', 'bring');
      bring.append(el('div', 'x-label', 'Mitbringen'));
      const ul = el('ul', 'bring-list');
      for (const it of b.items) {
        const li = el('li', it.von ? 'taken' : '');
        const mine = it.von && name && sameName(it.von, name);
        li.append(el('span', 'check', it.von ? '✓' : '○'));
        const txt = el('span', 'what');
        txt.append(el('span', '', it.was));
        if (it.von) txt.append(el('small', '', mine ? 'Du kümmerst dich' : `${it.von} kümmert sich`));
        li.append(txt);
        if (!past && !it.von) {
          const take = el('button', 'pill pill-small', 'Übernehme ich');
          take.type = 'button';
          take.addEventListener('click', () => act(async () => {
            if (!joined) { toast('Erst zusagen, dann übernehmen.'); return; }
            const ok = await rpc('halle_uebernehmen', { p_item: it.id, p_name: name });
            toast(ok ? 'Übernommen ✓' : 'Hat schon jemand übernommen');
          }));
          li.append(take);
        } else if (!past && mine) {
          const give = el('button', 'pill pill-small pill-off', 'Doch nicht');
          give.type = 'button';
          give.addEventListener('click', () => act(async () => {
            await rpc('halle_abgeben', { p_item: it.id, p_name: name });
          }));
          li.append(give);
        }
        if (!PUBLIC) {
          const x = el('button', 'x-del', '✕');
          x.type = 'button';
          x.setAttribute('aria-label', `${it.was} entfernen`);
          x.addEventListener('click', () => act(async () => {
            if (!confirm(`„${it.was}“ von der Liste nehmen?`)) return;
            await rpc('hb_item_delete', { p_pin: state.pin, p_item: it.id });
          }));
          li.append(x);
        }
        ul.append(li);
      }
      if (!b.items.length) ul.append(el('li', 'muted empty-item', 'Noch nichts auf der Liste.'));
      bring.append(ul);

      if (!PUBLIC) {
        const f = el('form', 'bring-add');
        const inp = el('input');
        inp.type = 'text'; inp.maxLength = 80; inp.placeholder = 'z. B. Grillkohle, Bier, Stühle';
        inp.setAttribute('aria-label', 'Mitbringen hinzufügen');
        const add = el('button', 'pill', '+');
        add.type = 'submit';
        add.setAttribute('aria-label', 'Hinzufügen');
        f.append(inp, add);
        f.addEventListener('submit', e => {
          e.preventDefault();
          const v = inp.value.trim();
          if (!v) return;
          act(async () => { await rpc('hb_item_add', { p_pin: state.pin, p_buchung: b.id, p_was: v }); });
        });
        bring.append(f);
      }
      box.append(bring);
    }
    return box;
  }

  on('prev-month', 'click', () => moveMonth(-1));
  on('next-month', 'click', () => moveMonth(1));
  on('month-title', 'click', () => {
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

  /* ───────────── Eintragen (nur App) ───────────── */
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
    if (date !== ymd(new Date())) return state.cal === 'halle' ? '18:00' : '09:00';
    const n = new Date();
    const mins = Math.ceil((n.getHours() * 60 + n.getMinutes()) / 15) * 15;
    if (mins >= 24 * 60) return '23:45';
    return `${pad(Math.floor(mins / 60))}:${pad(mins % 60)}`;
  }

  function plusHours(t, h) {
    const [a, b] = t.split(':').map(Number);
    const m = (a * 60 + b + h * 60) % (24 * 60);
    return `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
  }

  function openAdd() {
    buildAdd();
    state.add = { person: state.me, dur: state.add.dur || '60', confirmed: false };
    $('add-heading').textContent = cal().addTitle;
    $('add-title').value = '';
    $('add-title').placeholder = cal().placeholder;
    $('add-title-lbl').textContent = state.cal === 'halle' ? 'Was ist los?' : 'Was machst du?';
    $('add-date').value = state.sel;
    $('add-end-date').value = ymd(addDays(parseYmd(state.sel), 1));
    $('add-time').value = defaultTime(state.sel);
    $('add-end-time').value = plusHours($('add-time').value, 4);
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
    if (dur.k === 'until') {
      const et = $('add-end-time').value;
      if (!et) return null;
      const [eh, emi] = et.split(':').map(Number);
      let e = new Date(day.getFullYear(), day.getMonth(), day.getDate(), eh, emi);
      if (e <= s) e = addDays(e, 1); // über Mitternacht
      return { s, e, allDay: false };
    }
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
    return '⚠ Überschneidung mit: ' + cs.map(b => {
      const label = state.cal === 'halle' ? (b.title || cal().untitled) : (PERSON[b.person]?.name || b.person);
      return `${label} (${b.allDay ? 'ganztags' : hm(b.s) + '–' + hm(b.e)})`;
    }).join(', ');
  }

  function syncAdd() {
    for (const b of $('add-person').children) b.classList.toggle('on', b.dataset.id === state.add.person);
    for (const b of $('add-dur').children) b.classList.toggle('on', b.dataset.k === state.add.dur);
    const multi = state.add.dur === 'multi';
    const timed = !['day', 'multi'].includes(state.add.dur);
    $('add-time-wrap').hidden = !timed;
    $('add-endtime-wrap').hidden = state.add.dur !== 'until';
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

  if (dlg) {
    for (const id of ['add-date', 'add-time', 'add-end-date', 'add-end-time']) on(id, 'input', syncAdd);
    on('add-date', 'change', () => {
      const d = $('add-date').value;
      if (d && $('add-end-date').value < d) $('add-end-date').value = d;
      syncAdd();
    });

    on('add-form', 'submit', async e => {
      e.preventDefault();
      const r = formRange();
      const err = $('add-error');
      err.hidden = true;
      if (!r) { err.textContent = 'Bitte Datum und Zeit prüfen.'; err.hidden = false; return; }
      const title = $('add-title').value.trim();
      if (cal().titleRequired && !title) {
        err.textContent = 'Bitte kurz beschreiben, was los ist.'; err.hidden = false;
        $('add-title').focus();
        return;
      }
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
          p_pin: state.pin, p_person: state.add.person, p_titel: title,
          p_start: r.s.toISOString(), p_end: r.e.toISOString(), p_ganztags: r.allDay,
          p_kalender: state.cal,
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

    on('add-btn', 'click', openAdd);
    dlg.querySelector('[data-close]').addEventListener('click', () => dlg.close());
    dlg.addEventListener('click', e => { if (e.target === dlg) dlg.close(); });
  }

  /* ───────────── Kommentare & GIFs (Hebebühne) ───────────── */
  const commentsEnabled = () => !PUBLIC && state.cal === 'hebebuehne';
  const cmDlg = $('cm-dialog');

  async function loadComments(list, seq) {
    if (!commentsEnabled() || !list.length) { state.comments = {}; return; }
    try {
      const rows = await rpc('hb_kommentare', { p_pin: state.pin, p_ids: list.map(b => b.id) });
      if (seq !== state.loadSeq) return;
      const map = {};
      for (const c of rows || []) (map[c.buchung_id] ||= []).push(c);
      state.comments = map;
      if (cmDlg && cmDlg.open) renderComments();
    } catch (err) {
      if (err instanceof PinError) throw err;
      // Kommentare sind Zusatz – Kalender trotzdem anzeigen
    }
  }

  function ago(iso) {
    const t = new Date(iso), now = new Date();
    const min = Math.round((now - t) / 60000);
    if (min < 1) return 'gerade eben';
    if (min < 60) return `vor ${min} Min.`;
    if (ymd(t) === ymd(now)) return `heute ${hm(t)}`;
    if (ymd(t) === ymd(addDays(now, -1))) return `gestern ${hm(t)}`;
    return `${short(t)} ${hm(t)}`;
  }

  function commentBar(b) {
    const list = state.comments[b.id] || [];
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'cm-bar';
    if (list.length) {
      const last = list[list.length - 1];
      const faces = document.createElement('span');
      faces.className = 'cm-faces';
      for (const p of [...new Set(list.map(c => c.person))].slice(-3)) {
        const im = document.createElement('img');
        im.src = img(p); im.alt = '';
        faces.append(im);
      }
      const txt = document.createElement('span');
      txt.className = 'cm-last';
      txt.textContent = `${PERSON[last.person]?.name || last.person}: ${last.text || 'GIF'}`;
      const cnt = document.createElement('span');
      cnt.className = 'cm-count';
      cnt.textContent = `💬 ${list.length}`;
      btn.append(faces, txt, cnt);
    } else {
      btn.classList.add('empty');
      btn.textContent = '💬 Kommentieren';
    }
    btn.addEventListener('click', () => openComments(b));
    return btn;
  }

  function openComments(b) {
    state.cmOpen = b;
    $('cm-title').textContent = b.title || cal().untitled;
    $('cm-sub').textContent = `${PERSON[b.person]?.name || b.person} · ${short(b.s)} ${b.allDay ? 'ganztags' : hm(b.s) + '–' + hm(b.e)}`;
    $('cm-input').value = '';
    $('gif-panel').hidden = true;
    $('gif-btn').classList.remove('on');
    renderComments();
    cmDlg.showModal();
    scrollComments();
  }

  function scrollComments() {
    const l = $('cm-list');
    requestAnimationFrame(() => { l.scrollTop = l.scrollHeight; });
  }

  function renderComments() {
    const b = state.cmOpen;
    if (!b) return;
    const list = state.comments[b.id] || [];
    const items = list.map(c => {
      const li = document.createElement('li');
      li.className = c.person === state.me ? 'mine' : '';
      const im = document.createElement('img');
      im.className = 'cm-av'; im.src = img(c.person); im.alt = '';
      const body = document.createElement('div');
      body.className = 'cm-body';
      const head = document.createElement('div');
      head.className = 'cm-meta';
      head.textContent = `${PERSON[c.person]?.name || c.person} · ${ago(c.created_at)}`;
      body.append(head);
      if (c.text) {
        const t = document.createElement('div');
        t.className = 'cm-text';
        t.textContent = c.text;
        body.append(t);
      }
      if (c.gif_url) {
        const g = document.createElement('img');
        g.className = 'cm-gif';
        g.src = c.gif_url; g.alt = 'GIF'; g.loading = 'lazy';
        if (c.gif_w && c.gif_h) { g.width = c.gif_w; g.height = c.gif_h; }
        body.append(g);
      }
      li.append(im, body);
      if (isAdmin() || c.person === state.me) {
        const del = document.createElement('button');
        del.type = 'button';
        del.className = 'cm-del';
        del.textContent = '✕';
        del.setAttribute('aria-label', 'Kommentar löschen');
        del.addEventListener('click', async () => {
          if (!confirm('Kommentar löschen?')) return;
          try {
            await rpc('hb_kommentar_delete', { p_pin: state.pin, p_id: c.id, p_person: state.me });
            state.comments[b.id] = (state.comments[b.id] || []).filter(x => x.id !== c.id);
            renderComments(); render();
          } catch (err) { toast(err.message); }
        });
        li.append(del);
      }
      return li;
    });
    if (!items.length) {
      const li = document.createElement('li');
      li.className = 'cm-empty';
      li.textContent = 'Noch keine Kommentare. Schreib was oder schick ein GIF.';
      items.push(li);
    }
    $('cm-list').replaceChildren(...items);
  }

  async function sendComment(gif) {
    const b = state.cmOpen;
    const text = $('cm-input').value.trim();
    if (!b || (!text && !gif)) return;
    $('cm-send').disabled = true;
    try {
      const row = await rpc('hb_kommentar_add', {
        p_pin: state.pin, p_buchung: b.id, p_person: state.me, p_text: text,
        p_gif_url: gif ? gif.url : null, p_gif_w: gif ? gif.w : null, p_gif_h: gif ? gif.h : null,
      });
      (state.comments[b.id] ||= []).push(row);
      $('cm-input').value = '';
      $('gif-panel').hidden = true;
      $('gif-btn').classList.remove('on');
      renderComments(); render();
      scrollComments();
    } catch (err) {
      toast(err.message);
    } finally {
      $('cm-send').disabled = false;
    }
  }

  /* GIPHY */
  async function giphyKey() {
    if (state.giphyKey === undefined) {
      try { state.giphyKey = (await rpc('hb_giphy_key', { p_pin: state.pin })) || ''; }
      catch { state.giphyKey = ''; }
    }
    return state.giphyKey;
  }

  let gifTimer, gifSeq = 0;
  async function searchGifs(q) {
    const key = await giphyKey();
    const grid = $('gif-grid');
    if (!key) { grid.innerHTML = '<p class="gif-note">GIPHY-Schlüssel ist noch nicht hinterlegt.</p>'; return; }
    const seq = ++gifSeq;
    const params = new URLSearchParams({ api_key: key, limit: '24', rating: 'pg-13', lang: 'de', bundle: 'messaging_non_clips' });
    if (q) params.set('q', q);
    const url = `https://api.giphy.com/v1/gifs/${q ? 'search' : 'trending'}?${params}`;
    grid.innerHTML = '<p class="gif-note">Lädt …</p>';
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(res.status === 401 || res.status === 403 ? 'GIPHY-Schlüssel ungültig' : `GIPHY-Fehler ${res.status}`);
      const json = await res.json();
      if (seq !== gifSeq) return;
      const items = (json.data || []).map(g => {
        const small = g.images.fixed_width_small || g.images.fixed_width;
        const full = g.images.fixed_width || g.images.downsized || small;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'gif-item';
        btn.setAttribute('aria-label', g.title || 'GIF');
        const im = document.createElement('img');
        im.src = small.url; im.alt = g.title || ''; im.loading = 'lazy';
        btn.append(im);
        btn.addEventListener('click', () => sendComment({ url: full.url, w: Number(full.width) || null, h: Number(full.height) || null }));
        return btn;
      });
      if (!items.length) { grid.innerHTML = '<p class="gif-note">Nichts gefunden.</p>'; return; }
      grid.replaceChildren(...items);
    } catch (err) {
      if (seq !== gifSeq) return;
      grid.innerHTML = '';
      const p = document.createElement('p');
      p.className = 'gif-note';
      p.textContent = err.message.startsWith('GIPHY') ? err.message : 'GIFs konnten nicht geladen werden.';
      grid.append(p);
    }
  }

  if (cmDlg) {
    cmDlg.querySelector('[data-close]').addEventListener('click', () => cmDlg.close());
    cmDlg.addEventListener('close', () => { state.cmOpen = null; });
    on('cm-form', 'submit', e => { e.preventDefault(); sendComment(null); });
    on('gif-btn', 'click', () => {
      const panel = $('gif-panel');
      panel.hidden = !panel.hidden;
      $('gif-btn').classList.toggle('on', !panel.hidden);
      if (!panel.hidden) {
        $('gif-search').value = '';
        searchGifs('');
      }
    });
    on('gif-search', 'input', () => {
      clearTimeout(gifTimer);
      gifTimer = setTimeout(() => searchGifs($('gif-search').value.trim()), 350);
    });
    on('gif-search', 'keydown', e => { if (e.key === 'Enter') { e.preventDefault(); clearTimeout(gifTimer); searchGifs($('gif-search').value.trim()); } });
  }

  /* ───────────── Sonstiges ───────────── */
  let toastTimer;
  function toast(msg) {
    const t = $('toast');
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, 2500);
  }

  // Aktualisieren, wenn die Seite wieder geöffnet wird, und jede Minute
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && !$('screen-main').hidden) load();
  });
  setInterval(() => {
    if (document.visibilityState === 'visible' && !$('screen-main').hidden) load();
  }, 60000);

  if (!PUBLIC && 'serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }

  start();
})();
