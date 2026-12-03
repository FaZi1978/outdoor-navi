'use strict';
/* =========================================================
   Nützliche Punkte (OpenStreetMap über Overpass)
   - zu Fuß / Joggen / Rad: Trinkwasser, Aussichtspunkte, Parkplätze,
     Toiletten (Rad zusätzlich: Fahrrad-Reparaturstationen)
   - Motorrad / Auto: Tankstellen, Ladesäulen, Parkplätze
   Ebene „📍 Nützliche Punkte“ in der Ebenen-Auswahl (ein/aus, wird gemerkt).
   Geladen wird in 0,1°-Feldern (ca. 11 × 7 km) und im Speicher behalten.
   ========================================================= */
(function () {
  const OVERPASS = ['https://maps.mail.ru/osm/tools/overpass/api/interpreter', 'https://overpass-api.de/api/interpreter',
    'https://overpass.private.coffee/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'];
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const KINDS = {
    water: { icon: '🚰', name: 'Trinkwasser', outdoor: true },
    view: { icon: '🔭', name: 'Aussichtspunkt', outdoor: true },
    toilet: { icon: '🚻', name: 'Toilette', outdoor: true },
    repair: { icon: '🔧', name: 'Fahrrad-Reparaturstation', bike: true },
    parking: { icon: '🅿', name: 'Parkplatz', outdoor: true, motor: true },
    fuel: { icon: '⛽', name: 'Tankstelle', motor: true },
    charge: { icon: '🔌', name: 'Ladesäule', motor: true }
  };
  function kindOf(t) {
    if (t.amenity === 'drinking_water' || t.drinking_water === 'yes' && t.amenity === 'water_point') return 'water';
    if (t.tourism === 'viewpoint') return 'view';
    if (t.amenity === 'toilets') return 'toilet';
    if (t.amenity === 'bicycle_repair_station') return 'repair';
    if (t.amenity === 'parking') return 'parking';
    if (t.amenity === 'fuel') return 'fuel';
    if (t.amenity === 'charging_station') return 'charge';
    return null;
  }
  // Was passt zur Fortbewegungsart?
  function wanted(k) {
    const m = window.travel ? travel.mode : 'walk', K = KINDS[k];
    if (m === 'moto' || m === 'car') return !!K.motor && !(m === 'moto' && k === 'charge');
    if (m === 'bike') return !!(K.outdoor || K.bike);
    return !!K.outdoor;
  }

  map.createPane('pois').style.zIndex = 612;
  const layer = L.layerGroup();
  layerControl.addOverlay(layer, '📍 Nützliche Punkte');
  const cells = new Map();     // "lat:lng" (0,1°) -> [{ id, lat, lng, k, t }] | 'loading'
  const shown = new Map();     // id -> Marker

  async function query(q) {
    for (const ep of OVERPASS) {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 15000);
      try {
        const res = await fetch(ep, { method: 'POST', body: 'data=' + encodeURIComponent(q),
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, signal: ctl.signal });
        clearTimeout(timer);
        if (!res.ok) continue;
        const j = JSON.parse(await res.text());   // gestörte Server antworten mit XML-Fehlerseite → nächster Server
        if (j && Array.isArray(j.elements)) return j;
      } catch (e) { clearTimeout(timer); }
    }
    return null;
  }
  let failToast = 0;
  async function loadCell(la, lo) {
    const key = la + ':' + lo;
    const c = cells.get(key);
    if (c && !(c.fail && Date.now() - c.fail > 60000)) return;   // geladen, lädt gerade oder kürzlich fehlgeschlagen
    cells.set(key, 'loading');
    const s = (la / 10).toFixed(1), w = (lo / 10).toFixed(1), n = ((la + 1) / 10).toFixed(1), e = ((lo + 1) / 10).toFixed(1);
    const bb = `(${s},${w},${n},${e})`;
    const q = `[out:json][timeout:25];(
      node[amenity~"^(drinking_water|toilets|bicycle_repair_station)$"]${bb};
      node[amenity=water_point][drinking_water=yes]${bb};
      node[tourism=viewpoint]${bb};
      nwr[amenity~"^(parking|fuel|charging_station)$"]${bb};
    );out center tags 2000;`;
    const j = await query(q);
    if (!j) {
      cells.set(key, { fail: Date.now() });   // in einer Minute erneut versuchen
      if (Date.now() - failToast > 300000 && map.hasLayer(layer)) { failToast = Date.now(); toast('📍 Nützliche Punkte: OpenStreetMap-Server gerade ausgelastet – neuer Versuch in 1 Min.', 5000); }
      return;
    }
    const list = [];
    (j.elements || []).forEach((el) => {
      const t = el.tags || {}, k = kindOf(t);
      const lat = el.lat != null ? el.lat : el.center && el.center.lat, lng = el.lon != null ? el.lon : el.center && el.center.lon;
      if (!k || lat == null) return;
      if (k === 'parking' && /^(private|customers|no)$/.test(t.access || '')) return;   // nicht öffentlich
      list.push({ id: el.type[0] + el.id, lat, lng, k, t, type: el.type, osm: el.id });
    });
    cells.set(key, list);
    draw();
  }

  const icon = (k) => L.divIcon({ className: '', iconSize: [24, 24], iconAnchor: [12, 12], html: `<div class="poi-icon">${KINDS[k].icon}</div>` });
  function popup(p) {
    const t = p.t, K = KINDS[p.k];
    const rows = [];
    if (t.opening_hours) rows.push('🕒 ' + esc(t.opening_hours));
    if (p.k === 'parking') {
      if (t.fee) rows.push(t.fee === 'no' ? 'kostenlos' : t.fee === 'yes' ? 'gebührenpflichtig' : 'Gebühr: ' + esc(t.fee));
      if (t.capacity) rows.push(esc(t.capacity) + ' Stellplätze');
    }
    if (p.k === 'charge') {
      const sockets = Object.keys(t).filter((x) => /^socket:[^:]+$/.test(x)).map((x) => x.slice(7).replace(/_/g, ' ') + (/^\d+$/.test(t[x]) ? ' ×' + t[x] : ''));
      if (sockets.length) rows.push('Stecker: ' + esc(sockets.join(', ')));
      if (t.operator) rows.push(esc(t.operator));
    }
    if (p.k === 'fuel' && (t.brand || t.operator)) rows.push(esc(t.brand || t.operator));
    if (p.k === 'view' && t.ele) rows.push('Höhe ' + esc(t.ele) + ' m');
    if (p.k === 'water' && t.seasonal === 'yes') rows.push('nur saisonal');
    return `<div class="tr-pop">
      <div class="ai-kind">${K.icon} ${K.name}</div>
      ${t.name ? `<b>${esc(t.name)}</b>` : ''}
      ${rows.map((r) => `<small>${r}</small>`).join('')}
      <button class="small-btn poi-target">🎯 Als Ziel</button>
      <small>Quelle: OpenStreetMap · ohne Gewähr</small>
    </div>`;
  }

  function draw() {
    if (!map.hasLayer(layer)) return;
    const z = map.getZoom(), motor = window.travel && travel.cfg.motor;
    if (z < (motor ? 12 : 13)) { layer.clearLayers(); shown.clear(); return; }
    const b = map.getBounds().pad(0.1);
    const want = new Set();
    for (let la = Math.floor(b.getSouth() * 10); la <= Math.floor(b.getNorth() * 10); la++)
      for (let lo = Math.floor(b.getWest() * 10); lo <= Math.floor(b.getEast() * 10); lo++) {
        const c = cells.get(la + ':' + lo);
        if (c === undefined || c.fail) { if (navigator.onLine) loadCell(la, lo); continue; }
        if (c === 'loading') continue;
        c.forEach((p) => { if (wanted(p.k) && b.contains([p.lat, p.lng])) want.add(p.id); });
      }
    shown.forEach((m, id) => { if (!want.has(id)) { layer.removeLayer(m); shown.delete(id); } });
    cells.forEach((c) => {
      if (!Array.isArray(c)) return;
      c.forEach((p) => {
        if (!want.has(p.id) || shown.has(p.id)) return;
        const m = L.marker([p.lat, p.lng], { icon: icon(p.k), pane: 'pois', title: KINDS[p.k].name + (p.t.name ? ': ' + p.t.name : '') });
        m.on('click', (e) => {
          L.DomEvent.stop(e);
          const pop = L.popup({ className: 'area-pop', maxWidth: 260, autoPanPaddingTopLeft: [10, 160], autoPanPaddingBottomRight: [10, 100] })
            .setLatLng(m.getLatLng()).setContent(popup(p)).openOn(map);
          const btn = pop.getElement() && pop.getElement().querySelector('.poi-target');
          if (btn) btn.onclick = () => { setTarget(m.getLatLng()); map.closePopup(); toast(`🎯 Ziel: ${KINDS[p.k].name}${p.t.name ? ' ' + p.t.name : ''}`); };
        });
        layer.addLayer(m); shown.set(p.id, m);
      });
    });
  }
  let t = null;
  map.on('moveend zoomend', () => { clearTimeout(t); t = setTimeout(draw, 400); });
  map.on('layeradd', (e) => { if (e.layer === layer) draw(); });
  window.addEventListener('travelmode', () => { layer.clearLayers(); shown.clear(); draw(); });
  window.addEventListener('online', draw);
  setInterval(() => { if (map.hasLayer(layer)) draw(); }, 60000);   // fehlgeschlagene Felder erneut laden
  if (overlayWanted('pois', false)) layer.addTo(map);
  trackOverlay(layer, 'pois');
})();
