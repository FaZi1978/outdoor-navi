'use strict';

/* ---------- Einstellungen ---------- */
const MAX_ACCURACY_M = 35;   // ungenauere GPS-Fixes ignorieren
const MIN_STEP_M = 4;        // kleinere Bewegungen = GPS-Rauschen
const STORE_KEY = 'outdoorNavi.v1';

/* ---------- Karte (OpenTopoMap) ---------- */
// rotate: Karte kann in Fahrtrichtung gedreht werden (leaflet-rotate, gesteuert in rotate.js);
// Drehen mit zwei Fingern aus, damit die Karte nicht versehentlich schief steht
const map = L.map('map', { zoomControl: true, rotate: true, touchRotate: false, rotateControl: false, bearing: 0 })
  .setView([51.1657, 10.4515], 6);
// Eigene Ebenen mit Flächen/Linien (Schutzgebiete, Waldbrand, Verkehr ...) gehören in die drehbare Ebene des
// Dreh-Plugins: direkt in der Karte lägen sie unter der Grundkarte (unsichtbar) und würden sich nicht mitdrehen.
// Nur Symbole (Marker) bleiben mit map.createPane(name) außerhalb, damit sie aufrecht stehen.
window.createMapPane = (name, z) => {
  const p = map.createPane(name, map.getPane('rotatePane'));   // ohne Plugin: undefined -> normale Kartenebene
  p.style.zIndex = z;
  return p;
};
// Flüssiges Wischen: Kacheln schon während der Bewegung laden (Leaflet wartet auf Handys sonst,
// bis die Bewegung ganz vorbei ist → weiße Flächen) und ringsum mehr Reserve vorhalten.
const SMOOTH = { updateWhenIdle: false, keepBuffer: 4 };
// Grobe Unterlage: dieselbe Karte 2 Zoomstufen gröber (1024-px-Kacheln = 16× weniger Kacheln).
// Ist sofort da und füllt Lücken unscharf, bis die scharfen Kacheln geladen sind.
const underlay = (url, opts) => L.tileLayer(url, Object.assign({
  tileSize: 1024, zoomOffset: -2, minNativeZoom: 2, updateWhenIdle: false, keepBuffer: 2, zIndex: 0
}, opts));

// crossOrigin: Kacheln werden als normale (nicht „opake“) Antworten geladen – wichtig für den Offline-Speicher
const OTM_URL = 'https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png';
const otmLayer = L.tileLayer(OTM_URL, Object.assign({
  maxZoom: 19, maxNativeZoom: 17,   // ab Zoom 18 (nur für Satellit sinnvoll) wird die Topokarte vergrößert
  subdomains: 'abc',
  crossOrigin: true, zIndex: 1,
  attribution: 'Karte: © <a href="https://opentopomap.org">OpenTopoMap</a> (CC-BY-SA) · Daten: © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>-Mitwirkende, SRTM'
}, SMOOTH));
window.otmLayer = otmLayer;
const otmUnder = underlay(OTM_URL, { maxZoom: 19, maxNativeZoom: 17, subdomains: 'abc', crossOrigin: true });
const topoBase = L.layerGroup([otmUnder, otmLayer]);

/* ---------- Satellitenbild (Esri World Imagery) + Straßen und Ortsnamen ---------- */
const ESRI = 'https://server.arcgisonline.com/ArcGIS/rest/services/';
const satLayer = L.layerGroup([
  underlay(ESRI + 'World_Imagery/MapServer/tile/{z}/{y}/{x}', { maxZoom: 19, maxNativeZoom: 19 }),
  L.tileLayer(ESRI + 'World_Imagery/MapServer/tile/{z}/{y}/{x}', Object.assign({
    maxZoom: 19, maxNativeZoom: 19, zIndex: 1,
    attribution: 'Satellitenbild: © Esri, Maxar, Earthstar Geographics u. a.'
  }, SMOOTH)),
  L.tileLayer(ESRI + 'Reference/World_Transportation/MapServer/tile/{z}/{y}/{x}', { maxZoom: 19, opacity: 0.7 }),
  L.tileLayer(ESRI + 'Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}', { maxZoom: 19 })
]);
/* ---------- OpenStreetMap Standard-Karte ----------
   Nur online: Die Nutzungsregeln der OSM-Server verbieten das massenhafte Herunterladen
   (Offline-Karten nutzen deshalb die Topokarte). Einmal angesehene Kacheln bleiben im Speicher. */
const osmLayer = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxZoom: 19, maxNativeZoom: 19, crossOrigin: true, updateWhenIdle: false, zIndex: 1,
  attribution: 'Karte: © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>-Mitwirkende'
});

window.baseLayers = { topo: topoBase, sat: satLayer, osm: osmLayer };
const BASE_NAMES = { topo: 'Topokarte', sat: 'Satellitenbild', osm: 'OpenStreetMap' };
const BASE_ICON = { topo: '⛰', sat: '🛰', osm: '🏙' };
const BASE_ORDER = ['topo', 'sat', 'osm'];
const BASE_KEY = 'outdoorNavi.base';
let baseName = 'topo';
try { const b = localStorage.getItem(BASE_KEY); if (b in baseLayers) baseName = b; } catch (e) {}
if (baseName !== 'topo' && !navigator.onLine) baseName = 'topo';   // Satellit/OSM brauchen Internet
baseLayers[baseName].addTo(map);

