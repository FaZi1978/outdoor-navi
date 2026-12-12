// Service Worker: macht die App offline nutzbar
// - App-Dateien + Bibliotheken: sofort aus dem Cache, im Hintergrund aktualisieren
// - Kartenkacheln: Cache zuerst (auch die per „Offline-Karten“ geladenen), sonst Netz
const APP_CACHE = 'outdoor-app-v67';
const TILE_CACHE = 'outdoor-tiles-v2';     // muss zu offline.js passen
const LEAFLET = 'https://unpkg.com/leaflet@1.9.4/dist/';
const APP_FILES = [
  './', './index.html', './style.css', './app.js', './ios.js', './mode.js', './wdpa.js', './route.js', './brouter-car-fast.brf', './brouter-car-eco.brf', './traffic.js', './blitzer.js', './blitzer.json', './pois.js', './photos.js', './legend.js',
  './military.js', './offline.js', './pressure.js', './tours.js', './huts.js', './huts.json', './weather.js', './fire.js', './motobans.js', './motobans.json', './pocket.js', './fitness.js', './sport.js', './hr.js', './power.js', './backup.js', './sos.js', './extras.js', './display.js', './rotate.js', './lean.js', './speedlimit.js', './tiles.js', './areas.js', './manifest.json', './icon.svg',
  './icon-192.png', './icon-512.png', './apple-touch-icon.png',
  LEAFLET + 'leaflet.css', LEAFLET + 'leaflet.js',
  LEAFLET + 'images/marker-icon.png', LEAFLET + 'images/marker-icon-2x.png', LEAFLET + 'images/marker-shadow.png',
  LEAFLET + 'images/layers.png', LEAFLET + 'images/layers-2x.png',
  'https://unpkg.com/leaflet.vectorgrid@1.3.0/dist/Leaflet.VectorGrid.bundled.js',
  'https://unpkg.com/leaflet-rotate@0.2.8/dist/leaflet-rotate.js',
  'https://cdn.jsdelivr.net/npm/exifr@7.1.3/dist/full.umd.js'
];

self.addEventListener('install', (e) => {
  // Einzeln laden, damit eine nicht erreichbare Datei nicht die ganze Installation scheitern lässt
  e.waitUntil(caches.open(APP_CACHE)
    // cache: 'reload' = am Browser-Cache vorbei direkt vom Server (sonst landen alte Dateien im neuen Cache)
    .then((c) => Promise.all(APP_FILES.map((u) => c.add(new Request(u, { cache: 'reload' })).catch(() => {}))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== APP_CACHE && k !== TILE_CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

const isTile = (url) => url.hostname.endsWith('tile.opentopomap.org')
  || url.hostname === 'tile.openstreetmap.org'   // nur beim Ansehen zwischengespeichert, nie per Offline-Download
  || (url.hostname === 'geodienste.bfn.de' && !/GetFeatureInfo/i.test(url.search))   // Info-Abfragen nicht cachen
  || (url.hostname === 'data-gis.unep-wcmc.org' && url.pathname.endsWith('/export'))   // Schutzgebiete Europa (Bilder)
  || (url.hostname === 'tiles.openfreemap.org' && url.pathname.endsWith('.pbf'))
  || (url.hostname === 'opentopomap.org' && url.pathname.startsWith('/img/legende/'));
const isApp = (url) => url.origin === self.location.origin || url.hostname === 'unpkg.com' || url.hostname === 'cdn.jsdelivr.net';

self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);

  if (url.hostname === 'tiles.openfreemap.org' && !url.pathname.endsWith('.pbf')) {
    // TileJSON der Sperrgebiete: Netz zuerst (Version ändert sich), offline aus dem Cache
    e.respondWith(fetch(e.request).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(TILE_CACHE).then((c) => c.put(e.request.url, copy)); }
      return res;
    }).catch(() => caches.match(e.request.url, { ignoreVary: true })));

  } else if (isTile(url)) {
    e.respondWith(caches.open(TILE_CACHE).then(async (c) => {
      const hit = await c.match(e.request.url, { ignoreVary: true });
      if (hit) return hit;
      const res = await fetch(e.request);
      if (res.ok) c.put(e.request.url, res.clone());
      return res;
    }));

  } else if (isApp(url)) {
    // Stale-while-revalidate: sofort antworten (wichtig bei schlechtem Empfang), danach aktualisieren
    e.respondWith(caches.open(APP_CACHE).then(async (c) => {
      const key = e.request.mode === 'navigate' ? './index.html' : e.request;
      const hit = await c.match(key, { ignoreSearch: e.request.mode === 'navigate' });
      // Eigene Dateien beim Server nachfragen (no-cache), nicht aus dem Browser-Cache
      const req = url.origin === self.location.origin ? fetch(url.href, { cache: 'no-cache' }) : fetch(e.request);
      const net = req.then((res) => {
        if (res.ok) c.put(e.request.mode === 'navigate' ? './index.html' : e.request, res.clone());
        return res;
      }).catch(() => hit);
      if (hit) { e.waitUntil(net.catch(() => {})); return hit; }
      return net;
    }));
  }
});
