'use strict';
/* =========================================================
   iPhone / iPad (Safari, auch als App auf dem Home-Bildschirm)
   Safari kann manches anders oder gar nicht – hier wird das ausgeglichen:
   1) Dateien speichern: statt Download das Teilen-Menü („In Dateien sichern“)
   2) Vibration gibt es nicht → kurzer Haptik-Impuls (iOS 18+) und Warnton
   3) Sprachansagen und Töne erst nach der ersten Berührung freigeben
   4) Kompass-Freigabe auch beim Start einer Tour anfragen
   5) Speicher dauerhaft anfordern (sonst löscht Safari nach 7 Tagen)
   6) Hinweis „Zum Home-Bildschirm“, solange die App nur im Safari-Tab läuft
   ========================================================= */
(function () {
  const ua = navigator.userAgent;
  // iPadOS meldet sich als Mac – an den Touchpunkten erkennbar
  const isIOS = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  const standalone = window.navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
  window.isIOS = isIOS;
  window.isStandaloneApp = standalone;

  /* ---------- 1) Dateien speichern (überall nutzbar) ---------- */
  // iPhone: Teilen-Menü mit „In Dateien sichern“, AirDrop, Mail … – ein <a download> öffnet dort
  // in der Home-Bildschirm-App nur eine Vorschau ohne Speichern-Möglichkeit.
  window.saveFile = async function (blob, name, title) {
    if (isIOS && navigator.canShare) {
      const file = new File([blob], name, { type: blob.type || 'application/octet-stream' });
      try {
        if (navigator.canShare({ files: [file] })) { await navigator.share({ files: [file], title: title || name }); return 'shared'; }
      } catch (e) {
        if (e && e.name === 'AbortError') return 'aborted';
        // NotAllowedError: Teilen braucht eine frische Berührung → unten normal herunterladen
      }
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    return 'downloaded';
  };

  if (!isIOS) return;
  document.documentElement.classList.add('ios');
  if (standalone) document.documentElement.classList.add('ios-app');

  /* ---------- 3) Ton und Sprache freischalten ---------- */
  let audio = null;
  function unlock() {
    try {
      if (!audio) audio = new (window.AudioContext || window.webkitAudioContext)();
      if (audio.state === 'suspended') audio.resume();
    } catch (e) {}
    // Safari spricht erst, nachdem einmal während einer Berührung gesprochen wurde
    try {
      if (window.speechSynthesis && !unlock.spoken) {
        const u = new SpeechSynthesisUtterance(' '); u.volume = 0; u.lang = 'de-DE';
        speechSynthesis.speak(u); unlock.spoken = true;
      }
    } catch (e) {}
  }
  ['touchend', 'click'].forEach((t) => document.addEventListener(t, unlock, { capture: true, passive: true }));
  // Nach dem Zurückkehren in die App ist der Ton oft wieder angehalten
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && audio) audio.resume().catch(() => {}); });

  /* ---------- 2) Ersatz für Vibration ---------- */
  // Haptik: iOS 18 gibt beim Umschalten eines Schalters (<input switch>) einen spürbaren Impuls
  const hapLabel = document.createElement('label');
  hapLabel.setAttribute('aria-hidden', 'true');
  hapLabel.style.cssText = 'position:fixed;left:-9999px;top:0;width:1px;height:1px;overflow:hidden;opacity:0;pointer-events:none';
  hapLabel.innerHTML = '<input type="checkbox" switch tabindex="-1">';
  document.body.appendChild(hapLabel);
  function haptic() { try { hapLabel.click(); } catch (e) {} }
  function beep(ms) {
    if (!audio || audio.state !== 'running') return;
    try {
      const o = audio.createOscillator(), g = audio.createGain(), t = audio.currentTime;
      o.type = 'sine'; o.frequency.value = 880;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.25, t + 0.02);
      g.gain.setValueAtTime(0.25, t + Math.max(0.03, ms / 1000 - 0.04));
      g.gain.exponentialRampToValueAtTime(0.0001, t + ms / 1000);
      o.connect(g).connect(audio.destination);
      o.start(t); o.stop(t + ms / 1000 + 0.02);
    } catch (e) {}
  }
  if (!navigator.vibrate) {
    // Gleiche Muster wie auf Android: [an, aus, an, …] in Millisekunden
    navigator.vibrate = function (pattern) {
      const p = Array.isArray(pattern) ? pattern : [pattern];
      let at = 0;
      p.forEach((ms, i) => {
        if (i % 2 === 0 && ms > 0) setTimeout(() => { haptic(); beep(Math.min(ms, 400)); }, at);
        at += ms;
      });
      return true;
    };
  }

  /* ---------- 4) Kompass-Freigabe ---------- */
  function askCompass() {
    try {
      if (window.DeviceOrientationEvent && DeviceOrientationEvent.requestPermission && !askCompass.done) {
        askCompass.done = true;
        DeviceOrientationEvent.requestPermission().catch(() => { askCompass.done = false; });
      }
    } catch (e) {}
  }
  const btnStart = document.getElementById('btnStart');
  if (btnStart) btnStart.addEventListener('click', askCompass);

  /* ---------- 5) Speicher dauerhaft ---------- */
  try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {}); } catch (e) {}

  /* ---------- Texte an das iPhone anpassen ---------- */
  // GPX-Dateien: Safari kennt die Endung nicht und graut sie sonst in „Dateien“ aus
  const gpx = document.getElementById('gpxInput');
  if (gpx) gpx.removeAttribute('accept');
  const bkSave = document.getElementById('bkSave');
  if (bkSave) bkSave.textContent = '⬇ Sicherung speichern („In Dateien sichern“)';
  const bkShare = document.getElementById('bkShare');
  if (bkShare) bkShare.textContent = '📤 Sicherung teilen (iCloud Drive, Mail …)';
  document.querySelectorAll('#backup > .hint').forEach((p) => { p.innerHTML = p.innerHTML.replace('Google Drive', 'iCloud Drive („Dateien“-App)'); });

  /* ---------- 6) Hinweis: Zum Home-Bildschirm ---------- */
  const HINT_KEY = 'outdoorNavi.iosInstallHint';
  if (!standalone) {
    let seen = 0;
    try { seen = +localStorage.getItem(HINT_KEY) || 0; } catch (e) {}
    if (Date.now() - seen > 7 * 864e5) {
      const box = document.createElement('div');
      box.id = 'iosInstall';
      box.innerHTML = `<b>Als App installieren</b>
        <p>Tippe unten in Safari auf <span class="ios-share" aria-label="Teilen">⬆︎</span> <b>Teilen</b> und dann auf
        <b>„Zum Home-Bildschirm“</b>. Dann läuft Outdoor Navi im Vollbild und offline – und Safari löscht
        deine Touren nicht nach 7 Tagen ohne Nutzung.</p>
        <button type="button" class="primary">Verstanden</button>`;
      document.body.appendChild(box);
      box.querySelector('button').onclick = () => {
        box.remove();
        try { localStorage.setItem(HINT_KEY, String(Date.now())); } catch (e) {}
      };
    }
  }
})();