/* ---------- Schutzgebiete (Bundesamt für Naturschutz, amtliche Daten) ---------- */
// Reihenfolge = Zeichenreihenfolge: LSG unten, Biosphärenreservate, NSG oben
const BFN_WMS = 'https://geodienste.bfn.de/ogc/wms/schutzgebiet';
const SCHUTZ = [
  // Ein Schalter gilt für Deutschland (BfN) und das übrige Europa (WDPA, siehe wdpa.js)
  { key: 'lsg', layer: 'Landschaftsschutzgebiete', label: 'Landschaftsschutzgebiete (LSG)', color: '#1a9e33' },
  { key: 'bio', layer: 'Biosphaerenreservate', label: 'Biosphärenreservate', color: '#8f33c7' },
  { key: 'nsg', layer: 'Naturschutzgebiete', label: 'Naturschutzgebiete / streng geschützt', color: '#db1414' }
];
/* Ein-/Ausschalten der Ebenen merken (gilt nach Neustart der App weiter) */
const OVL_KEY = 'outdoorNavi.overlays.v1';
let ovlState = {};
try { ovlState = JSON.parse(localStorage.getItem(OVL_KEY)) || {}; } catch (e) {}
// Soll die Ebene beim Start sichtbar sein? Ohne gespeicherte Wahl: Standard (an)
window.overlayWanted = (key, def = true) => (key in ovlState ? !!ovlState[key] : def);
// Künftige Änderungen (Ebenen-Auswahl) speichern
window.trackOverlay = (layer, key) => {
  const store = (on) => { ovlState[key] = on; try { localStorage.setItem(OVL_KEY, JSON.stringify(ovlState)); } catch (e) {} };
  map.on('layeradd', (e) => { if (e.layer === layer) store(true); });
  map.on('layerremove', (e) => { if (e.layer === layer) store(false); });
};

const overlays = {};
SCHUTZ.forEach((s, i) => {
  createMapPane('sg-' + s.key, 300 + i);   // über der Topo-Karte, unter dem Track
  const lyr = L.tileLayer.wms(BFN_WMS, {
    layers: s.layer, styles: '', format: 'image/png', transparent: true, version: '1.3.0',
    tileSize: 512, zoomOffset: 0, opacity: 0.85, maxZoom: 19, updateWhenIdle: false,
    pane: 'sg-' + s.key, className: 'sg-' + s.key,
    referrerPolicy: 'no-referrer',   // BfN-Server blockt Anfragen mit fremdem Referer
    crossOrigin: true,
    attribution: 'Schutzgebiete: © <a href="https://www.bfn.de">BfN</a>'
  });
  if (overlayWanted('sg-' + s.key)) lyr.addTo(map);
  trackOverlay(lyr, 'sg-' + s.key);
  s.tileLayer = lyr;
  overlays[`<span class="swatch" style="color:${s.color}"></span>${s.label}`] = lyr;
});
const layerControl = L.control.layers(
  { '⛰ Topokarte': topoBase, '🛰 Satellitenbild': satLayer, '🏙 OpenStreetMap': osmLayer }, overlays,
  { position: 'topright', collapsed: true }
).addTo(map);
window.layerControl = layerControl;
window.schutzLayers = SCHUTZ.map((s) => s.tileLayer);

/* Kartenart umschalten (Knopf auf der Karte und Ebenen-Auswahl) */
function setBase(name, quiet) {
  if (name !== 'topo' && !navigator.onLine) { toast(BASE_NAMES[name] + ' braucht Internet.'); return; }
  Object.entries(baseLayers).forEach(([k, l]) => { if (k !== name && map.hasLayer(l)) map.removeLayer(l); });
  if (!map.hasLayer(baseLayers[name])) baseLayers[name].addTo(map);
  baseLayers[name].bringToBack && baseLayers[name].bringToBack();
}
// Knopf zeigt die NÄCHSTE Kartenart (Reihenfolge Topo → Satellit → OSM → Topo)
const nextBase = () => BASE_ORDER[(BASE_ORDER.indexOf(baseName) + 1) % BASE_ORDER.length];
function updateBaseBtn() {
  const btn = document.querySelector('.base-btn');
  if (!btn) return;
  const n = nextBase();
  btn.textContent = BASE_ICON[n];
  btn.title = BASE_NAMES[n] + ' zeigen (jetzt: ' + BASE_NAMES[baseName] + ')';
}
map.on('baselayerchange', (e) => {
  baseName = Object.keys(baseLayers).find((k) => baseLayers[k] === e.layer) || 'topo';
  try { localStorage.setItem(BASE_KEY, baseName); } catch (err) {}
  updateBaseBtn();
});
const BaseButton = L.Control.extend({
  options: { position: 'topright' },
  onAdd() {
    const b = L.DomUtil.create('button', 'legend-btn base-btn');
    b.type = 'button';
    L.DomEvent.disableClickPropagation(b);
    b.onclick = () => {
      let next = nextBase();
      if (!navigator.onLine) next = 'topo';   // offline gibt es nur die Topokarte
      if (next === baseName) { toast('Offline ist nur die Topokarte verfügbar.'); return; }
      setBase(next);
      map.fire('baselayerchange', { layer: baseLayers[next], name: next });
      toast(BASE_ICON[next] + ' ' + BASE_NAMES[next], 1500);
      // Ebenen-Auswahl synchron halten
      layerControl._update && layerControl._update();
    };
    return b;
  }
});
map.addControl(new BaseButton());
updateBaseBtn();
window.addEventListener('offline', () => {
  if (baseName !== 'topo') {
    const was = BASE_NAMES[baseName];
    setBase('topo'); map.fire('baselayerchange', { layer: topoBase }); layerControl._update();
    toast(`📴 Offline – zurück zur Topokarte (${was} braucht Internet)`);
  }
});

