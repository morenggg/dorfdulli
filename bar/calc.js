/* Bar – Schätzung des Getränkebestands und Auswertung „wer gibt was“.
 * Reine Rechenfunktionen ohne DOM, damit sie sich einzeln testen lassen.
 *
 * Bestand je Getränk  = letzte Zählung + Mitgebrachtes seitdem − Verbrauch seitdem
 * Verbrauch           = Σ Halle-Termine (Gäste × Flaschen pro Gast × Anteil des Getränks)
 * Flaschen pro Gast   = gelernt: (Zählung + Mitgebracht − nächste Zählung) / Gäste dazwischen
 * Anteil des Getränks = gelernt aus echtem Verbrauch zwischen Zählungen,
 *                       sonst nach Mitgebrachtem, sonst gleich verteilt
 */
(function (root) {
  'use strict';

  const norm = s => String(s || '').trim().toLowerCase();
  const bottles = (pos, perCrate) => (pos.kaesten || 0) * perCrate + (pos.flaschen || 0);

  // Anteil [0..1] eines Termins, der in (from, to] liegt
  function eventFraction(ev, from, to) {
    const s = Math.max(ev.start, from), e = Math.min(ev.end, to);
    if (e <= s) return 0;
    const len = ev.end - ev.start;
    return len > 0 ? (e - s) / len : 1;
  }

  function guestsBetween(events, from, to) {
    return events.reduce((sum, ev) => sum + ev.guests * eventFraction(ev, from, to), 0);
  }

  /**
   * @param {object} d
   *   produkte:  [{id, name, flaschen_pro_kasten, aktiv}]
   *   buchungen: [{id, typ, name, datum(ms), kasse, betrag, positionen:[{produkt_id,kaesten,flaschen}]}]
   *   events:    [{id, title, start(ms), end(ms), guests, zusagen:[names]}]
   *   rateDefault: Flaschen pro Gast (Startwert)
   *   now: ms
   */
  function estimate(d) {
    const now = d.now ?? Date.now();
    const per = Object.fromEntries(d.produkte.map(p => [p.id, p.flaschen_pro_kasten]));
    const ids = d.produkte.map(p => p.id);
    const book = [...d.buchungen].filter(b => b.datum <= now).sort((a, b) => a.datum - b.datum);
    const counts = book.filter(b => b.typ === 'zaehlung');
    const deliveries = book.filter(b => b.typ === 'mitgebracht');

    const delivered = (pid, from, to) => deliveries
      .filter(b => b.datum > from && b.datum <= to)
      .reduce((s, b) => s + b.positionen.filter(x => x.produkt_id === pid).reduce((t, x) => t + bottles(x, per[pid]), 0), 0);
    const countOf = (c, pid) => {
      const x = c.positionen.find(x => x.produkt_id === pid);
      return x ? bottles(x, per[pid]) : null;
    };

    // ── Lernen aus Zählungs-Abständen ──
    const consumedLearned = Object.fromEntries(ids.map(id => [id, 0]));
    let rateNum = 0, rateDen = 0, samples = 0;
    for (const pid of ids) {
      // Zählungen, in denen dieses Getränk vorkommt
      const cs = counts.filter(c => countOf(c, pid) !== null);
      for (let i = 0; i + 1 < cs.length; i++) {
        const used = countOf(cs[i], pid) + delivered(pid, cs[i].datum, cs[i + 1].datum) - countOf(cs[i + 1], pid);
        if (used > 0) consumedLearned[pid] += used;
      }
    }
    for (let i = 0; i + 1 < counts.length; i++) {
      const a = counts[i], b = counts[i + 1];
      const common = ids.filter(pid => countOf(a, pid) !== null && countOf(b, pid) !== null);
      if (!common.length) continue;
      const used = common.reduce((s, pid) => s + countOf(a, pid) + delivered(pid, a.datum, b.datum) - countOf(b, pid), 0);
      const g = guestsBetween(d.events, a.datum, b.datum);
      if (g >= 1 && used > 0) { rateNum += used; rateDen += g; samples++; }
    }
    const rate = samples ? Math.min(30, Math.max(0.5, rateNum / rateDen)) : d.rateDefault;

    // ── Anteile je Getränk ──
    const active = d.produkte.filter(p => p.aktiv).map(p => p.id);
    const deliveredAll = Object.fromEntries(ids.map(id => [id, delivered(id, -Infinity, now)]));
    const sumOf = o => active.reduce((s, id) => s + (o[id] || 0), 0);
    let shareSrc = 'gleich';
    let base = Object.fromEntries(active.map(id => [id, 1]));
    if (sumOf(consumedLearned) > 0) { base = consumedLearned; shareSrc = 'verbrauch'; }
    else if (sumOf(deliveredAll) > 0) { base = deliveredAll; shareSrc = 'mitgebracht'; }
    const total = sumOf(base) || 1;
    const share = Object.fromEntries(ids.map(id => [id, active.includes(id) ? (base[id] || 0) / total : 0]));

    // ── Aktueller Bestand ──
    const stock = {};
    for (const p of d.produkte) {
      const last = [...counts].reverse().find(c => countOf(c, p.id) !== null);
      const t0 = last ? last.datum : -Infinity;
      const start = last ? countOf(last, p.id) : 0;
      const add = delivered(p.id, t0, now);
      const guests = guestsBetween(d.events, t0, now);
      const used = guests * rate * share[p.id];
      const est = Math.max(0, start + add - used);
      stock[p.id] = {
        bottles: est,
        crates: Math.floor(est / p.flaschen_pro_kasten),
        rest: Math.round(est % p.flaschen_pro_kasten),
        counted: last ? { at: last.datum, bottles: start } : null,
        added: add, used, guests,
      };
    }

    // Seit der letzten Zählung (über alle Getränke) – für die Anzeige
    const lastCount = counts[counts.length - 1] || null;
    const since = lastCount ? lastCount.datum : -Infinity;
    const pastEvents = d.events.filter(ev => ev.start < now && ev.end > since).sort((a, b) => b.start - a.start);
    const upcoming = d.events.filter(ev => ev.start >= now).sort((a, b) => a.start - b.start);

    return { rate, rateLearned: samples > 0, samples, share, shareSrc, stock, lastCount, pastEvents, upcoming };
  }

  /** Bedarf eines kommenden Termins je Getränk (Flaschen) */
  function demand(ev, est) {
    const total = ev.guests * est.rate;
    return { total, perProduct: Object.fromEntries(Object.entries(est.share).map(([id, s]) => [id, total * s])) };
  }

  /** Wer bringt / zahlt / gibt was */
  function people(d) {
    const per = Object.fromEntries(d.produkte.map(p => [p.id, p.flaschen_pro_kasten]));
    const map = new Map();
    const get = name => {
      const k = norm(name);
      if (!k) return null;
      if (!map.has(k)) map.set(k, {
        key: k, name: String(name).trim(),
        holen: 0, kaesten: 0, pfand: 0, pfandKaesten: 0, pfandGeld: 0,
        geld: 0, geldMal: 0, privat: 0, ausKasse: 0, termine: 0, last: 0,
      });
      return map.get(k);
    };
    const kassen = { hallenkasse: 0, jungskasse: 0, privat: 0, ohne: 0 };
    let geldGesamt = 0, pfandGesamt = 0;

    for (const b of [...d.buchungen].sort((a, c) => a.datum - c.datum)) {
      const p = get(b.name);
      if (!p) continue;
      p.name = String(b.name).trim(); // neueste Schreibweise
      p.last = Math.max(p.last, b.datum);
      const crates = b.positionen.reduce((s, x) => s + bottles(x, per[x.produkt_id] || 20) / (per[x.produkt_id] || 20), 0);
      const betrag = Number(b.betrag) || 0;
      if (b.typ === 'mitgebracht') {
        p.holen++; p.kaesten += crates;
        if (b.kasse === 'privat') p.privat += betrag; else p.ausKasse += betrag;
        if (betrag > 0 && kassen[b.kasse] !== undefined) kassen[b.kasse] += betrag; else if (!betrag) kassen.ohne++;
      } else if (b.typ === 'pfand') {
        p.pfand++; p.pfandKaesten += crates; p.pfandGeld += betrag; pfandGesamt += betrag;
      } else if (b.typ === 'geld') {
        p.geld += betrag; p.geldMal++; geldGesamt += betrag;
      }
    }

    // Wer war bei Halle-Terminen (vergangene) dabei?
    const now = d.now ?? Date.now();
    for (const ev of d.events.filter(e => e.start < now)) {
      for (const n of new Set((ev.zusagen || []).map(norm))) {
        const orig = ev.zusagen.find(z => norm(z) === n);
        const p = get(orig);
        if (p) p.termine++;
      }
    }

    const list = [...map.values()];
    for (const p of list) {
      p.beitrag = p.privat + p.geld;              // eigenes Geld
      p.aktiv = p.holen + p.pfand + p.geldMal; // Anzahl Beiträge
    }
    const contributors = list.filter(p => p.aktiv > 0)
      .sort((a, b) => (b.aktiv - a.aktiv) || (b.beitrag - a.beitrag) || (b.kaesten - a.kaesten));
    const never = list.filter(p => p.aktiv === 0 && p.termine > 0).sort((a, b) => b.termine - a.termine);
    return { contributors, never, kassen, geldGesamt, pfandGesamt };
  }

  const api = { estimate, demand, people, norm, bottles, eventFraction };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.BarCalc = api;
})(this);
