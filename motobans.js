'use strict';
/* =========================================================
   Für Motorräder gesperrte Straßen
   Daten: OpenStreetMap (motorcycle=no/destination/private und
   zeitweise Sperrungen motorcycle:conditional, z. B. „no @ (Sa,Su,PH)“),
   mitgeliefert als motobans.json (erzeugt mit update-motobans.ps1):
   Deutschland, Österreich, Schweiz, Südtirol – auch offline.
   - Ebene „🏍 Motorrad-Sperrungen“ (ab Zoom 10), Antippen zeigt die Regel
   - Motorrad-Modus: führt die geplante Route über eine (gerade geltende)
     Sperrung, wird automatisch darum herum geplant
   ========================================================= */
(function () {
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  map.createPane('motobans').style.zIndex = 425;
  const renderer = L.canvas({ pane: 'motobans', padding: 0.3 });
  const layer = L.layerGroup();
  layerControl.addOverlay(layer, '🏍 Motorrad-Sperrungen');
  let ways = null, loading = null, info = null;

  function load() {
    if (!loading) {
      loading = fetch('motobans.json').then((r) => (r.ok ? r.json() : null)).then((j) => {
        if (!j) { ways = []; return; }
        info = j;
        // [id, name, regel, straßenart, flach[lat,lon,…]] → mit Punktliste und Rahmen
        ways = j.ways.map((w) => {
          const pts = []; for (let i = 0; i < w[4].length; i += 2) pts.push([w[4][i], w[4][i + 1]]);
          return { id: w[0], name: w[1], rule: w[2], hw: w[3], pts, bounds: L.latLngBounds(pts) };
        });
      }).catch(() => { ways = []; });
    }
    return loading;
  }

  /* ---------- Regel verständlich machen ---------- */
  const DAY = { Mo: 'Mo', Tu: 'Di', We: 'Mi', Th: 'Do', Fr: 'Fr', Sa: 'Sa', Su: 'So', PH: 'Feiertag' };
  const DAYIDX = { Su: 0, Mo: 1, Tu: 2, We: 3, Th: 4, Fr: 5, Sa: 6 };
  const MON = { Jan: 'Jan', Feb: 'Feb', Mar: 'März', Apr: 'Apr', May: 'Mai', Jun: 'Juni', Jul: 'Juli', Aug: 'Aug', Sep: 'Sep', Oct: 'Okt', Nov: 'Nov', Dec: 'Dez' };
  const MONIDX = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };
  const isCond = (w) => /@/.test(w.rule);
  // Bedingung ohne Klammern und ohne Anhang wie „; yes“ (= sonst erlaubt)
  const condPart = (w) => { const s = w.rule.split('@')[1] || ''; const m = s.match(/\(([^)]*)\)/); return (m ? m[1] : s.split(';')[0]).trim(); };
  function ruleText(w) {
    if (!isCond(w)) return { no: 'Für Motorräder gesperrt', destination: 'Motorräder: nur Anlieger', private: 'Motorräder: nur mit Erlaubnis' }[w.rule] || 'Motorräder: ' + w.rule;
    const what = w.rule.split('@')[0].trim();
    const when = condPart(w);
    const verb = /^no/.test(what) ? 'gesperrt' : /destination/.test(what) ? 'nur Anlieger' : what;
    let t = when.replace(/[()]/g, '');
    Object.entries(DAY).forEach(([k, v]) => { t = t.replace(new RegExp('\\b' + k + '\\b', 'g'), v); });
    Object.entries(MON).forEach(([k, v]) => { t = t.replace(new RegExp('\\b' + k + '\\b', 'g'), v); });
    return `Für Motorräder ${verb}: ${t}`;
  }
  // Gilt die Sperrung gerade? (einfache Auswertung von Wochentagen, Uhrzeiten und Monaten; sonst „unbekannt“)
  function activeNow(w) {
    if (!isCond(w)) return w.rule === 'no' || w.rule === 'private' ? true : null;
    const when = condPart(w);
    const now = new Date(), day = now.getDay(), mins = now.getHours() * 60 + now.getMinutes(), mon = now.getMonth();
    const parts = when.split(';').map((s) => s.trim()).filter(Boolean);
    let understood = false;
    for (const part of parts) {
      let ok = true, any = false;
      const mm = part.match(/\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s*-\s*(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\b/);
      if (mm) { any = true; const a = MONIDX[mm[1]], b = MONIDX[mm[2]]; ok = ok && (a <= b ? mon >= a && mon <= b : mon >= a || mon <= b); }
      const dr = [...part.matchAll(/\b(Mo|Tu|We|Th|Fr|Sa|Su)(?:\s*-\s*(Mo|Tu|We|Th|Fr|Sa|Su))?\b/g)];
      if (dr.length) {
        any = true;
        const hit = dr.some((m) => {
          const a = DAYIDX[m[1]], b = m[2] != null ? DAYIDX[m[2]] : a;
          return a <= b ? day >= a && day <= b : day >= a || day <= b;
        });
        ok = ok && hit;
      }
      const tm = [...part.matchAll(/(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})/g)];
      if (tm.length) {
        any = true;
        ok = ok && tm.some((m) => { const a = +m[1] * 60 + +m[2], b = +m[3] * 60 + +m[4]; return a <= b ? mins >= a && mins < b : mins >= a || mins < b; });
      }
      if (any) understood = true;
      if (any && ok) return true;
    }
    return understood ? false : null;
  }

  /* ---------- Zeichnen ---------- */
  function draw() {
    layer.clearLayers();
    if (!map.hasLayer(layer) || !ways || map.getZoom() < 10) return;
    const b = map.getBounds().pad(0.2);
    ways.forEach((w) => {
      if (!b.intersects(w.bounds)) return;
      const cond = isCond(w), act = activeNow(w);
      const style = cond
        ? { color: act ? '#6a1b9a' : '#b07cc6', weight: 4, opacity: 0.9, dashArray: '8 6' }
        : { color: '#6a1b9a', weight: 4, opacity: 0.9 };
      L.polyline(w.pts, Object.assign({ renderer, interactive: false }, { color: '#fff', weight: 8, opacity: 0.6 })).addTo(layer);
      L.polyline(w.pts, Object.assign({ renderer }, style))
        .on('click', (e) => { L.DomEvent.stop(e); openInfo(w, e.latlng); }).addTo(layer);
    });
  }
  function openInfo(w, latlng) {
    const act = activeNow(w);
    const now = act === true ? '<b class="mb-now">⛔ Gilt jetzt</b>' : act === false ? '<span class="mb-free">✔ Gilt gerade nicht</span>' : '';
    L.popup({ maxWidth: 280, className: 'area-pop', autoPanPaddingTopLeft: [10, 160], autoPanPaddingBottomRight: [10, 100] })
      .setLatLng(latlng).setContent(`<div class="tr-pop">
        <div class="ai-kind"><span class="ai-dot" style="background:#6a1b9a"></span>Motorrad-Sperrung</div>
        <b>${esc(w.name || 'Straße')}</b>
        <p>${esc(ruleText(w))}<br>${now}</p>
        <small>Quelle: OpenStreetMap (Stand ${info ? esc(info.date) : '–'}). Vor Ort gelten die Verkehrszeichen.</small>
        <a href="https://www.openstreetmap.org/way/${encodeURIComponent(w.id)}" target="_blank" rel="noopener">In OpenStreetMap ansehen ↗</a>
      </div>`).openOn(map);
  }

  /* ---------- Motorrad-Modus: gesperrte Abschnitte auf der Route umfahren ---------- */
  const avoided = new Set();
  function routeHits(coords) {
    if (!ways || coords.length < 2) return [];
    // Routenpunkte in ein Raster (ca. 1 km) einsortieren
    const cell = (la, lo) => Math.floor(la * 100) + ':' + Math.floor(lo * 100);
    const grid = new Map();
    coords.forEach((c) => { const k = cell(c[0], c[1]); if (!grid.has(k)) grid.set(k, []); grid.get(k).push(c); });
    const rb = L.latLngBounds(coords.map((c) => [c[0], c[1]])).pad(0.05);
    const hits = [];
    ways.forEach((w) => {
      if (!rb.intersects(w.bounds) || activeNow(w) === false) return;   // nur geltende/unklare Sperrungen
      if (w.rule === 'destination') return;                              // Anlieger frei – nicht automatisch umfahren
      let n = 0;
      for (let i = 0; i < w.pts.length; i++) {
        const probes = [w.pts[i]];
        if (i + 1 < w.pts.length) probes.push([(w.pts[i][0] + w.pts[i + 1][0]) / 2, (w.pts[i][1] + w.pts[i + 1][1]) / 2]);
        for (const p of probes) {
          const la = Math.floor(p[0] * 100), lo = Math.floor(p[1] * 100);
          for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) {
            (grid.get((la + a) + ':' + (lo + b)) || []).forEach((c) => { if (haversine(c, p) < 20) n++; });
          }
        }
      }
      if (n >= 2) hits.push(w);   // Route verläuft wirklich auf der Straße (nicht nur kreuzend)
    });
    return hits;
  }
  let checking = false;
  window.addEventListener('routechanged', async () => {
    if (checking || !window.travel || travel.mode !== 'moto' || !window.routeInfo) return;
    await load();
    const hits = routeHits(routeInfo().coords).filter((w) => !avoided.has(w.id));
    if (!hits.length) return;
    checking = true;
    const w = hits[0];
    avoided.add(w.id);
    // Kleiner Meidungskreis (150 m) auf der Mitte der gesperrten Straße: blockiert sie, ohne Nachbarstraßen
    // oder Wegpunkte zu treffen (liegt ein Wegpunkt im Kreis, ignoriert der Routenplaner den Kreis)
    const mid = w.pts[Math.floor(w.pts.length / 2)];
    toast(`🏍 Für Motorräder gesperrt: ${w.name || 'Straße'} – Route wird darum herum geplant`, 6000);
    if (window.routeAvoid) routeAvoid(mid[0], mid[1], 150);
    setTimeout(() => { checking = false; }, 1500);
  });
  window.addEventListener('travelmode', () => {
    avoided.clear();
    if (travel.mode === 'moto' && !map.hasLayer(layer) && overlayWanted('motobans', true)) layer.addTo(map);
  });

  map.on('moveend zoomend', draw);
  map.on('layeradd', (e) => { if (e.layer === layer) load().then(draw); });
  if (overlayWanted('motobans', !!(window.travel && travel.mode === 'moto'))) layer.addTo(map);
  trackOverlay(layer, 'motobans');
  window.motoBans = { load, routeHits, activeNow, ruleText, ways: () => ways };
})();