const $ = (id) => document.getElementById(id);
const trackLine = L.polyline([], { color: '#d6332a', weight: 5, opacity: 0.85 }).addTo(map);
// Positionspunkt mit Blickrichtungs-Kegel (wird in extras.js gedreht)
const posMarker = L.marker([0, 0], { icon: L.divIcon({ className: '', html: '<div class="pos-wrap"><div class="pos-cone"></div><div class="pos-marker"></div></div>', iconSize: [18, 18] }), interactive: false });
const accCircle = L.circle([0, 0], { radius: 0, weight: 1, color: '#1e7cf2', fillOpacity: 0.1 });
let routeLayer = null;
let targetMarker = null, targetLine = null, target = null;

/* ---------- Zustand ---------- */
let state = {
  running: false, paused: false,
  points: [],          // [lat, lng, ele, t]
  distance: 0,         // Meter dieser Tour
  activeMs: 0,         // Zeit ohne Pausen
  resumedAt: null,     // Zeitstempel letzter Start/Fortsetzen
  allTime: 0           // Meter aller Touren
};
let lastFix = null;    // letzter GPS-Fix (auch ohne Aufzeichnung)
let follow = true;
let wakeLock = null;

function save() {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(state)); } catch (e) {}
}
function load() {
  try {
    const s = JSON.parse(localStorage.getItem(STORE_KEY));
    if (s) state = Object.assign(state, s);
  } catch (e) {}
}

/* ---------- Geometrie ---------- */
function haversine(a, b) {
  const R = 6371000, toR = Math.PI / 180;
  const dLat = (b[0] - a[0]) * toR, dLng = (b[1] - a[1]) * toR;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * toR) * Math.cos(b[0] * toR) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
function bearing(a, b) {
  const toR = Math.PI / 180;
  const y = Math.sin((b[1] - a[1]) * toR) * Math.cos(b[0] * toR);
  const x = Math.cos(a[0] * toR) * Math.sin(b[0] * toR) - Math.sin(a[0] * toR) * Math.cos(b[0] * toR) * Math.cos((b[1] - a[1]) * toR);
  return (Math.atan2(y, x) / toR + 360) % 360;
}
const DIRS = ['N', 'NO', 'O', 'SO', 'S', 'SW', 'W', 'NW'];
const fmtKm = (m, d = 2) => (m / 1000).toFixed(d).replace('.', ',');
const fmtDist = (m) => m < 1000 ? Math.round(m) + ' m' : fmtKm(m, m < 10000 ? 2 : 1) + ' km';

/* ---------- Höhe ----------
   Browser liefern die GPS-Höhe je nach Gerät über dem Ellipsoid (Android: in Deutschland
   ca. 45–50 m zu hoch) oder über dem Meer (iPhone) – und mit ±10–30 m Messfehler.
   Lösung: Online gilt die Geländehöhe aus dem Copernicus-Höhenmodell (Open-Meteo).
   Dabei lernt die App die Abweichung des Handys (GPS − Gelände) und korrigiert damit
   die GPS-Höhe auch offline. */
const ELEV_KEY = 'outdoorNavi.elev.v1';
const elev = { samples: [], dem: null, smooth: null };   // dem: { lat, lng, h, t }
try { elev.samples = JSON.parse(localStorage.getItem(ELEV_KEY)) || []; } catch (e) {}
let elevBusy = false;
function elevOffset() {
  if (elev.samples.length < 2) return null;
  const s = elev.samples.slice().sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];   // Median = robust gegen Ausreißer
}
// GPS-Höhe (roh) -> Höhe über dem Meeresspiegel
function correctAlt(raw) {
  if (raw == null || isNaN(raw)) return null;
  const off = elevOffset();
  return off == null ? raw : raw - off;
}
async function lookupTerrain(lat, lng, rawAlt, altAcc) {
  if (elevBusy || !navigator.onLine) return;
  const d = elev.dem;
  if (d && haversine([d.lat, d.lng], [lat, lng]) < 40 && Date.now() - d.t < 5 * 60000) return;
  if (Date.now() - (elev.lastLookup || 0) < (window.powerSave ? 60000 : 8000)) return;   // höchstens alle 8 s (Sparmodus: 60 s)
  elev.lastLookup = Date.now();
  elevBusy = true;
  try {
    const j = await (await fetch(`https://api.open-meteo.com/v1/elevation?latitude=${lat.toFixed(5)}&longitude=${lng.toFixed(5)}`)).json();
    const h = j.elevation && j.elevation[0];
    if (h != null && isFinite(h)) {
      elev.dem = { lat, lng, h, t: Date.now() };
      // Abweichung nur aus guten Messungen lernen
      if (rawAlt != null && (altAcc == null || altAcc <= 25)) {
        elev.samples.push(Math.round((rawAlt - h) * 10) / 10);
        if (elev.samples.length > 25) elev.samples.shift();
        try { localStorage.setItem(ELEV_KEY, JSON.stringify(elev.samples)); } catch (e) {}
      }
      render();
    }
  } catch (e) { /* offline / Fehler: GPS-Höhe verwenden */ }
  elevBusy = false;
}
// Trackpunkte ohne Höhe (Handy liefert keine GPS-Höhe) gesammelt mit der Geländehöhe ergänzen –
// bis zu 100 Punkte je Abfrage, alle 10 s während der Aufzeichnung (funktioniert auch bei schneller Fahrt)
let fillBusy = false;
async function fillMissingElevations() {
  if (fillBusy || !navigator.onLine || !state.running) return;
  const missing = state.points.filter((p) => p[2] == null).slice(-100);
  if (!missing.length) return;
  fillBusy = true;
  try {
    const lat = missing.map((p) => p[0].toFixed(5)).join(','), lng = missing.map((p) => p[1].toFixed(5)).join(',');
    const j = await (await fetch(`https://api.open-meteo.com/v1/elevation?latitude=${lat}&longitude=${lng}`)).json();
    (j.elevation || []).forEach((h, i) => { if (h != null && isFinite(h)) missing[i][2] = Math.round(h * 10) / 10; });
    save();
  } catch (e) { /* beim nächsten Mal erneut */ }
  fillBusy = false;
}
setInterval(fillMissingElevations, 10000);

