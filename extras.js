'use strict';
/* =========================================================
   Kleine Helfer für unterwegs
   1) Blickrichtung: Kegel am Positionspunkt (Kompass des Handys;
      bei schneller Bewegung die GPS-Fahrtrichtung)
   2) Tageslicht: verbleibende Zeit bis Sonnenuntergang (bzw. Aufgang)
   3) Höhenprofil live während der Tour (+ Auf-/Abstieg)
   ========================================================= */
// Drei getrennte, abgesicherte Teile: ein Fehler (z. B. beim Kompass) stoppt die anderen nicht
const extrasEl = (id) => document.getElementById(id);
const extrasFail = (part, e) => { if (window.logAppError) logAppError(part + ': ' + (e && e.message ? e.message : e)); };

(function () { try {
  const el = extrasEl;

  /* ---------- 1) Blickrichtung ---------- */
  // Quellen (in dieser Reihenfolge):
  //  a) Kompass über „deviceorientationabsolute“ (Android) bzw. webkitCompassHeading (iPhone)
  //  b) Ersatz: AbsoluteOrientationSensor (Chrome/Android, falls a) nichts liefert)
  //  c) ohne Kompass bzw. in Bewegung: Laufrichtung aus den GPS-Positionen (ab Schritttempo)
  let heading = null, shown = null, compassAt = 0, compassSrc = '';
  function screenAngle() {
    return (screen.orientation && screen.orientation.angle) || window.orientation || 0;
  }
  function setCompass(h, src) {
    if (h == null || isNaN(h)) return;
    heading = (h + screenAngle() + 360) % 360;
    compassAt = Date.now(); compassSrc = src;
  }
  function onOrient(e) {
    if (e.webkitCompassHeading != null) setCompass(e.webkitCompassHeading, 'ios');           // iPhone
    else if (e.absolute === true && e.alpha != null) setCompass(360 - e.alpha, 'abs');        // Android, nordbezogen
  }
  window.addEventListener('deviceorientationabsolute', onOrient);
  window.addEventListener('deviceorientation', onOrient);
  // b) Generic-Sensor-API: liefert nordbezogene Lage als Quaternion
  function startSensor() {
    if (!('AbsoluteOrientationSensor' in window)) return;
    try {
      const s = new AbsoluteOrientationSensor({ frequency: 20, referenceFrame: 'screen' });
      s.addEventListener('reading', () => {
        if (Date.now() - compassAt < 1500 && compassSrc !== 'sensor') return;   // a) hat Vorrang
        const [x, y, z, w] = s.quaternion;
        const yaw = Math.atan2(2 * (w * z + x * y), 1 - 2 * (y * y + z * z)) * 180 / Math.PI;
        heading = (360 - yaw + 360) % 360; compassAt = Date.now(); compassSrc = 'sensor';
      });
      s.addEventListener('error', () => {});
      s.start();
    } catch (e) { /* nicht erlaubt/vorhanden */ }
  }
  startSensor();
  // iPhone: Kompass braucht eine Freigabe – beim Antippen von ◎ anfragen
  el('btnCenter').addEventListener('click', () => {
    if (window.DeviceOrientationEvent && DeviceOrientationEvent.requestPermission) DeviceOrientationEvent.requestPermission().catch(() => {});
  });

  // c) Laufrichtung aus GPS: Richtung zwischen Positionen, die mind. 8 m auseinander liegen
  let moveRef = null, moveDir = null, moveAt = 0;
  function trackMovement() {
    if (!lastFix || lastFix.acc > 30) return;
    const p = lastFix.p;
    if (!moveRef) { moveRef = p; return; }
    if (haversine(moveRef, p) >= 8) {
      moveDir = lastFix.course != null && lastFix.speedCalc > 1 ? lastFix.course : bearing(moveRef, p);
      moveAt = Date.now(); moveRef = p;
    }
  }

  // Einmaliger Hinweis, wenn das Handy keine Kompassdaten liefert
  let hinted = false;
  setTimeout(() => {
    if (!hinted && !compassAt && lastFix) {
      hinted = true;
      toast(window.isIOS
        ? '🧭 Kein Kompass – Blickrichtung erscheint beim Gehen. Tipp: auf ◎ tippen und „Bewegung & Ausrichtung“ erlauben'
        : '🧭 Kein Kompass verfügbar – Blickrichtung erscheint beim Gehen. Tipp: Browser-Einstellungen → Website → Bewegungssensoren erlauben', 8000);
    }
  }, 15000);

  function drawHeading() {
    const cone = document.querySelector('.pos-cone');
    if (!cone) return;
    trackMovement();
    const compassOk = heading != null && Date.now() - compassAt < 5000;
    const moving = lastFix && lastFix.speedCalc > 0.8 && moveDir != null && Date.now() - moveAt < 20000;
    let h = null;
    // Zügig unterwegs (> 7 km/h, z. B. Rad): Bewegungsrichtung ist zuverlässiger als der Kompass
    if (moving && lastFix.speedCalc > 2) h = moveDir;
    else if (compassOk) h = heading;
    else if (moving) h = moveDir;
    cone.classList.toggle('gps-dir', h != null && h === moveDir && !compassOk);
    if (h == null) { cone.style.display = 'none'; viewHead = null; return; }
    // weich drehen, den kürzeren Weg nehmen
    if (shown == null) shown = h;
    let d = ((h - shown + 540) % 360) - 180;
    shown = (shown + d * 0.35 + 360) % 360;
    viewHead = { h: shown, t: Date.now() };
    cone.style.display = 'block';
    // Bildschirmwinkel = Himmelsrichtung + Kartendrehung (Karte kann in Fahrtrichtung gedreht sein)
    cone.style.transform = `rotate(${shown + (map.getBearing ? map.getBearing() : 0)}deg)`;
  }
  // Richtung des Sichtkegels (geglättet) für die Kartendrehung in rotate.js – null, wenn unbekannt
  let viewHead = null;
  window.viewHeading = () => (viewHead && Date.now() - viewHead.t < 2000 ? viewHead.h : null);
  let headTick = 0;
  setInterval(() => {
    if (window.powerSave && ++headTick % 8) return;   // Akku-Sparmodus: ca. 1× pro Sekunde
    try { drawHeading(); } catch (e) { /* einzelne Ausfälle ignorieren */ }
  }, 120);
} catch (e) { extrasFail('Blickrichtung', e); } })();

