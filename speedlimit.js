'use strict';
/* =========================================================
   Tempolimit-Anzeige (Modus 🏍 Motorrad und 🚗 Auto)
   Zeigt während der Fahrt die erlaubte Höchstgeschwindigkeit der Straße,
   auf der man gerade fährt, als Verkehrsschild – darunter das eigene Tempo.
   Daten: OpenStreetMap (maxspeed) über Overpass, geladen in Feldern von
   0,02° (ca. 2 × 1,5 km) rund um den Standort und im Speicher behalten.
   Zuordnung: nächstgelegener Straßenabschnitt (≤ 30 m), passend zur Fahrtrichtung
   (berücksichtigt maxspeed:forward/backward und Einbahnstraßen).
   Zu schnell (≥ 5 km/h drüber): Schild blinkt rot, optional ein Warnton.
   Menü: „🚦 Tempolimit“: aus → an → an + Warnton.
   Ohne Gewähr – es gelten immer die Schilder an der Straße.
   ========================================================= */
(function () {
  const KEY = 'outdoorNavi.speedLimit';
  const OVERPASS = ['https://maps.mail.ru/osm/tools/overpass/api/interpreter', 'https://overpass-api.de/api/interpreter',
    'https://overpass.private.coffee/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'];
  const CELL = 0.02, MATCH_M = 30, OVER = 5;
  const el = (id) => document.getElementById(id);
  let level = 1;                                   // 0 aus, 1 an, 2 an + Warnton
  try { const v = localStorage.getItem(KEY); if (v != null) level = Math.max(0, Math.min(2, +v || 0)); } catch (e) {}

  /* ---------- Werte aus OSM deuten ---------- */
  // Länder-Standardwerte für Angaben wie „DE:urban“ (km/h; 'none' = keine Begrenzung)
  const RURAL = { DE: 100, AT: 100, CH: 80, FR: 80, IT: 90, NL: 80, BE: 90, CZ: 90, PL: 90, DK: 80, LU: 90, SI: 90, HR: 90, ES: 90, GB: 97 };
  const MOTORWAY = { DE: 'none', AT: 130, CH: 120, FR: 130, IT: 130, NL: 100, BE: 120, CZ: 130, PL: 140, DK: 130, LU: 130, SI: 130, HR: 130, ES: 120, GB: 113 };
  function parse(v) {
    if (v == null) return null;
    v = String(v).split(';')[0].trim().toLowerCase();
    if (!v) return null;
    if (/^\d+(\.\d+)?$/.test(v)) return Math.round(+v);
    let m = v.match(/^(\d+)\s*mph$/); if (m) return Math.round(+m[1] * 1.609);
    if (v === 'none') return 'none';
    if (v === 'walk' || v === 'living_street') return 'walk';
    m = v.match(/^([a-z]{2}):(.+)$/);
    if (m) {
      const cc = m[1].toUpperCase(), k = m[2];
      if (k === 'urban') return 50;
      if (k === 'rural') return RURAL[cc] || 90;
      if (k === 'motorway') return MOTORWAY[cc] || 130;
      if (k === 'trunk' || k === 'expressway') return cc === 'DE' ? 'none' : RURAL[cc] || 100;
      if (k === 'living_street' || k === 'walk' || k === 'pedestrian_zone') return 'walk';
      if (k === 'bicycle_road' || k === 'cyclestreet') return 30;
      const z = k.match(/(?:zone|^)(\d+)$/); if (z) return +z[1];
    }
    return null;
  }
  function limitsOf(t) {
    const base = parse(t.maxspeed) || parse(t['maxspeed:type']) || parse(t['source:maxspeed']) || parse(t['zone:maxspeed']) || parse(t['zone:traffic']) ||
      (t.highway === 'living_street' ? 'walk' : null);
    return { f: parse(t['maxspeed:forward']) || base, b: parse(t['maxspeed:backward']) || base };
  }

  /* ---------- Laden ---------- */
  const cells = new Map();   // "i:j" -> [Weg] | 'loading' | { fail }
  const queue = []; let busy = 0;
  async function query(q) {
    for (const ep of OVERPASS) {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 20000);
      try {
        const res = await fetch(ep, { method: 'POST', body: 'data=' + encodeURIComponent(q),
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, signal: ctl.signal });
        clearTimeout(timer);
        if (!res.ok) continue;
        const j = JSON.parse(await res.text());
        if (j && Array.isArray(j.elements)) return j;
      } catch (e) { clearTimeout(timer); }
    }
    return null;
  }
  const HW = 'motorway|motorway_link|trunk|trunk_link|primary|primary_link|secondary|secondary_link|tertiary|tertiary_link|unclassified|residential|living_street|road';
  async function loadCell(i, j) {
    const key = i + ':' + j;
    const s = (i * CELL).toFixed(2), w = (j * CELL).toFixed(2), n = ((i + 1) * CELL).toFixed(2), e = ((j + 1) * CELL).toFixed(2);
    const q = `[out:json][timeout:25];way[highway~"^(${HW})$"](${s},${w},${n},${e});out tags geom;`;
    const res = await query(q);
    if (!res) { cells.set(key, { fail: Date.now() }); return; }
    const ways = [];
    res.elements.forEach((x) => {
      if (!x.geometry || x.geometry.length < 2) return;
      const t = x.tags || {}, lim = limitsOf(t);
      const pts = x.geometry.map((g) => [g.lat, g.lon]);
      let la0 = 90, la1 = -90, lo0 = 180, lo1 = -180;
      pts.forEach(([a, b]) => { la0 = Math.min(la0, a); la1 = Math.max(la1, a); lo0 = Math.min(lo0, b); lo1 = Math.max(lo1, b); });
      const ow = t.oneway === 'yes' || t.oneway === '1' ? 1 : t.oneway === '-1' ? -1 :
        (t.junction === 'roundabout' || /^motorway/.test(t.highway)) && t.oneway !== 'no' ? 1 : 0;
      ways.push({ pts, f: lim.f, b: lim.b, ow, hw: t.highway, name: t.ref || t.name || '', bb: [la0, lo0, la1, lo1] });
    });
    cells.set(key, ways);
  }
  // zwei Abfragen gleichzeitig; Reihenfolge: eigenes Feld, dann in Fahrtrichtung voraus
  async function pump() {
    if (busy >= 2) return; busy++;
    while (queue.length) {
      const [i, j] = queue.shift();
      const c = cells.get(i + ':' + j);
      if (c && c !== 'queued' && !(c.fail && Date.now() - c.fail > 60000)) continue;
      // schon vorbeigefahren? dann nicht mehr laden
      if (lastFix && (Math.abs(Math.floor(lastFix.p[0] / CELL) - i) > 1 || Math.abs(Math.floor(lastFix.p[1] / CELL) - j) > 1)) { cells.delete(i + ':' + j); continue; }
      cells.set(i + ':' + j, 'loading');
      await loadCell(i, j);
    }
    busy--;
  }
  function want(lat, lng, hd) {
    const ci = Math.floor(lat / CELL), cj = Math.floor(lng / CELL);
    const list = [[0, 0], [0, 1], [0, -1], [1, 0], [-1, 0], [1, 1], [1, -1], [-1, 1], [-1, -1]];
    if (hd != null) {
      const dy = Math.cos(hd * Math.PI / 180), dx = Math.sin(hd * Math.PI / 180);
      list.sort((p, q) => (p[0] || p[1] ? 1 : 0) - (q[0] || q[1] ? 1 : 0) || (q[0] * dy + q[1] * dx) - (p[0] * dy + p[1] * dx));
    }
    list.forEach(([a, b]) => {
      const key = (ci + a) + ':' + (cj + b), c = cells.get(key);
      if (c === undefined || (c.fail && Date.now() - c.fail > 60000)) { cells.set(key, 'queued'); queue.push([ci + a, cj + b]); }
    });
    if (navigator.onLine) { pump(); pump(); }
  }

  /* ---------- Straße zuordnen ---------- */
  const angDiff = (a, b) => Math.abs(((a - b + 540) % 360) - 180);
  function match(p, heading) {
    const ci = Math.floor(p[0] / CELL), cj = Math.floor(p[1] / CELL);
    const kx = 111320 * Math.cos(p[0] * Math.PI / 180), ky = 110540;
    const pad = MATCH_M / ky;
    let best = null;
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) {
      const c = cells.get((ci + a) + ':' + (cj + b));
      if (!Array.isArray(c)) continue;
      c.forEach((w) => {
        if (p[0] < w.bb[0] - pad || p[0] > w.bb[2] + pad || p[1] < w.bb[1] - pad * 1.6 || p[1] > w.bb[3] + pad * 1.6) return;
        for (let k = 0; k < w.pts.length - 1; k++) {
          const A = w.pts[k], B = w.pts[k + 1];
          const ax = (A[1] - p[1]) * kx, ay = (A[0] - p[0]) * ky, bx = (B[1] - p[1]) * kx, by = (B[0] - p[0]) * ky;
          const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy;
          const u = L2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / L2)) : 0;
          const d = Math.hypot(ax + u * dx, ay + u * dy);
          if (d > MATCH_M) continue;
          let fwd = true, pen = 0;
          if (heading != null && L2 > 1) {
            const segB = (Math.atan2(dx, dy) * 180 / Math.PI + 360) % 360;
            const df = angDiff(heading, segB);
            fwd = df <= 90;
            pen = Math.min(df, 180 - df) / 2;                   // quer zur Fahrtrichtung → unwahrscheinlich
            if ((w.ow === 1 && !fwd) || (w.ow === -1 && fwd)) pen += 40;   // Einbahnstraße falsch herum
          }
          const score = d + pen;
          if (!best || score < best.score) best = { score, w, fwd, d };
        }
      });
    }
    if (!best) return null;
    return { lim: best.fwd ? best.w.f : best.w.b, way: best.w };
  }

  /* ---------- Anzeige ---------- */
  let tile = null, cur = null, cand = null, candN = 0, wayNow = null, changedAt = 0, warned = false, ref = null, heading = null, matchAt = 0;
  const Ctl = L.Control.extend({
    options: { position: 'topleft' },
    onAdd() {
      const box = L.DomUtil.create('div', 'sl-ctl');
      box.innerHTML = `<button type="button" class="sl-tile" title="Erlaubte Höchstgeschwindigkeit (OpenStreetMap, ohne Gewähr)">
        <span class="sl-sign"><b class="sl-num">?</b></span><small class="sl-now">– km/h</small></button>`;
      L.DomEvent.disableClickPropagation(box);
      box.querySelector('button').onclick = () => {
        const w = wayNow;
        const own = lastFix && cells.get(Math.floor(lastFix.p[0] / CELL) + ':' + Math.floor(lastFix.p[1] / CELL));
        const why = !Array.isArray(own) ? (own && own.fail ? 'OpenStreetMap-Server gerade nicht erreichbar – neuer Versuch in 1 Min.' : 'Straßendaten werden geladen …')
          : 'Für diese Straße ist in OpenStreetMap kein Tempolimit eingetragen.';
        toast(cur == null ? '🚦 ' + why
          : `🚦 ${cur === 'none' ? 'Keine Begrenzung' : cur === 'walk' ? 'Schrittgeschwindigkeit' : 'Erlaubt: ' + cur + ' km/h'}` +
            (w && w.name ? ` (${w.name})` : '') + ' – Quelle OpenStreetMap, ohne Gewähr. Es gelten die Schilder an der Straße.', 5000);
      };
      return box;
    }
  });
  const show = () => level > 0 && window.travel && travel.cfg.motor;
  function render(kmh, moving) {
    if (!tile) return;
    const vis = show();
    tile.hidden = !vis;
    if (!vis) return;
    const sign = tile.querySelector('.sl-sign'), num = tile.querySelector('.sl-num');
    sign.className = 'sl-sign' + (cur === 'none' ? ' end' : cur == null ? ' unknown' : '');
    num.textContent = cur == null ? '?' : cur === 'none' ? '' : cur === 'walk' ? '🚶' : cur;
    num.classList.toggle('small', typeof cur === 'number' && cur >= 100);
    const over = moving && typeof cur === 'number' && kmh >= cur + OVER && Date.now() - changedAt > 6000;
    tile.querySelector('.sl-tile').classList.toggle('over', over);
    tile.querySelector('.sl-now').textContent = moving ? Math.round(kmh) + ' km/h' : '– km/h';
    if (over && !warned) {
      warned = true;
      if (level === 2) { if (window.alertSound) alertSound(ALERT_TONE); else if (window.beep) beep(); }
    }
    if (!over && (typeof cur !== 'number' || kmh < cur + 2)) warned = false;
  }
  setTimeout(() => { const c = new Ctl().addTo(map); tile = c.getContainer(); render(0, false); }, 0);

  setInterval(() => {
    if (!show()) { render(0, false); return; }
    const fresh = lastFix && Date.now() - lastFix.t < 10000;
    if (!fresh) { render(0, false); return; }
    const p = lastFix.p, v = lastFix.speedCalc || 0;
    if (!ref) ref = p;
    if (haversine(ref, p) >= 10) { heading = bearing(ref, p); ref = p; }
    if (lastFix.course != null && v > 2) heading = lastFix.course;
    want(p[0], p[1], heading);
    const m = match(p, v > 1.5 ? heading : null);
    if (m) matchAt = Date.now();
    const lim = m ? m.lim : Date.now() - matchAt < 5000 ? cur : null;   // kurze Lücken (Brücke, GPS-Ausreißer) überbrücken
    // erst übernehmen, wenn zweimal hintereinander gleich (Kreuzungen, GPS-Sprünge)
    if (lim === cand) candN++; else { cand = lim; candN = 1; }
    if (candN >= 2 && cur !== cand) { cur = cand; changedAt = Date.now(); warned = false; }
    if (m) wayNow = m.way;
    render(v * 3.6, v > 1.5);
  }, 1000);

  /* ---------- Menü ---------- */
  const btn = el('btnSpeedLimit');
  const TXT = ['aus', 'an', 'an + Warnton'];
  function renderBtn() { btn.textContent = '🚦 Tempolimit-Anzeige (Auto/Motorrad): ' + TXT[level]; btn.classList.toggle('on', level > 0); }
  btn.onclick = () => {
    level = (level + 1) % 3;
    try { localStorage.setItem(KEY, String(level)); } catch (e) {}
    renderBtn(); render(0, false);
    el('menu').hidden = true;
    toast(['🚦 Tempolimit-Anzeige aus', '🚦 Tempolimit-Anzeige an – im Modus 🏍/🚗, Daten aus OpenStreetMap, ohne Gewähr',
      '🚦 Tempolimit an + Warnton bei mehr als 5 km/h zu schnell'][level], 4500);
  };
  renderBtn();
  window.addEventListener('travelmode', () => render(0, false));

  window.speedLimit = { get limit() { return cur; }, get way() { return wayNow; }, cells, parse };
})();