// Angezeigte Höhe: Gelände (online, in der Nähe) – sonst korrigierte, geglättete GPS-Höhe
function currentAltitude() {
  if (!lastFix) return null;
  const d = elev.dem;
  if (d && haversine([d.lat, d.lng], lastFix.p) < 60 && Date.now() - d.t < 10 * 60000) return { h: d.h, src: 'dem' };
  if (elev.smooth != null) return { h: elev.smooth, src: elevOffset() != null ? 'gps' : 'raw' };
  return null;
}
window.currentAltitude = currentAltitude;

/* ---------- GPS-Glättung (Kalman-Filter) ----------
   Jede Messung wird nach ihrer Genauigkeit gewichtet: ungenaue Punkte (großer ±-Wert)
   verschieben die Position wenig, genaue viel. Erlaubte Bewegung zwischen zwei Messungen
   richtet sich nach der Geschwindigkeit. Ergebnis: weniger Zacken im Track und weniger
   „Phantom-Kilometer“ beim Stehen. Nach > 60 s ohne Messung wird neu angesetzt. */
const kf = { lat: null, lng: null, v: 0, t: 0 };
function smoothFix(lat, lng, acc, t, speed) {
  const R = Math.max(acc, 3);
  if (kf.lat == null || t - kf.t > 60000 || R > 500) { Object.assign(kf, { lat, lng, v: R * R, t }); return [lat, lng]; }
  const dt = Math.max(0, (t - kf.t) / 1000);
  const q = Math.max(2, speed || 0);              // m/s: erwartete Bewegung
  kf.v += dt * q * q;
  const K = kf.v / (kf.v + R * R);                 // Gewicht der neuen Messung (0…1)
  const mPerDegLat = 111320, mPerDegLng = 111320 * Math.cos(lat * Math.PI / 180);
  // Sprünge deutlich über dem Möglichen (z. B. 3× Genauigkeit + Weg) nicht glätten, sondern übernehmen
  const jump = Math.hypot((lat - kf.lat) * mPerDegLat, (lng - kf.lng) * mPerDegLng);
  if (jump > 3 * R + dt * q * 3 + 50) { Object.assign(kf, { lat, lng, v: R * R, t }); return [lat, lng]; }
  kf.lat += K * (lat - kf.lat); kf.lng += K * (lng - kf.lng);
  kf.v = (1 - K) * kf.v; kf.t = t;
  return [kf.lat, kf.lng];
}

// Zoomstufe nach Geschwindigkeit (nur Motorrad/Auto, mit Schwelle gegen ständiges Hin und Her)
let autoZ = null;
function autoZoom(v) {
  if (!window.travel || !travel.cfg.motor || v == null) { autoZ = null; return null; }
  const kmh = v * 3.6;
  const want = kmh < 25 ? 17 : kmh < 55 ? 16 : kmh < 85 ? 15 : kmh < 115 ? 14 : 13;
  if (autoZ == null || Math.abs(want - autoZ) >= 1) autoZ = want;
  return autoZ;
}

