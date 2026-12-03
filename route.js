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

  const routeLine = L.polyline([], { color: ROUTE_COLOR, weight: 6, opacity: 0.85, interactive: false }).addTo(map);
  const routeCasing = L.polyline([], { color: '#fff', weight: 10, opacity: 0.7, interactive: false });
  routeCasing.addTo(map); routeLine.bringToFront();

  /* ---------- Speichern / Laden ---------- */
  // Die berechnete Route wird mitgespeichert, damit sie auch offline nach einem Neustart da ist
  let savedRoute = null;   // { sig, coords, props }
  let nogos = [];              // zu meidende Stellen [{lat, lng, r}] (z. B. Stau, Sperrung)
  const signature = () => el('plProfile').value + '|' + waypoints.map((w) => w.lat + ',' + w.lng).join(';')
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
  el('plProfile').onchange = () => { savePlan(); calcRoute(); };
  // Fortbewegungsart gewechselt → passendes Routing-Profil, Route neu berechnen
  window.addEventListener('travelmode', () => {
    el('plProfile').value = travel.cfg.profile;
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
    const url = `${BROUTER}?lonlats=${lonlats}&profile=${el('plProfile').value}&alternativeidx=0&format=geojson&timode=2${ng}`;
    el('plHint').textContent = 'Route wird berechnet…';
    try {
      const res = await fetch(url, { signal: reqCtl.signal });
      const text = await res.text();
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
      el('plStats').hidden = true; el('plProfileChart').hidden = true;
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
    if (el('plProfile').value === 'hiking-mountain') {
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
      u.lang = 'de-DE'; if (deVoice) u.voice = deVoice; u.rate = 1.02;
      speechSynthesis.speak(u);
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
    try { await dbDo('readwrite', (s) => s.put(r)); toast('💾 Route gespeichert'); renderSaved(true); }
    catch (e) { toast('Route konnte nicht gespeichert werden'); }
  };
  el('plSavedBtn').onclick = () => renderSaved(el('plSaved').hidden);

  async function renderSaved(show) {
    const ul = el('plSaved');
    ul.hidden = !show;
    let list = [];
    try { list = await allRoutes(); } catch (e) {}
    el('plSavedBtn').textContent = `📂 Gespeicherte Routen (${list.length})`;
    if (!show) return;
    ul.innerHTML = list.length ? list.map((r) => `<li data-id="${r.id}">
        <div class="ps-txt" title="Auf der Karte zeigen"><b>${PROFILE_ICON[r.profile] || '🧭'} ${esc(r.name)}</b>
          <small>${fmtDist(r.dist)} · ↗ ${r.up} m · ${r.source === 'tour' ? 'aus Tour' : 'geplant'} am ${new Date(r.created).toLocaleDateString('de-DE')}</small></div>
        <button class="primary ps-go" title="Route folgen">▶</button>
        <button class="ps-del" title="Route löschen">🗑</button></li>`).join('')
      : '<li><small>Noch keine Routen gespeichert. Route planen und „💾 Route speichern“ tippen.</small></li>';
    ul.querySelectorAll('li[data-id]').forEach((li) => {
      const r = list.find((x) => x.id === li.dataset.id);
      li.querySelector('.ps-txt').onclick = () => loadRoute(r, false);
      li.querySelector('.ps-go').onclick = () => loadRoute(r, true);
      li.querySelector('.ps-del').onclick = async () => {
        if (!confirm(`Route „${r.name}“ löschen?`)) return;
        await dbDo('readwrite', (s) => s.delete(r.id));
        renderSaved(true);
      };
    });
  }

  // Route übernehmen: Strecke und Hinweise wie gespeichert (kein neuer Abruf bei BRouter)
  function loadRoute(r, go) {
    if (following && !confirm('Die aktuelle Navigation durch diese Route ersetzen?')) return;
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

  // Aufgezeichnete Tour als Route verwenden (tours.js): points = [lat, lng, höhe, zeit, neuerAbschnitt]
  window.useTrackAsRoute = function (points, opts) {
    opts = opts || {};
    const coords = [];
    points.forEach((p) => {
      const c = [+(+p[0]).toFixed(6), +(+p[1]).toFixed(6), p[2] != null ? Math.round(p[2] * 10) / 10 : null];
      if (!coords.length || haversine(coords[coords.length - 1], c) >= 8) coords.push(c);
    });
    const lastP = points[points.length - 1];
    if (haversine(coords[coords.length - 1], lastP) > 0.5) coords.push([+(+lastP[0]).toFixed(6), +(+lastP[1]).toFixed(6), lastP[2]]);
    if (coords.length < 2) { toast('Die Tour ist zu kurz für eine Route.'); return; }
    const wp = (c) => ({ lat: c[0], lng: c[1] });
    const s = coords[0], e = coords[coords.length - 1];
    // Rundtour: zusätzlich den entferntesten Punkt als Wegpunkt, sonst lägen A und B aufeinander
    let far = null;
    if (haversine(s, e) < 200) far = coords.reduce((b, c) => (haversine(s, c) > haversine(s, b) ? c : b), s);
    const mode = opts.mode && window.travel && travel.modes[opts.mode] ? opts.mode : null;
    const r = {
      name: opts.name || 'Tour', source: 'tour',
      profile: mode ? travel.modes[mode].profile : el('plProfile').value,
      wp: far ? [wp(s), wp(far), wp(e)] : [wp(s), wp(e)], nogos: [],
      coords, props: { 'total-time': opts.seconds || null, hints: trackHints(coords) }
    };
    if (following) { if (!confirm('Die aktuelle Navigation durch diese Route ersetzen?')) return; stopFollowing(); }
    if (mode && travel.mode !== mode && !state.running) travel.set(mode);   // passende Fortbewegungsart (Ansagen, Kalorien)
    setOpen(true);
    loadRoute(r, !!opts.go);
  };

  /* ---------- Start ---------- */
  loadPlan();
  renderSaved(false);
  if (waypoints.length) { drawMarkers(); calcRoute(); }
  if (following && waypoints.length) {
    const last = waypoints[waypoints.length - 1];
    setTarget(L.latLng(last.lat, last.lng));
  }
})();
