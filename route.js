'use strict';
/* =========================================================
   Routenplaner – Routing über BRouter (brouter.de, OSM-Daten),
   Ortssuche über Nominatim (OpenStreetMap)
   ========================================================= */
(function () {
  const BROUTER = 'https://brouter.de/brouter';
  const NOMINATIM = 'https://nominatim.openstreetmap.org/search';
  const PLAN_KEY = 'outdoorNavi.plan.v1';
  const ROUTE_COLOR = '#1f6feb';

  const el = (id) => document.getElementById(id);
  let open = false;
  let waypoints = [];          // [{lat, lng}]
  let markers = [];
  let routeCoords = [];        // [[lat, lng, ele]]
  let routeCum = [];           // kumulierte Distanz je Punkt (m)
  let following = false;
  let reqCtl = null, reqTimer = null;
  let routeHints = [];         // [[Punkt-Index, Manöver, Ausfahrt]]
  let announced = new Map();   // Hinweis-Index -> bereits angesagte Stufe
  let progressIdx = null;      // zuletzt erreichter Routenpunkt
  let arrivedSaid = false;
  let planHours = 0;           // geschätzte Dauer der ganzen Route (h)

  const routeLine = L.polyline([], { color: ROUTE_COLOR, weight: 6, opacity: 0.85, interactive: false }).addTo(map);
  const routeCasing = L.polyline([], { color: '#fff', weight: 10, opacity: 0.7, interactive: false });
  routeCasing.addTo(map); routeLine.bringToFront();

  /* ---------- Speichern / Laden ---------- */
  // Die berechnete Route wird mitgespeichert, damit sie auch offline nach einem Neustart da ist
  let savedRoute = null;   // { sig, coords, props }
  let nogos = [];              // zu meidende Stellen [{lat, lng, r}] (z. B. Stau, Sperrung)
  /* ---------- Straßenarten (nur Motorrad/Auto): Autobahn, Landstraße, Maut, Fähre ein/aus ---------- */
  // true = erlaubt. Autobahn und Maut kennt das BRouter-Profil selbst (profile:avoid_…=1);
  // für Fähren und Landstraßen wird einmalig ein ergänzter Profil-Text bei BRouter hinterlegt.
  const ROADS_KEY = 'outdoorNavi.roadOpts';
  const ROADS = [['motorway', '🛣 Autobahn'], ['country', '🛤 Landstraße'], ['toll', '💶 Maut'], ['ferry', '⛴ Fähre']];
  let roads = { motorway: true, country: true, toll: true, ferry: true };
  try { roads = Object.assign(roads, JSON.parse(localStorage.getItem(ROADS_KEY)) || {}); } catch (e) {}
  const isCar = () => /^car-/.test(el('plProfile').value);
  const roadSig = () => (isCar() ? ROADS.map(([k]) => (roads[k] ? 1 : 0)).join('') : '');
  function renderRoads() {
    const box = el('plRoads');
    box.hidden = !isCar();
    box.querySelectorAll('button[data-r]').forEach((b) => {
      const on = roads[b.dataset.r];
      b.classList.toggle('on', on);
      b.title = (on ? 'erlaubt' : 'wird gemieden') + ' – antippen zum Umschalten';
      b.setAttribute('aria-pressed', on);
    });
  }
  function initRoads() {
    el('plRoads').innerHTML = ROADS.map(([k, label]) => `<button type="button" data-r="${k}">${label}</button>`).join('');
    el('plRoads').querySelectorAll('button[data-r]').forEach((b) => {
      b.onclick = () => {
        roads[b.dataset.r] = !roads[b.dataset.r];
        try { localStorage.setItem(ROADS_KEY, JSON.stringify(roads)); } catch (e) {}
        renderRoads(); savePlan(); calcRoute();
        toast(`${ROADS.find((x) => x[0] === b.dataset.r)[1]}: ${roads[b.dataset.r] ? 'erlaubt' : 'wird gemieden'}`);
      };
    });
    renderRoads();
  }
  // Ergänzter Profil-Text (car-fast / car-eco + Schalter avoid_ferries, avoid_country), ID wird gemerkt
  const CUSTOM_KEY = 'outdoorNavi.brouterCustom';
  let customIds = {};
  try { customIds = JSON.parse(localStorage.getItem(CUSTOM_KEY)) || {}; } catch (e) {}
  async function customProfile(base, fresh) {
    const c = customIds[base];
    if (!fresh && c && Date.now() - c.t < 6 * 3600000) return c.id;   // BRouter löscht hochgeladene Profile nach einiger Zeit
    // Profil-Text liegt der App bei (brouter.de erlaubt das direkte Laden der Original-Profile aus dem Browser nicht)
    const res = await fetch(`brouter-${base}.brf`);
    if (!res.ok) throw new Error('Profil fehlt');
    const txt = await res.text();
    const j = await (await fetch(`${BROUTER}/profile`, { method: 'POST', body: txt })).json();
    if (!j.profileid || j.error) throw new Error(j.error || 'Profil-Upload fehlgeschlagen');
    customIds[base] = { id: j.profileid, t: Date.now() };
    try { localStorage.setItem(CUSTOM_KEY, JSON.stringify(customIds)); } catch (e) {}
    return j.profileid;
  }
  // Profil + Zusatzparameter für die Anfrage
  async function routingProfile(fresh) {
    const base = el('plProfile').value;
    if (!isCar()) return { profile: base, extra: '' };
    let extra = (roads.motorway ? '' : '&profile:avoid_motorways=1') + (roads.toll ? '' : '&profile:avoid_toll=1');
    if (roads.ferry && roads.country) return { profile: base, extra };
    extra += (roads.ferry ? '' : '&profile:avoid_ferries=1') + (roads.country ? '' : '&profile:avoid_country=1');
    return { profile: await customProfile(base, fresh), extra, custom: true };
  }

  const signature = () => el('plProfile').value + roadSig() + '|' + waypoints.map((w) => w.lat + ',' + w.lng).join(';')
    + '|' + nogos.map((n) => n.lat + ',' + n.lng + ',' + n.r).join(';');
  function savePlan() {
    try {
      localStorage.setItem(PLAN_KEY, JSON.stringify({ wp: waypoints, profile: el('plProfile').value, following, route: savedRoute, nogos }));
    } catch (e) {}
  }
  function loadPlan() {
    try {
      const s = JSON.parse(localStorage.getItem(PLAN_KEY));
      if (!s) return;
      if (s.profile) el('plProfile').value = s.profile;
      waypoints = s.wp || [];
      nogos = s.nogos || [];
      following = !!s.following;
      savedRoute = s.route || null;
    } catch (e) {}
  }
  window.getPlannedRoute = () => routeCoords;

  /* ---------- Panel ---------- */
  function setOpen(v) {
    open = v;
    window.plannerOpen = v;   // andere Module: Kartentipps gehören dann dem Routenplaner
    el('planner').hidden = !v;
    el('menu').hidden = true;
    el('btnPlan').classList.toggle('primary', v);
    if (v) follow = false;
  }
  el('btnPlan').onclick = () => setOpen(!open);
  el('plClose').onclick = () => setOpen(false);

  /* ---------- Wegpunkte ---------- */
  map.on('click', (e) => { if (open && !window.photoPlacing) addWaypoint(e.latlng); });

  function addWaypoint(latlng, index) {
    const wp = { lat: +latlng.lat.toFixed(6), lng: +latlng.lng.toFixed(6) };
    if (index == null) waypoints.push(wp); else waypoints.splice(index, 0, wp);
    changed();
  }
  function drawMarkers() {
    markers.forEach((m) => map.removeLayer(m));
    markers = waypoints.map((wp, i) => {
      const cls = i === 0 ? 'start' : (i === waypoints.length - 1 && waypoints.length > 1 ? 'end' : '');
      const label = i === 0 ? 'A' : (cls === 'end' ? 'B' : String(i));
      const m = L.marker([wp.lat, wp.lng], {
        draggable: true, autoPan: true,
        icon: L.divIcon({ className: '', html: `<div class="wp-marker ${cls}">${label}</div>`, iconSize: [26, 26], iconAnchor: [13, 13] })
      }).addTo(map);
      m.on('dragend', (ev) => { const p = ev.target.getLatLng(); waypoints[i] = { lat: +p.lat.toFixed(6), lng: +p.lng.toFixed(6) }; changed(); });
      m.on('click', () => { if (!open) { setOpen(true); return; } waypoints.splice(i, 1); changed(); });
      return m;
    });
  }
  function changed() {
    drawMarkers();
    savePlan();
    clearTimeout(reqTimer);
    reqTimer = setTimeout(calcRoute, 250);
  }

  el('plUndo').onclick = () => { if (waypoints.length) { waypoints.pop(); changed(); } };
  el('plClear').onclick = () => {
    if (waypoints.length > 2 && !confirm('Alle Wegpunkte löschen?')) return;
    waypoints = []; nogos = []; stopFollowing(); changed();
  };

  // Für andere Module (traffic.js): Fortschritt auf der Route und Stellen meiden
  window.routeInfo = () => ({ coords: routeCoords, cum: routeCum, idx: progressIdx, following });
  window.routeAvoid = (lat, lng, r) => {
    if (waypoints.length < 2) return false;
    // ab der aktuellen Position neu planen, falls man gerade unterwegs ist
    if (following && lastFix && progressIdx != null) {
      const ahead = waypoints.slice(1).filter((w) => {
        let bi = 0, bd = Infinity;
        routeCoords.forEach((c, i) => { const dd = haversine([w.lat, w.lng], c); if (dd < bd) { bd = dd; bi = i; } });
        return bi > progressIdx;
      });
      if (ahead.length) waypoints = [{ lat: +lastFix.p[0].toFixed(6), lng: +lastFix.p[1].toFixed(6) }, ...ahead];
    }
    nogos.push({ lat: +lat.toFixed(5), lng: +lng.toFixed(5), r: Math.min(Math.max(r, 100), 3000) });
    changed();
    return true;
  };
  window.routeNogoCount = () => nogos.length;
  window.routeClearNogos = () => { if (nogos.length) { nogos = []; changed(); } };
  el('plFromMe').onclick = () => {
    if (!lastFix) return toast('Noch keine GPS-Position…');
    const me = { lat: lastFix.p[0], lng: lastFix.p[1] };
    if (waypoints.length && haversine([waypoints[0].lat, waypoints[0].lng], [me.lat, me.lng]) < 30) return;
    addWaypoint(me, 0);
  };
  el('plProfile').onchange = () => { renderRoads(); savePlan(); calcRoute(); };
  // Fortbewegungsart gewechselt → passendes Routing-Profil, Route neu berechnen
  window.addEventListener('travelmode', () => {
    el('plProfile').value = travel.cfg.profile;
    renderRoads();
    voiceOn = travel.cfg.voice; renderVoiceBtn();
    try { localStorage.setItem(VOICE_KEY, voiceOn ? '1' : '0'); } catch (e) {}
    savePlan(); calcRoute();
  });

  /* ---------- Routing (BRouter) ---------- */
  async function calcRoute() {
    if (reqCtl) reqCtl.abort();
    if (waypoints.length < 2) { savedRoute = null; savePlan(); setRoute([], null); return; }
    if (savedRoute && savedRoute.sig === signature()) { setRoute(savedRoute.coords, savedRoute.props); return; }
    if (!navigator.onLine) {
      el('plHint').textContent = '📴 Offline: Neue Routen brauchen Internet. Gespeicherte Routen bleiben nutzbar.';
      setRoute([], null);
      return;
    }
    reqCtl = new AbortController();
    const lonlats = waypoints.map((w) => w.lng + ',' + w.lat).join('|');
    // timode=2: Abbiegehinweise (voicehints) mitliefern – für Anzeige und Sprachansagen
    const ng = nogos.length ? '&nogos=' + nogos.map((n) => `${n.lng.toFixed(5)},${n.lat.toFixed(5)},${Math.round(n.r)}`).join('|') : '';
    el('plHint').textContent = 'Route wird berechnet…';
    const ctl = reqCtl;
    try {
      let rp = await routingProfile(false);
      if (ctl.signal.aborted) return;
      const get = async () => {
        const url = `${BROUTER}?lonlats=${lonlats}&profile=${rp.profile}${rp.extra}&alternativeidx=0&format=geojson&timode=2${ng}`;
        const r = await fetch(url, { signal: ctl.signal });
        return [r, await r.text()];
      };
      let [res, text] = await get();
      // Hinterlegtes Profil inzwischen bei BRouter gelöscht → neu hochladen, einmal wiederholen
      if (!res.ok && rp.custom && /profile/i.test(text)) { rp = await routingProfile(true); [res, text] = await get(); }
      if (!res.ok) throw new Error(text.trim().slice(0, 140) || res.status);
      const f = JSON.parse(text).features[0];
      const coords = f.geometry.coordinates.map((c) => [+c[1].toFixed(6), +c[0].toFixed(6), c[2]]);
      // Hinweise: [Punkt-Index, Manöver, Ausfahrt-Nr.] (Format von BRouter: idx, cmd, exit, Abstand, –, Winkel)
      const hints = (f.properties.voicehints || []).map((v) => [v[0], v[1], v[2]]);
      const props = { 'total-time': f.properties['total-time'], hints };
      savedRoute = { sig: signature(), coords, props };
      savePlan();
      setRoute(coords, props);
      el('plHint').textContent = (nogos.length ? `🔀 ${nogos.length} Störung${nogos.length > 1 ? 'en werden' : ' wird'} umfahren („Leeren“ setzt zurück). ` : '')
        + 'Wegpunkte verschieben oder antippen zum Entfernen. Tipp auf die Karte fügt weitere hinzu.';
    } catch (e) {
      if (e.name === 'AbortError') return;
      if (roundTrip) { setTimeout(roundDone, 0); return; }   // Rundtour-Versuch ohne Weg → besten Vorschlag nehmen
      el('plHint').textContent = navigator.onLine
        ? 'Keine Route gefunden: ' + e.message
        : '📴 Offline: Neue Routen brauchen Internet. Gespeicherte Routen bleiben nutzbar.';
      setRoute([], null);
    }
  }

  function setRoute(coords, props) {
    routeCoords = coords;
    routeHints = (props && props.hints) || [];
    announced = new Map(); progressIdx = null; arrivedSaid = false;
    routeCum = [0];
    for (let i = 1; i < coords.length; i++) routeCum.push(routeCum[i - 1] + haversine(coords[i - 1], coords[i]));
    const ll = coords.map((c) => [c[0], c[1]]);
    routeLine.setLatLngs(ll); routeCasing.setLatLngs(ll);

    if (!coords.length) {
      planHours = 0;
      el('plStats').hidden = true; el('plProfileChart').hidden = true; el('plSun').hidden = true;
      if (waypoints.length < 2) el('plHint').textContent = waypoints.length ? 'Noch mindestens einen weiteren Punkt setzen.' : 'Tippe auf die Karte, um Wegpunkte zu setzen. Punkte lassen sich verschieben, ein Tipp auf einen Punkt entfernt ihn.';
      return;
    }
    // Auf- und Abstieg mit 5-m-Glättung (filtert Höhenrauschen)
    let up = 0, down = 0, ref = coords[0][2];
    coords.forEach((c) => {
      if (c[2] == null) return;
      if (ref == null) ref = c[2];
      if (c[2] - ref >= 5) { up += c[2] - ref; ref = c[2]; }
      else if (ref - c[2] >= 5) { down += ref - c[2]; ref = c[2]; }
    });
    const dist = routeCum[routeCum.length - 1];
    let hours;
    if (el('plProfile').value === 'hiking-mountain' && window.travel && travel.mode === 'run') {
      // Joggen: ca. 9 km/h, bergauf ca. 700 Hm/h zusätzlich
      hours = dist / 1000 / 9 + up / 700;
    } else if (el('plProfile').value === 'hiking-mountain') {
      // Wanderzeit nach DIN 33466: 4 km/h, 300 Hm/h bergauf, 500 Hm/h bergab
      const tH = dist / 1000 / 4, tV = up / 300 + down / 500;
      hours = Math.max(tH, tV) + Math.min(tH, tV) / 2;
    } else {
      hours = (props && +props['total-time'] || 0) / 3600;
    }
    el('plDist').textContent = fmtDist(dist);
    el('plUp').textContent = Math.round(up) + ' m';
    el('plDown').textContent = Math.round(down) + ' m';
    el('plTime').textContent = Math.floor(hours) + ':' + String(Math.round((hours % 1) * 60)).padStart(2, '0') + ' h';
    el('plStats').hidden = false;
    planHours = hours;
    renderArrival();
    drawProfile();
    if (following) updateNav();
    window.dispatchEvent(new CustomEvent('routechanged'));   // z. B. für Motorrad-Sperrungen (motobans.js)
  }

  /* ---------- Höhenprofil ---------- */
  function drawProfile() {
    const cv = el('plProfileChart');
    const pts = routeCoords.map((c, i) => [routeCum[i], c[2]]).filter((p) => p[1] != null);
    if (pts.length < 2) { cv.hidden = true; return; }
    cv.hidden = false;
    const dpr = window.devicePixelRatio || 1, w = cv.clientWidth, h = cv.clientHeight;
    cv.width = w * dpr; cv.height = h * dpr;
    const g = cv.getContext('2d'); g.scale(dpr, dpr); g.clearRect(0, 0, w, h);
    const min = Math.min(...pts.map((p) => p[1])), max = Math.max(...pts.map((p) => p[1]));
    const span = Math.max(max - min, 20), total = pts[pts.length - 1][0] || 1;
    const padL = 38, padB = 4, padT = 6;
    const x = (d) => padL + (d / total) * (w - padL - 2);
    const y = (e) => padT + (1 - (e - min) / span) * (h - padT - padB);
    g.beginPath(); g.moveTo(x(0), h - padB);
    pts.forEach((p) => g.lineTo(x(p[0]), y(p[1])));
    g.lineTo(x(total), h - padB); g.closePath();
    g.fillStyle = 'rgba(31,111,235,0.22)'; g.fill();
    g.beginPath(); pts.forEach((p, i) => (i ? g.lineTo : g.moveTo).call(g, x(p[0]), y(p[1])));
    g.strokeStyle = ROUTE_COLOR; g.lineWidth = 2; g.stroke();
    g.fillStyle = getComputedStyle(document.body).color; g.font = '11px system-ui, sans-serif';
    g.textBaseline = 'top'; g.fillText(Math.round(max) + ' m', 0, padT - 2);
    g.textBaseline = 'bottom'; g.fillText(Math.round(min) + ' m', 0, h - padB + 2);
  }
  window.addEventListener('resize', () => { if (!el('plProfileChart').hidden) drawProfile(); });

  /* ---------- Ortssuche (Nominatim) ---------- */
  let searchTimer = null, searchCtl = null;
  el('plSearch').addEventListener('input', () => {
    clearTimeout(searchTimer);
    const q = el('plSearch').value.trim();
    if (q.length < 3) { el('plResults').hidden = true; return; }
    searchTimer = setTimeout(() => search(q), 600);   // Nominatim: max. 1 Anfrage/s
  });
  el('plSearch').addEventListener('keydown', (e) => { if (e.key === 'Enter') { clearTimeout(searchTimer); search(el('plSearch').value.trim()); } });
  async function search(q) {
    if (!q) return;
    if (!navigator.onLine) { toast('Ortssuche braucht Internet – tippe die Punkte auf der Karte.'); return; }
    if (searchCtl) searchCtl.abort();
    searchCtl = new AbortController();
    const c = map.getCenter();
    const url = `${NOMINATIM}?format=jsonv2&limit=6&accept-language=de&q=${encodeURIComponent(q)}`
      + `&viewbox=${c.lng - 2},${c.lat + 1.5},${c.lng + 2},${c.lat - 1.5}`;
    try {
      const list = await (await fetch(url, { signal: searchCtl.signal })).json();
      const ul = el('plResults'); ul.innerHTML = '';
      if (!list.length) { ul.innerHTML = '<li>Nichts gefunden</li>'; }
      list.forEach((r) => {
        const li = document.createElement('li');
        li.textContent = r.display_name;
        li.onclick = () => {
          const ll = L.latLng(+r.lat, +r.lon);
          addWaypoint(ll);
          el('plSearch').value = ''; ul.hidden = true;
          el('plSearch').blur();   // Tastatur schließen, bevor die Karte springt (sonst doppeltes Neuzeichnen)
          // Direkt springen (ohne Animation über weite Strecken), Zoom 13–15: nicht unnötig viele Kacheln laden
          setTimeout(() => map.setView(ll, Math.min(Math.max(map.getZoom(), 13), 15), { animate: false }), 250);
        };
        ul.appendChild(li);
      });
      ul.hidden = false;
    } catch (e) { if (e.name !== 'AbortError') toast('Suche fehlgeschlagen'); }
  }

  /* ---------- Route folgen / Navigation ---------- */
  el('plGo').onclick = () => {
    if (routeCoords.length < 2) return toast('Erst eine Route planen.');
    following = true; savePlan();
    const end = routeCoords[routeCoords.length - 1];
    setTarget(L.latLng(end[0], end[1]));
    setOpen(false);
    follow = true;
    if (lastFix) map.setView([lastFix.p[0], lastFix.p[1]], Math.max(map.getZoom(), 15));
    toast('Navigation entlang der Route');
    // Tipp auf „Route folgen“ schaltet die Sprachausgabe frei (Browser erlauben sie erst nach einer Berührung)
    announced = new Map(); progressIdx = null; arrivedSaid = false;
    say(`Navigation gestartet. ${roundDist(routeCum[routeCum.length - 1]).replace('Metern', 'Meter').replace('Kilometern', 'Kilometer')} bis zum Ziel.`);
  };
  function stopFollowing() { following = false; savePlan(); }
  el('navClear').addEventListener('click', stopFollowing);

  // Restdistanz entlang der Route ab dem nächstgelegenen Routenpunkt (wird von app.js genutzt).
  // Suche bevorzugt in der Nähe des zuletzt erreichten Punktes (verhindert Sprünge, wo sich die Route
  // kreuzt oder hin und zurück führt); nur wenn dort nichts passt, auf der ganzen Route.
  function nearestIdx(me) {
    let best = 0, bestD = Infinity;
    const scan = (a, b) => { for (let i = Math.max(0, a); i < Math.min(routeCoords.length, b); i++) { const d = haversine(me, routeCoords[i]); if (d < bestD) { bestD = d; best = i; } } };
    if (progressIdx != null) scan(progressIdx - 20, progressIdx + 600);
    if (bestD > 80) scan(0, routeCoords.length);
    return [best, bestD];
  }
  window.routeRemaining = function (me) {
    if (!following || routeCoords.length < 2) return null;
    const [best, bestD] = nearestIdx(me);
    if (bestD < 80) progressIdx = best;
    checkOffRoute(bestD);
    const remaining = routeCum[routeCum.length - 1] - routeCum[best] + bestD;
    const next = nextHint(best);
    if (bestD < 80) guide(best, next, remaining);
    return { remaining, offRoute: bestD, next };
  };

  /* ---------- Abbiegehinweise + Sprachansagen ---------- */
  // Manöver (BRouter): 1 geradeaus, 2 links, 3 leicht links, 4 scharf links, 5 rechts, 6 leicht rechts,
  // 7 scharf rechts, 8 links halten, 9 rechts halten, 10–12 wenden, 14/15 Kreisverkehr, 17/18 Ausfahrt links/rechts
  const TURN = {
    1: ['⬆', 'geradeaus weiter'], 2: ['⬅', 'links abbiegen'], 3: ['↖', 'leicht links abbiegen'], 4: ['↙', 'scharf links abbiegen'],
    5: ['➡', 'rechts abbiegen'], 6: ['↗', 'leicht rechts abbiegen'], 7: ['↘', 'scharf rechts abbiegen'],
    8: ['↖', 'links halten'], 9: ['↗', 'rechts halten'], 10: ['⤺', 'wenden'], 11: ['⤺', 'wenden'], 12: ['⤺', 'wenden'],
    17: ['↖', 'die Ausfahrt links nehmen'], 18: ['↗', 'die Ausfahrt rechts nehmen']
  };
  const ORD = ['', 'erste', 'zweite', 'dritte', 'vierte', 'fünfte', 'sechste', 'siebte', 'achte'];
  function hintText(h) {
    if (h[1] === 14 || h[1] === 15) return ['⟳', `im Kreisverkehr die ${ORD[h[2]] || h[2] + '.'} Ausfahrt nehmen`];
    return TURN[h[1]] || null;
  }
  function nextHint(idx) {
    for (let k = 0; k < routeHints.length; k++) {
      const h = routeHints[k];
      if (h[0] <= idx || !hintText(h)) continue;
      const dist = routeCum[h[0]] - routeCum[idx];
      const [arrow, text] = hintText(h);
      // folgt direkt danach (< 120 m) ein weiterer Hinweis? → „… danach …“
      const h2 = routeHints.slice(k + 1).find((x) => hintText(x));
      const then = h2 && routeCum[h2[0]] - routeCum[h[0]] < 120 ? hintText(h2)[1] : null;
      return { key: h[0], arrow, text, dist, then };
    }
    return null;
  }
  const roundDist = (d) => d >= 950 ? (Math.round(d / 500) * 500 / 1000).toLocaleString('de-DE') + ' Kilometern'
    : (d >= 100 ? Math.round(d / 50) * 50 : Math.max(10, Math.round(d / 10) * 10)) + ' Metern';

  // Sprachausgabe (Deutsch). Standard: an für Motorrad/Auto, aus zu Fuß/mit dem Rad – umschaltbar.
  const VOICE_KEY = 'outdoorNavi.voice';
  let voiceOn = window.travel ? travel.cfg.voice : false;
  try { const v = localStorage.getItem(VOICE_KEY); if (v != null) voiceOn = v === '1'; } catch (e) {}
  let deVoice = null;
  function pickVoice() { const vs = window.speechSynthesis ? speechSynthesis.getVoices() : []; deVoice = vs.find((v) => /^de/i.test(v.lang)) || null; }
  if (window.speechSynthesis) { pickVoice(); speechSynthesis.onvoiceschanged = pickVoice; }
  function say(text) {
    if (!voiceOn || !window.speechSynthesis) return;
    try {
      speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = 'de-DE'; if (deVoice) u.voice = deVoice; u.rate = 1.02; u.volume = 1;
      // Laufende Musik kurz leiser stellen (stille Audiodatei, app.js alertSound) und dann sprechen
      if (window.alertSound) { alertSound(null); setTimeout(() => speechSynthesis.speak(u), 200); }
      else speechSynthesis.speak(u);
    } catch (e) {}
  }
  window.navSay = say;
  function renderVoiceBtn() {
    el('navVoice').textContent = voiceOn ? '🔊' : '🔇';
    el('navVoice').title = voiceOn ? 'Sprachansagen ausschalten' : 'Sprachansagen einschalten';
  }
  el('navVoice').onclick = () => {
    voiceOn = !voiceOn; renderVoiceBtn();
    try { localStorage.setItem(VOICE_KEY, voiceOn ? '1' : '0'); } catch (e) {}
    if (voiceOn) say('Sprachansagen an');
    else if (window.speechSynthesis) speechSynthesis.cancel();
  };
  renderVoiceBtn();

  // Ansage-Stufen je Hinweis: 1 = früh (bei schneller Fahrt ~1 km), 2 = Vorankündigung, 3 = „jetzt“
  function guide(idx, next, remaining) {
    if (!lastFix) return;
    const v = Math.max(lastFix.speedCalc || 0, 1);   // m/s
    if (remaining < 30 && !arrivedSaid) { arrivedSaid = true; say('Sie haben Ihr Ziel erreicht.'); return; }
    if (!next) return;
    const stage = announced.get(next.key) || 0;
    const tail = next.then ? `, danach ${next.then}` : '';
    const nowDist = Math.max(25, v * 5);              // ca. 5 Sekunden vorher
    const preDist = Math.max(120, v * 15);            // ca. 15 Sekunden vorher
    if (next.dist <= nowDist && stage < 3) { announced.set(next.key, 3); say(`Jetzt ${next.text}${tail}.`); }
    else if (next.dist <= preDist && next.dist > nowDist && stage < 2) { announced.set(next.key, 2); say(`In ${roundDist(next.dist)} ${next.text}${tail}.`); }
    else if (v > 15 && next.dist <= 1500 && next.dist > 700 && stage < 1) { announced.set(next.key, 1); say(`In ${roundDist(next.dist)} ${next.text}.`); }
  }

  // Automatische Neuberechnung (Motorrad/Auto): länger als ~8 s mehr als 60 m neben der Route
  let offSince = null, lastReroute = 0;
  function maybeReroute(d) {
    if (!window.travel || !travel.cfg.motor || !navigator.onLine || !lastFix) return;
    if (d <= 60) { offSince = null; return; }
    if (!offSince) offSince = Date.now();
    if (Date.now() - offSince < 8000 || Date.now() - lastReroute < 20000) return;
    lastReroute = Date.now(); offSince = null;
    // noch nicht erreichte Wegpunkte behalten, Start = aktuelle Position
    const ahead = waypoints.slice(1).filter((w) => {
      let bi = 0, bd = Infinity;
      routeCoords.forEach((c, i) => { const dd = haversine([w.lat, w.lng], c); if (dd < bd) { bd = dd; bi = i; } });
      return progressIdx == null || bi > progressIdx;
    });
    if (!ahead.length) return;
    waypoints = [{ lat: +lastFix.p[0].toFixed(6), lng: +lastFix.p[1].toFixed(6) }, ...ahead];
    say('Route wird neu berechnet.');
    toast('🔄 Route wird neu berechnet …');
    changed();
  }

  // Abweichung von der Route melden: > 50 m (zweimal hintereinander, gegen GPS-Ausreißer) → Vibration + Hinweis;
  // zurück unter 30 m → „Wieder auf der Route“. Ungenaue GPS-Positionen werden nicht bewertet.
  let offCount = 0, isOff = false;
  function checkOffRoute(d) {
    if (!lastFix || lastFix.acc > 35 || Date.now() - lastFix.t > 15000) return;
    maybeReroute(d);
    if (d > 50) {
      if (++offCount >= 2 && !isOff) {
        isOff = true;
        if (navigator.vibrate) navigator.vibrate([200, 100, 200, 100, 200]);
        toast(`⚠ Abseits der Route: ${Math.round(d)} m – roter Pfeil zeigt zum Ziel`, 6000);
      }
    } else {
      offCount = 0;
      if (isOff && d < 30) { isOff = false; if (navigator.vibrate) navigator.vibrate(120); toast('✔ Wieder auf der Route'); }
    }
  }

  /* ---------- GPX-Export der geplanten Route ---------- */
  el('plGpx').onclick = () => {
    if (routeCoords.length < 2) return toast('Erst eine Route planen.');
    const pts = routeCoords.map((c) => `<trkpt lat="${c[0].toFixed(6)}" lon="${c[1].toFixed(6)}">${c[2] != null ? `<ele>${(+c[2]).toFixed(1)}</ele>` : ''}</trkpt>`).join('\n      ');
    const gpx = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="Outdoor Navi" xmlns="http://www.topografix.com/GPX/1/1">
  <trk><name>Geplante Route</name>
    <trkseg>
      ${pts}
    </trkseg>
  </trk>
</gpx>`;
    saveFile(new Blob([gpx], { type: 'application/gpx+xml' }), 'route-' + new Date().toISOString().slice(0, 10) + '.gpx');
  };

  /* ---------- Gespeicherte Routen (IndexedDB outdoorNavi.routes) ---------- */
  // Eine gespeicherte Route enthält die fertig berechnete Strecke samt Abbiegehinweisen →
  // später wieder „Route folgen“, auch offline, ohne neue Berechnung.
  function routeDb() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open('outdoorNavi.routes', 1);
      req.onupgradeneeded = () => req.result.createObjectStore('routes', { keyPath: 'id' });
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  async function dbDo(mode, fn) {
    const db = await routeDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('routes', mode);
      const r = fn(tx.objectStore('routes'));
      tx.oncomplete = () => resolve(r && r.result);
      tx.onerror = () => reject(tx.error);
    });
  }
  const allRoutes = () => dbDo('readonly', (s) => s.getAll()).then((l) => (l || []).sort((a, b) => b.created - a.created));
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const PROFILE_ICON = { 'hiking-mountain': '🥾', trekking: '🚲', mtb: '🚵', fastbike: '🚴', 'car-eco': '🏍', 'car-fast': '🚗' };

  function climb(coords) {
    let up = 0, ref = null;
    coords.forEach((c) => {
      if (c[2] == null) return;
      if (ref == null) ref = c[2];
      if (c[2] - ref >= 5) { up += c[2] - ref; ref = c[2]; } else if (ref - c[2] >= 5) ref = c[2];
    });
    return Math.round(up);
  }

  el('plSave').onclick = async () => {
    if (routeCoords.length < 2) return toast('Erst eine Route planen.');
    const dist = routeCum[routeCum.length - 1];
    const def = 'Route ' + new Date().toLocaleDateString('de-DE') + ' · ' + fmtDist(dist);
    const name = prompt('Name der Route:', def);
    if (name == null) return;
    const r = {
      id: 'route-' + Date.now(), created: Date.now(), name: name.trim() || def,
      profile: el('plProfile').value, wp: waypoints.slice(), nogos: nogos.slice(),
      coords: routeCoords, props: { 'total-time': savedRoute && savedRoute.props ? savedRoute.props['total-time'] : null, hints: routeHints },
      dist, up: climb(routeCoords), source: (savedRoute && savedRoute.source) || 'plan'
    };
    try {
      await dbDo('readwrite', (s) => s.put(r)); toast('💾 Route gespeichert');
      await renderSaved(true); el('plSaved').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
    catch (e) { toast('Route konnte nicht gespeichert werden'); }
  };
  el('plSavedBtn').onclick = async () => {
    const show = el('plSaved').hidden;
    await renderSaved(show);
    // Liste sitzt unten im Planer → sichtbar machen
    if (show) el('plSaved').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  };

  async function renderSaved(show) {
    const ul = el('plSaved');
    ul.hidden = !show;
    let list = [];
    try { list = await allRoutes(); } catch (e) {}
    el('plSavedBtn').textContent = `📂 Gespeicherte Routen (${list.length})`;
    if (!show) return;
    ul.innerHTML = list.length ? list.map((r) => `<li data-id="${r.id}">
        <div class="ps-txt" title="Auf der Karte zeigen"><b>${PROFILE_ICON[r.profile] || '🧭'} ${esc(r.name)}</b>
          <small>${fmtDist(r.dist)} · ↗ ${r.up} m · ${{ tour: 'aus Tour', gpx: 'GPX' }[r.source] || 'geplant'} am ${new Date(r.created).toLocaleDateString('de-DE')}</small></div>
        <button class="primary ps-go" title="Route folgen">▶</button>
        <button class="ps-off" title="Offline-Karte entlang dieser Route laden">⬇</button>
        <button class="ps-del" title="Route löschen">🗑</button></li>`).join('')
      : '<li><small>Noch keine Routen gespeichert. Route planen und „💾 Route speichern“ tippen.</small></li>';
    ul.querySelectorAll('li[data-id]').forEach((li) => {
      const r = list.find((x) => x.id === li.dataset.id);
      li.querySelector('.ps-txt').onclick = () => loadRoute(r, false);
      li.querySelector('.ps-go').onclick = () => loadRoute(r, true);
      li.querySelector('.ps-off').onclick = () => {
        // Route laden, dann das Offline-Fenster mit „Korridor entlang der Route“ öffnen
        if (loadRoute(r, false) !== false && window.openOfflineFor) openOfflineFor('route');
      };
      li.querySelector('.ps-del').onclick = async () => {
        if (!confirm(`Route „${r.name}“ löschen?`)) return;
        await dbDo('readwrite', (s) => s.delete(r.id));
        renderSaved(true);
      };
    });
  }

  // Route übernehmen: Strecke und Hinweise wie gespeichert (kein neuer Abruf bei BRouter)
  function loadRoute(r, go) {
    if (following && !confirm('Die aktuelle Navigation durch diese Route ersetzen?')) return false;
    stopFollowing();
    if (reqCtl) reqCtl.abort();
    el('plProfile').value = r.profile;
    waypoints = r.wp.map((w) => ({ lat: w.lat, lng: w.lng }));
    nogos = (r.nogos || []).slice();
    savedRoute = { sig: signature(), coords: r.coords, props: r.props, source: r.source };
    drawMarkers(); savePlan();
    setRoute(r.coords, r.props);
    el('plHint').textContent = `„${r.name}“ geladen. ▶ Route folgen startet die Navigation.`;
    follow = false;
    map.fitBounds(L.latLngBounds(r.coords.map((c) => [c[0], c[1]])), { paddingTopLeft: [20, 160], paddingBottomRight: [20, 120] });
    if (go) el('plGo').onclick();
  }

  // Abbiegehinweise aus dem Streckenverlauf (für aufgezeichnete Touren, die keine BRouter-Hinweise haben):
  // alle 10 m die Richtung 30 m davor und danach vergleichen, deutliche Knicke werden zum Hinweis.
  function trackHints(coords) {
    const cum = [0];
    for (let i = 1; i < coords.length; i++) cum.push(cum[i - 1] + haversine(coords[i - 1], coords[i]));
    const samp = [];
    for (let i = 0, next = 0; i < coords.length; i++) if (cum[i] >= next) { samp.push(i); next = cum[i] + 10; }
    const ang = samp.map((i, k) => {
      if (k < 3 || k >= samp.length - 3) return 0;
      const a = bearing(coords[samp[k - 3]], coords[i]), b = bearing(coords[i], coords[samp[k + 3]]);
      return ((b - a + 540) % 360) - 180;   // + rechts, – links
    });
    const hints = []; let lastD = -Infinity;
    for (let k = 1; k < ang.length - 1; k++) {
      const a = ang[k], m = Math.abs(a);
      if (m < 40 || m < Math.abs(ang[k - 1]) || m < Math.abs(ang[k + 1]) || cum[samp[k]] - lastD < 50) continue;
      const cmd = m > 160 ? 10 : a > 0 ? (m > 130 ? 7 : m > 60 ? 5 : 6) : (m > 130 ? 4 : m > 60 ? 2 : 3);
      hints.push([samp[k], cmd, 0]); lastD = cum[samp[k]];
    }
    return hints;
  }

  // Strecke (Tour oder GPX) als Route: points = [lat, lng, höhe, …]
  function buildTrackRoute(points, opts) {
    opts = opts || {};
    const src = opts.reverse ? points.slice().reverse() : points;
    const coords = [];
    src.forEach((p) => {
      const c = [+(+p[0]).toFixed(6), +(+p[1]).toFixed(6), p[2] != null && isFinite(p[2]) ? Math.round(p[2] * 10) / 10 : null];
      if (!coords.length || haversine(coords[coords.length - 1], c) >= 8) coords.push(c);
    });
    const lastP = src[src.length - 1];
    if (lastP && coords.length && haversine(coords[coords.length - 1], lastP) > 0.5) coords.push([+(+lastP[0]).toFixed(6), +(+lastP[1]).toFixed(6), lastP[2] != null ? lastP[2] : null]);
    if (coords.length < 2) return null;
    const wp = (c) => ({ lat: c[0], lng: c[1] });
    const s = coords[0], e = coords[coords.length - 1];
    // Rundtour: zusätzlich den entferntesten Punkt als Wegpunkt, sonst lägen A und B aufeinander
    let far = null;
    if (haversine(s, e) < 200) far = coords.reduce((b, c) => (haversine(s, c) > haversine(s, b) ? c : b), s);
    const mode = opts.mode && window.travel && travel.modes[opts.mode] ? opts.mode : null;
    let dist = 0;
    for (let i = 1; i < coords.length; i++) dist += haversine(coords[i - 1], coords[i]);
    return {
      name: opts.name || 'Tour', source: opts.source || 'tour', mode,
      profile: mode ? travel.modes[mode].profile : el('plProfile').value,
      wp: far ? [wp(s), wp(far), wp(e)] : [wp(s), wp(e)], nogos: [],
      coords, props: { 'total-time': opts.seconds || null, hints: trackHints(coords) },
      dist, up: climb(coords)
    };
  }
  function takeOver(r, go) {
    if (following) { if (!confirm('Die aktuelle Navigation durch diese Route ersetzen?')) return false; stopFollowing(); }
    if (r.mode && travel.mode !== r.mode && !state.running) travel.set(r.mode);   // passende Fortbewegungsart (Ansagen, Kalorien)
    setOpen(true);
    loadRoute(r, !!go);
    return true;
  }

  // Aufgezeichnete Tour als Route verwenden (tours.js); opts.reverse = Rückweg (Gegenrichtung)
  window.useTrackAsRoute = function (points, opts) {
    const r = buildTrackRoute(points, opts);
    if (!r) { toast('Die Tour ist zu kurz für eine Route.'); return; }
    if (opts && opts.reverse) r.name = '↩ ' + r.name;
    takeOver(r, opts && opts.go);
  };

  // GPX-Datei (Menü „GPX-Route laden“): als gespeicherte Route ablegen und im Planer zeigen
  window.importGpxRoute = async function (points, name) {
    const r = buildTrackRoute(points, { name, source: 'gpx' });
    if (!r) { toast('Die GPX-Datei enthält zu wenige Punkte.'); return; }
    r.id = 'route-' + Date.now(); r.created = Date.now();
    delete r.mode;
    try { await dbDo('readwrite', (s) => s.put(r)); } catch (e) { toast('GPX-Route konnte nicht gespeichert werden'); }
    if (takeOver(r, false)) { renderSaved(true); toast(`📂 „${r.name}“ gespeichert – ▶ Route folgen startet die Navigation`, 5000); }
  };

  /* ---------- Route umkehren (Rückweg) ---------- */
  el('plReverse').onclick = () => {
    if (waypoints.length < 2) return toast('Erst eine Route planen.');
    waypoints.reverse();
    nogos = [];
    const src = savedRoute && savedRoute.source;
    if (routeCoords.length > 1 && (src === 'tour' || src === 'gpx' || !navigator.onLine)) {
      // Strecke genau zurück; Abbiegehinweise neu aus dem Verlauf
      const rc = routeCoords.slice().reverse();
      savedRoute = { sig: signature(), coords: rc, props: { 'total-time': savedRoute ? savedRoute.props && savedRoute.props['total-time'] : null, hints: trackHints(rc) }, source: src || 'plan' };
    } else savedRoute = null;   // geplante Route: neu berechnen (Einbahnstraßen, Abbiegehinweise)
    drawMarkers(); savePlan(); calcRoute();
    if (following) { const l = waypoints[waypoints.length - 1]; setTarget(L.latLng(l.lat, l.lng)); announced = new Map(); progressIdx = null; }
    toast('⇄ Route umgekehrt');
  };

  /* ---------- Rundtour-Vorschlag ---------- */
  // Drei Wegpunkte auf einem Kreis durch den Startpunkt, zufällige Richtung; BRouter verbindet sie.
  const RT_KEY = 'outdoorNavi.roundtrip';
  el('plRound').onclick = () => {
    const def = { walk: 10, run: 8, bike: 30, moto: 120, car: 100 }[window.travel ? travel.mode : 'walk'] || 10;
    let last = null;
    try { last = JSON.parse(localStorage.getItem(RT_KEY)); } catch (e) {}
    const v = prompt('Rundtour – gewünschte Länge in km:', last && last.mode === travel.mode ? last.km : def);
    if (v == null) return;
    const km = parseFloat(String(v).replace(',', '.'));
    if (!(km >= 1 && km <= 400)) return toast('Bitte eine Länge zwischen 1 und 400 km angeben.');
    try { localStorage.setItem(RT_KEY, JSON.stringify({ km, mode: travel.mode })); } catch (e) {}
    const start = lastFix ? [lastFix.p[0], lastFix.p[1]]
      : waypoints.length ? [waypoints[0].lat, waypoints[0].lng] : [map.getCenter().lat, map.getCenter().lng];
    // Wege sind kurviger als der Kreis → Radius etwas kleiner ansetzen; nach der Berechnung wird nachgeregelt
    const r = km * 1000 / (2 * Math.PI) / (travel.cfg.motor ? 1.25 : 1.3);
    if (following) stopFollowing();
    nogos = [];
    roundTrip = { km, start, dir: Math.random() * 360, r, tries: 0 };
    placeRoundTrip();
    follow = false;
    toast(`⟳ Rundtour ca. ${km} km wird geplant – nochmal tippen für einen anderen Vorschlag`, 4000);
  };
  let roundTrip = null;
  function placeRoundTrip() {
    const { start, dir, r } = roundTrip;
    const move = (p, d, b) => {
      const rb = b * Math.PI / 180;
      return [p[0] + d * Math.cos(rb) / 111320, p[1] + d * Math.sin(rb) / (111320 * Math.cos(p[0] * Math.PI / 180))];
    };
    const ctr = move(start, r, dir);
    const back = (dir + 180) % 360;                      // Richtung Mitte → Start
    const pts = [90, 180, 270].map((a) => move(ctr, r, (back + a) % 360));
    const wp = (p) => ({ lat: +p[0].toFixed(6), lng: +p[1].toFixed(6) });
    waypoints = [wp(start), ...pts.map(wp), wp(start)];
    roundTrip.sig = waypoints.map((w) => w.lat + ',' + w.lng).join(';');
    changed();
    map.fitBounds(L.latLngBounds([start, ...pts]).pad(0.15), { paddingTopLeft: [10, 120], paddingBottomRight: [10, 200] });
  }
  // Nach der Berechnung: Länge weicht > 20 % ab → Kreis anpassen (höchstens 3×)
  window.addEventListener('routechanged', () => {
    if (!roundTrip || routeCoords.length < 2) return;
    if (waypoints.map((w) => w.lat + ',' + w.lng).join(';') !== roundTrip.sig) { roundTrip = null; return; }   // Nutzer hat geändert
    const dist = routeCum[routeCum.length - 1] / 1000, ratio = roundTrip.km / dist, err = Math.abs(ratio - 1);
    if (!roundTrip.best || err < roundTrip.best.err) roundTrip.best = { err, wp: waypoints.slice(), dist };
    if (err <= 0.2 || roundTrip.tries >= 3) { roundDone(); return; }
    roundTrip.tries++;
    roundTrip.r *= Math.max(0.6, Math.min(1.6, ratio));   // behutsam nachregeln
    setTimeout(placeRoundTrip, 300);
  });
  // Fertig (oder BRouter findet keinen Weg): besten bisherigen Vorschlag behalten
  function roundDone() {
    const rt = roundTrip; roundTrip = null;
    if (!rt) return;
    const b = rt.best;
    if (!b) { toast('⟳ Hier ließ sich keine Rundtour planen – nochmal tippen für eine andere Richtung', 5000); return; }
    const cur = waypoints.map((w) => w.lat + ',' + w.lng).join(';'), bs = b.wp.map((w) => w.lat + ',' + w.lng).join(';');
    if (cur !== bs || routeCoords.length < 2) { waypoints = b.wp.slice(); changed(); }
    toast(`⟳ Rundtour: ${fmtDist(b.dist * 1000)} (gewünscht ${rt.km} km)`, 4000);
  }

  /* ---------- Ankunft und Sonnenuntergang ---------- */
  const hm = (d) => d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
  function sunInfo(arrive, p) {
    if (!window.sunTimes) return null;
    const now = new Date(), t = sunTimes(now, p[0], p[1]);
    if (!t) return null;
    return { set: t.set, late: now < t.set && arrive > t.set ? Math.round((arrive - t.set) / 60000) : 0, dark: now >= t.set };
  }
  function renderArrival() {
    const box = el('plSun');
    if (routeCoords.length < 2 || !planHours) { box.hidden = true; return; }
    const arrive = new Date(Date.now() + planHours * 3600000);
    const s = sunInfo(arrive, routeCoords[0]);
    const motor = window.travel && travel.cfg.motor;
    box.hidden = false;
    box.classList.toggle('warn', !!(s && s.late && !motor));
    box.textContent = `Bei Start jetzt: Ankunft ca. ${hm(arrive)} Uhr`
      + (!s ? '' : s.dark ? ' · Sonne bereits untergegangen'
        : s.late ? ` · ⚠ ${s.late} Min. nach Sonnenuntergang (${hm(s.set)})` : ` · Sonnenuntergang ${hm(s.set)}`);
  }
  // Unterwegs (Route folgen, zu Fuß/Rad): einmal warnen, wenn das Ziel erst nach Sonnenuntergang erreicht wird
  let sunWarned = null;
  setInterval(() => {
    if (!following || routeCoords.length < 2 || !planHours || !lastFix || (window.travel && travel.cfg.motor)) return;
    const total = routeCum[routeCum.length - 1];
    const idx = progressIdx != null ? progressIdx : nearestIdx(lastFix.p)[0];
    const frac = Math.max(0, (total - routeCum[idx]) / total);
    let hours = planHours * frac;
    // eigenes Tempo dieser Tour berücksichtigen (ab 1 km), Rest bleibt nach Plan
    if (state.running && state.distance > 1000 && state.activeMs > 0) {
      const own = (state.distance / 1000) / (activeMs() / 3600000);
      const plan = total / 1000 / planHours;
      if (own > 0.5) hours *= Math.min(2, Math.max(0.5, plan / own));
    }
    const arrive = new Date(Date.now() + hours * 3600000);
    const s = sunInfo(arrive, lastFix.p);
    const key = routeCoords.length + ':' + total;
    if (!s || s.late < 10 || sunWarned === key) return;
    sunWarned = key;
    const msg = `Achtung: Du erreichst das Ziel voraussichtlich ${s.late} Minuten nach Sonnenuntergang.`;
    toast('🌇 ' + msg + ` (Ankunft ca. ${hm(arrive)}, Sonnenuntergang ${hm(s.set)})`, 9000);
    if (navigator.vibrate) navigator.vibrate([300, 150, 300]);
    const ms = window.beep ? beep([[660, 0.2], [0, 0.1], [523, 0.3]]) : 0;
    setTimeout(() => { try { speechSynthesis.cancel(); const u = new SpeechSynthesisUtterance(msg); u.lang = 'de-DE'; speechSynthesis.speak(u); } catch (e) {} }, ms + 150);
  }, 60000);

  /* ---------- Start ---------- */
  loadPlan();
  initRoads();
  renderSaved(false);
  if (waypoints.length) { drawMarkers(); calcRoute(); }
  if (following && waypoints.length) {
    const last = waypoints[waypoints.length - 1];
    setTarget(L.latLng(last.lat, last.lng));
  }
})();