/* ---------- GPS ---------- */
function onPosition(pos) {
  const c = pos.coords;
  // Akku-Sparmodus (power.js): höchstens alle 4 s eine Position verarbeiten
  if (window.powerSave && lastFix && pos.timestamp - lastFix.t < 4000) return;
  let alt = correctAlt(c.altitude);
  // Manche Handys liefern keine GPS-Höhe → Geländehöhe aus dem Höhenmodell (falls in der Nähe abgefragt)
  if (alt == null && elev.dem && haversine([elev.dem.lat, elev.dem.lng], [c.latitude, c.longitude]) < 100) alt = elev.dem.h;
  if (alt == null && c.accuracy <= 40) lookupTerrain(c.latitude, c.longitude, null, null);
  const [slat, slng] = smoothFix(c.latitude, c.longitude, c.accuracy, pos.timestamp, c.speed);
  const p = [+slat.toFixed(7), +slng.toFixed(7), alt != null ? Math.round(alt * 10) / 10 : null, pos.timestamp];
  const prev = lastFix;
  lastFix = { p, acc: c.accuracy, speed: c.speed, t: pos.timestamp, rawAlt: c.altitude,
    course: (c.heading != null && !isNaN(c.heading)) ? c.heading : null };
  if (alt != null) elev.smooth = elev.smooth == null ? alt : elev.smooth + 0.25 * (alt - elev.smooth);
  if (c.accuracy <= 30) lookupTerrain(c.latitude, c.longitude, c.altitude, c.altitudeAccuracy);

  // Momentangeschwindigkeit: GPS-Wert bevorzugen, sonst aus letzter Strecke berechnen
  let speed = (c.speed != null && !isNaN(c.speed)) ? c.speed : null;
  if (speed == null && prev && pos.timestamp > prev.t) {
    speed = haversine(prev.p, p) / ((pos.timestamp - prev.t) / 1000);
  }
  lastFix.speedCalc = (speed != null && c.accuracy <= MAX_ACCURACY_M) ? speed : 0;

  if (!map.hasLayer(posMarker)) { posMarker.addTo(map); accCircle.addTo(map); map.setView([p[0], p[1]], 15); }
  posMarker.setLatLng([p[0], p[1]]);
  accCircle.setLatLng([p[0], p[1]]).setRadius(c.accuracy);
  if (follow) {
    // Motorrad/Auto: Zoom nach Tempo – je schneller, desto weiter voraus sichtbar
    const z = autoZoom(lastFix.speedCalc);
    // bei „Fahrtrichtung oben“ liegt die Kartenmitte etwas vor dem Standort (rotate.js)
    const ctr = window.followCenter ? followCenter(p) : [p[0], p[1]];
    const anim = !window.powerSave;
    if (z && Math.abs(z - map.getZoom()) >= 1) map.setView(ctr, z, { animate: anim });
    else map.panTo(ctr, { animate: anim });
  }

  if (state.running && !state.paused && c.accuracy <= MAX_ACCURACY_M) {
    // Höchstgeschwindigkeit; unplausible GPS-Sprünge ignorieren
    // (zu Fuß/Rad über 150 km/h, mit Motorrad/Auto über 320 km/h)
    const vmax = window.travel ? travel.cfg.maxMs : 42;
    if (lastFix.speedCalc > (state.maxSpeed || 0) && lastFix.speedCalc < vmax) state.maxSpeed = lastFix.speedCalc;
    const last = state.points[state.points.length - 1];
    if (!last || state.gapNext) {
      // nach Pause: Strecke während der Pause nicht mitzählen; 5. Feld = Beginn eines neuen Abschnitts
      if (last) p.push(1);
      state.gapNext = false;
      state.points.push(p); trackLine.addLatLng([p[0], p[1]]);
    } else {
      const d = haversine(last, p);
      if (d >= Math.max(MIN_STEP_M, c.accuracy * 0.5)) {
        state.distance += d; state.allTime += d;
        state.points.push(p); trackLine.addLatLng([p[0], p[1]]);
        save();
      }
    }
  }
  updateNav();
  render();
}
function onPosError(err) {
  const denied = window.isIOS
    ? 'Standortzugriff verweigert – iPhone-Einstellungen → Datenschutz → Ortungsdienste → Safari-Websites → „Beim Verwenden“ + „Genauer Standort“.'
    : 'Standortzugriff verweigert – bitte in den Browser-Einstellungen erlauben.';
  const msg = { 1: denied, 2: 'Position nicht verfügbar.', 3: 'GPS-Zeitüberschreitung.' }[err.code] || err.message;
  toast(msg);
}
if ('geolocation' in navigator) {
  navigator.geolocation.watchPosition(onPosition, onPosError, { enableHighAccuracy: true, maximumAge: 1000, timeout: 20000 });
} else {
  toast('Dieses Gerät unterstützt kein GPS/Geolocation.');
}