(function () { try {
  const el = extrasEl;

  /* ---------- 2) Tageslicht (Sonnenauf-/untergang, Algorithmus nach SunCalc) ---------- */
  function sunTimes(date, lat, lng) {
    const rad = Math.PI / 180, dayMs = 864e5, J1970 = 2440588, J2000 = 2451545, J0 = 0.0009, e = rad * 23.4397;
    const toDays = (d) => d.valueOf() / dayMs - 0.5 + J1970 - J2000;
    const fromJulian = (j) => new Date((j + 0.5 - J1970) * dayMs);
    const lw = rad * -lng, phi = rad * lat, d = toDays(date);
    const n = Math.round(d - J0 - lw / (2 * Math.PI));
    const ds = J0 + lw / (2 * Math.PI) + n;
    const M = rad * (357.5291 + 0.98560028 * ds);
    const C = rad * (1.9148 * Math.sin(M) + 0.02 * Math.sin(2 * M) + 0.0003 * Math.sin(3 * M));
    const Lsun = M + C + rad * 102.9372 + Math.PI;
    const dec = Math.asin(Math.sin(e) * Math.sin(Lsun));
    const Jnoon = J2000 + ds + 0.0053 * Math.sin(M) - 0.0069 * Math.sin(2 * Lsun);
    const cosw = (Math.sin(rad * -0.833) - Math.sin(phi) * Math.sin(dec)) / (Math.cos(phi) * Math.cos(dec));
    if (cosw < -1 || cosw > 1) return null;   // Polartag/-nacht
    const w = Math.acos(cosw);
    const Jset = J2000 + J0 + (w + lw) / (2 * Math.PI) + n + 0.0053 * Math.sin(M) - 0.0069 * Math.sin(2 * Lsun);
    return { rise: fromJulian(Jnoon - (Jset - Jnoon)), set: fromJulian(Jset) };
  }
  window.sunTimes = sunTimes;   // auch für die Ankunftszeit im Routenplaner (route.js)
  const hm = (d) => d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
  function drawSun() {
    const p = lastFix ? lastFix.p : [map.getCenter().lat, map.getCenter().lng];
    const now = new Date(), t = sunTimes(now, p[0], p[1]);
    const box = el('sunInfo');
    if (!t) { box.textContent = '–'; return; }
    if (now < t.rise) {
      box.textContent = 'Aufgang ' + hm(t.rise);
      box.classList.remove('warn');
      el('sunBox').title = `Sonnenaufgang ${hm(t.rise)}, Untergang ${hm(t.set)}`;
    } else if (now < t.set) {
      const m = Math.round((t.set - now) / 60000);
      box.textContent = `noch ${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')} h`;
      box.classList.toggle('warn', m < 60);   // weniger als 1 Stunde Tageslicht
      el('sunBox').title = `Sonnenuntergang ${hm(t.set)} Uhr`;
    } else {
      const tm = sunTimes(new Date(now.getTime() + 864e5), p[0], p[1]);
      box.textContent = '🌙 Aufgang ' + (tm ? hm(tm.rise) : '–');
      box.classList.remove('warn');
      el('sunBox').title = `Sonne untergegangen um ${hm(t.set)} Uhr`;
    }
  }
  setInterval(drawSun, 30000);
  setTimeout(drawSun, 1500);
} catch (e) { extrasFail('Tageslicht', e); } })();

