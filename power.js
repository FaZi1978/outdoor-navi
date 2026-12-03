'use strict';
/* =========================================================
   Akku-Sparmodus (☰ → 🔋)
   - GPS-Positionen höchstens alle 4 s verarbeiten (Track bleibt genau genug
     zum Wandern, deutlich weniger Rechen- und Zeichenarbeit)
   - Karte beim Folgen ohne Animation verschieben
   - Blickrichtungs-Kegel nur noch 1× pro Sekunde zeichnen
   - weniger Höhenabfragen im Internet
   - Karte etwas abgedunkelt (spart auf OLED-Displays Strom)
   Bei niedrigem Akku (≤ 20 %, nicht am Laden) schlägt die App den Modus vor.
   ========================================================= */
(function () {
  const KEY = 'outdoorNavi.powerSave';
  const btn = document.getElementById('btnPower');
  let on = false;
  try { on = localStorage.getItem(KEY) === '1'; } catch (e) {}

  function apply() {
    window.powerSave = on;
    document.body.classList.toggle('power-save', on);
    btn.textContent = '🔋 Akku-Sparmodus: ' + (on ? 'an' : 'aus');
    btn.classList.toggle('on', on);
    document.getElementById('powerBox').hidden = !on;
  }
  function set(v) {
    on = v;
    try { localStorage.setItem(KEY, on ? '1' : '0'); } catch (e) {}
    apply();
  }
  btn.onclick = () => {
    set(!on);
    document.getElementById('menu').hidden = true;
    toast(on ? '🔋 Akku-Sparmodus an – GPS alle 4 s, Karte abgedunkelt' : 'Akku-Sparmodus aus', 4000);
  };
  apply();

  // Vorschlag bei niedrigem Akku (einmal pro Start)
  if (navigator.getBattery) {
    navigator.getBattery().then((b) => {
      let asked = false;
      const check = () => {
        if (asked || on || b.charging || b.level > 0.2) return;
        asked = true;
        toast(`🔋 Akku bei ${Math.round(b.level * 100)} % – Tipp: ☰ → Akku-Sparmodus einschalten`, 8000);
      };
      b.addEventListener('levelchange', check);
      b.addEventListener('chargingchange', check);
      setTimeout(check, 5000);
    }).catch(() => {});
  }
})();