/* ---------- Anzeige ---------- */
function activeMs() {
  return state.activeMs + (state.running && !state.paused && state.resumedAt ? Date.now() - state.resumedAt : 0);
}
function render() {
  const ms = activeMs();
  const now = (state.running && !state.paused && lastFix && Date.now() - lastFix.t < 10000) ? lastFix.speedCalc * 3.6 : 0;
  const avg = ms > 0 ? (state.distance / 1000) / (ms / 3600000) : 0;
  // Joggen: Pace (min/km) statt km/h
  const pace = window.travel && travel.mode === 'run';
  const fmtPace = (kmh) => { if (kmh < 2) return '–:––'; const s = Math.round(3600 / kmh); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
  document.body.classList.toggle('pace', !!pace);
  $('speedNow').textContent = pace ? fmtPace(now) : (now < 0.5 ? 0 : now).toFixed(1).replace('.', ',');
  $('speedAvg').textContent = pace ? fmtPace(avg) : avg.toFixed(1).replace('.', ',');
  $('speedNow').nextElementSibling.textContent = $('speedAvg').nextElementSibling.textContent = pace ? 'min/km' : 'km/h';
  $('distTotal').textContent = fmtKm(state.distance);
  $('distAll').textContent = fmtKm(state.allTime, 1);
  const s = Math.floor(ms / 1000);
  $('time').textContent = [s / 3600, (s % 3600) / 60, s % 60].map((v) => String(Math.floor(v)).padStart(2, '0')).join(':');
  if (lastFix) {
    const a = currentAltitude();
    // „≈“ = GPS-Höhe noch ohne Abgleich mit dem Höhenmodell (ungenau)
    $('alt').textContent = a ? (a.src === 'raw' ? '≈' : '') + Math.round(a.h) : '–';
    $('alt').title = a ? { dem: 'Geländehöhe (Höhenmodell)', gps: 'GPS-Höhe, korrigiert', raw: 'GPS-Höhe, noch nicht abgeglichen' }[a.src] : '';
    $('gpsAcc').textContent = '±' + Math.round(lastFix.acc) + ' m';
  }
  $('btnStart').hidden = state.running && !state.paused;
  $('btnStart').textContent = state.paused ? '▶ Weiter' : '▶ Start';
  $('btnPause').hidden = !state.running || state.paused;
  $('btnStop').hidden = !state.running;
  $('btnMode').hidden = state.running;   // während der Tour Platz für Pause/Stopp
}
setInterval(render, 1000);

/* ---------- Aufzeichnung ---------- */
$('btnStart').onclick = () => {
  if (!state.running) {
    // Vorherige Tour sichern, falls das noch nicht passiert ist
    if (state.points.length >= 2 && !state.savedId && window.saveTour) saveTour(JSON.parse(JSON.stringify(state)));
    const keepAll = state.allTime;
    state = { running: true, paused: false, points: [], distance: 0, activeMs: 0, maxSpeed: 0, startedAt: Date.now(), resumedAt: Date.now(), allTime: keepAll,
      mode: window.travel ? travel.mode : 'walk' };   // Fortbewegungsart der Tour
    trackLine.setLatLngs([]);
    toast('Aufzeichnung gestartet – Display nicht ausschalten, für die Tasche: ☰ → 🌙 Taschenmodus', 6000);
  } else {
    state.paused = false; state.resumedAt = Date.now(); state.gapNext = true;
    toast('Fortgesetzt');
  }
  follow = true; requestWakeLock(); save(); render();
  if (window.topTiles) topTiles.show();   // Statistik-Kacheln oben automatisch einblenden
  if (window.drawLiveProfile) drawLiveProfile();   // Höhenprofil-Zeile sofort zeigen
};
$('btnPause').onclick = () => {
  state.activeMs = activeMs(); state.paused = true; state.resumedAt = null;
  save(); render(); toast('Pausiert');
};
$('btnStop').onclick = () => {
  state.activeMs = activeMs(); state.running = false; state.paused = false; state.resumedAt = null;
  state.endedAt = Date.now();
  releaseWakeLock(); save(); render();
  if (state.points.length >= 2 && window.saveTour) {
    toast('Tour beendet: ' + fmtDist(state.distance) + ' – wird gespeichert…');
    saveTour(state).then((id) => { if (id) { state.savedId = id; save(); toast('Tour gespeichert – siehe ☰ → Meine Touren'); } });
  } else {
    toast('Tour beendet: ' + fmtDist(state.distance) + ' (zu kurz zum Speichern)');
  }
};

/* Bildschirm während der Aufzeichnung wach halten */
async function requestWakeLock() {
  try { if ('wakeLock' in navigator) wakeLock = await navigator.wakeLock.request('screen'); } catch (e) {}
}
function releaseWakeLock() { if (wakeLock) { wakeLock.release(); wakeLock = null; } }
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && state.running && !state.paused) requestWakeLock();
});

/* ---------- Karte folgen ---------- */
map.on('dragstart', () => { follow = false; });
$('btnCenter').onclick = () => {
  follow = true;
  if (lastFix) map.setView([lastFix.p[0], lastFix.p[1]], Math.max(map.getZoom(), 15));
  else toast('Noch keine GPS-Position…');
};

/* ---------- Navigation zu einem Ziel ---------- */
map.on('contextmenu', (e) => setTarget(e.latlng));
function setTarget(latlng) {
  target = [latlng.lat, latlng.lng];
  if (targetMarker) targetMarker.setLatLng(latlng);
  else targetMarker = L.marker(latlng, { draggable: true }).addTo(map).on('drag', (ev) => { target = [ev.latlng.lat, ev.latlng.lng]; updateNav(); });
  if (!targetLine) targetLine = L.polyline([], { color: '#b23a2e', dashArray: '6 8', weight: 3 }).addTo(map);
  $('navBox').hidden = false;
  updateNav();
}
function updateNav() {
  if (!target) return;
  if (!lastFix) { $('navDist').textContent = 'warte auf GPS'; return; }
  const me = lastFix.p;
  const d = haversine(me, target), b = bearing(me, target);
  const r = window.routeRemaining ? window.routeRemaining(me) : null;
  $('navDist').textContent = r
    ? fmtDist(r.remaining) + ' entlang Route' + (r.offRoute > 50 ? ' ⚠ ' + fmtDist(r.offRoute) + ' abseits' : '')
    : fmtDist(d);
  $('navDir').textContent = DIRS[Math.round(b / 45) % 8] + ' (' + Math.round(b) + '°)';
  // Nächster Abbiegehinweis (nur beim Folgen einer berechneten Route)
  const nx = r && r.next && r.offRoute <= 80 ? r.next : null;
  $('navTurn').hidden = !nx;
  $('navLabel').textContent = nx ? 'Nächster Hinweis' : 'Zum Ziel';
  if (nx) {
    $('navTurn').textContent = `${fmtDist(nx.dist)}: ${nx.text}` + (nx.then ? `, danach ${nx.then}` : '');
    $('navArrow').textContent = nx.arrow;
    $('navArrow').style.transform = 'none';
  } else {
    $('navArrow').textContent = '➤';
    // Pfeil zum Ziel bezogen auf den Bildschirm (Karte kann gedreht sein)
    $('navArrow').style.transform = 'rotate(' + (b - 90 + (map.getBearing ? map.getBearing() : 0)) + 'deg)';
  }
  targetLine.setLatLngs([[me[0], me[1]], target]);
  if (d < 20) toast('🎯 Ziel erreicht!');
}
$('navClear').onclick = () => {
  target = null; $('navBox').hidden = true;
  if (targetMarker) { map.removeLayer(targetMarker); targetMarker = null; }
  if (targetLine) { map.removeLayer(targetLine); targetLine = null; }
};