(function () { try {
  const el = extrasEl;

  /* ---------- 3) Höhenprofil live ---------- */
  function drawProfile() {
    const wrap = el('liveProf');
    const pts = state.points.filter((q) => q[2] != null);
    // Während der ganzen Tour sichtbar (auch pausiert); solange Daten fehlen, mit Hinweis statt leer
    wrap.hidden = !state.running;
    if (!state.running) return;
    const cv0 = el('liveProfCanvas');
    if (pts.length < 3) {
      cv0.getContext('2d').clearRect(0, 0, cv0.width, cv0.height);
      el('liveUpDown').innerHTML = '';
      el('liveProfMsg').hidden = false;
      el('liveProfMsg').textContent = state.points.length >= 10 && !pts.length
        ? '⛰ Keine Höhendaten – GPS liefert keine Höhe, Höhenmodell braucht Internet'
        : '⛰ Höhenprofil erscheint nach den ersten Metern …';
      return;
    }
    el('liveProfMsg').hidden = true;
    // Auf-/Abstieg wie in der Tourstatistik (10-m-Schwelle gegen GPS-Schwankungen)
    let up = 0, down = 0, ref = pts[0][2], min = Infinity, max = -Infinity;
    pts.forEach((q) => {
      const e = q[2]; min = Math.min(min, e); max = Math.max(max, e);
      if (e - ref >= 10) { up += e - ref; ref = e; } else if (ref - e >= 10) { down += ref - e; ref = e; }
    });
    el('liveUpDown').innerHTML = `↗ <b>${Math.round(up)}</b> m ↘ <b>${Math.round(down)}</b> m`;
    const cv = el('liveProfCanvas');
    const W = cv.clientWidth, H = cv.clientHeight, dpr = window.devicePixelRatio || 1;
    if (!W || !H) return;
    cv.width = W * dpr; cv.height = H * dpr;
    const ctx = cv.getContext('2d');
    ctx.scale(dpr, dpr);
    // x = zurückgelegte Strecke
    const xs = [0];
    for (let i = 1; i < pts.length; i++) xs.push(xs[i - 1] + (pts[i][4] === 1 ? 0 : haversine(pts[i - 1], pts[i])));
    const total = xs[xs.length - 1] || 1, span = Math.max(20, max - min);
    const X = (i) => xs[i] / total * (W - 2) + 1, Y = (e) => H - 3 - (e - min) / span * (H - 8);
    ctx.beginPath(); ctx.moveTo(X(0), H);
    pts.forEach((q, i) => ctx.lineTo(X(i), Y(q[2])));
    ctx.lineTo(X(pts.length - 1), H); ctx.closePath();
    ctx.fillStyle = 'rgba(79,138,91,.35)'; ctx.fill();
    ctx.beginPath(); pts.forEach((q, i) => (i ? ctx.lineTo(X(i), Y(q[2])) : ctx.moveTo(X(i), Y(q[2]))));
    ctx.strokeStyle = '#2f5d3a'; ctx.lineWidth = 1.5; ctx.stroke();
    // aktueller Punkt
    ctx.beginPath(); ctx.arc(X(pts.length - 1), Y(pts[pts.length - 1][2]), 3, 0, 7); ctx.fillStyle = '#d6332a'; ctx.fill();
    ctx.fillStyle = getComputedStyle(document.body).getPropertyValue('--muted') || '#5f6b62';
    ctx.font = '10px system-ui'; ctx.fillText(Math.round(max) + ' m', 3, 10); ctx.fillText(Math.round(min) + ' m', 3, H - 4);
  }
  const safeDraw = () => { try { drawProfile(); } catch (e) { extrasFail('Höhenprofil', e); } };
  setInterval(safeDraw, 5000);
  setTimeout(safeDraw, 1000);
  window.drawLiveProfile = safeDraw;   // sofort zeichnen, z. B. beim Start einer Tour (app.js)
} catch (e) { extrasFail('Höhenprofil', e); } })();
