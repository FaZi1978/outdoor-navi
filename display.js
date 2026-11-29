'use strict';
/* =========================================================
   Anzeige-Einstellungen
   - Nachtmodus: dunkle Bedienflächen, abgedunkelte Karte
     (Topokarte invertiert = dunkler Grund, helle Linien; Satellit gedimmt).
     Blendet nachts nicht und spart auf OLED-Displays Akku.
   - Große Knöpfe: größere Schalter/Schrift, z. B. für Handschuhe.
   Wahl wird gespeichert.
   ========================================================= */
(function () {
  const KEY = 'outdoorNavi.display.v1';
  const el = (id) => document.getElementById(id);
  let opt = { night: false, big: false };
  try { opt = Object.assign(opt, JSON.parse(localStorage.getItem(KEY))); } catch (e) {}

  function apply() {
    document.body.classList.toggle('night', opt.night);
    document.body.classList.toggle('big', opt.big);
    document.body.classList.toggle('base-sat', !!(window.baseLayers && map.hasLayer(baseLayers.sat)));
    el('btnNight').textContent = '🌃 Nachtmodus: ' + (opt.night ? 'an' : 'aus');
    el('btnBig').textContent = '🧤 Große Knöpfe: ' + (opt.big ? 'an' : 'aus');
    el('btnNight').classList.toggle('on', opt.night);
    el('btnBig').classList.toggle('on', opt.big);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.content = opt.night ? '#111312' : '#2f5d3a';
    map.invalidateSize();
  }
  const store = () => { try { localStorage.setItem(KEY, JSON.stringify(opt)); } catch (e) {} };
  el('btnNight').onclick = () => { opt.night = !opt.night; store(); apply(); };
  el('btnBig').onclick = () => { opt.big = !opt.big; store(); apply(); };
  map.on('baselayerchange', () => setTimeout(apply, 0));
  apply();
})();
