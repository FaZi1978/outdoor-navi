'use strict';
/* =========================================================
   Datensicherung
   Alle Touren (mit Bild), Fotos und Einstellungen (Fitnessdaten,
   Routenplan, Höhenabgleich, Ebenen …) liegen nur im Browser-Speicher
   des Handys. Hier: Export in EINE Datei (JSON) und Wiederherstellen.
   Bilder werden dafür als Text (Base64) in die Datei geschrieben.
   ========================================================= */
(function () {
  const el = (id) => document.getElementById(id);
  const LAST_KEY = 'outdoorNavi.lastBackup';
  const DBS = [{ name: 'outdoorNavi.tours', store: 'tours' }, { name: 'outdoorNavi.photos', store: 'photos' },
    { name: 'outdoorNavi.routes', store: 'routes' }];   // gespeicherte Routen (route.js)

  /* ---------- IndexedDB ---------- */
  function openDb(name, store) {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(name, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(store, { keyPath: 'id' });
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  async function getAll(name, store) {
    const db = await openDb(name, store);
    return new Promise((resolve, reject) => {
      const r = db.transaction(store, 'readonly').objectStore(store).getAll();
      r.onsuccess = () => { db.close(); resolve(r.result); };
      r.onerror = () => { db.close(); reject(r.error); };
    });
  }
  async function putAll(name, store, items) {
    const db = await openDb(name, store);
    return new Promise((resolve, reject) => {
      const tx = db.transaction(store, 'readwrite');
      items.forEach((it) => tx.objectStore(store).put(it));
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => { db.close(); reject(tx.error); };
    });
  }

  /* ---------- Bilder <-> Text ---------- */
  const blobToData = (b) => new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(fr.result); fr.onerror = () => reject(fr.error);
    fr.readAsDataURL(b);
  });
  async function pack(rec) {
    const out = {};
    for (const [k, v] of Object.entries(rec)) out[k] = v instanceof Blob ? { __blob: await blobToData(v) } : v;
    return out;
  }
  async function unpack(rec) {
    const out = {};
    for (const [k, v] of Object.entries(rec)) out[k] = v && v.__blob ? await (await fetch(v.__blob)).blob() : v;
    return out;
  }

  /* ---------- Export ---------- */
  async function buildBackup() {
    const ls = {};
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith('outdoorNavi.')) ls[k] = localStorage.getItem(k);
    }
    const data = { app: 'Outdoor Navi', format: 1, created: new Date().toISOString(), localStorage: ls };
    for (const d of DBS) {
      const items = await getAll(d.name, d.store);
      data[d.store] = [];
      for (const it of items) data[d.store].push(await pack(it));
    }
    return data;
  }
  const fileName = () => 'outdoor-navi-sicherung-' + new Date().toISOString().slice(0, 10) + '.json';

  async function exportBackup(share) {
    status('Sicherung wird erstellt…');
    try {
      const data = await buildBackup();
      const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
      const file = new File([blob], fileName(), { type: 'application/json' });
      let how = 'shared';
      if (share && navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({ files: [file], title: 'Outdoor Navi – Sicherung' });
      } else {
        how = await saveFile(blob, file.name, 'Outdoor Navi – Sicherung');
        if (how === 'aborted') { status('Teilen abgebrochen.'); return; }
      }
      try { localStorage.setItem(LAST_KEY, String(Date.now())); } catch (e) {}
      status(`✔ Sicherung erstellt: ${data.tours.length} Touren, ${data.photos.length} Fotos, ${(blob.size / 1e6).toFixed(1)} MB`
        + (how !== 'downloaded' ? '' : window.isIOS ? ' – liegt in der „Dateien“-App unter „Downloads“.' : ' – liegt im Ordner „Downloads“.'));
    } catch (e) {
      if (e && e.name === 'AbortError') { status('Teilen abgebrochen.'); return; }
      status('Sicherung fehlgeschlagen: ' + (e && e.message ? e.message : e), true);
    }
  }

  /* ---------- Import ---------- */
  async function importBackup(file) {
    status('Sicherung wird gelesen…');
    try {
      const data = JSON.parse(await file.text());
      if (data.app !== 'Outdoor Navi' || !data.format) throw new Error('Keine Outdoor-Navi-Sicherung');
      const nT = (data.tours || []).length, nP = (data.photos || []).length;
      if (!confirm(`Sicherung vom ${new Date(data.created).toLocaleString('de-DE')} einspielen?\n${nT} Touren, ${nP} Fotos und die Einstellungen.\n\nVorhandene Touren und Fotos bleiben erhalten; gleiche Einträge werden ersetzt.`)) { status(''); return; }
      for (const d of DBS) {
        const items = [];
        for (const it of data[d.store] || []) items.push(await unpack(it));
        if (items.length) await putAll(d.name, d.store, items);
      }
      // Einstellungen übernehmen – laufende Aufzeichnung nicht überschreiben
      Object.entries(data.localStorage || {}).forEach(([k, v]) => {
        if (k === 'outdoorNavi.v1' && state.running) return;
        try { localStorage.setItem(k, v); } catch (e) {}
      });
      status(`✔ ${nT} Touren und ${nP} Fotos wiederhergestellt – App wird neu geladen…`);
      setTimeout(() => location.reload(), 1500);
    } catch (e) {
      status('Einspielen fehlgeschlagen: ' + (e && e.message ? e.message : e), true);
    }
  }

  /* ---------- Fenster ---------- */
  function status(msg, warn) {
    const p = el('bkStatus');
    p.textContent = msg; p.hidden = !msg; p.classList.toggle('warn', !!warn);
  }
  async function renderInfo() {
    let t = 0, p = 0;
    try { t = (await getAll('outdoorNavi.tours', 'tours')).length; p = (await getAll('outdoorNavi.photos', 'photos')).length; } catch (e) {}
    const last = +localStorage.getItem(LAST_KEY) || 0;
    el('bkInfo').innerHTML = `Auf diesem Handy: <b>${t}</b> Tour${t === 1 ? '' : 'en'}, <b>${p}</b> Foto${p === 1 ? '' : 's'}.<br>`
      + (last ? `Letzte Sicherung: ${new Date(last).toLocaleDateString('de-DE')}` : '<span class="warn">Noch nie gesichert.</span>');
    renderGuard();
  }
  el('btnBackup').onclick = () => { el('menu').hidden = true; el('backup').hidden = false; status(''); renderInfo(); };
  el('bkClose').onclick = () => { el('backup').hidden = true; };
  el('bkSave').onclick = () => exportBackup(false);
  el('bkShare').onclick = () => exportBackup(true);
  el('bkFile').onchange = (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) importBackup(f); };
  if (!navigator.canShare) el('bkShare').hidden = true;

  /* ---------- Speicherschutz ----------
     Ohne „dauerhaften Speicher“ darf der Browser die Daten der App löschen, z. B. wenn der
     Handyspeicher knapp wird. Die App bittet darum (Chrome gewährt es meist für installierte Apps,
     Safari für Apps auf dem Home-Bildschirm) und zeigt an, ob es geklappt hat. */
  const guard = { persisted: null, used: 0, quota: 0 };
  async function checkGuard() {
    try {
      if (navigator.storage && navigator.storage.persisted) {
        guard.persisted = await navigator.storage.persisted();
        if (!guard.persisted && navigator.storage.persist) guard.persisted = await navigator.storage.persist();
      }
      if (navigator.storage && navigator.storage.estimate) {
        const e = await navigator.storage.estimate();
        guard.used = e.usage || 0; guard.quota = e.quota || 0;
      }
    } catch (e) {}
    renderGuard();
  }
  const mb = (b) => b >= 1e9 ? (b / 1e9).toFixed(1).replace('.', ',') + ' GB' : b < 1e6 ? 'unter 1 MB' : Math.round(b / 1e6) + ' MB';
  function renderGuard() {
    const p = el('bkGuard');
    if (guard.persisted == null) { p.hidden = true; return; }
    p.hidden = false;
    p.classList.toggle('warn', !guard.persisted);
    const tight = guard.quota && guard.used / guard.quota > 0.8;
    p.innerHTML = (guard.persisted
      ? '🛡 Speicher geschützt: Der Browser löscht die Daten nicht von selbst.'
      : '⚠ Speicher <b>nicht</b> geschützt: Der Browser darf die Daten löschen, z. B. wenn der Handyspeicher knapp wird. '
        + (window.isIOS ? 'Abhilfe: App über „Teilen → Zum Home-Bildschirm“ installieren und nur darüber öffnen.'
          : 'Abhilfe: App installieren (Chrome-Menü ⋮ → „App installieren“) und nur über das App-Symbol öffnen.')
        + ' Bis dahin bitte regelmäßig sichern.')
      + (guard.quota ? `<br><small>Belegt: ${mb(guard.used)} von ${mb(guard.quota)}${tight ? ' – fast voll! Offline-Karten löschen schafft Platz.' : ''}</small>` : '');
  }
  checkGuard();

  /* ---------- Nach jeder Tour eine Sicherung anbieten ---------- */
  const ASK_KEY = 'outdoorNavi.backupAsk';
  const askOn = () => { try { return localStorage.getItem(ASK_KEY) !== '0'; } catch (e) { return true; } };
  el('bkAskOpt').checked = askOn();
  el('bkAskOpt').onchange = (e) => { try { localStorage.setItem(ASK_KEY, e.target.checked ? '1' : '0'); } catch (x) {} };
  window.addEventListener('toursaved', async () => {
    if (!askOn()) return;
    let n = 0;
    try { n = (await getAll('outdoorNavi.tours', 'tours')).length; } catch (e) {}
    const last = +localStorage.getItem(LAST_KEY) || 0;
    el('bkAskText').innerHTML = (n === 1 ? 'Deine Tour liegt' : `Deine ${n} Touren liegen`) + ' nur im Speicher dieses Handys. '
      + (last ? `Letzte Sicherung: ${new Date(last).toLocaleDateString('de-DE')}.` : '<b>Bisher gibt es keine Sicherung.</b>')
      + (guard.persisted === false ? ' ⚠ Der Browser schützt den Speicher nicht dauerhaft.' : '')
      + '<br>Am sichersten: per „Teilen“ in Google Drive oder per E-Mail ablegen.';
    el('bkAskShare').hidden = !navigator.canShare;
    el('bkAsk').hidden = false;
  });
  const fromAsk = (share) => {
    el('bkAsk').hidden = true;
    el('backup').hidden = false; renderInfo();   // Fortschritt/Ergebnis im Sicherungsfenster
    exportBackup(share);
  };
  el('bkAskSave').onclick = () => fromAsk(false);
  el('bkAskShare').onclick = () => fromAsk(true);
  el('bkAskLater').onclick = () => { el('bkAsk').hidden = true; toast('💾 Sicherung jederzeit unter ☰ → Datensicherung', 3500); };

  // Erinnerung beim Start: ungesicherte Touren älter als 7 Tage – bzw. ungeschützter Speicher
  setTimeout(async () => {
    try {
      const last = +localStorage.getItem(LAST_KEY) || 0;
      const tours = await getAll('outdoorNavi.tours', 'tours');
      const newer = tours.filter((x) => x.start > last).length;
      if (newer >= 1 && Date.now() - last > 7 * 864e5)
        toast(`💾 ${newer} Tour${newer === 1 ? '' : 'en'} noch nicht gesichert – ☰ → Datensicherung`
          + (guard.persisted === false ? '. Achtung: Der Browser kann die Daten sonst löschen.' : ''), 7000);
    } catch (e) {}
  }, 8000);
})();
