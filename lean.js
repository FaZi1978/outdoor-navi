'use strict';
/* =========================================================
   Neigungsmesser (Schräglage) fürs Motorrad
   Warum nicht einfach der Lagesensor? In einer gleichmäßigen Kurve heben sich
   Schwerkraft und Fliehkraft so auf, dass der Beschleunigungssensor „aufrecht“
   meldet – das Handy merkt die Schräglage dann nicht.
   Darum die Physik der Kurvenfahrt (wie bei professionellen Systemen):
       tan(Schräglage) = Geschwindigkeit × Drehrate / g
   - Geschwindigkeit: GPS
   - Drehrate um die Hochachse: Gyroskop (devicemotion.rotationRate), projiziert auf die
     im Stand gemessene „Oben“-Richtung des Handys (Halterung egal: hochkant, quer, schräg)
   - ohne Gyroskop: Kursänderung aus dem GPS (gröber, ca. 1× pro Sekunde)
   Anzeige: Kachel unten rechts über der Knopfleiste (nur im Modus 🏍 Motorrad, abschaltbar),
   Maximalwerte links/rechts je Fahrt; werden mit der Tour gespeichert.
   ========================================================= */
(function () {
  const KEY = 'outdoorNavi.leanMeter';
  const G = 9.81, MAX = 65;
  const el = (id) => document.getElementById(id);
  let on = true;
  try { on = localStorage.getItem(KEY) !== '0'; } catch (e) {}

  /* ---------- Sensoren ---------- */
  let up = null;                 // Einheitsvektor „oben“ im Handy-Koordinatensystem (aus der Schwerkraft im Stand)
  let gyroAt = 0, omegaUp = 0;   // Drehrate um „oben“ (Grad/s, + = Linkskurve), geglättet
  let calSum = null, calN = 0, calVar = 0, lastAcc = null;

  function onMotion(e) {
    const a = e.accelerationIncludingGravity, r = e.rotationRate;
    // „Oben“ lernen, solange das Motorrad steht (GPS < 1 m/s) und das Handy ruhig ist
    if (a && a.x != null) {
      const s = window.isIOS ? -1 : 1;                       // Safari meldet die Schwerkraft mit umgekehrtem Vorzeichen
      const v = [a.x * s, a.y * s, a.z * s];
      const still = !lastFix || Date.now() - lastFix.t > 5000 || (lastFix.speedCalc || 0) < 1;
      const jerk = lastAcc ? Math.hypot(v[0] - lastAcc[0], v[1] - lastAcc[1], v[2] - lastAcc[2]) : 0;
      lastAcc = v;
      if (still && jerk < 0.6) {
        calSum = calSum ? calSum.map((s, i) => s + v[i]) : v.slice(); calN++;
        if (calN >= 30) {                                     // ca. ½ s ruhig → übernehmen
          const n = Math.hypot(...calSum);
          if (n > 0) up = calSum.map((s) => s / n);
          calSum = null; calN = 0;
          try { localStorage.setItem(KEY + '.up', JSON.stringify(up)); } catch (e2) {}
        }
      } else { calSum = null; calN = 0; }
      if (!up) { const n = Math.hypot(...v); if (n > 5) up = v.map((x) => x / n); }   // erste Schätzung
    }
    if (r && r.alpha != null && up) {
      // rotationRate: alpha = um z, beta = um x, gamma = um y (Grad/s)
      const w = r.beta * up[0] + r.gamma * up[1] + r.alpha * up[2];
      omegaUp += (w - omegaUp) * 0.15;                       // glätten (Vibrationen)
      gyroAt = Date.now();
    }
  }
  try { up = JSON.parse(localStorage.getItem(KEY + '.up')); } catch (e) {}
  window.addEventListener('devicemotion', onMotion);
  // iPhone: Bewegungssensoren brauchen eine Freigabe
  function askMotion() {
    try { if (window.DeviceMotionEvent && DeviceMotionEvent.requestPermission) DeviceMotionEvent.requestPermission().catch(() => {}); } catch (e) {}
  }

  // Ersatz ohne Gyroskop: Kursänderung aus GPS
  let gpsPrev = null, gpsOmega = 0, gpsAt = 0;
  function gpsTurn() {
    if (!lastFix || lastFix === (gpsPrev && gpsPrev.fix)) return;
    const c = lastFix.course != null && lastFix.speedCalc > 3 ? lastFix.course : null;
    if (c != null && gpsPrev && gpsPrev.c != null) {
      const dt = (lastFix.t - gpsPrev.t) / 1000;
      if (dt > 0.3 && dt < 4) {
        const d = ((gpsPrev.c - c + 540) % 360) - 180;       // + = nach links gedreht
        gpsOmega += (d / dt - gpsOmega) * 0.5; gpsAt = Date.now();
      }
    }
    gpsPrev = { fix: lastFix, c, t: lastFix.t };
  }

  /* ---------- Schräglage ---------- */
  let lean = 0, maxL = 0, maxR = 0, src = '';
  function compute() {
    gpsTurn();
    const v = lastFix && Date.now() - lastFix.t < 4000 ? (lastFix.speedCalc || 0) : 0;
    let w = null;
    if (Date.now() - gyroAt < 1000) { w = omegaUp; src = 'gyro'; }
    else if (Date.now() - gpsAt < 3000) { w = gpsOmega; src = 'gps'; }
    if (w == null || v < 4) { lean += (0 - lean) * 0.2; return; }   // unter ca. 15 km/h: keine Aussage
    const wr = w * Math.PI / 180;
    let phi = Math.atan(v * wr / G);
    phi = Math.atan(v * (wr / Math.max(0.35, Math.cos(phi))) / G);   // Hochachse des Handys ist mitgeneigt
    let deg = Math.max(-MAX, Math.min(MAX, phi * 180 / Math.PI));
    if (Math.abs(deg) < 2) deg = 0;
    lean += (deg - lean) * 0.3;
    if (state.running && !state.paused) {
      if (lean > maxL) maxL = lean;
      if (-lean > maxR) maxR = -lean;
      const s = state.leanMax || (state.leanMax = { l: 0, r: 0 });
      if (maxL > s.l) s.l = Math.round(maxL);
      if (maxR > s.r) s.r = Math.round(maxR);
    }
  }

  /* ---------- Kachel (Tacho-Bogen) ---------- */
  let tile = null;
  const Ctl = L.Control.extend({
    options: { position: 'bottomright' },
    onAdd() {
      const box = L.DomUtil.create('div', 'lean-ctl');
      box.innerHTML = `<button type="button" class="lean-tile" title="Schräglage – antippen: Maximalwerte zurücksetzen">
        <svg viewBox="-60 -58 120 66" class="lean-gauge" aria-hidden="true">
          <path d="M -50 0 A 50 50 0 0 1 50 0" class="lg-arc"/>
          <path d="M -50 0 A 50 50 0 0 1 50 0" class="lg-warn" pathLength="180" stroke-dasharray="0 135 45"/>
          <path d="M -50 0 A 50 50 0 0 1 50 0" class="lg-warn" pathLength="180" stroke-dasharray="45 135"/>
          <line x1="0" y1="0" x2="0" y2="-44" class="lg-needle"/>
          <line x1="0" y1="0" x2="0" y2="-50" class="lg-maxl"/>
          <line x1="0" y1="0" x2="0" y2="-50" class="lg-maxr"/>
          <circle r="4" class="lg-hub"/>
        </svg>
        <b class="lean-val">–</b>
        <small class="lean-max">L 0° · R 0°</small>
      </button>`;
      L.DomEvent.disableClickPropagation(box);
      box.querySelector('button').onclick = () => {
        askMotion();
        maxL = 0; maxR = 0;
        if (state.leanMax) state.leanMax = { l: 0, r: 0 };
        toast('📐 Schräglage: Maximalwerte zurückgesetzt. „Oben“ wird im Stand automatisch neu gemessen.', 4000);
      };
      return box;
    }
  });
  function show() { return on && window.travel && travel.mode === 'moto'; }
  function render() {
    if (!tile) return;
    const vis = show();
    tile.hidden = !vis;
    if (!vis) return;
    // Bogen: 0° oben; Zeigerwinkel auf dem Bildschirm = Schräglage (links = nach links)
    const rot = (deg) => `rotate(${-deg}deg)`;
    tile.querySelector('.lg-needle').style.transform = rot(lean);
    tile.querySelector('.lg-maxl').style.transform = rot(maxL);
    tile.querySelector('.lg-maxr').style.transform = rot(-maxR);
    const a = Math.round(Math.abs(lean));
    const moving = lastFix && Date.now() - lastFix.t < 4000 && (lastFix.speedCalc || 0) >= 4;
    tile.querySelector('.lean-val').textContent = !moving ? '–' : a < 2 ? '0°' : (lean > 0 ? '◀ ' : '') + a + '°' + (lean < 0 ? ' ▶' : '');
    tile.querySelector('.lean-val').classList.toggle('warn', a >= 45);
    tile.querySelector('.lean-max').textContent = `L ${Math.round(maxL)}° · R ${Math.round(maxR)}°` + (src === 'gps' ? ' · GPS' : '');
  }
  setTimeout(() => {   // nach Kompass und Kalorien-Kachel einhängen (gleiche Spalte, darunter)
    const c = new Ctl().addTo(map);
    tile = c.getContainer();
    render();
  }, 0);
  setInterval(() => { compute(); render(); }, 100);

  // Neue Tour: Maximalwerte neu
  el('btnStart').addEventListener('click', () => { if (state.running && !state.points.length) { maxL = 0; maxR = 0; state.leanMax = { l: 0, r: 0 }; } askMotion(); });

  /* ---------- Schalter im Menü ---------- */
  const btn = el('btnLean');
  function renderBtn() { btn.textContent = '📐 Neigungsmesser (Motorrad): ' + (on ? 'an' : 'aus'); btn.classList.toggle('on', on); }
  btn.onclick = () => {
    on = !on;
    try { localStorage.setItem(KEY, on ? '1' : '0'); } catch (e) {}
    renderBtn(); render(); askMotion();
    el('menu').hidden = true;
    toast(on ? '📐 Neigungsmesser an – erscheint im Modus 🏍 Motorrad. Handy fest in der Halterung, nicht während der Fahrt ablesen.' : 'Neigungsmesser aus', 5000);
  };
  renderBtn();
  window.addEventListener('travelmode', render);

  window.leanMeter = { get lean() { return lean; }, get max() { return { l: maxL, r: maxR }; }, get source() { return src; } };
})();
