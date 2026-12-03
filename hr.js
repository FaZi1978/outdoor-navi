'use strict';
/* =========================================================
   Pulsgurt (Bluetooth-Herzfrequenz, Standard „Heart Rate Service“)
   - Verbinden über ☰ → 💪 Fitnessdaten → „❤ Pulsgurt verbinden“
   - Anzeige oben (❤) und in der Kalorien-Kachel
   - Während der Aufzeichnung alle 5 s ein Messwert in state.hr
     ([zeit, bpm]); damit rechnet fitness.js die Kalorien genauer,
     tours.js zeigt Ø- und Maximalpuls.
   Web-Bluetooth gibt es nur in Chrome/Edge (Android, Windows, macOS),
   nicht auf dem iPhone.
   ========================================================= */
(function () {
  const el = (id) => document.getElementById(id);
  const btn = el('hrConnect'), info = el('hrInfo');
  let device = null, lastStore = 0, lastSave = 0, lastValue = 0, wantConnected = false, retries = 0;
  window.hrNow = null;

  if (!navigator.bluetooth) {
    btn.disabled = true;
    info.textContent = 'Pulsgurt: Dieser Browser kann kein Bluetooth (geht nur mit Chrome auf Android oder am PC, nicht auf dem iPhone).';
    return;
  }

  function render() {
    const fresh = window.hrNow && Date.now() - lastValue < 10000;
    el('hrBox').hidden = !device;
    el('hrNow').textContent = fresh ? window.hrNow : '–';
    if (!fresh && window.hrNow && Date.now() - lastValue > 10000) window.hrNow = null;
    btn.textContent = device ? `❤ Pulsgurt trennen (${device.name || 'verbunden'})` : '❤ Pulsgurt verbinden (Bluetooth)';
    btn.classList.toggle('on', !!device);
  }

  function onValue(e) {
    const dv = e.target.value;
    const flags = dv.getUint8(0);
    const bpm = flags & 1 ? dv.getUint16(1, true) : dv.getUint8(1);
    if (!(bpm > 25 && bpm < 240)) return;   // Gurt sitzt nicht / Störung
    window.hrNow = bpm; lastValue = Date.now();
    if (state.running && !state.paused && Date.now() - lastStore >= 5000) {
      lastStore = Date.now();
      (state.hr = state.hr || []).push([Date.now(), bpm]);
      if (Date.now() - lastSave > 30000) { lastSave = Date.now(); save(); }
    }
    render();
  }

  async function connectGatt() {
    const server = await device.gatt.connect();
    const svc = await server.getPrimaryService('heart_rate');
    const ch = await svc.getCharacteristic('heart_rate_measurement');
    ch.addEventListener('characteristicvaluechanged', onValue);
    await ch.startNotifications();
    retries = 0;
  }
  // Verbindung abgerissen (Funkloch, Gurt kurz ab): einige Male neu verbinden
  async function onDisconnect() {
    window.hrNow = null; render();
    if (!wantConnected || !device) return;
    if (retries++ >= 12) { toast('❤ Pulsgurt getrennt'); return; }
    setTimeout(async () => {
      try { await connectGatt(); toast('❤ Pulsgurt wieder verbunden'); } catch (e) { onDisconnect(); }
    }, 5000);
  }

  btn.onclick = async () => {
    if (device) {
      wantConnected = false;
      try { device.gatt.disconnect(); } catch (e) {}
      device = null; window.hrNow = null; render();
      toast('Pulsgurt getrennt');
      return;
    }
    try {
      device = await navigator.bluetooth.requestDevice({ filters: [{ services: ['heart_rate'] }] });
      device.addEventListener('gattserverdisconnected', onDisconnect);
      wantConnected = true;
      info.textContent = 'Verbinde …';
      await connectGatt();
      info.textContent = `Verbunden mit ${device.name || 'Pulsgurt'}. Der Puls erscheint oben (❤) und in der Kalorien-Kachel.`;
      toast('❤ Pulsgurt verbunden');
    } catch (e) {
      device = null; wantConnected = false;
      if (e && e.name !== 'NotFoundError') info.textContent = 'Verbindung fehlgeschlagen: ' + (e.message || e) + ' – Gurt anfeuchten, anlegen und erneut versuchen.';
    }
    render();
  };
  setInterval(render, 3000);
  render();
})();
