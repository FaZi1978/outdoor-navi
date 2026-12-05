'use strict';
/* =========================================================
   Feste Blitzer (OpenStreetMap: highway=speed_camera), Europa,
   mitgeliefert als blitzer.json (erzeugt mit update-blitzer.ps1).
   - Ebene „📸 Blitzer (fest)“ in der Ebenen-Auswahl (ein/aus, wird gemerkt)
   - Annäherungswarnung: eigener Schalter im Menü. Rechtlicher Hinweis:
     In Deutschland verbietet § 23 Abs. 1c StVO dem Fahrer die Nutzung
     während der Fahrt; in der Schweiz und in Österreich ebenfalls verboten.
   Mobile Blitzer sind nicht enthalten.
   ========================================================= */
(function () {
  const WARN_KEY = 'outdoorNavi.blitzerWarn';
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  map.createPane('blitzer').style.zIndex = 615;
  const layer = L.layerGroup();
  layerControl.addOverlay(layer, '📸 Blitzer (fest)');
  let cams = null, grid = null, info = null, loading = null;

  function load() {
    if (!loading) {
      loading = fetch('blitzer.json').then((r) => (r.ok ? r.json() : null)).then((j) => {
        info = j; cams = j ? j.cams : []; grid = new Map();
        cams.forEach((c, i) => {
          const k = Math.floor(c[0] * 10) + ':' + Math.floor(c[1] * 10);
          if (!grid.has(k)) grid.set(k, []);
          grid.get(k).push(i);
        });
      }).catch(() => { cams = []; grid = new Map(); });
    }
    return loading;
  }
  function inBounds(s, w, n, e) {
    const out = [];
    for (let la = Math.floor(s * 10); la <= Math.floor(n * 10); la++)
      for (let lo = Math.floor(w * 10); lo <= Math.floor(e * 10); lo++)
        (grid.get(la + ':' + lo) || []).forEach((i) => out.push(cams[i]));
    return out;
  }
  const speedOf = (c) => (/^\d+$/.test(c[2]) ? c[2] : '');

  /* ---------- Karte (ab Zoom 11; nur Änderungen zeichnen) ---------- */
  const shown = new Map();
  const icon = (c) => L.divIcon({
    className: '', iconSize: [26, 26], iconAnchor: [13, 13],
    html: `<div class="bz-icon">📸${speedOf(c) ? `<span>${speedOf(c)}</span>` : ''}</div>`
  });
  function draw() {
    if (!map.hasLayer(layer) || !cams) return;
    if (map.getZoom() < 11) { layer.clearLayers(); shown.clear(); return; }
    const b = map.getBounds().pad(0.15);
    const list = inBounds(b.getSouth(), b.getWest(), b.getNorth(), b.getEast());
    const want = new Set(list.map((c) => c[4]));
    shown.forEach((m, id) => { if (!want.has(id)) { layer.removeLayer(m); shown.delete(id); } });
    list.forEach((c) => {
      if (shown.has(c[4])) return;
      const m = L.marker([c[0], c[1]], { icon: icon(c), pane: 'blitzer', title: 'Blitzer' + (speedOf(c) ? ' ' + speedOf(c) + ' km/h' : '') });
      m.on('click', (e) => {
        L.DomEvent.stop(e);
        L.popup({ className: 'area-pop', maxWidth: 260, autoPanPaddingTopLeft: [10, 160], autoPanPaddingBottomRight: [10, 100] })
          .setLatLng(m.getLatLng()).setContent(`<div class="tr-pop">
            <div class="ai-kind"><span class="ai-dot" style="background:#37474f"></span>Fester Blitzer</div>
            <b>${speedOf(c) ? 'Tempo ' + speedOf(c) + ' km/h' : (c[2] ? esc(c[2]) : 'Tempo unbekannt')}</b>
            ${c[3] ? `<small>Messrichtung: ${esc(c[3])}${/^\d+$/.test(c[3]) ? '°' : ''}</small>` : ''}
            <small>Quelle: OpenStreetMap (Stand ${info ? esc(info.date) : '–'}) · ohne Gewähr</small>
            <a href="https://www.openstreetmap.org/node/${encodeURIComponent(c[4])}" target="_blank" rel="noopener">In OpenStreetMap ansehen ↗</a>
          </div>`).openOn(map);
      });
      layer.addLayer(m); shown.set(c[4], m);
    });
  }
  map.on('moveend zoomend', draw);
  map.on('layeradd', (e) => { if (e.layer === layer) load().then(draw); });
  if (overlayWanted('blitzer', false)) layer.addTo(map);
  trackOverlay(layer, 'blitzer');

  /* ---------- Annäherungswarnung (eigener Schalter) ---------- */
  let warnOn = false;
  try { warnOn = localStorage.getItem(WARN_KEY) === '1'; } catch (e) {}
  const btn = document.getElementById('btnBlitzWarn');
  function renderBtn() {
    btn.textContent = '📸 Blitzer-Warnung: ' + (warnOn ? 'an' : 'aus');
    btn.classList.toggle('on', warnOn);
  }
  btn.onclick = () => {
    if (!warnOn && !confirm('Blitzer-Warnung einschalten?\n\nRechtlicher Hinweis: In Deutschland ist dem Fahrer die Nutzung von Blitzer-Warnern während der Fahrt verboten (§ 23 Abs. 1c StVO: 75 € und 1 Punkt). In Österreich und der Schweiz ist sie ebenfalls verboten.\n\nEnthalten sind nur feste Blitzer aus OpenStreetMap – ohne Gewähr.')) return;
    warnOn = !warnOn;
    try { localStorage.setItem(WARN_KEY, warnOn ? '1' : '0'); } catch (e) {}
    renderBtn();
    if (warnOn) load();
    toast(warnOn ? '📸 Blitzer-Warnung an' : 'Blitzer-Warnung aus');
  };
  renderBtn();
  if (warnOn) load();

  // Fahrtrichtung aus GPS (Kurs) bzw. aus den letzten Positionen
  let ref = null, heading = null;
  const warned = new Map();   // Blitzer-ID -> Zeitpunkt der Warnung
  function say(text) {
    try {
      if (!window.speechSynthesis) return;
      speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text); u.lang = 'de-DE'; u.volume = 1; speechSynthesis.speak(u);
    } catch (e) {}
  }
  setInterval(() => {
    if (!warnOn || !cams || !lastFix || Date.now() - lastFix.t > 10000) return;
    const p = lastFix.p, v = lastFix.speedCalc || 0;
    if (!ref) ref = p;
    if (haversine(ref, p) >= 15) { heading = bearing(ref, p); ref = p; }
    if (lastFix.course != null && v > 3) heading = lastFix.course;
    if (v < 5 || heading == null) return;                       // erst ab ca. 18 km/h, mit bekannter Richtung
    const range = Math.min(700, Math.max(250, v * 14));         // ca. 14 Sekunden Vorlauf
    const d = range / 111000;
    inBounds(p[0] - d, p[1] - d * 1.6, p[0] + d, p[1] + d * 1.6).forEach((c) => {
      const dist = haversine(p, [c[0], c[1]]);
      if (dist > range) return;
      const b = bearing(p, [c[0], c[1]]);
      if (Math.abs(((b - heading + 540) % 360) - 180) > 30) return;   // nicht voraus
      if (/^\d+$/.test(c[3]) && Math.abs(((+c[3] - heading + 540) % 360) - 180) > 60) return;   // misst die Gegenrichtung
      const last = warned.get(c[4]);
      if (last && Date.now() - last < 5 * 60000) return;
      warned.set(c[4], Date.now());
      const sp = speedOf(c);
      const m = Math.round(dist / 50) * 50;
      // iPhone: „Vibration“ ist dort ein Piepton (ios.js) – nicht doppelt mit dem Warnton
      if (navigator.vibrate && !window.isIOS) navigator.vibrate([200, 100, 200]);
      toast(`📸 Blitzer in ${m} m` + (sp ? ` – Tempo ${sp}` : ''), 6000);
      // erst Warnton, danach Ansage – funktioniert mit und ohne geplante Route
      // Warnton als kurze Audiodatei: Android stellt laufende Musik dabei leiser (siehe app.js alertSound)
      const ms = window.alertSound ? alertSound(ALERT_TONE) : window.beep ? beep() : 0;
      setTimeout(() => say(`Blitzer in ${m} Metern` + (sp ? `, Tempo ${sp}.` : '.')), ms + 150);
    });
  }, 1000);

  window.blitzer = { load, count: () => (cams ? cams.length : 0) };
})();
