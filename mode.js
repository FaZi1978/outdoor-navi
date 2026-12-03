'use strict';
/* =========================================================
   Fortbewegungsart: Wandern, Joggen, Fahrrad, Motorrad, Auto
   Steuert u. a. Routing-Profil, Sprachansagen, erlaubte Höchst-
   geschwindigkeit der Aufzeichnung, automatisches Zoomen beim Fahren,
   Kalorien und Schutzgebietswarnungen.
   Andere Module lesen window.travel.mode / window.travel.cfg und
   hören auf das Ereignis „travelmode“.
   ========================================================= */
(function () {
  const KEY = 'outdoorNavi.mode';
  const MODES = {
    walk: { icon: '🥾', name: 'Wandern', profile: 'hiking-mountain', motor: false, maxMs: 42, voice: false },
    run: { icon: '🏃', name: 'Joggen', profile: 'hiking-mountain', motor: false, maxMs: 42, voice: false },
    bike: { icon: '🚲', name: 'Fahrrad', profile: 'trekking', motor: false, maxMs: 42, voice: false },
    moto: { icon: '🏍', name: 'Motorrad', profile: 'car-eco', motor: true, maxMs: 90, voice: true },
    car: { icon: '🚗', name: 'Auto', profile: 'car-fast', motor: true, maxMs: 90, voice: true }
  };
  let mode = 'walk';
  try { const m = localStorage.getItem(KEY); if (MODES[m]) mode = m; } catch (e) {}

  window.travel = {
    get mode() { return mode; },
    get cfg() { return MODES[mode]; },
    modes: MODES,
    set(m) {
      if (!MODES[m] || m === mode) return;
      mode = m;
      try { localStorage.setItem(KEY, m); } catch (e) {}
      render();
      window.dispatchEvent(new CustomEvent('travelmode', { detail: m }));
      toast(`${MODES[m].icon} ${MODES[m].name}` + (MODES[m].motor ? ' – Sprachansagen bei „Route folgen“, keine Kalorien' : ''), 3500);
    }
  };

  // Knopf in der unteren Leiste + Auswahl
  const btn = document.getElementById('btnMode');
  const menu = document.getElementById('modeMenu');
  function render() {
    btn.textContent = MODES[mode].icon;
    btn.title = 'Fortbewegung: ' + MODES[mode].name;
    menu.querySelectorAll('button[data-m]').forEach((b) => b.classList.toggle('primary', b.dataset.m === mode));
    document.body.classList.toggle('motor', MODES[mode].motor);
  }
  btn.onclick = (e) => { e.stopPropagation(); menu.hidden = !menu.hidden; document.getElementById('menu').hidden = true; };
  menu.querySelectorAll('button[data-m]').forEach((b) => {
    b.onclick = () => {
      if (state.running && !confirm('Fortbewegungsart während einer Aufzeichnung ändern?')) return;
      travel.set(b.dataset.m); menu.hidden = true;
    };
  });
  map.on('click', () => { menu.hidden = true; });
  render();
})();
