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
    el('bkInfo').innerHTML = `Auf diesem Handy: <b>${t}</b> Touren, <b>${p}</b> Fotos.<br>`
      + (last ? `Letzte Sicherung: ${new Date(last).toLocaleDateString('de-DE')}` : '<span class="warn">Noch nie gesichert.</span>');
  }
  el('btnBackup').onclick = () => { el('menu').hidden = true; el('backup').hidden = false; status(''); renderInfo(); };
  el('bkClose').onclick = () => { el('backup').hidden = true; };
  el('bkSave').onclick = () => exportBackup(false);
  el('bkShare').onclick = () => exportBackup(true);
  el('bkFile').onchange = (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) importBackup(f); };
  if (!navigator.canShare) el('bkShare').hidden = true;

  // Erinnerung: Touren vorhanden, aber seit 30 Tagen (oder nie) gesichert
  setTimeout(async () => {
    try {
      const last = +localStorage.getItem(LAST_KEY) || 0;
      const tours = await getAll('outdoorNavi.tours', 'tours');
      const newer = tours.filter((x) => x.start > last).length;
      if (newer >= 3 && Date.now() - last > 30 * 864e5) toast(`💾 ${newer} Touren noch nicht gesichert – ☰ → Datensicherung`, 6000);
    } catch (e) {}
  }, 8000);
})();
