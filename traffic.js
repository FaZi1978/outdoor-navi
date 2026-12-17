'use strict';
/* =========================================================
   Verkehr auf deutschen Autobahnen (Autobahn GmbH des Bundes,
   verkehr.autobahn.de – frei, ohne Anmeldung)
   - Staus / stockender Verkehr / Gefahren und aktuelle Sperrungen
     als farbige Abschnitte + Symbol auf der Karte, mit Info-Fenster
   - Liegt eine Meldung auf der geplanten Route (in Fahrtrichtung):
     Hinweis + Sprachansage, „Umfahren“ plant um die Stelle herum
   Aktualisierung alle 5 Minuten (nur wenn die Ebene eingeschaltet ist).
   Grenzen: nur Autobahnen in Deutschland.
   ========================================================= */
(function () {
  const API = 'https://verkehr.autobahn.de/o/autobahn';
  const REFRESH_MS = 5 * 60 * 1000;
  const PARALLEL = 6;
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  // Art der Meldung → Darstellung
  const KIND = {
    STATIONARY_TRAFFIC: { label: 'Stau', color: '#c62828', icon: '🛑', prio: 1 },
    QUEUING_TRAFFIC: { label: 'Stockender Verkehr', color: '#ef6c00', icon: '⚠', prio: 2 },
    SLOW_TRAFFIC: { label: 'Langsamer Verkehr', color: '#f9a825', icon: '⚠', prio: 3 },
    HEAVY_TRAFFIC: { label: 'Dichter Verkehr', color: '#fbc02d', icon: '⚠', prio: 4 },
    CLOSURE: { label: 'Sperrung', color: '#6a1b9a', icon: '⛔', prio: 1 },
    OTHER: { label: 'Verkehrsmeldung', color: '#e65100', icon: '⚠', prio: 2 }
  };
  const isClosure = (w) => /^CLOSURE/.test(w.display_type || '');   // CLOSURE, CLOSURE_ENTRY_EXIT …
  const kindOf = (w) => isClosure(w) ? KIND.CLOSURE : (KIND[w.abnormalTrafficType] || KIND.OTHER);
  // Für die Route relevant: Stau, stockender Verkehr, Gefahren (ohne Verkehrsart) und Fahrbahn-Sperrungen
  // (gesperrte Auf-/Abfahrten nicht – an denen fährt man meist nur vorbei)
  const relevant = (w) => w.display_type === 'CLOSURE' || (!isClosure(w) && !w.abnormalTrafficType)
    || w.abnormalTrafficType === 'STATIONARY_TRAFFIC' || w.abnormalTrafficType === 'QUEUING_TRAFFIC';

  map.createPane('traffic-m').style.zIndex = 420;   // Symbole (bleiben aufrecht)
  createMapPane('traffic', 420);   // über Schutzgebieten, unter Route/Track
  const layer = L.layerGroup();
  layerControl.addOverlay(layer, '🚦 Verkehr (Autobahnen)');
  let roads = null, items = [], loading = false, lastLoad = 0, timer = null;

  /* ---------- Gilt eine Sperrung gerade? ----------
     Die Zeitfenster stehen nur im Text, z. B. „05.12.26 20:00 bis zum 06.12.26 07:00 Uhr“,
     „01.12.26 von 10:00 bis 16:00 Uhr“ oder „Beginn: 10.04.26 um 18:00 Uhr“ … „Ende: 04.12.26 um 05:00 Uhr“. */
  const dt = (d, m, y, hh, mm) => new Date(2000 + +y, +m - 1, +d, +hh, +mm).getTime();
  function closureActiveNow(w) {
    const txt = (w.description || []).join(' ');
    const now = Date.now(), ranges = [];
    let m;
    const reA = /(\d{2})\.(\d{2})\.(\d{2}) (\d{1,2}):(\d{2}) bis zum (\d{2})\.(\d{2})\.(\d{2}) (\d{1,2}):(\d{2})/g;
    while ((m = reA.exec(txt))) ranges.push([dt(m[1], m[2], m[3], m[4], m[5]), dt(m[6], m[7], m[8], m[9], m[10])]);
    const reB = /(\d{2})\.(\d{2})\.(\d{2}) von (\d{1,2}):(\d{2}) bis (\d{1,2}):(\d{2})/g;
    while ((m = reB.exec(txt))) {
      const a = dt(m[1], m[2], m[3], m[4], m[5]); let b = dt(m[1], m[2], m[3], m[6], m[7]);
      if (b <= a) b += 864e5;   // über Mitternacht
      ranges.push([a, b]);
    }
    const b1 = /Beginn: (\d{2})\.(\d{2})\.(\d{2}) um (\d{1,2}):(\d{2})/.exec(txt), e1 = /Ende: (\d{2})\.(\d{2})\.(\d{2}) um (\d{1,2}):(\d{2})/.exec(txt);
    if (b1 && e1) ranges.push([dt(b1[1], b1[2], b1[3], b1[4], b1[5]), dt(e1[1], e1[2], e1[3], e1[4], e1[5])]);
    if (ranges.length) return ranges.some(([a, b]) => now >= a && now <= b);
    return w.future !== true && w.future !== 'true';   // ohne erkennbares Zeitfenster: nicht als „künftig“ markiert
  }

  /* ---------- Laden ---------- */
  async function getJson(url) {
    const r = await fetch(url, { cache: 'no-store' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return r.json();
  }
  async function load(force) {
    if (loading || !navigator.onLine || !map.hasLayer(layer)) return;
    if (!force && Date.now() - lastLoad < REFRESH_MS - 5000) return;
    loading = true;
    try {
      if (!roads) roads = (await getJson(API + '/')).roads.filter((r) => /^A\d+$/.test(r.trim())).map((r) => r.trim());
      const jobs = [];
      roads.forEach((r) => { jobs.push([r, 'warning']); jobs.push([r, 'closure']); });
      const found = new Map();
      let i = 0;
      async function worker() {
        while (i < jobs.length) {
          const [r, svc] = jobs[i++];
          try {
            const j = await getJson(`${API}/${encodeURIComponent(r)}/services/${svc}`);
            (j[svc] || []).forEach((w) => {
              if (!w.coordinate) return;
              if (svc === 'closure' && !closureActiveNow(w)) return;          // nur gerade geltende Sperrungen
              found.set(w.identifier, w);
            });
          } catch (e) { /* einzelne Autobahn nicht erreichbar */ }
        }
      }
      await Promise.all(Array.from({ length: PARALLEL }, worker));
      items = [...found.values()];
      lastLoad = Date.now();
      draw();
      checkRoute(true);
    } catch (e) { toast('Verkehrsdaten konnten nicht geladen werden'); }
    loading = false;
  }

  /* ---------- Zeichnen ---------- */
  const lineOf = (w) => (w.geometry && w.geometry.type === 'LineString' ? w.geometry.coordinates.map((c) => [c[1], c[0]]) : null);
  const pointOf = (w) => [+w.coordinate.lat, +w.coordinate.long];
  function draw() {
    layer.clearLayers();
    items.slice().sort((a, b) => kindOf(b).prio - kindOf(a).prio).forEach((w) => {
      const k = kindOf(w), line = lineOf(w);
      if (line && line.length > 1) {
        L.polyline(line, { pane: 'traffic', color: '#fff', weight: 9, opacity: 0.8, interactive: false }).addTo(layer);
        L.polyline(line, { pane: 'traffic', color: k.color, weight: 5, opacity: 0.95 })
          .on('click', (e) => { L.DomEvent.stop(e); openInfo(w, e.latlng); }).addTo(layer);
      }
      L.marker(pointOf(w), { pane: 'traffic-m',
        icon: L.divIcon({ className: '', iconSize: [26, 26], iconAnchor: [13, 13],
          html: `<div class="tr-icon" style="background:${k.color}">${k.icon}</div>` }) })
        .on('click', (e) => { L.DomEvent.stop(e); openInfo(w, pointOf(w)); }).addTo(layer);
    });
  }

  function infoHtml(w) {
    const k = kindOf(w);
    const desc = (w.description || []).map((s) => s.trim()).filter((s) => s && !/^Beginn:|^Ereignismeldung:?$/.test(s));
    const facts = [
      w.delayTimeValue && +w.delayTimeValue > 0 ? `⏱ +${w.delayTimeValue} Min.` : null,
      w.averageSpeed ? `Ø ${w.averageSpeed} km/h` : null
    ].filter(Boolean).join(' · ');
    const since = w.startTimestamp ? new Date(w.startTimestamp).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '';
    return `<div class="tr-pop">
      <div class="ai-kind"><span class="ai-dot" style="background:${k.color}"></span>${k.label}</div>
      <b>${esc(w.title)}</b><small>${esc(w.subtitle)}${since ? ' · seit ' + since : ''}</small>
      ${facts ? `<div class="tr-facts">${facts}</div>` : ''}
      <p>${desc.slice(0, 5).map(esc).join('<br>')}</p>
      ${window.routeInfo && routeInfo().coords.length > 1 ? '<button class="tr-avoid primary">🔀 Route darum herum planen</button>' : ''}
      <small>Quelle: Autobahn GmbH des Bundes</small>
    </div>`;
  }
  function openInfo(w, latlng) {
    const p = L.popup({ maxWidth: 300, className: 'area-pop', autoPanPaddingTopLeft: [10, 160], autoPanPaddingBottomRight: [10, 100] })
      .setLatLng(latlng).setContent(infoHtml(w)).openOn(map);
    const b = p.getElement() && p.getElement().querySelector('.tr-avoid');
    if (b) b.onclick = () => { map.closePopup(); avoid(w); };
  }

  /* ---------- Umfahren ---------- */
  function avoid(w) {
    const line = lineOf(w), pt = pointOf(w);
    let lat = pt[0], lng = pt[1], r = 600;
    if (line && line.length > 1) {
      // Kreis um die Mitte des Abschnitts, Radius = halbe Länge (300 m … 3 km)
      let len = 0; for (let i = 1; i < line.length; i++) len += haversine(line[i - 1], line[i]);
      const mid = line[Math.floor(line.length / 2)];
      lat = mid[0]; lng = mid[1]; r = len / 2 + 150;
    }
    if (window.routeAvoid && routeAvoid(lat, lng, r)) {
      toast('🔀 Route wird um „' + (w.title || 'die Stelle') + '“ herum geplant', 5000);
      if (window.navSay) navSay('Route wird um die Störung herum geplant.');
    } else toast('Erst im Routenplaner eine Route planen.');
  }

  /* ---------- Meldungen auf der Route ---------- */
  // Liegt die Meldung (in Fahrtrichtung) auf dem noch vor uns liegenden Teil der Route?
  const warned = new Set();
  function onRoute(w, info) {
    const { coords, cum } = info;
    const start = info.idx || 0;
    const line = lineOf(w) || [pointOf(w)];
    const probe = [line[0], line[Math.floor(line.length / 2)], line[line.length - 1]];
    for (let i = start; i < coords.length; i += 2) {
      const c = coords[i];
      if (Math.abs(c[0] - probe[1][0]) > 0.05 || Math.abs(c[1] - probe[1][1]) > 0.08) continue;   // grob vorfiltern
      if (probe.some((p) => haversine(p, c) < 70)) {
        // Fahrtrichtung vergleichen (Gegenfahrbahn ausschließen)
        if (line.length > 1 && i + 3 < coords.length) {
          const rb = bearing(coords[i], coords[i + 3]), wb = bearing(line[0], line[line.length - 1]);
          const diff = Math.abs(((rb - wb + 540) % 360) - 180);
          if (diff > 70) continue;
        }
        return { ahead: cum[i] - cum[start] };
      }
    }
    return null;
  }
  function checkRoute(fromLoad) {
    if (!window.routeInfo || !items.length) return;
    const info = routeInfo();
    if (!info.following || info.coords.length < 2) return;
    const hits = [];
    items.filter(relevant).forEach((w) => { const r = onRoute(w, info); if (r) hits.push({ w, ahead: r.ahead }); });
    hits.sort((a, b) => a.ahead - b.ahead);
    const fresh = hits.filter((h) => !warned.has(h.w.identifier));
    if (!fresh.length) return;
    fresh.forEach((h) => warned.add(h.w.identifier));
    const h = fresh[0], k = kindOf(h.w);
    const road = (h.w.title || '').split('|')[0].trim();
    const km = h.ahead >= 1000 ? Math.round(h.ahead / 1000) + ' Kilometern' : Math.round(h.ahead / 100) * 100 + ' Metern';
    const delay = h.w.delayTimeValue && +h.w.delayTimeValue > 0 ? `, Zeitverlust etwa ${h.w.delayTimeValue} Minuten` : '';
    if (navigator.vibrate) navigator.vibrate([300, 150, 300]);
    toast(`${k.icon} ${k.label} auf der ${road} in ${km}${delay}` + (fresh.length > 1 ? ` (+${fresh.length - 1} weitere)` : '') + ' – Symbol antippen zum Umfahren', 9000);
    if (window.navSay) navSay(`Achtung, ${k.label} auf der ${road.replace(/^A/, 'A ')} in ${km}${delay}.`);
  }
  setInterval(() => checkRoute(false), 30000);

  /* ---------- Ein/Aus, Aktualisierung ---------- */
  map.on('layeradd', (e) => {
    if (e.layer !== layer) return;
    load(true);
    clearInterval(timer); timer = setInterval(() => load(false), REFRESH_MS);
  });
  map.on('layerremove', (e) => { if (e.layer === layer) clearInterval(timer); });
  window.addEventListener('online', () => { if (map.hasLayer(layer)) load(true); });
  // Mit Motorrad/Auto standardmäßig an (eigene Wahl in der Ebenen-Auswahl wird gemerkt)
  window.addEventListener('travelmode', () => {
    if (travel.cfg.motor && !map.hasLayer(layer) && overlayWanted('traffic', true)) layer.addTo(map);
  });
  if (overlayWanted('traffic', !!(window.travel && travel.cfg.motor))) layer.addTo(map);
  trackOverlay(layer, 'traffic');

  window.traffic = { load, items: () => items, avoid };
})();
