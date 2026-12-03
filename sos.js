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

  /* ---------- „Ich bin zurück“-Timer ----------
     Rückkehrzeit + Notfallkontakt (bleibt nur auf dem Handy). Ist die Zeit um und die Tour nicht
     beendet: Alarm (Ton, Vibration, Ansage) und Angebot, eine SMS mit Standort zu schicken.
     Eine Web-App kann keine SMS selbst versenden – ein Tipp öffnet die fertige Nachricht. */
  const RT_KEY = 'outdoorNavi.returnTimer', PHONE_KEY = 'outdoorNavi.emergencyPhone';
  let rt = null;
  try { rt = JSON.parse(localStorage.getItem(RT_KEY)); } catch (e) {}
  const hm = (t) => new Date(t).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
  const storeRt = () => { try { if (rt) localStorage.setItem(RT_KEY, JSON.stringify(rt)); else localStorage.removeItem(RT_KEY); } catch (e) {} };
  try { el('rtPhone').value = localStorage.getItem(PHONE_KEY) || ''; } catch (e) {}

  function smsHref() {
    const phone = (rt && rt.phone || '').replace(/[^\d+]/g, '');
    let txt = `Ich bin noch nicht von meiner Tour zurück (geplant bis ${rt ? hm(rt.at) : '–'} Uhr).`;
    if (lastFix) {
      const [lat, lon] = lastFix.p;
      txt += ` Mein letzter Standort: ${lat.toFixed(5)}, ${lon.toFixed(5)} (Stand ${hm(lastFix.t)} Uhr)`
        + `\nKarte: https://www.google.com/maps?q=${lat.toFixed(5)},${lon.toFixed(5)}`;
    }
    return `sms:${phone}?&body=${encodeURIComponent(txt)}`;
  }
  function renderRt() {
    const on = !!rt;
    el('rtSetup').hidden = on; el('rtActive').hidden = !on;
    el('rtBox').hidden = !on;
    if (!on) return;
    const left = Math.round((rt.at - Date.now()) / 60000);
    el('rtNow').textContent = hm(rt.at);
    el('rtBox').classList.toggle('warn', left < 15);
    el('rtState').innerHTML = `Aktiv – zurück bis <b>${hm(rt.at)} Uhr</b> `
      + (left >= 0 ? `(noch ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} h)` : '<span class="warn">(überschritten)</span>')
      + (rt.phone ? `<br><small>Notfallkontakt: ${rt.phone.replace(/[<>&]/g, '')}</small>` : '<br><small>Kein Notfallkontakt eingetragen</small>');
  }
  function defaultTime() {
    const d = new Date(Date.now() + 3 * 3600000);
    d.setMinutes(Math.ceil(d.getMinutes() / 15) * 15, 0, 0);
    return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  }
  el('btnSos').addEventListener('click', () => { if (!rt && !el('rtTime').value) el('rtTime').value = defaultTime(); renderRt(); });
  el('rtStart').onclick = () => {
    const v = el('rtTime').value;
    if (!/^\d{1,2}:\d{2}$/.test(v)) return toast('Bitte eine Rückkehrzeit wählen.');
    const [h, m] = v.split(':').map(Number);
    const d = new Date(); d.setHours(h, m, 0, 0);
    if (d.getTime() <= Date.now() + 60000) d.setDate(d.getDate() + 1);   // Uhrzeit schon vorbei → morgen
    const phone = el('rtPhone').value.trim();
    try { localStorage.setItem(PHONE_KEY, phone); } catch (e) {}
    rt = { at: d.getTime(), phone, alarmed: 0 };
    storeRt(); renderRt();
    toast(`⏰ Timer läuft bis ${hm(rt.at)} Uhr – App dabei geöffnet lassen (Taschenmodus geht)`, 6000);
  };
  const extend = () => { rt.at = Math.max(rt.at, Date.now()) + 30 * 60000; rt.alarmed = 0; storeRt(); renderRt(); el('rtAlarm').hidden = true; toast(`⏰ Verlängert bis ${hm(rt.at)} Uhr`); };
  const finish = (msg) => { rt = null; storeRt(); renderRt(); el('rtAlarm').hidden = true; if (msg) toast(msg); };
  el('rtPlus').onclick = extend;
  el('rtLater').onclick = extend;
  el('rtStop').onclick = () => finish('✔ Timer beendet – schön, dass du zurück bist');
  el('rtOk').onclick = () => finish('✔ Timer beendet');
  // Tour beendet = zurück
  el('btnStop').addEventListener('click', () => { if (rt) finish('⏰ Rückkehr-Timer beendet (Tour gestoppt)'); });

  function alarm() {
    el('rtAlarmText').textContent = `Du wolltest um ${hm(rt.at)} Uhr zurück sein. Alles in Ordnung?`
      + (rt.phone ? '' : ' (Kein Notfallkontakt eingetragen – die SMS öffnet ohne Empfänger.)');
    el('rtSms').href = smsHref();
    el('rtAlarm').hidden = false;
    if (navigator.vibrate) navigator.vibrate([600, 200, 600, 200, 600]);
    const ms = window.beep ? beep([[880, 0.3], [0, 0.12], [880, 0.3], [0, 0.12], [880, 0.3], [0, 0.12], [1175, 0.5]]) : 0;
    setTimeout(() => {
      try { speechSynthesis.cancel(); const u = new SpeechSynthesisUtterance('Rückkehrzeit überschritten. Ist alles in Ordnung?'); u.lang = 'de-DE'; speechSynthesis.speak(u); } catch (e) {}
    }, ms + 150);
  }
  setInterval(() => {
    if (!rt) return;
    renderRt();
    if (Date.now() < rt.at) return;
    // Alarm sofort, dann jede Minute wiederholen, bis reagiert wird
    if (Date.now() - (rt.alarmed || 0) >= 60000) { rt.alarmed = Date.now(); storeRt(); alarm(); }
    else el('rtSms').href = smsHref();
  }, 15000);
  renderRt();
  if (rt && Date.now() >= rt.at) setTimeout(() => { if (rt) { rt.alarmed = Date.now(); storeRt(); alarm(); } }, 2000);
})();
