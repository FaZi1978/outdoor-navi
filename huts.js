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

  // Zoomfähiges Hütten-Symbol: wächst mit der Zoomstufe (Zoom 9: 14 px … ab Zoom 16: 34 px)
  const SIZE = { 9: 14, 10: 16, 11: 18, 12: 20, 13: 23, 14: 26, 15: 30 };
  const symSize = (z) => SIZE[z] || (z < 9 ? 14 : 34);
  const iconCache = {};
  function icon(h, z) {
    const s = symSize(z), key = h[2] + s;
    if (iconCache[key]) return iconCache[key];
    const t = TYPES[h[2]], inner = Math.round(s * 0.6), r = Math.max(3, Math.round(s / 4));
    return (iconCache[key] = L.divIcon({
      className: '', iconSize: [s, s], iconAnchor: [s / 2, s / 2],
      html: `<div class="hut-icon" style="background:${t.color};width:${s}px;height:${s}px;border-radius:${r}px;border-width:${s < 18 ? 1.5 : 2}px"><svg viewBox="0 0 16 16" width="${inner}" height="${inner}"><path d="M2 8 8 2.5 14 8" fill="none" stroke="#fff" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/><path d="M4 7.5V13.5H12V7.5" fill="${h[2] === 's' ? 'none' : '#fff'}" stroke="#fff" stroke-width="1.8"/></svg></div>`
    }));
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
      <div class="hut-photos" data-a="photos"></div>
      <div class="hut-photo-btns">
        <label class="filebtn">📷 Foto aufnehmen<input type="file" accept="image/*" capture="environment" data-a="cam" hidden></label>
        <label class="filebtn">🖼 Aus Galerie<input type="file" accept="image/*,.heic,.heif" multiple data-a="gal" hidden></label>
      </div>
      <div class="photo-actions" style="margin-top:8px">
        <button data-a="nav">🎯 Hinführen</button>
        <a class="osm-link" href="${osmUrl}" target="_blank" rel="noopener">Details (OSM)</a>
      </div>
      <button class="hut-del" data-a="del">🗑 Hütte von der Karte entfernen</button></div>`;
  }

  /* ---------- Fotos einer Hütte ---------- */
  const thumbUrls = [];
  async function renderHutPhotos(h, box) {
    thumbUrls.splice(0).forEach((u) => URL.revokeObjectURL(u));
    if (!box || !window.photoStore) return;
    const id = hutId(h);
    let list = [];
    try { list = (await photoStore.all()).filter((p) => p.hutId === id).sort((a, b) => (a.taken || 0) - (b.taken || 0)); } catch (e) {}
    if (!list.length) { box.innerHTML = '<small class="hut-nophoto">Noch keine Fotos von dieser Hütte.</small>'; return; }
    box.innerHTML = list.map((p) => {
      const u = URL.createObjectURL(p.thumb); thumbUrls.push(u);
      return `<span class="hut-thumb"><img src="${u}" data-pid="${p.id}" alt="" title="Antippen zum Vergrößern"><button data-del="${p.id}" title="Foto löschen">✕</button></span>`;
    }).join('');
    const ids = list.map((p) => p.id);
    box.querySelectorAll('img[data-pid]').forEach((img) => { img.onclick = () => photoStore.openViewer(img.dataset.pid, ids); });
    box.querySelectorAll('button[data-del]').forEach((b) => {
      b.onclick = async () => {
        if (!confirm('Foto aus der App löschen? (Das Original auf deinem Gerät bleibt erhalten.)')) return;
        await photoStore.remove(b.dataset.del);
        renderHutPhotos(h, box);
      };
    });
    // Fenster nach dem Laden der Bilder neu ausrichten (nur Größe/Lage – update() würde den Inhalt neu aufbauen)
    setTimeout(() => {
      if (!curPopup || !curPopup.isOpen()) return;
      try { curPopup._updateLayout(); curPopup._updatePosition(); curPopup._adjustPan(); } catch (e) {}
    }, 80);
  }

  let curPopup = null;
  function openHut(h, latlng) {
    const p = L.popup({ autoPanPaddingTopLeft: [10, 150], autoPanPaddingBottomRight: [10, 100], maxWidth: 300, minWidth: 230 })
      .setLatLng(latlng).setContent(popupHtml(h)).openOn(map);
    curPopup = p;
    const el = p.getElement();
    if (!el) return;
    const btn = el.querySelector('[data-a=nav]');
    if (btn) btn.onclick = () => { map.closePopup(); setTarget(L.latLng(h[0], h[1])); };
    const del = el.querySelector('[data-a=del]');
    if (del) del.onclick = () => {
      if (!confirm(`„${h[3] || TYPES[h[2]].label}“ von der Karte entfernen?\n\nDie Hütte wird nur in deiner App ausgeblendet. Wiederherstellen: ☰ → „Entfernte Hütten wieder zeigen“.`)) return;
      hidden.add(hutId(h)); saveHidden();
      map.closePopup();
      draw();
      toast('Hütte entfernt – rückgängig: ☰ → Entfernte Hütten wieder zeigen', 5000);
    };
    const box = el.querySelector('[data-a=photos]');
    renderHutPhotos(h, box);
    // Fotos aufnehmen / auswählen → fest dieser Hütte zugeordnet, Position = Hütte
    el.querySelectorAll('input[data-a=cam], input[data-a=gal]').forEach((inp) => {
      inp.onchange = async (e) => {
        const files = [...e.target.files]; e.target.value = '';
        if (!files.length) return;
        box.innerHTML = '<small class="hut-nophoto">Foto wird gespeichert…</small>';
        await photoStore.import(files, inp.dataset.a === 'cam', { hutId: hutId(h), at: [h[0], h[1]] });
        renderHutPhotos(h, box);
      };
    });
  }

  // Nur Änderungen zeichnen: vorhandene Symbole bleiben stehen, neue kommen dazu,
  // herausgeschobene werden entfernt (statt bei jedem Verschieben alles neu aufzubauen → flüssiger)
  const shown = new Map();   // id -> marker
  let shownZoom = null;
  const hutId = (h) => h[6] || h[7];   // OSM-ID (Deutschland) bzw. Kennung aus den Kartenkacheln (Europa)

  /* ---------- Vom Nutzer entfernte Hütten (nur lokal ausgeblendet) ---------- */
  const HIDDEN_KEY = 'outdoorNavi.hutsHidden';
  let hidden = new Set();
  try { hidden = new Set(JSON.parse(localStorage.getItem(HIDDEN_KEY)) || []); } catch (e) {}
  function saveHidden() {
    try { localStorage.setItem(HIDDEN_KEY, JSON.stringify([...hidden])); } catch (e) {}
    renderRestoreBtn();
  }
  function renderRestoreBtn() {
    const b = document.getElementById('btnHutsRestore');
    if (!b) return;
    b.hidden = !hidden.size;
    b.textContent = `🏠 Entfernte Hütten wieder zeigen (${hidden.size})`;
  }
  document.getElementById('btnHutsRestore').onclick = () => {
    if (!confirm(`${hidden.size} entfernte Hütte(n) wieder auf der Karte zeigen?`)) return;
    hidden.clear(); saveHidden();
    document.getElementById('menu').hidden = true;
    draw();
    toast('Alle entfernten Hütten werden wieder gezeigt');
  };
  renderRestoreBtn();
  function draw() {
    if (!map.hasLayer(layer) || !huts) return;
    const z = map.getZoom();
    if (z < 9) { layer.clearLayers(); shown.clear(); return; }
    // Nur das zoomfähige Hütten-Symbol. Zoom 9–11: nur echte Hütten (bewirtschaftet/Selbstversorger) –
    // die vielen Unterstände erst ab Zoom 12, sonst wäre die Karte zugedeckt.
    if (z !== shownZoom) {   // andere Zoomstufe → Symbolgröße anpassen
      shown.forEach((m) => m.setIcon(icon(m._hut, z)));
      shownZoom = z;
    }
    const b = map.getBounds().pad(0.15);
    let list = inBounds(b);
    if (z >= 14) list = list.concat(euInBounds(b));
    if (z < 12) list = list.filter((h) => h[2] !== 's');
    if (hidden.size) list = list.filter((h) => !hidden.has(hutId(h)));
    const want = new Set(list.map(hutId));
    shown.forEach((m, id) => { if (!want.has(id)) { layer.removeLayer(m); shown.delete(id); } });
    list.forEach((h) => {
      const id = hutId(h);
      if (shown.has(id)) return;
      const m = L.marker([h[0], h[1]], { icon: icon(h, z), pane: 'huts', title: h[3] || TYPES[h[2]].label });
      m._hut = h;
      m.on('click', (e) => { L.DomEvent.stop(e); openHut(h, m.getLatLng()); });
      layer.addLayer(m); shown.set(id, m);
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
  // Die Kacheln selbst zeichnen nichts Sichtbares (unsichtbarer Mini-Punkt) – sie liefern nur die Positionen;
  // angezeigt wird dasselbe zoomfähige Hütten-Symbol wie in Deutschland.
  const EU_STYLE = { radius: 0.1, stroke: false, fill: false, opacity: 0, fillOpacity: 0 };
  const euKind = (p) => (p.class === 'lodging' && p.subclass === 'alpine_hut') ? 'alpine_hut' : (p.class === 'shelter' ? 'shelter' : null);
  const euHuts = new Map();   // Kennung -> Hütte im gleichen Format wie huts.json (+ [7] = Kennung)
  // Positionen aus den geladenen Kacheln einsammeln (doppelte Einträge an Kachelrändern zusammenfassen,
  // Hütten, die es in der deutschen Liste schon gibt, auslassen)
  function collectEu() {
    if (!euLayer) return;
    Object.entries(euLayer._vectorTiles || {}).forEach(([key, vt]) => {
      const [x, y, tz] = key.split(':').map(Number);
      Object.values(vt._features || {}).forEach((f) => {
        const s = f.feature, k = f.layerName === 'poi' && s && s._point && euKind(s.properties || {});
        if (!k) return;
        const ll = map.unproject([x * 256 + s._point.x, y * 256 + s._point.y], tz);
        const p = s.properties || {};
        const id = 'eu:' + ll.lat.toFixed(4) + ',' + ll.lng.toFixed(4);
        if (euHuts.has(id)) return;
        if (grid && inBounds(L.latLngBounds([ll.lat - 0.0008, ll.lng - 0.0012], [ll.lat + 0.0008, ll.lng + 0.0012]))
          .some((h) => haversine([h[0], h[1]], [ll.lat, ll.lng]) < 80)) return;   // schon in huts.json
        euHuts.set(id, [ll.lat, ll.lng, k === 'alpine_hut' ? 'a' : 's', p.name_de || p.name || '', '', '', null, id]);
      });
    });
  }
  const euInBounds = (b) => [...euHuts.values()].filter((h) => b.contains([h[0], h[1]]));
  async function makeEuLayer() {
    if (euLayer) return euLayer;
    const tj = await (await fetch('https://tiles.openfreemap.org/planet')).json();
    const styles = {};
    (tj.vector_layers || []).forEach((l) => { styles[l.id] = []; });
    styles.poi = (p) => (euKind(p) ? EU_STYLE : []);
    euLayer = L.vectorGrid.protobuf(tj.tiles[0], {
      rendererFactory: L.canvas.tile, vectorTileLayerStyles: styles, pane: 'huts-eu',
      // interactive: nötig, damit die Bibliothek die Punkte je Kachel aufbewahrt (für die Treffer-Prüfung unten)
      interactive: true, minZoom: 14, maxNativeZoom: 14, maxZoom: 19,
      // eindeutige Kennung je Punkt – nur dann legt die Bibliothek die Punkte je Kachel ab
      getFeatureId: (() => { let n = 0; return () => ++n; })()
    });
    window.hutsEuLayer = euLayer;
    // Sobald Kacheln geladen sind: Hütten einsammeln und als Symbole zeichnen
    euLayer.on('load', () => { collectEu(); draw(); });
    return euLayer;
  }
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
