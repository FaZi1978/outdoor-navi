'use strict';
/* =========================================================
   Karte in Blick-/Fahrtrichtung
   - Im Stand und beim Gehen dreht sich die Karte mit dem Sichtkegel
     (Kompass des Handys, extras.js) – die Blickrichtung ist immer oben.
   - Während der Fahrt (ab ca. 9 km/h) dreht sie nach der GPS-Fahrtrichtung.
   - Nur solange die Karte dem Standort folgt (◎); verschiebt man sie, bleibt die Drehung stehen.
   - Der eigene Standort sitzt dann im unteren Drittel → mehr Sicht nach vorn.
   - Kompass-Knopf (oben links): umschalten zwischen „Fahrtrichtung oben“
     und „Norden oben“ (Wahl wird gemerkt); die Nadel zeigt immer nach Norden.
   Technik: leaflet-rotate; map.setBearing(-Fahrtrichtung).
   ========================================================= */
(function () {
  const KEY = 'outdoorNavi.headingUp';
  let headingUp = true;
  try { headingUp = localStorage.getItem(KEY) !== '0'; } catch (e) {}
  let cur = 0;               // aktuelle Kartendrehung
  let ref = null, dir = null;

  // Kompass-Knopf
  const Compass = L.Control.extend({
    options: { position: 'topleft' },
    onAdd() {
      const b = L.DomUtil.create('button', 'legend-btn compass-btn');
      b.type = 'button';
      b.innerHTML = '<span class="needle">▲</span><small>N</small>';
      L.DomEvent.disableClickPropagation(b);
      b.onclick = () => {
        headingUp = !headingUp;
        try { localStorage.setItem(KEY, headingUp ? '1' : '0'); } catch (e) {}
        if (!headingUp) { cur = 0; map.setBearing(0); }
        toast(headingUp ? '🧭 Karte dreht mit der Blickrichtung' : '🧭 Norden oben', 2500);
        render();
      };
      return b;
    }
  });
  const ctl = new Compass().addTo(map);
  function render() {
    const b = ctl.getContainer();
    b.querySelector('.needle').style.transform = `rotate(${map.getBearing()}deg)`;
    b.classList.toggle('on', headingUp);
    b.title = headingUp ? 'Karte dreht mit der Blickrichtung – antippen für Norden oben' : 'Norden oben – antippen: Karte dreht mit der Blickrichtung';
  }
  map.on('rotate', render);
  render();

  // Fahrtrichtung: GPS-Kurs bevorzugt, sonst aus den letzten Positionen (mind. 10 m Abstand)
  function travelDir() {
    if (!lastFix) return null;
    const p = lastFix.p;
    if (!ref) ref = p;
    if (haversine(ref, p) >= 10) { dir = bearing(ref, p); ref = p; }
    if (lastFix.course != null && lastFix.speedCalc > 2) return lastFix.course;
    return dir;
  }
  const moving = () => lastFix && Date.now() - lastFix.t < 10000 && (lastFix.speedCalc || 0) > 2.5;   // > ~9 km/h
  window.headingUpActive = () => headingUp && follow && moving() && map.getBearing() !== 0;

  // Drehen: in schneller Fahrt nach der Fahrtrichtung (GPS), sonst mit dem Sichtkegel (Kompass) –
  // die Blickrichtung zeigt dann immer nach oben
  let tick = 0;
  setInterval(() => {
    if (!headingUp) return;
    if (typeof follow === 'undefined' || !follow) return;          // Nutzer schaut sich gerade woanders um
    const fast = moving();
    if (window.powerSave && !fast && ++tick % 4) return;            // Akku-Sparmodus: Kompass-Drehung seltener
    const d = fast ? travelDir() : null;
    const dir = d != null ? d : (window.viewHeading ? viewHeading() : null);
    if (dir == null) return;                                        // keine Richtung bekannt: so lassen
    const target = (360 - dir) % 360;
    const diff = ((target - cur + 540) % 360) - 180;
    if (Math.abs(diff) < 3) return;                                  // kleines Zittern ignorieren
    cur = (cur + diff * (fast ? 0.35 : 0.5) + 360) % 360;            // weich nachdrehen
    map.setBearing(cur);
  }, 150);

  // Kartenmitte beim Folgen: bei „Fahrtrichtung oben“ etwas vor den Standort legen,
  // damit dieser im unteren Drittel sitzt
  window.followCenter = (p) => {
    if (!headingUp || !moving() || map.getBearing() === 0) return [p[0], p[1]];
    const d = travelDir();
    if (d == null) return [p[0], p[1]];
    const h = map.getSize().y;
    const mpp = 40075016 * Math.cos(p[0] * Math.PI / 180) / Math.pow(2, map.getZoom() + 8);   // Meter pro Pixel
    const ahead = h * 0.22 * mpp, r = d * Math.PI / 180;
    return [p[0] + ahead * Math.cos(r) / 111320, p[1] + ahead * Math.sin(r) / (111320 * Math.cos(p[0] * Math.PI / 180))];
  };
})();
