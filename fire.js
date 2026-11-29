'use strict';
/* =========================================================
   Waldbrandgefahr (ganz Europa)
   Quelle: EFFIS – European Forest Fire Information System
   (Copernicus / EU), tägliche Vorhersage des Fire Weather Index (FWI),
   dazu die aktuell erfassten Brandflächen der letzten Tage.
   - Kartenebene „🔥 Waldbrandgefahr“ (farbig, 6 Stufen)
   - Gefahrenstufe am eigenen Standort: im Wetterfenster und während
     einer Tour als Warnung ab Stufe „hoch“
   Die Stufe am Standort wird aus der Farbe des Kartenbilds gelesen
   (der Dienst liefert per Abfrage keine Werte).
   ========================================================= */
(function () {
  const WMS = 'https://maps.effis.emergency.copernicus.eu/effis';
  const LEVELS = [   // Farbe im Kartenbild → Stufe
    { rgb: [156, 255, 192], level: 1, label: 'niedrig', color: '#4caf50' },
    { rgb: [205, 226, 78], level: 2, label: 'mäßig', color: '#c0ca33' },
    { rgb: [230, 172, 0], level: 3, label: 'hoch', color: '#f0a000' },
    { rgb: [217, 112, 16], level: 4, label: 'sehr hoch', color: '#e06a00' },
    { rgb: [173, 6, 14], level: 5, label: 'extrem', color: '#b00010' },
    { rgb: [58, 0, 21], level: 6, label: 'außergewöhnlich extrem', color: '#3a0015' }
  ];
  const ADVICE = {
    3: 'Kein offenes Feuer, nicht rauchen, nicht auf trockenem Gras parken.',
    4: 'Kein Feuer, nicht rauchen. Gebietsweise Waldsperrungen möglich – Hinweise vor Ort beachten.',
    5: 'Höchste Vorsicht! Wälder können gesperrt sein. Bei Rauch oder Feuer sofort 112 anrufen.',
    6: 'Höchste Vorsicht! Wälder können gesperrt sein. Bei Rauch oder Feuer sofort 112 anrufen.'
  };
  const today = () => new Date().toISOString().slice(0, 10);

  map.createPane('fire').style.zIndex = 395;
  const fwi = L.tileLayer.wms(WMS, {
    layers: 'mf010.fwi', styles: '', format: 'image/png', transparent: true, version: '1.3.0', time: today(),
    tileSize: 512, opacity: 0.5, pane: 'fire', maxZoom: 19, maxNativeZoom: 10, updateWhenIdle: false,
    attribution: 'Waldbrandgefahr: © <a href="https://effis.jrc.ec.europa.eu" target="_blank" rel="noopener">EFFIS / Copernicus</a>'
  });
  const burnt = L.tileLayer.wms(WMS, {
    layers: 'effis.nrt.ba.poly', styles: '', format: 'image/png', transparent: true, version: '1.3.0',
    tileSize: 512, opacity: 0.9, pane: 'fire', maxZoom: 19, updateWhenIdle: false
  });
  const layer = L.layerGroup([fwi, burnt]);
  layerControl.addOverlay(layer, '🔥 Waldbrandgefahr');
  if (overlayWanted('fire', false)) layer.addTo(map);
  trackOverlay(layer, 'fire');
  // Täglich neues Datum
  setInterval(() => { if (fwi.wmsParams.time !== today()) fwi.setParams({ time: today() }); }, 30 * 60 * 1000);

  /* ---------- Stufe an einem Punkt (aus der Farbe eines winzigen Kartenbilds) ---------- */
  const cache = new Map();
  function nearestLevel(r, g, b, a) {
    if (a < 30) return null;   // keine Daten (z. B. Meer, außerhalb)
    let best = null, bd = Infinity;
    LEVELS.forEach((L1) => { const d = (L1.rgb[0] - r) ** 2 + (L1.rgb[1] - g) ** 2 + (L1.rgb[2] - b) ** 2; if (d < bd) { bd = d; best = L1; } });
    return bd < 3000 ? best : null;
  }
  async function dangerAt(lat, lng) {
    const key = today() + ':' + lat.toFixed(2) + ',' + lng.toFixed(2);
    if (cache.has(key)) return cache.get(key);
    if (!navigator.onLine) return null;
    const d = 0.02;
    const url = `${WMS}?service=WMS&version=1.3.0&request=GetMap&layers=mf010.fwi&styles=&crs=EPSG:4326`
      + `&bbox=${(lat - d).toFixed(4)},${(lng - d).toFixed(4)},${(lat + d).toFixed(4)},${(lng + d).toFixed(4)}`
      + `&width=5&height=5&format=image/png&transparent=true&time=${today()}`;
    const res = await new Promise((resolve) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        try {
          const cv = document.createElement('canvas'); cv.width = 5; cv.height = 5;
          const ctx = cv.getContext('2d'); ctx.drawImage(img, 0, 0);
          const p = ctx.getImageData(2, 2, 1, 1).data;
          resolve(nearestLevel(p[0], p[1], p[2], p[3]));
        } catch (e) { resolve(null); }
      };
      img.onerror = () => resolve(null);
      img.src = url;
    });
    cache.set(key, res);
    return res;
  }

  /* ---------- Während der Tour warnen (ab „hoch“) ---------- */
  let lastLevel = 0, lastCheck = { t: 0, p: null };
  setInterval(async () => {
    if (typeof state === 'undefined' || !state.running || state.paused || !lastFix) return;
    const p = lastFix.p;
    if (lastCheck.p && Date.now() - lastCheck.t < 30 * 60000 && haversine(lastCheck.p, p) < 10000) return;
    lastCheck = { t: Date.now(), p };
    const lv = await dangerAt(p[0], p[1]);
    if (!lv) return;
    if (lv.level >= 3 && lv.level > lastLevel) {
      if (navigator.vibrate) navigator.vibrate([300, 150, 300]);
      toast(`🔥 Waldbrandgefahr ${lv.label}! ${ADVICE[lv.level]}`, 9000);
      if (window.navSay) navSay(`Achtung, Waldbrandgefahr ${lv.label}.`);
    }
    lastLevel = lv.level;
  }, 60000);

  // Für das Wetterfenster
  window.fireRisk = { dangerAt, advice: (lv) => ADVICE[lv] || '', levels: LEVELS };
})();