/* ---------- Menü: GPX ---------- */
$('btnMenu').onclick = () => { $('menu').hidden = !$('menu').hidden; if (!$('menu').hidden) renderErrors(); };
// Fehlerprotokoll unten im Menü (siehe index.html) – mit Knopf zum Löschen
function renderErrors() {
  let l = [];
  try { l = JSON.parse(localStorage.getItem('outdoorNavi.errors') || '[]'); } catch (e) {}
  const box = $('appErrors');
  box.hidden = !l.length;
  if (!l.length) return;
  box.innerHTML = '<b>Fehlerprotokoll</b> <small>(Screenshot hilft bei der Fehlersuche)</small><br>'
    + l.map((s) => s.replace(/[<>&]/g, '')).join('<br>') + '<br><button id="errClear" class="small-btn">Protokoll löschen</button>';
  $('errClear').onclick = () => { localStorage.removeItem('outdoorNavi.errors'); renderErrors(); };
}
map.on('click', () => { $('menu').hidden = true; });

$('btnGpxExport').onclick = () => {
  if (state.points.length < 2) return toast('Noch kein Track aufgezeichnet.');
  const pts = state.points.map((p) =>
    `<trkpt lat="${p[0].toFixed(7)}" lon="${p[1].toFixed(7)}">${p[2] != null ? `<ele>${p[2].toFixed(1)}</ele>` : ''}<time>${new Date(p[3]).toISOString()}</time></trkpt>`).join('\n      ');
  const gpx = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="Outdoor Navi" xmlns="http://www.topografix.com/GPX/1/1">
  <trk><name>Tour ${new Date(state.points[0][3]).toLocaleString('de-DE')}</name>
    <trkseg>
      ${pts}
    </trkseg>
  </trk>
</gpx>`;
  saveFile(new Blob([gpx], { type: 'application/gpx+xml' }),
    'tour-' + new Date(state.points[0][3]).toISOString().slice(0, 16).replace(/[:T]/g, '-') + '.gpx');
  $('menu').hidden = true;
};

$('gpxInput').onchange = async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  const xml = new DOMParser().parseFromString(await file.text(), 'application/xml');
  let nodes = [...xml.querySelectorAll('trkpt')];
  if (!nodes.length) nodes = [...xml.querySelectorAll('rtept')];
  if (!nodes.length) return toast('Keine Punkte in der GPX-Datei gefunden.');
  // Als gespeicherte Route übernehmen (route.js): navigierbar mit Abbiegehinweisen, auch offline
  if (window.importGpxRoute) {
    const pts = nodes.map((n) => {
      const ele = n.querySelector('ele');
      return [parseFloat(n.getAttribute('lat')), parseFloat(n.getAttribute('lon')), ele ? parseFloat(ele.textContent) : null];
    }).filter((p) => isFinite(p[0]) && isFinite(p[1]));
    const nameEl = xml.querySelector('trk > name, rte > name, metadata > name');
    const name = (nameEl && nameEl.textContent.trim()) || file.name.replace(/\.gpx$/i, '');
    $('menu').hidden = true; e.target.value = '';
    importGpxRoute(pts, name.slice(0, 80));
    return;
  }
  const latlngs = nodes.map((n) => [parseFloat(n.getAttribute('lat')), parseFloat(n.getAttribute('lon'))]);
  if (routeLayer) map.removeLayer(routeLayer);
  routeLayer = L.polyline(latlngs, { color: '#6a3fb5', weight: 5, opacity: 0.7 }).addTo(map);
  let len = 0; for (let i = 1; i < latlngs.length; i++) len += haversine(latlngs[i - 1], latlngs[i]);
  follow = false; map.fitBounds(routeLayer.getBounds(), { padding: [40, 40] });
  toast('Route geladen: ' + fmtDist(len));
  $('menu').hidden = true; e.target.value = '';
};
$('btnRouteClear').onclick = () => {
  if (routeLayer) { map.removeLayer(routeLayer); routeLayer = null; }
  // GPX-Routen liegen jetzt im Routenplaner → dort leeren (bleiben unter „Gespeicherte Routen“)
  else if (window.getPlannedRoute && getPlannedRoute().length) $('plClear').click();
  $('menu').hidden = true;
};
$('btnResetAll').onclick = () => {
  if (!confirm('Summe aller Touren auf 0 setzen?')) return;
  state.allTime = state.distance; save(); render(); $('menu').hidden = true;
};

/* ---------- Ton & Sprache freischalten ----------
   Handy-Browser erlauben Ton und Sprachausgabe erst nach einer Berührung.
   Beim ersten Tipp irgendwo in der App wird beides freigeschaltet – danach funktionieren
   Warnungen (Blitzer, Stau, Gebiete …) auch ohne „Route folgen“. */
let audioCtx = null;
function unlockAudio() {
  try { if (window.speechSynthesis) { const u = new SpeechSynthesisUtterance(' '); u.volume = 0; speechSynthesis.speak(u); } } catch (e) {}
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume();
  } catch (e) {}
  // Audio-Element für Warnungen über Musik (alertSound) einmal während der Berührung freigeben
  try {
    if (!window.isIOS && !duckAudio) {
      duckAudio = new Audio(makeWav(null, 0.05).url);
      const p = duckAudio.play(); if (p && p.catch) p.catch(() => {});
    }
  } catch (e) {}
}
['pointerdown', 'touchstart', 'keydown'].forEach((t) => document.addEventListener(t, unlockAudio, { once: true, capture: true, passive: true }));
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && audioCtx && audioCtx.state === 'suspended') audioCtx.resume().catch(() => {}); });
// Warnton: Folge von [Frequenz Hz, Dauer s]; Frequenz 0 = Pause
window.beep = function (pattern) {
  try {
    if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume();
    let t = audioCtx.currentTime + 0.02;
    (pattern || [[988, 0.14], [0, 0.07], [988, 0.14], [0, 0.07], [1319, 0.22]]).forEach(([f, d]) => {
      if (f) {
        const o = audioCtx.createOscillator(), g = audioCtx.createGain();
        o.type = 'sine'; o.frequency.value = f;
        g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.35, t + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, t + d);
        o.connect(g); g.connect(audioCtx.destination); o.start(t); o.stop(t + d + 0.02);
      }
      t += d;
    });
    return (t - audioCtx.currentTime) * 1000;   // Dauer in ms
  } catch (e) { return 0; }
};

/* ---------- Warnung über laufender Musik ----------
   Die Sprachausgabe des Browsers läuft auf Android einfach über die Musik (Spotify, YouTube Music …)
   und geht darin unter. Spielt Chrome dagegen einen kurzen Ton (< 5 s) über ein <audio>-Element ab,
   bittet es Android um „vorübergehenden Vorrang“ – die Musik wird so lange leiser gestellt.
   Darum: Warnton + Stille als eine kurze WAV-Datei (insgesamt 4,8 s); die Ansage läuft in der Stille. */
const DUCK_SEC = 4.8;
const duckCache = new Map();
function makeWav(pattern, totalSec) {
  const rate = 22050, n = Math.round(rate * totalSec);
  const buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
  const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); str(8, 'WAVE'); str(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, 'data'); v.setUint32(40, n * 2, true);
  let pos = 0;
  (pattern || []).forEach(([f, d]) => {
    const len = Math.round(d * rate), fade = Math.min(len / 4, rate * 0.015);
    for (let i = 0; i < len && pos < n; i++, pos++) {
      if (!f) continue;
      const env = Math.min(1, i / fade, (len - i) / fade);   // weiche Kanten, kein Knacken
      v.setInt16(44 + pos * 2, Math.round(Math.sin(2 * Math.PI * f * i / rate) * env * 0.9 * 32767), true);
    }
  });
  return { url: URL.createObjectURL(new Blob([buf], { type: 'audio/wav' })), toneMs: pos / rate * 1000 };
}
let duckAudio = null;
// Spielt den Warnton (pattern wie bei beep, null = nur Stille) und hält die Musik ca. 4,8 s leise.
// Rückgabe: Dauer des Tons in ms (danach die Ansage starten). Fällt bei Problemen auf beep() zurück.
window.alertSound = function (pattern) {
  const key = JSON.stringify(pattern || null);
  if (window.isIOS) return pattern ? beep(pattern) : 0;   // iPhone: <audio> würde die Musik ganz anhalten
  try {
    if (!duckCache.has(key)) duckCache.set(key, makeWav(pattern, DUCK_SEC));
    const w = duckCache.get(key);
    if (!duckAudio) duckAudio = new Audio();
    duckAudio.src = w.url; duckAudio.volume = 1;
    const p = duckAudio.play();
    if (p && p.catch) p.catch(() => { if (pattern) beep(pattern); });
    return w.toneMs;
  } catch (e) { return pattern ? beep(pattern) : 0; }
};
window.ALERT_TONE = [[988, 0.14], [0, 0.07], [988, 0.14], [0, 0.07], [1319, 0.22]];

/* ---------- Toast ---------- */
let toastTimer;
function toast(msg, ms) {
  const t = $('toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, ms || 3000);
}

/* ---------- Start ---------- */
load();
if (state.points.length) trackLine.setLatLngs(state.points.map((p) => [p[0], p[1]]));
if (state.running && !state.paused) { state.resumedAt = state.resumedAt || Date.now(); requestWakeLock(); }
render();

if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  // Knopf „App aktualisieren“: App-Speicher leeren (Kartenkacheln, Fotos und Touren bleiben) und frisch laden
  document.getElementById('btnUpdate').onclick = async () => {
    if (state.running && !confirm('Eine Aufzeichnung läuft. Trotzdem neu laden?')) return;
    try {
      for (const r of await navigator.serviceWorker.getRegistrations()) await r.unregister();
      for (const k of await caches.keys()) if (k.startsWith('outdoor-app')) await caches.delete(k);
      // Auch den Browser-Cache der eigenen Dateien auffrischen
      const own = [...document.querySelectorAll('script[src], link[rel=stylesheet]')]
        .map((n) => n.src || n.href).filter((u) => u.startsWith(location.origin));
      await Promise.all(['sw.js', ...own].map((u) => fetch(u, { cache: 'reload' }).catch(() => {})));
    } catch (e) { /* trotzdem neu laden */ }
    location.replace(location.pathname + '?v=' + Date.now());
  };
  // updateViaCache 'none': sw.js selbst immer frisch prüfen
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' })
    .then((reg) => reg.update()).catch(() => {});
  // Neue Version installiert -> Seite einmal neu laden, damit sie sofort sichtbar ist
  const hadController = !!navigator.serviceWorker.controller;
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || reloaded) return;
    // Während einer Aufzeichnung nicht stören – neue Version kommt beim nächsten Öffnen
    if (state.running) return;
    reloaded = true;
    location.reload();
  });
}
