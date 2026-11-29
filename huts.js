'use strict';
/* =========================================================
   Schutzhütten in Deutschland
   Daten: OpenStreetMap (amenity=shelter, tourism=alpine_hut,
   tourism=wilderness_hut), als Datei huts.json mitgeliefert
   (erzeugt mit update-huts.ps1) – dadurch schnell und offline.
   Anzeige als Hütten-Symbol: ab Zoom 9 Hütten, ab Zoom 12 auch alle Unterstände.
   ========================================================= */
(function () {
  const KEY = 'outdoorNavi.huts';
  const TYPES = {
    a: { label: 'Bewirtschaftete Hütte', color: '#b23a2e' },
    w: { label: 'Unbewirtschaftete Hütte (Selbstversorger)', color: '#7a4a1e' },
    s: { label: 'Schutzhütte / Unterstand', color: '#2f6b3a' }
  };
  const SHELTER = {
    weather_shelter: 'Wetterschutzhütte', basic_hut: 'Einfache Hütte (zum Übernachten geeignet)',
    lean_to: 'Offener Unterstand', rock_shelter: 'Felsüberhang', pavilion: 'Pavillon',
    picnic_shelter: 'Picknickhütte', wildlife_hide: 'Beobachtungsstand', gazebo: 'Pavillon'
  };
  window.hutTypes = TYPES;

  map.createPane('huts').style.zIndex = 610;   // über Track/Route, unter Fotos
  const canvas = L.canvas({ pane: 'huts', padding: 0.2 });
  const layer = L.layerGroup();
  let huts = null, grid = null, info = null, loading = null;

  // Räumlicher Index: Zellen von 0,1° für schnelle Ausschnitts-Abfragen
  function buildGrid(list) {
    const g = new Map();
    list.forEach((h, i) => {
      const k = Math.floor(h[0] * 10) + ':' + Math.floor(h[1] * 10);
      if (!g.has(k)) g.set(k, []);
      g.get(k).push(i);
    });
    return g;
  }
  function inBounds(b) {
    const out = [];
    for (let la = Math.floor(b.getSouth() * 10); la <= Math.floor(b.getNorth() * 10); la++) {
      for (let lo = Math.floor(b.getWest() * 10); lo <= Math.floor(b.getEast() * 10); lo++) {
        const cell = grid.get(la + ':' + lo);
        if (cell) cell.forEach((i) => out.push(huts[i]));
      }
    }
    return out;
  }

  function load() {
    if (!loading) {
      loading = fetch('huts.json').then((r) => r.json()).then((j) => {
        huts = j.huts; info = j; grid = buildGrid(huts);
        const lbl = document.querySelector('.huts-count');
        if (lbl) lbl.textContent = ' (' + j.count.toLocaleString('de-DE') + ')';
      }).catch(() => { loading = null; toast('Schutzhütten konnten nicht geladen werden'); });
    }
    return loading;
  }

  // Hütten-Symbol (Haus auf farbigem Quadrat); bei kleinem Zoom etwas kleiner
  function icon(h, small) {
    const t = TYPES[h[2]], s = small ? 20 : 24;
    return L.divIcon({
      className: '', iconSize: [s, s], iconAnchor: [s / 2, s / 2],
      html: `<div class="hut-icon${small ? ' small' : ''}" style="background:${t.color}"><svg viewBox="0 0 16 16" width="${small ? 12 : 14}" height="${small ? 12 : 14}"><path d="M2 8 8 2.5 14 8" fill="none" stroke="#fff" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/><path d="M4 7.5V13.5H12V7.5" fill="${h[2] === 's' ? 'none' : '#fff'}" stroke="#fff" stroke-width="1.8"/></svg></div>`
    });
  }
  // Dasselbe Symbol als Bild (für die Europa-Hütten aus den Vektorkacheln)
  function iconImage(type) {
    const t = TYPES[type];
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 24 24"><rect x="1" y="1" width="22" height="22" rx="5" fill="${t.color}" stroke="#fff" stroke-width="2"/><g transform="translate(5 5) scale(0.875)"><path d="M2 8 8 2.5 14 8" fill="none" stroke="#fff" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/><path d="M4 7.5V13.5H12V7.5" fill="${type === 's' ? 'none' : '#fff'}" stroke="#fff" stroke-width="1.8"/></g></svg>`;
    return L.icon({ iconUrl: 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg), iconSize: [24, 24], iconAnchor: [12, 12] });
  }

  function popupHtml(h) {
    const t = TYPES[h[2]];
    const name = h[3] || t.label;
    const sub = [h[3] ? t.label : '', SHELTER[h[4]] || ''].filter(Boolean).join(' · ');
    // Europa-Hütten (aus Kartenkacheln) haben keine OSM-ID → Link auf die Kartenposition
    const osmUrl = h[6] ? `https://www.openstreetmap.org/${{ n: 'node', w: 'way', r: 'relation' }[h[6][0]]}/${h[6].slice(1)}`
      : `https://www.openstreetmap.org/?mlat=${h[0].toFixed(5)}&mlon=${h[1].toFixed(5)}#map=17/${h[0].toFixed(5)}/${h[1].toFixed(5)}`;
    const dist = lastFix ? ' · ' + fmtDist(haversine(lastFix.p, [h[0], h[1]])) + ' entfernt' : '';
    return `<div class="hut-pop"><b>${name.replace(/</g, '&lt;')}</b>
      ${sub ? `<br><small>${sub}</small>` : ''}
      <br><small>${h[5] ? '⛰ ' + h[5] + ' m' : ''}${dist}</small>
      <div class="photo-actions" style="margin-top:8px">
        <button data-a="nav">🎯 Hinführen</button>
        <a class="osm-link" href="${osmUrl}" target="_blank" rel="noopener">Details (OSM)</a>
      </div></div>`;
  }

  function openHut(h, latlng) {
    const p = L.popup({ autoPanPaddingTopLeft: [10, 150], autoPanPaddingBottomRight: [10, 100] })
      .setLatLng(latlng).setContent(popupHtml(h)).openOn(map);
    const btn = p.getElement() && p.getElement().querySelector('[data-a=nav]');
    if (btn) btn.onclick = () => { map.closePopup(); setTarget(L.latLng(h[0], h[1])); };
  }

  // Nur Änderungen zeichnen: vorhandene Symbole bleiben stehen, neue kommen dazu,
  // herausgeschobene werden entfernt (statt bei jedem Verschieben alles neu aufzubauen → flüssiger)
  const shown = new Map();   // osm-id -> marker
  let shownSmall = null;
  function draw() {
    if (!map.hasLayer(layer) || !huts) return;
    const z = map.getZoom();
    if (z < 9) { layer.clearLayers(); shown.clear(); return; }
    // Immer als Hütten-Symbol (keine gefüllten Kreise).
    // Zoom 9–11: nur echte Hütten (bewirtschaftet/Selbstversorger, kleines Symbol) –
    // die vielen Unterstände erst ab Zoom 12, sonst wäre die Karte zugedeckt.
    const small = z < 12;
    if (small !== shownSmall) { layer.clearLayers(); shown.clear(); shownSmall = small; }   // Symbolgröße gewechselt
    let list = inBounds(map.getBounds().pad(0.15));
    if (small) list = list.filter((h) => h[2] !== 's');
    const want = new Set(list.map((h) => h[6]));
    shown.forEach((m, id) => { if (!want.has(id)) { layer.removeLayer(m); shown.delete(id); } });
    list.forEach((h) => {
      if (shown.has(h[6])) return;
      const m = L.marker([h[0], h[1]], { icon: icon(h, small), pane: 'huts', title: h[3] || TYPES[h[2]].label });
      m.on('click', (e) => { L.DomEvent.stop(e); openHut(h, m.getLatLng()); });
      layer.addLayer(m); shown.set(h[6], m);
    });
  }

  /* ---------- Hütten im übrigen Europa ----------
     Quelle: die Kartenkacheln von OpenFreeMap (OpenStreetMap), Ebene „poi“ – dieselben Kacheln wie
     für die Sperrgebiete. Enthalten Hütten (alpine_hut) und Schutzhütten (shelter), aber nur in der
     höchsten Detailstufe → Anzeige ab Zoom 14. In Deutschland liegen sie unter den eigenen Symbolen. */
  map.createPane('huts-eu').style.zIndex = 605;
  // VectorGrid 1.3 ruft eine in Leaflet 1.9 entfernte Funktion auf → harmloser Ersatz gegen Fehlermeldungen
  if (!L.DomEvent.fakeStop) L.DomEvent.fakeStop = function () {};
  let euLayer = null;
  const EU_STYLE = {
    alpine_hut: { icon: iconImage('a'), radius: 12 },
    shelter: { icon: iconImage('s'), radius: 12 }
  };
  const euKind = (p) => (p.class === 'lodging' && p.subclass === 'alpine_hut') ? 'alpine_hut' : (p.class === 'shelter' ? 'shelter' : null);
  async function makeEuLayer() {
    if (euLayer) return euLayer;
    const tj = await (await fetch('https://tiles.openfreemap.org/planet')).json();
    const styles = {};
    (tj.vector_layers || []).forEach((l) => { styles[l.id] = []; });
    styles.poi = (p) => { const k = euKind(p); return k ? EU_STYLE[k] : []; };
    euLayer = L.vectorGrid.protobuf(tj.tiles[0], {
      rendererFactory: L.canvas.tile, vectorTileLayerStyles: styles, pane: 'huts-eu',
      // interactive: nötig, damit die Bibliothek die Punkte je Kachel aufbewahrt (für die Treffer-Prüfung unten)
      interactive: true, minZoom: 14, maxNativeZoom: 14, maxZoom: 19,
      // eindeutige Kennung je Punkt – nur dann legt die Bibliothek die Punkte je Kachel ab
      getFeatureId: (() => { let n = 0; return () => ++n; })()
    });
    window.hutsEuLayer = euLayer;
    return euLayer;
  }
  // Antippen: nächsten Hüttenpunkt in den geladenen Kacheln suchen (eigene Treffer-Prüfung –
  // die Klick-Erkennung der Vektorkachel-Bibliothek funktioniert mit Punkten nicht zuverlässig)
  map.on('click', (e) => {
    if (!euLayer || !map.hasLayer(euLayer) || map.getZoom() < 14 || window.plannerOpen || window.photoPlacing) return;
    const tz = 14, ts = 256;
    const pt = map.project(e.latlng, tz);
    const tol = 14 / Math.pow(2, map.getZoom() - tz);   // ca. 14 Bildschirm-Pixel
    let best = null, bestD = tol;
    Object.entries(euLayer._vectorTiles || {}).forEach(([key, vt]) => {
      const [x, y, z] = key.split(':').map(Number);
      if (z !== tz || !vt._features) return;
      Object.values(vt._features).forEach((f) => {
        const s = f.feature, k = f.layerName === 'poi' && s && s._point && euKind(s.properties || {});
        if (!k) return;
        const d = Math.hypot(x * ts + s._point.x - pt.x, y * ts + s._point.y - pt.y);
        if (d < bestD) { bestD = d; best = { s, k, x, y }; }
      });
    });
    if (!best) return;
    window.hutClickAt = Date.now();
    const ll = map.unproject([best.x * ts + best.s._point.x, best.y * ts + best.s._point.y], tz);
    const p = best.s.properties || {};
    openHut([ll.lat, ll.lng, best.k === 'alpine_hut' ? 'a' : 's', p.name_de || p.name || '', '', '', null], ll);
  });
  async function syncEu() {
    try {
      const l = await makeEuLayer();
      if (map.hasLayer(layer) && !map.hasLayer(l)) l.addTo(map);
      if (!map.hasLayer(layer) && map.hasLayer(l)) map.removeLayer(l);
    } catch (e) { /* offline: nur deutsche Hütten */ }
  }

  layerControl.addOverlay(layer, '<span class="hut-dot"></span>Schutzhütten<span class="huts-count"></span>');
  map.on('layeradd layerremove', (e) => { if (e.layer === layer) syncEu(); });
  map.on('moveend zoomend', draw);
  map.on('overlayadd overlayremove', (e) => {
    if (e.layer !== layer) return;
    const on = e.type === 'overlayadd';
    try { localStorage.setItem(KEY, on ? '1' : '0'); } catch (err) {}
    if (on) {
      load().then(draw);
      if (map.getZoom() < 9) toast('Schutzhütten erscheinen ab Zoomstufe 9 – bitte hineinzoomen');
    }
  });

  // Standardmäßig eingeschaltet
  let on = true;
  try { on = localStorage.getItem(KEY) !== '0'; } catch (e) {}
  if (on) { layer.addTo(map); load().then(draw); }
})();
