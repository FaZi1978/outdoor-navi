'use strict';
/* =========================================================
   Sport-Auswertung
   - Kilometer-Zwischenzeiten (Splits) und schnellste Abschnitte
     (z. B. bester 1 km / 5 km / 10 km) aus der Punktliste
     [lat, lng, höhe, zeit, neuerAbschnitt] – Pausen zählen nicht.
   - Kilometer-Ansage beim Joggen: „Kilometer 3, Zeit 17:02, Pace 5:40“
   Wird von tours.js (Tourdetails, Bestwerte) mitgenutzt: window.sport
   ========================================================= */
(function () {
  const VOICE_KEY = 'outdoorNavi.kmVoice';
  const el = (id) => document.getElementById(id);

  // kumulierte Strecke (m) und aktive Zeit (ms) je Punkt; nach einer Pause (Feld 5 = 1) zählt nichts dazwischen
  function cumulate(points) {
    const d = [0], t = [0];
    for (let i = 1; i < points.length; i++) {
      const gap = points[i][4] === 1;
      d.push(d[i - 1] + (gap ? 0 : haversine(points[i - 1], points[i])));
      t.push(t[i - 1] + (gap ? 0 : Math.max(0, points[i][3] - points[i - 1][3])));
    }
    return { d, t };
  }
  // Zeit je vollem Kilometer (ms), Zeitpunkt des Übergangs linear eingepasst
  function splits(points, unit) {
    unit = unit || 1000;
    if (!points || points.length < 2) return [];
    const { d, t } = cumulate(points);
    const out = []; let next = unit, lastT = 0;
    for (let i = 1; i < d.length; i++) {
      while (d[i] >= next && d[i] > d[i - 1]) {
        const f = (next - d[i - 1]) / (d[i] - d[i - 1]);
        const at = t[i - 1] + f * (t[i] - t[i - 1]);
        out.push(at - lastT); lastT = at; next += unit;
      }
    }
    return out;
  }
  // Schnellster zusammenhängender Abschnitt über `meters` (ms) – oder null, wenn die Tour kürzer ist
  function fastest(points, meters) {
    if (!points || points.length < 2) return null;
    const { d, t } = cumulate(points);
    if (d[d.length - 1] < meters) return null;
    let best = Infinity, i = 0;
    for (let j = 1; j < d.length; j++) {
      while (i + 1 < j && d[j] - d[i + 1] >= meters) i++;
      const dd = d[j] - d[i];
      if (dd >= meters && dd > 0) best = Math.min(best, (t[j] - t[i]) * meters / dd);
    }
    return isFinite(best) ? best : null;
  }
  const clock = (ms) => {
    const s = Math.round(ms / 1000), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
    return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(s % 60).padStart(2, '0');
  };
  // Sprechbare Zeit: „17 Minuten 2“ bzw. „1 Stunde 5 Minuten“
  function spoken(ms) {
    const s = Math.round(ms / 1000), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
    if (h) return `${h} Stunde${h > 1 ? 'n' : ''} ${m} Minute${m === 1 ? '' : 'n'}`;
    return `${m} Minute${m === 1 ? '' : 'n'}${sec ? ' ' + sec : ''}`;
  }

  /* ---------- Kilometer-Ansage (nur Joggen) ---------- */
  let voiceOn = true;
  try { voiceOn = localStorage.getItem(VOICE_KEY) !== '0'; } catch (e) {}
  const box = el('fitKmVoice');
  if (box) {
    box.checked = voiceOn;
    box.onchange = () => { voiceOn = box.checked; try { localStorage.setItem(VOICE_KEY, voiceOn ? '1' : '0'); } catch (e) {} };
  }
  function say(text) {
    try {
      if (!window.speechSynthesis) return;
      speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text); u.lang = 'de-DE'; speechSynthesis.speak(u);
    } catch (e) {}
  }
  setInterval(() => {
    if (!state.running || state.paused || !window.travel || travel.mode !== 'run') return;
    const sp = splits(state.points);
    if (state.kmSaid == null) state.kmSaid = sp.length;   // laufende Tour nach Neustart: nichts nachholen
    if (sp.length <= state.kmSaid) return;
    state.kmSaid = sp.length; save();
    const total = sp.reduce((a, b) => a + b, 0), last = sp[sp.length - 1];
    toast(`🏃 Kilometer ${sp.length}: ${clock(total)} · letzter km ${clock(last)} min/km`, 6000);
    if (voiceOn) say(`Kilometer ${sp.length}. Zeit ${spoken(total)}. Pace ${spoken(last)} pro Kilometer.`);
  }, 3000);
  // Neue Tour: Zähler zurücksetzen
  document.getElementById('btnStart').addEventListener('click', () => { if (state.running && !state.points.length) state.kmSaid = 0; });

  window.sport = { splits, fastest, clock };
})();
