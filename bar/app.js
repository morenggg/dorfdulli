/* Bar – Getränkebestand der Halle (dorfdulliracing.de/bar/)
 * Daten in Supabase (siehe supabase.sql), PIN wie Hebebühne. Rechnen in calc.js.
 */
(() => {
  'use strict';

  const SUPABASE_URL = 'https://morrzzgbyowlauhkfmdg.supabase.co';
  const SUPABASE_KEY = 'sb_publishable_h0Ya2fAHKnQ6J2QL8Ny3LA_SBqFp-XZ';
  const { estimate, demand, people, norm } = window.BarCalc;

  const LS_PIN = 'bar.pin';
  const LS_ROLE = 'bar.role';
  const LS_NAME = 'bar.name';

  const TYPES = {
    mitgebracht: { icon: '🍺', label: 'Mitgebracht', hint: 'Was du in die Halle gebracht hast.' },
    zaehlung: { icon: '📋', label: 'Bestand gezählt', hint: 'Zähl, was wirklich da ist. Grau = nicht gezählt (wird nicht gespeichert). Erster Tipp übernimmt die Schätzung.' },
    pfand: { icon: '♻️', label: 'Pfand weg', hint: 'Leergut, das du weggebracht hast. Ändert den Bestand nicht.' },
    geld: { icon: '💶', label: 'Geld gegeben', hint: 'Geld, das du für Getränke gegeben hast.' },
  };
  const KASSEN = {
    mitgebracht: { label: 'Bezahlt aus', required: true, opts: [['hallenkasse', 'Hallenkasse'], ['jungskasse', 'Jungs-Kasse (PayPal)'], ['privat', 'Selbst bezahlt']] },
    pfand: { label: 'Pfandgeld ging an', required: false, opts: [['hallenkasse', 'Hallenkasse'], ['jungskasse', 'Jungs-Kasse'], ['privat', 'Behalten']] },
    geld: { label: 'Geld ist in', required: true, opts: [['hallenkasse', 'Hallenkasse'], ['jungskasse', 'Jungs-Kasse']] },
  };
  const KASSE_NAME = { hallenkasse: 'Hallenkasse', jungskasse: 'Jungs-Kasse', privat: 'selbst bezahlt' };
  const BETRAG_LBL = { mitgebracht: 'Kosten (€)', pfand: 'Pfandgeld (€)', geld: 'Betrag (€)' };

  const WD = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
  const $ = id => document.getElementById(id);

  const state = {
    pin: localStorage.getItem(LS_PIN) || '',
    role: localStorage.getItem(LS_ROLE) || 'user',
    name: localStorage.getItem(LS_NAME) || '',
    tab: 'bestand',
    data: null, events: [], est: null, ppl: null,
    add: { typ: 'mitgebracht', kasse: '', rows: {} },
    editProd: null,
    loadSeq: 0,
  };
  const isAdmin = () => state.role === 'admin';

  /* ───────────── Helfer ───────────── */
  const pad = n => String(n).padStart(2, '0');
  const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const short = ms => { const d = new Date(ms); return `${WD[d.getDay()]} ${d.getDate()}.${d.getMonth() + 1}.`; };
  const hm = ms => { const d = new Date(ms); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
  const euro = v => `${(Number(v) || 0).toFixed(2).replace('.', ',')} €`;
  const num1 = v => (Math.round(v * 10) / 10).toString().replace('.', ',');
  const el = (tag, cls, text) => { const x = document.createElement(tag); if (cls) x.className = cls; if (text != null) x.textContent = text; return x; };
  const prodById = id => state.data.produkte.find(p => p.id === id);
  const fmtPos = (x, p) => {
    if (!p) return '?';
    const parts = [];
    if (x.kaesten) parts.push(`${x.kaesten} K`);
    if (x.flaschen) parts.push(`${x.flaschen} Fl.`);
    return `${parts.join(' + ') || '0'} ${p.name}`;
  };
  const fmtStock = (bottles, per) => {
    const b = Math.round(bottles);
    const k = Math.floor(b / per), f = b % per;
    if (!k) return `${f} Fl.`;
    return f ? `${k} K + ${f} Fl.` : `${k} K`;
  };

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
      if (/NUR_ADMIN/.test(msg)) throw new Error('Das darf nur der Admin.');
      if (/KEINE_POSITIONEN/.test(msg)) throw new Error('Bitte mindestens ein Getränk angeben.');
      if (/BETRAG_FEHLT/.test(msg)) throw new Error('Bitte Betrag angeben.');
      if (/VOLL/.test(msg)) throw new Error('Zu viele Getränke in der Liste.');
      throw new Error(msg);
    }
    return data;
  }

  /* ───────────── Bildschirme ───────────── */
  function show(id) { for (const s of document.querySelectorAll('.screen')) s.hidden = s.id !== id; }

  function start() {
    if (!state.pin) return showPin();
    if (!state.name) return showName();
    showMain();
  }

  function showPin(msg) {
    show('screen-pin');
    $('pin-error').hidden = !msg;
    $('pin-error').textContent = msg || '';
    $('pin-input').value = '';
    setTimeout(() => $('pin-input').focus(), 50);
  }

  function logout(msg) {
    state.pin = ''; state.role = 'user'; state.data = null;
    localStorage.removeItem(LS_PIN); localStorage.removeItem(LS_ROLE);
    showPin(msg);
  }

  $('pin-form').addEventListener('submit', async e => {
    e.preventDefault();
    const pin = $('pin-input').value.trim();
    if (!pin) return;
    const btn = $('pin-form').querySelector('button');
    btn.disabled = true;
    try {
      const role = await rpc('hb_role', { p_pin: pin });
      state.pin = pin; state.role = role === 'admin' ? 'admin' : 'user';
      localStorage.setItem(LS_PIN, pin); localStorage.setItem(LS_ROLE, state.role);
      start();
    } catch (err) {
      showPin(err instanceof PinError ? 'Falsche PIN' : err.message);
    } finally {
      btn.disabled = false;
    }
  });

  function showName() {
    show('screen-name');
    $('name-input').value = state.name;
    setTimeout(() => $('name-input').focus(), 50);
    const box = $('screen-name').querySelector('.center-box');
    if (!box.querySelector('.link-btn')) {
      const b = el('button', 'link-btn', 'Andere PIN eingeben');
      b.type = 'button';
      b.style.marginTop = '28px';
      b.addEventListener('click', () => logout());
      box.append(b);
    }
  }

  $('name-form').addEventListener('submit', e => {
    e.preventDefault();
    const n = $('name-input').value.trim().slice(0, 40);
    if (!n) return;
    // bekannte Schreibweise übernehmen
    const known = knownNames().find(k => norm(k) === norm(n));
    state.name = known || n;
    localStorage.setItem(LS_NAME, state.name);
    start();
  });

  function showMain() {
    show('screen-main');
    $('me-btn').textContent = state.name;
    $('admin-badge').hidden = !isAdmin();
    if (state.data) render();
    load();
  }
  $('me-btn').addEventListener('click', showName);

  for (const b of document.querySelectorAll('.tabs button')) {
    b.addEventListener('click', () => {
      state.tab = b.dataset.tab;
      for (const x of document.querySelectorAll('.tabs button')) x.classList.toggle('on', x === b);
      for (const t of ['bestand', 'verlauf', 'leute']) $(`tab-${t}`).hidden = t !== state.tab;
      window.scrollTo(0, 0);
    });
  }

  /* ───────────── Laden ───────────── */
  async function load() {
    const seq = ++state.loadSeq;
    const now = Date.now();
    try {
      const [data, halle] = await Promise.all([
        rpc('bar_daten', { p_pin: state.pin }),
        rpc('halle_list', { p_von: new Date(now - 335 * 864e5).toISOString(), p_bis: new Date(now + 60 * 864e5).toISOString() }),
      ]);
      if (seq !== state.loadSeq) return;
      if (data.rolle && data.rolle !== state.role) {
        state.role = data.rolle; localStorage.setItem(LS_ROLE, state.role);
        $('admin-badge').hidden = !isAdmin();
      }
      data.buchungen = data.buchungen.map(b => ({ ...b, datum: Date.parse(b.datum) }));
      state.data = data;
      state.events = (halle || []).map(h => {
        const override = data.gaeste[h.id];
        return {
          id: h.id, title: h.titel || 'Termin',
          start: Date.parse(h.start_at), end: Date.parse(h.end_at),
          zusagen: h.zusagen || [], override: override ?? null,
          guests: override ?? (h.zusagen || []).length,
        };
      });
      recompute();
      // Bekannte Schreibweise des eigenen Namens übernehmen (z. B. „max“ → „Max“)
      const known = knownNames().find(k => norm(k) === norm(state.name));
      if (known && known !== state.name) {
        state.name = known; localStorage.setItem(LS_NAME, known);
        $('me-btn').textContent = known;
      }
      $('load-error').hidden = true;
      render();
    } catch (err) {
      if (seq !== state.loadSeq) return;
      if (err instanceof PinError) return logout('PIN wurde geändert – bitte neu eingeben');
      $('load-error').textContent = err.message;
      $('load-error').hidden = false;
    }
  }

  function recompute() {
    const d = state.data;
    const input = { produkte: d.produkte, buchungen: d.buchungen, events: state.events, rateDefault: Number(d.config.flaschen_pro_gast) || 4 };
    state.est = estimate(input);
    state.ppl = people(input);
  }

  function knownNames() {
    if (!state.data) return [];
    const m = new Map();
    for (const b of state.data.buchungen) m.set(norm(b.name), b.name.trim());
    for (const ev of state.events) for (const z of ev.zusagen) if (!m.has(norm(z))) m.set(norm(z), z.trim());
    return [...m.values()].sort((a, b) => a.localeCompare(b, 'de'));
  }

  /* ───────────── Darstellung ───────────── */
  function render() {
    $('known-names').replaceChildren(...knownNames().map(n => { const o = el('option'); o.value = n; return o; }));
    renderBestand();
    renderVerlauf();
    renderLeute();
  }

  function renderBestand() {
    const { est, data } = state;
    const root = $('tab-bestand');
    const parts = [];

    // Info
    const info = el('div', 'card');
    const lc = est.lastCount;
    const sinceEvents = est.pastEvents;
    const sinceGuests = sinceEvents.reduce((s, e) => s + e.guests, 0);
    const lines = [];
    lines.push(`Flaschen pro Gast: <b>${num1(est.rate)}</b> ${est.rateLearned ? `(gelernt aus ${est.samples} Zählung${est.samples > 1 ? 'en' : ''})` : '(Startwert – wird genauer, sobald zweimal gezählt wurde)'}`);
    lines.push(lc
      ? `Letzte Zählung: <b>${short(lc.datum)}</b> von <b>${escapeHtml(lc.name)}</b> · seitdem ${sinceEvents.length} Termin${sinceEvents.length === 1 ? '' : 'e'}, ≈ ${sinceGuests} Gäste`
      : '<b>Noch nie gezählt.</b> Zähl einmal den Bestand („+ Eintragen“ → „Bestand gezählt“), dann wird die Schätzung brauchbar.');
    info.innerHTML = `<div class="card-head"><h3>Geschätzter Bestand</h3></div><div class="info">${lines.join('<br>')}</div>`;
    if (isAdmin()) {
      const b = el('button', 'link-btn', 'Startwert ändern');
      b.type = 'button';
      b.style.marginTop = '8px';
      b.addEventListener('click', async () => {
        const v = prompt('Startwert: Flaschen pro Gast und Abend', String(data.config.flaschen_pro_gast));
        if (v == null) return;
        const n = parseFloat(v.replace(',', '.'));
        if (!(n >= 0 && n <= 50)) return toast('Bitte Zahl zwischen 0 und 50');
        await act(() => rpc('bar_config_set', { p_pin: state.pin, p_flaschen_pro_gast: n }), 'Gespeichert');
      });
      info.append(b);
    }
    parts.push(info);

    // Getränke
    const list = el('div', 'stock-list');
    const prods = data.produkte.filter(p => p.aktiv || isAdmin());
    const maxB = Math.max(1, ...prods.map(p => est.stock[p.id]?.bottles || 0));
    for (const p of prods) {
      const s = est.stock[p.id];
      const box = el('div', 'stock');
      if (!p.aktiv) box.classList.add('off');
      const level = s.bottles < 1 ? 'empty' : s.bottles < p.flaschen_pro_kasten ? 'low' : '';
      if (level) box.classList.add(level);
      const top = el('div', 'stock-top');
      const nm = el('div', 'stock-name', p.name);
      nm.append(el('small', '', `${p.flaschen_pro_kasten}er${p.aktiv ? '' : ' · ausgeblendet'}`));
      if (level === 'empty') nm.append(el('span', 'tag empty', 'leer?'));
      else if (level === 'low') nm.append(el('span', 'tag low', 'knapp'));
      const val = el('div', 'stock-val', `≈ ${fmtStock(s.bottles, p.flaschen_pro_kasten)}`);
      top.append(nm, val);
      const bar = el('div', 'bar');
      const fill = el('i');
      fill.style.width = `${Math.min(100, (s.bottles / Math.max(maxB, p.flaschen_pro_kasten * 3)) * 100)}%`;
      bar.append(fill);
      const sub = [];
      sub.push(s.counted ? `gezählt ${fmtStock(s.counted.bottles, p.flaschen_pro_kasten)} am ${short(s.counted.at)}` : 'nie gezählt');
      if (s.added) sub.push(`+${fmtStock(s.added, p.flaschen_pro_kasten)} gebracht`);
      if (s.used >= 0.5) sub.push(`−${Math.round(s.used)} Fl. geschätzt getrunken`);
      box.append(top, bar, el('div', 'sub', sub.join(' · ')));
      if (isAdmin()) {
        box.style.cursor = 'pointer';
        box.addEventListener('click', () => openProd(p));
      }
      list.append(box);
    }
    parts.push(list);
    const addProd = el('button', 'btn-ghost', '+ Getränk hinzufügen');
    addProd.type = 'button';
    addProd.style.marginTop = '8px';
    addProd.addEventListener('click', () => openProd(null));
    parts.push(addProd);

    // Kommende Termine
    const up = est.upcoming.filter(e => e.start < Date.now() + 45 * 864e5);
    if (up.length) {
      parts.push(el('div', 'section-title', 'Kommende Termine – reicht es?'));
      const card = el('div', 'card');
      for (const ev of up) {
        const need = demand(ev, est);
        const missing = data.produkte.filter(p => p.aktiv)
          .map(p => ({ p, miss: need.perProduct[p.id] - est.stock[p.id].bottles }))
          .filter(x => x.miss >= 1);
        const row = el('div', 'ev');
        const left = el('div');
        left.append(el('div', 'ev-title', ev.title));
        left.append(el('div', 'ev-meta', `${short(ev.start)} ${hm(ev.start)} · ${ev.zusagen.length} Zusagen`));
        const right = el('div', 'ev-need');
        right.append(el('div', '', `Bedarf ≈ ${Math.round(need.total)} Fl.`));
        if (!ev.guests) right.append(el('div', 'muted', 'noch keine Zusagen'));
        else if (!missing.length) right.append(el('div', 'ok', 'reicht ✓'));
        else for (const m of missing) right.append(el('div', 'no', `${m.p.name}: fehlt ≈ ${fmtStock(m.miss, m.p.flaschen_pro_kasten)}`));
        row.append(left, right);
        card.append(row);
      }
      parts.push(card);
    }

    // Vergangene Termine seit letzter Zählung – Gäste korrigierbar
    const past = est.pastEvents.slice(0, 10);
    if (past.length) {
      parts.push(el('div', 'section-title', 'Termine seit der letzten Zählung'));
      const card = el('div', 'card');
      for (const ev of past) {
        const row = el('div', 'ev');
        const left = el('div');
        left.append(el('div', 'ev-title', ev.title));
        left.append(el('div', 'ev-meta', `${short(ev.start)} · ${ev.zusagen.length} Zusagen${ev.override != null ? ' · korrigiert' : ''}`));
        const right = el('div', 'ev-need');
        right.append(el('div', 'muted', 'Gäste'));
        const inp = el('input', 'guest-input');
        inp.type = 'number'; inp.min = '0'; inp.max = '2000'; inp.inputMode = 'numeric';
        inp.placeholder = String(ev.zusagen.length);
        inp.value = ev.override != null ? String(ev.override) : '';
        inp.setAttribute('aria-label', `Tatsächliche Gäste bei ${ev.title}`);
        inp.addEventListener('change', () => {
          const v = inp.value.trim() === '' ? null : Math.max(0, Math.min(2000, parseInt(inp.value, 10) || 0));
          act(() => rpc('bar_gaeste_set', { p_pin: state.pin, p_buchung: ev.id, p_gaeste: v }), 'Gäste gespeichert');
        });
        right.append(inp);
        row.append(left, right);
        card.append(row);
      }
      card.append(el('div', 'info', 'Kamen mehr oder weniger als zugesagt? Zahl eintragen – leer lassen = Zusagen zählen.'));
      parts.push(card);
    }

    root.replaceChildren(...parts);
  }

  function describe(b) {
    const pos = b.positionen.map(x => fmtPos(x, prodById(x.produkt_id))).join(', ');
    switch (b.typ) {
      case 'mitgebracht': return [`hat ${pos} mitgebracht`, [b.kasse ? `aus ${KASSE_NAME[b.kasse]}` : null, b.betrag ? euro(b.betrag) : null]];
      case 'zaehlung': return [`hat gezählt: ${pos}`, []];
      case 'pfand': return [`hat Pfand weggebracht: ${pos}`, [b.betrag ? `${euro(b.betrag)} Pfandgeld` : null, b.kasse ? (b.kasse === 'privat' ? 'behalten' : `→ ${KASSE_NAME[b.kasse]}`) : null]];
      case 'geld': return [`hat ${euro(b.betrag)} gegeben`, [b.kasse ? `→ ${KASSE_NAME[b.kasse]}` : null]];
      default: return ['?', []];
    }
  }

  function renderVerlauf() {
    const root = $('tab-verlauf');
    const items = [...state.data.buchungen].sort((a, b) => b.datum - a.datum);
    if (!items.length) { root.replaceChildren(el('p', 'empty-note', 'Noch keine Einträge.')); return; }
    const ul = el('ul', 'log');
    for (const b of items) {
      const li = el('li');
      li.append(el('span', 'ico', TYPES[b.typ].icon));
      const body = el('div', 'body');
      const [text, meta] = describe(b);
      const what = el('div', 'what');
      what.append(el('b', '', b.name), ' ', text);
      body.append(what);
      body.append(el('div', 'meta', [short(b.datum), ...meta].filter(Boolean).join(' · ')));
      if (b.notiz) body.append(el('div', 'meta', `„${b.notiz}“`));
      li.append(body);
      if (isAdmin() || norm(b.name) === norm(state.name)) {
        const del = el('button', 'del', 'Löschen');
        del.type = 'button';
        del.addEventListener('click', () => {
          if (!confirm('Eintrag wirklich löschen?')) return;
          act(() => rpc('bar_buchung_delete', { p_pin: state.pin, p_id: b.id, p_name: state.name }), 'Gelöscht');
        });
        li.append(del);
      }
      ul.append(li);
    }
    root.replaceChildren(ul);
  }

  function renderLeute() {
    const root = $('tab-leute');
    const { ppl } = state;
    const parts = [];

    const k = ppl.kassen;
    const kc = el('div', 'card');
    kc.append(Object.assign(el('div', 'card-head'), { innerHTML: '<h3>Wer zahlt die Getränke?</h3>' }));
    const grid = el('div', 'kassen');
    const tile = (v, l) => { const t = el('div', 'kasse'); t.append(el('div', 'v', v), el('div', 'l', l)); return t; };
    grid.append(
      tile(euro(k.hallenkasse), 'Einkauf aus Hallenkasse'),
      tile(euro(k.jungskasse), 'Einkauf aus Jungs-Kasse'),
      tile(euro(k.privat), 'Einkauf selbst bezahlt'),
      tile(euro(ppl.geldGesamt), 'Geld gegeben'),
    );
    kc.append(grid);
    const extra = [];
    if (ppl.pfandGesamt) extra.push(`Pfandgeld zurück: ${euro(ppl.pfandGesamt)}`);
    if (k.ohne) extra.push(`${k.ohne} Einkauf${k.ohne === 1 ? '' : 'e'} ohne Betrag`);
    if (extra.length) kc.append(Object.assign(el('div', 'info', extra.join(' · ')), { style: 'margin-top:10px' }));
    parts.push(kc);

    parts.push(el('div', 'section-title', 'Wer holt, bringt und zahlt'));
    const pc = el('div', 'card');
    if (!ppl.contributors.length) pc.append(el('p', 'empty-note', 'Noch niemand.'));
    for (const p of ppl.contributors) {
      const row = el('div', 'person');
      const left = el('div');
      left.append(el('div', 'n', p.name));
      const d = [];
      if (p.holen) d.push(`${p.holen}× geholt (${num1(p.kaesten)} K)`);
      if (p.pfand) d.push(`${p.pfand}× Pfand weg (${num1(p.pfandKaesten)} K)`);
      if (p.geld) d.push(`${euro(p.geld)} gegeben`);
      if (p.privat) d.push(`${euro(p.privat)} selbst bezahlt`);
      if (p.ausKasse) d.push(`${euro(p.ausKasse)} aus Kasse eingekauft`);
      if (p.termine) d.push(`${p.termine} Termin${p.termine === 1 ? '' : 'e'} dabei`);
      left.append(el('div', 'd', d.join(' · ')));
      const sum = el('div', 'sum', `${p.aktiv}×`);
      sum.append(el('small', '', p.beitrag ? `${euro(p.beitrag)} eigenes Geld` : 'beigetragen'));
      row.append(left, sum);
      pc.append(row);
    }
    parts.push(pc);

    if (ppl.never.length) {
      parts.push(el('div', 'section-title', 'Waren dabei, haben noch nichts beigetragen'));
      const nc = el('div', 'card never');
      const names = el('div', 'never-names');
      for (const p of ppl.never) {
        const chip = el('span', 'never-chip', p.name);
        chip.append(el('small', '', ` ${p.termine}×`));
        names.append(chip);
      }
      nc.append(names);
      nc.append(Object.assign(el('div', 'info', 'Nach Zusagen im Halle-Kalender (letzte 11 Monate), Name muss gleich geschrieben sein.'), { style: 'margin-top:8px' }));
      parts.push(nc);
    }
    root.replaceChildren(...parts);
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  async function act(fn, okMsg) {
    try { await fn(); if (okMsg) toast(okMsg); } catch (err) { toast(err.message); }
    load();
  }

  /* ───────────── Eintragen ───────────── */
  const dlg = $('add-dialog');

  function openAdd() {
    state.add = { typ: state.add.typ || 'mitgebracht', kasse: '', rows: {} };
    $('add-name').value = state.name;
    $('add-date').value = ymd(new Date());
    $('add-date').max = ymd(new Date());
    $('add-betrag').value = '';
    $('add-notiz').value = '';
    $('add-error').hidden = true;
    $('add-typ').replaceChildren(...Object.entries(TYPES).map(([k, t]) => {
      const b = el('button', '', `${t.icon} ${t.label}`);
      b.type = 'button'; b.dataset.k = k;
      b.addEventListener('click', () => { state.add.typ = k; state.add.kasse = ''; state.add.rows = {}; syncAdd(); });
      return b;
    }));
    syncAdd();
    dlg.showModal();
  }

  function syncAdd() {
    const typ = state.add.typ;
    for (const b of $('add-typ').children) b.classList.toggle('on', b.dataset.k === typ);
    $('add-hint').textContent = TYPES[typ].hint;
    $('add-products-wrap').hidden = typ === 'geld';
    $('add-products-lbl').textContent = typ === 'zaehlung' ? 'Was ist da?' : typ === 'pfand' ? 'Leere Kästen' : 'Getränke';
    const kc = KASSEN[typ];
    $('add-kasse-wrap').hidden = !kc;
    if (kc) {
      $('add-kasse-lbl').textContent = kc.label + (kc.required ? '' : ' (optional)');
      if (!state.add.kasse && typ === 'geld') state.add.kasse = 'hallenkasse';
      $('add-kasse').replaceChildren(...kc.opts.map(([k, l]) => {
        const b = el('button', state.add.kasse === k ? 'on' : '', l);
        b.type = 'button';
        b.addEventListener('click', () => { state.add.kasse = state.add.kasse === k && !kc.required ? '' : k; syncAdd(); });
        return b;
      }));
    }
    $('add-betrag-wrap').hidden = typ === 'zaehlung';
    $('add-betrag-lbl').textContent = BETRAG_LBL[typ] || 'Betrag (€)';
    $('add-betrag').placeholder = typ === 'geld' ? 'z. B. 20' : 'optional';
    renderRows();
  }

  function renderRows() {
    const typ = state.add.typ;
    if (typ === 'geld') return;
    const count = typ === 'zaehlung';
    const prods = state.data.produkte.filter(p => p.aktiv);
    $('add-products').replaceChildren(...prods.map(p => {
      const r = state.add.rows[p.id] || (state.add.rows[p.id] = { k: count ? null : 0, f: count ? null : 0 });
      const est = state.est.stock[p.id];
      const row = el('div', 'prod-row');
      if (count && r.k === null && r.f === null) row.classList.add('open');
      const nm = el('div', 'pn', p.name);
      nm.append(el('small', '', count ? `${p.flaschen_pro_kasten}er · Schätzung ≈ ${fmtStock(est.bottles, p.flaschen_pro_kasten)}` : `${p.flaschen_pro_kasten}er Kasten`));
      const st = el('div', 'stepper');
      const minus = el('button', '', '−'); minus.type = 'button'; minus.setAttribute('aria-label', `${p.name} Kästen weniger`);
      const plus = el('button', '', '+'); plus.type = 'button'; plus.setAttribute('aria-label', `${p.name} Kästen mehr`);
      const v = el('div', 'v', r.k === null ? '–' : String(r.k));
      const adopt = () => { if (r.k === null) { r.k = est.crates; if (r.f === null) r.f = est.rest; return true; } return false; };
      minus.addEventListener('click', () => { if (!adopt()) r.k = Math.max(0, r.k - 1); renderRows(); });
      plus.addEventListener('click', () => { if (!adopt()) r.k = r.k + 1; renderRows(); });
      const vw = el('div'); vw.append(v, el('div', 'u', 'Kästen')); vw.style.textAlign = 'center';
      st.append(minus, vw, plus);
      const fl = el('input', 'fl-input');
      fl.type = 'number'; fl.min = '0'; fl.max = '5000'; fl.inputMode = 'numeric';
      fl.placeholder = 'Fl.';
      fl.value = r.f ? String(r.f) : '';
      fl.setAttribute('aria-label', `${p.name} einzelne Flaschen`);
      fl.addEventListener('input', () => {
        r.f = fl.value === '' ? (count && r.k === null ? null : 0) : Math.max(0, parseInt(fl.value, 10) || 0);
        if (count && r.k === null && r.f !== null) { r.k = 0; v.textContent = '0'; }
        row.classList.toggle('open', count && r.k === null && r.f === null);
      });
      row.append(nm, st, fl);
      return row;
    }));
  }

  dlg.querySelector('[data-close]').addEventListener('click', () => dlg.close());
  dlg.addEventListener('click', e => { if (e.target === dlg) dlg.close(); });
  $('add-btn').addEventListener('click', () => { if (state.data) openAdd(); });

  $('add-form').addEventListener('submit', async e => {
    e.preventDefault();
    const typ = state.add.typ;
    const err = $('add-error');
    const fail = m => { err.textContent = m; err.hidden = false; };
    err.hidden = true;
    const name = $('add-name').value.trim();
    if (!name) return fail('Bitte Namen angeben.');
    const dateStr = $('add-date').value;
    if (!dateStr) return fail('Bitte Datum angeben.');
    const datum = dateStr === ymd(new Date()) ? new Date() : (() => { const [y, m, d] = dateStr.split('-').map(Number); return new Date(y, m - 1, d, 12); })();

    let positionen = [];
    if (typ !== 'geld') {
      positionen = Object.entries(state.add.rows)
        .filter(([, r]) => typ === 'zaehlung' ? (r.k !== null || r.f !== null) : (r.k > 0 || r.f > 0))
        .map(([id, r]) => ({ produkt_id: id, kaesten: r.k || 0, flaschen: r.f || 0 }));
      if (!positionen.length) return fail(typ === 'zaehlung' ? 'Mindestens ein Getränk zählen.' : 'Bitte mindestens ein Getränk angeben.');
    }
    const kc = KASSEN[typ];
    if (kc && kc.required && !state.add.kasse) return fail(`Bitte „${kc.label}“ auswählen.`);
    let betrag = null;
    const raw = $('add-betrag').value.trim().replace(',', '.');
    if (typ !== 'zaehlung' && raw) {
      betrag = Math.round(parseFloat(raw) * 100) / 100;
      if (!(betrag >= 0 && betrag <= 10000)) return fail('Betrag prüfen.');
    }
    if (typ === 'geld' && !(betrag > 0)) return fail('Bitte Betrag angeben.');

    const btn = $('add-save');
    btn.disabled = true;
    try {
      await rpc('bar_buchung_add', {
        p_pin: state.pin, p_typ: typ, p_name: name, p_datum: datum.toISOString(),
        p_kasse: typ === 'zaehlung' ? null : (state.add.kasse || null), p_betrag: betrag,
        p_notiz: $('add-notiz').value.trim(), p_positionen: positionen,
      });
      dlg.close();
      toast('Gespeichert ✓');
      load();
    } catch (ex) {
      fail(ex.message);
    } finally {
      btn.disabled = false;
    }
  });

  /* ───────────── Getränke verwalten ───────────── */
  const pdlg = $('prod-dialog');
  function openProd(p) {
    state.editProd = p;
    $('prod-heading').textContent = p ? 'Getränk ändern' : 'Getränk hinzufügen';
    $('prod-name').value = p ? p.name : '';
    $('prod-n').value = p ? p.flaschen_pro_kasten : 20;
    $('prod-aktiv').checked = p ? p.aktiv : true;
    $('prod-aktiv-wrap').hidden = !p;
    $('prod-error').hidden = true;
    pdlg.showModal();
  }
  pdlg.querySelector('[data-close]').addEventListener('click', () => pdlg.close());
  $('prod-form').addEventListener('submit', async e => {
    e.preventDefault();
    const name = $('prod-name').value.trim();
    const n = parseInt($('prod-n').value, 10);
    if (!name || !(n >= 1 && n <= 100)) { $('prod-error').textContent = 'Name und Flaschen (1–100) angeben.'; $('prod-error').hidden = false; return; }
    try {
      if (state.editProd) {
        await rpc('bar_produkt_update', { p_pin: state.pin, p_id: state.editProd.id, p_name: name, p_flaschen: n, p_aktiv: $('prod-aktiv').checked });
      } else {
        await rpc('bar_produkt_add', { p_pin: state.pin, p_name: name, p_flaschen: n });
      }
      pdlg.close();
      toast('Gespeichert ✓');
      load();
    } catch (ex) {
      $('prod-error').textContent = ex.message; $('prod-error').hidden = false;
    }
  });

  /* ───────────── Sonstiges ───────────── */
  let toastTimer;
  function toast(msg) {
    const t = $('toast');
    t.textContent = msg; t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, 2500);
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && !$('screen-main').hidden && !dlg.open && !pdlg.open) load();
  });

  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

  start();
})();
