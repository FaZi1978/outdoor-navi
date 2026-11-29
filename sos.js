'use strict';
/* =========================================================
   Notfall: eigene Position groß anzeigen (Dezimalgrad, Grad/Min/Sek,
   UTM für Bergwacht/Rettungsdienst), 112 anrufen, Standort per
   SMS/Messenger teilen. Anruf und SMS funktionieren auch ohne Internet.
   ========================================================= */
(function () {
  const el = (id) => document.getElementById(id);

  // WGS84 -> UTM (Zone, Breitenband, Ost-, Nordwert)
  function toUTM(lat, lon) {
    const a = 6378137, f = 1 / 298.257223563, k0 = 0.9996, e2 = f * (2 - f), ep2 = e2 / (1 - e2);
    const zone = Math.floor((lon + 180) / 6) + 1;
    const lon0 = ((zone - 1) * 6 - 180 + 3) * Math.PI / 180;
    const phi = lat * Math.PI / 180, lam = lon * Math.PI / 180;
    const N = a / Math.sqrt(1 - e2 * Math.sin(phi) ** 2);
    const T = Math.tan(phi) ** 2, C = ep2 * Math.cos(phi) ** 2, A = Math.cos(phi) * (lam - lon0);
    const M = a * ((1 - e2 / 4 - 3 * e2 ** 2 / 64 - 5 * e2 ** 3 / 256) * phi
      - (3 * e2 / 8 + 3 * e2 ** 2 / 32 + 45 * e2 ** 3 / 1024) * Math.sin(2 * phi)
      + (15 * e2 ** 2 / 256 + 45 * e2 ** 3 / 1024) * Math.sin(4 * phi)
      - (35 * e2 ** 3 / 3072) * Math.sin(6 * phi));
    const E = k0 * N * (A + (1 - T + C) * A ** 3 / 6 + (5 - 18 * T + T * T + 72 * C - 58 * ep2) * A ** 5 / 120) + 500000;
    let Nn = k0 * (M + N * Math.tan(phi) * (A * A / 2 + (5 - T + 9 * C + 4 * C * C) * A ** 4 / 24
      + (61 - 58 * T + T * T + 600 * C - 330 * ep2) * A ** 6 / 720));
    if (lat < 0) Nn += 10000000;
    const band = 'CDEFGHJKLMNPQRSTUVWX'[Math.min(19, Math.max(0, Math.floor((lat + 80) / 8)))];
    return { zone, band, E: Math.round(E), N: Math.round(Nn) };
  }
  function dms(v, pos, neg) {
    const s = v >= 0 ? pos : neg; v = Math.abs(v);
    const d = Math.floor(v), m = Math.floor((v - d) * 60), sec = ((v - d) * 60 - m) * 60;
    return `${s} ${d}° ${String(m).padStart(2, '0')}′ ${sec.toFixed(1).padStart(4, '0')}″`;
  }

  let place = '', placeFor = null;
  async function reverse(p) {
    if (!navigator.onLine || (placeFor && haversine(placeFor, p) < 200)) return;
    placeFor = p;
    try {
      const j = await (await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=16&accept-language=de&lat=${p[0].toFixed(5)}&lon=${p[1].toFixed(5)}`)).json();
      const a = j.address || {};
      place = [a.road || a.path || a.footway || a.track, a.village || a.town || a.city || a.municipality, a.county].filter(Boolean).join(', ');
      render();
    } catch (e) {}
  }

  function shareText() {
    if (!lastFix) return '';
    const [lat, lon] = lastFix.p, u = toUTM(lat, lon);
    const alt = window.currentAltitude && currentAltitude();
    return `NOTFALL – mein Standort: ${lat.toFixed(5)}, ${lon.toFixed(5)} (±${Math.round(lastFix.acc)} m)`
      + (alt ? `, Höhe ca. ${Math.round(alt.h)} m` : '')
      + `\nUTM: ${u.zone}${u.band} ${u.E} ${u.N}`
      + (place ? `\nNähe: ${place}` : '')
      + `\nKarte: https://www.google.com/maps?q=${lat.toFixed(5)},${lon.toFixed(5)}`
      + `\nZeit: ${new Date(lastFix.t).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })} Uhr`;
  }

  function render() {
    if (el('sos').hidden) return;
    const body = el('sosBody');
    if (!lastFix) { body.innerHTML = '<p class="sos-wait">Warte auf GPS-Position…<br><small>Im Freien mit Sicht zum Himmel geht es am schnellsten.</small></p>'; }
    else {
      const [lat, lon] = lastFix.p, u = toUTM(lat, lon);
      const age = Math.round((Date.now() - lastFix.t) / 1000);
      const alt = window.currentAltitude && currentAltitude();
      body.innerHTML = `
        <div class="sos-coord">${lat.toFixed(5)}, ${lon.toFixed(5)}</div>
        <div class="sos-row"><span>Grad/Min/Sek</span><b>${dms(lat, 'N', 'S')}<br>${dms(lon, 'O', 'W')}</b></div>
        <div class="sos-row"><span>UTM</span><b>${u.zone}${u.band} ${u.E} ${u.N}</b></div>
        <div class="sos-row"><span>Genauigkeit</span><b>±${Math.round(lastFix.acc)} m${alt ? ` · Höhe ${Math.round(alt.h)} m` : ''}</b></div>
        ${place ? `<div class="sos-row"><span>Nähe</span><b>${place.replace(/[<>&]/g, '')}</b></div>` : ''}
        <p class="hint">Stand: vor ${age < 5 ? 'wenigen' : age} Sek.${age > 60 ? ' – <span class="warn">Position veraltet</span>' : ''}</p>`;
      reverse(lastFix.p);
    }
    const txt = shareText();
    el('sosSms').href = 'sms:?&body=' + encodeURIComponent(txt);
    el('sosShare').disabled = el('sosCopy').disabled = !txt;
  }

  let tick = null;
  el('btnSos').onclick = () => {
    el('menu').hidden = true; el('sos').hidden = false; render();
    clearInterval(tick); tick = setInterval(render, 3000);
  };
  el('sosClose').onclick = () => { el('sos').hidden = true; clearInterval(tick); };
  el('sosShare').onclick = async () => {
    const t = shareText();
    try { if (navigator.share) await navigator.share({ title: 'Mein Standort (Notfall)', text: t }); else throw new Error(); }
    catch (e) { if (!e || e.name !== 'AbortError') el('sosCopy').click(); }
  };
  el('sosCopy').onclick = async () => {
    try { await navigator.clipboard.writeText(shareText()); toast('Standort kopiert'); } catch (e) { toast('Kopieren nicht möglich'); }
  };
  window.toUTM = toUTM;
})();
