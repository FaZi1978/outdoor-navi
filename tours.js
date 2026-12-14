'use strict';
/* =========================================================
   Meine Touren
   - Jede beendete Aufzeichnung wird mit allen Daten gespeichert
     (IndexedDB, nur auf dem Gerät)
   - Zu jeder Tour wird ein Bild der Gesamtstrecke auf der
     Topokarte erzeugt
   - Liste nach Datum (neueste zuerst), Detailansicht je Tour
   ========================================================= */
(function () {
  const el = (id) => document.getElementById(id);
  const IMG_W = 800, IMG_H = 520;

  /* ---------- IndexedDB ---------- */
  const dbReady = new Promise((resolve, reject) => {
    const req = indexedDB.open('outdoorNavi.tours', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('tours', { keyPath: 'id' });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  async function store(mode, fn) {
    const db = await dbReady;
    return new Promise((resolve, reject) => {
      const t = db.transaction('tours', mode);
      const r = fn(t.objectStore('tours'));
      t.oncomplete = () => resolve(r && r.result);
      t.onerror = () => reject(t.error);
    });
  }
  const allTours = () => store('readonly', (s) => s.getAll());
  const getTour = (id) => store('readonly', (s) => s.get(id));
  const putTour = (t) => store('readwrite', (s) => s.put(t));
  const delTour = (id) => store('readwrite', (s) => s.delete(id));

  /* ---------- Statistik ---------- */
  function computeStats(points, activeMs, maxSpeed, distance) {
    let up = 0, down = 0, ref = null, minE = Infinity, maxE = -Infinity;
    points.forEach((p) => {
      const e = p[2];
      if (e == null) return;
      minE = Math.min(minE, e); maxE = Math.max(maxE, e);
      if (ref == null) { ref = e; return; }
      // 10-m-Schwelle: GPS-Höhe schwankt stark
      if (e - ref >= 10) { up += e - ref; ref = e; } else if (ref - e >= 10) { down += ref - e; ref = e; }
    });
    const start = points[0][3], end = points[points.length - 1][3];
    return {
      distance, activeMs, totalMs: end - start,
      avg: activeMs > 0 ? distance / (activeMs / 1000) : 0,   // m/s
      maxSpeed: maxSpeed || 0,
      up: Math.round(up), down: Math.round(down),
      minEle: isFinite(minE) ? Math.round(minE) : null, maxEle: isFinite(maxE) ? Math.round(maxE) : null
    };
  }

  /* ---------- Tourbild: Strecke auf der Topokarte ---------- */
  function loadImg(src) {
    return new Promise((resolve) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      const timer = setTimeout(() => resolve(null), 8000);
      img.onload = () => { clearTimeout(timer); resolve(img); };
      img.onerror = () => { clearTimeout(timer); resolve(null); };
      img.src = src;
    });
  }
  async function makeTourImage(points) {
    const crs = L.CRS.EPSG3857, pad = 50;
    const lls = points.map((p) => L.latLng(p[0], p[1]));
    // größte Zoomstufe, bei der die ganze Strecke ins Bild passt
    let z = 16;
    for (; z > 3; z--) {
      const px = lls.map((ll) => crs.latLngToPoint(ll, z));
      const b = L.bounds(px);
      if (b.max.x - b.min.x <= IMG_W - 2 * pad && b.max.y - b.min.y <= IMG_H - 2 * pad) break;
    }
    const px = lls.map((ll) => crs.latLngToPoint(ll, z));
    const b = L.bounds(px);
    const ox = (b.min.x + b.max.x) / 2 - IMG_W / 2, oy = (b.min.y + b.max.y) / 2 - IMG_H / 2;

    const cv = document.createElement('canvas'); cv.width = IMG_W; cv.height = IMG_H;
    const g = cv.getContext('2d');
    g.fillStyle = '#eef0e8'; g.fillRect(0, 0, IMG_W, IMG_H);

    // Kartenkacheln (aus dem Offline-Speicher oder dem Netz)
    const jobs = [];
    let loaded = 0;
    for (let x = Math.floor(ox / 256); x <= Math.floor((ox + IMG_W) / 256); x++) {
      for (let y = Math.floor(oy / 256); y <= Math.floor((oy + IMG_H) / 256); y++) {
        const s = 'abc'[Math.abs(x + y) % 3];
        jobs.push(loadImg(`https://${s}.tile.opentopomap.org/${z}/${x}/${y}.png`).then((img) => {
          if (img) { g.drawImage(img, x * 256 - ox, y * 256 - oy); loaded++; }
        }));
      }
    }
    await Promise.all(jobs);
    const complete = loaded === jobs.length;

    // Strecke (Abschnitte nach Pausen getrennt)
    const draw = (color, width) => {
      g.strokeStyle = color; g.lineWidth = width; g.lineJoin = 'round'; g.lineCap = 'round';
      g.beginPath();
      points.forEach((p, i) => {
        const q = px[i];
        if (i === 0 || p[4]) g.moveTo(q.x - ox, q.y - oy); else g.lineTo(q.x - ox, q.y - oy);
      });
      g.stroke();
    };
    draw('rgba(255,255,255,0.9)', 9);
    draw('#d6332a', 5);
    const dot = (q, fill, label) => {
      g.beginPath(); g.arc(q.x - ox, q.y - oy, 11, 0, Math.PI * 2);
      g.fillStyle = fill; g.fill(); g.lineWidth = 3; g.strokeStyle = '#fff'; g.stroke();
      g.fillStyle = '#fff'; g.font = 'bold 12px system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText(label, q.x - ox, q.y - oy + 0.5);
    };
    dot(px[px.length - 1], '#1d241f', 'Z');
    dot(px[0], '#2f8a3a', 'S');

    // Namensnennung (Pflicht nach CC-BY-SA)
    g.font = '11px system-ui, sans-serif'; g.textAlign = 'right'; g.textBaseline = 'bottom';
    const txt = '© OpenTopoMap (CC-BY-SA), © OpenStreetMap';
    const w = g.measureText(txt).width;
    g.fillStyle = 'rgba(255,255,255,0.8)'; g.fillRect(IMG_W - w - 10, IMG_H - 18, w + 10, 18);
    g.fillStyle = '#333'; g.fillText(txt, IMG_W - 5, IMG_H - 4);

    const blob = await new Promise((r) => cv.toBlob(r, 'image/jpeg', 0.88));
    return { blob, complete };
  }

  // Tourbilder, bei denen Kartenteile fehlten (z. B. schlechter Empfang beim Speichern),
  // werden nachgebessert, sobald Internet da ist
  const fixing = new Set();
  async function repairImage(t) {
    if (t.imageComplete === true || !navigator.onLine || fixing.has(t.id)) return null;
    fixing.add(t.id);
    try {
      const r = await makeTourImage(t.points);
      if (r.blob && (r.complete || !t.image)) {
        t.image = r.blob; t.imageComplete = r.complete;
        await putTour(t);
        return t;
      }
    } catch (e) { console.error('Tourbild nachbessern', e); }
    finally { fixing.delete(t.id); }
    return null;
  }

  /* ---------- Tour speichern (aufgerufen von app.js) ---------- */
  window.saveTour = async function (s) {
    try {
      const points = s.points.map((p) => p.slice());
      if (points.length < 2) return null;
      const start = s.startedAt || points[0][3];
      const end = s.endedAt || points[points.length - 1][3];
      const id = 'tour-' + start;
      if (await getTour(id)) return id;   // schon gespeichert
      const stats = computeStats(points, s.activeMs, s.maxSpeed, s.distance);
      // Kalorien (Schätzung) mit den Fitnessdaten zum Zeitpunkt der Tour festhalten
      stats.mode = s.mode || 'walk';
      const motor = stats.mode === 'moto' || stats.mode === 'car';
      const fp = window.fitness && fitness.profile();
      if (fp && !motor) {
        stats.activity = fitness.actFor(stats.mode) || fp.activity;
        stats.kcal = Math.round(fitness.calcKcal(points, { activity: stats.activity, hr: s.hr }) || 0);
      }
      let image = null, imageComplete = false;
      try { const r = await makeTourImage(points); image = r.blob; imageComplete = r.complete; } catch (e) { console.error('Tourbild', e); }
      const d = new Date(start);
      // Maximale Schräglage (Motorrad, lean.js)
      if (s.leanMax && (s.leanMax.l || s.leanMax.r)) stats.leanMax = { l: s.leanMax.l, r: s.leanMax.r };
      // Puls (Brustgurt, hr.js): [[zeit, bpm], …]
      const hr = Array.isArray(s.hr) && s.hr.length ? s.hr.slice() : null;
      if (hr) {
        stats.hrAvg = Math.round(hr.reduce((a, x) => a + x[1], 0) / hr.length);
        stats.hrMax = Math.round(Math.max(...hr.map((x) => x[1])));
      }
      const tour = {
        id, start, end, points, stats, image, imageComplete, hr,
        name: 'Tour am ' + d.toLocaleDateString('de-DE', { weekday: 'long', day: '2-digit', month: '2-digit', year: 'numeric' })
      };
      await putTour(tour);
      if (!el('tours').hidden) renderList();
      window.dispatchEvent(new CustomEvent('toursaved', { detail: id }));   // backup.js bietet eine Sicherung an
      return id;
    } catch (e) {
      console.error(e); toast('Tour konnte nicht gespeichert werden');
      return null;
    }
  };

  /* ---------- Fortbewegungsart einer Tour ---------- */
  const MODE_ICON = { walk: '🥾', run: '🏃', bike: '🚲', moto: '🏍', car: '🚗' };
  const MODE_NAME = { walk: 'Wandern', run: 'Joggen', bike: 'Fahrrad', moto: 'Motorrad', car: 'Auto' };
  const modeOf = (t) => (t.stats && MODE_ICON[t.stats.mode] ? t.stats.mode : 'walk');   // alte Touren = Wandern
  const modeIcon = (t) => MODE_ICON[modeOf(t)];
  const isMotor = (t) => t.stats && (t.stats.mode === 'moto' || t.stats.mode === 'car');

  /* ---------- Formatierung ---------- */
  const kmh = (ms) => (ms * 3.6).toFixed(1).replace('.', ',') + ' km/h';
  const dur = (ms) => { const m = Math.round(ms / 60000); return Math.floor(m / 60) + ':' + String(m % 60).padStart(2, '0') + ' h'; };
  const dateStr = (t) => new Date(t).toLocaleDateString('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric' });
  const timeStr = (t) => new Date(t).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  /* ---------- Liste ---------- */
  const objUrls = [];
  const blobUrl = (b) => { const u = URL.createObjectURL(b); objUrls.push(u); return u; };
  function freeUrls() { while (objUrls.length) URL.revokeObjectURL(objUrls.pop()); }

  // Fotos einer Tour: fest verknüpfte (tourId) + alle, die während der Tour aufgenommen wurden
  const belongs = (p, t) => p.tourId === t.id || (!p.tourId && p.taken && p.taken >= t.start - 60000 && p.taken <= t.end + 60000);
  async function tourPhotos(t) {
    try { return (await photoStore.all()).filter((p) => belongs(p, t)).sort((a, b) => (a.taken || 0) - (b.taken || 0)); }
    catch (e) { return []; }
  }

  async function renderList() {
    freeUrls();
    const tours = (await allTours()).sort((a, b) => b.start - a.start);
    let allPhotos = [];
    try { allPhotos = await photoStore.all(); } catch (e) {}
    const photoCount = (t) => allPhotos.filter((p) => belongs(p, t)).length;
    // Kilometer je Kategorie getrennt (nicht zusammengezählt)
    const cats = Object.keys(MODE_ICON).map((m) => {
      const list = tours.filter((t) => modeOf(t) === m);
      return { m, n: list.length, km: list.reduce((s, t) => s + t.stats.distance, 0), wk: currentKm(list, 'week') };
    }).filter((c) => c.n);
    el('toursBody').innerHTML = `
      <p class="t-sum">${tours.length} Tour${tours.length === 1 ? '' : 'en'}</p>
      ${cats.length ? `<div class="t-cats">${cats.map((c) => `<button data-cat="${c.m}" title="Statistik ${MODE_NAME[c.m]}">
        <span>${MODE_ICON[c.m]} ${MODE_NAME[c.m]}</span><b>${fmtKm(c.km, 1)} km</b><small>${c.n} Tour${c.n === 1 ? '' : 'en'}</small>${goalOf(c.m, 'week')
          ? `<small>🎯 Woche ${fmtKm(c.wk * 1000, 1)}/${goalOf(c.m, 'week').toLocaleString('de-DE')} km</small>${goalBar(c.wk, goalOf(c.m, 'week'))}` : ''}</button>`).join('')}</div>` : ''}
      ${tours.length ? '<button id="tStatsBtn" class="t-statsbtn">📊 Wochen- und Monatsbilanz je Kategorie</button>' : ''}
      ${tours.length ? '' : '<p class="hint">Noch keine Touren gespeichert. Starte eine Aufzeichnung mit ▶ Start – beim Beenden (■ Stopp) wird die Tour hier abgelegt.</p>'}
      <ul class="t-list">${tours.map((t) => `
        <li data-id="${t.id}">
          ${t.image ? `<img src="${blobUrl(t.image)}" alt="">` : '<div class="t-noimg">🗺</div>'}
          <div class="t-txt">
            <b>${modeIcon(t)} ${esc(t.name)}</b>
            <small>${dateStr(t.start)}, ${timeStr(t.start)} Uhr</small>
            <span>${fmtKm(t.stats.distance)} km · ${dur(t.stats.activeMs)} · Ø ${kmh(t.stats.avg)}${photoCount(t) ? ` · 📷 ${photoCount(t)}` : ''}</span>
          </div>
          <button class="t-del" title="Tour löschen" aria-label="Tour löschen">🗑</button>
        </li>`).join('')}</ul>`;
    el('toursBody').querySelectorAll('.t-list li').forEach((li) => {
      li.onclick = () => openDetail(li.dataset.id);
      li.querySelector('.t-del').onclick = async (e) => {
        e.stopPropagation();   // nicht die Detailansicht öffnen
        const t = tours.find((x) => x.id === li.dataset.id);
        if (!t || !confirm(`„${t.name}“ wirklich löschen? Das kann nicht rückgängig gemacht werden.`)) return;
        if (shownId === t.id) hideOnMap();
        await delTour(t.id);
        toast('Tour gelöscht');
        renderList();
      };
    });
    if (el('tStatsBtn')) el('tStatsBtn').onclick = () => renderStats(tours, 'week', cats.length ? cats[0].m : 'walk');
    el('toursBody').querySelectorAll('.t-cats button').forEach((b) => { b.onclick = () => renderStats(tours, 'week', b.dataset.cat); });
    el('toursTitle').textContent = 'Meine Touren';
    el('toursBack').hidden = true;
    // Unvollständige Tourbilder nacheinander im Hintergrund nachbessern
    for (const t of tours) {
      const fixed = await repairImage(t);
      if (!fixed || el('tours').hidden) continue;
      const img = el('toursBody').querySelector(`.t-list li[data-id="${t.id}"] img`);
      if (img) img.src = blobUrl(fixed.image);
    }
  }

  /* ---------- Kilometer-Zwischenzeiten (Tourdetails) ---------- */
  function splitsHtml(t) {
    if (isMotor(t) || !window.sport) return '';
    const sp = sport.splits(t.points);
    if (!sp.length) return '';
    const run = modeOf(t) !== 'bike';
    const best = Math.min(...sp);
    const val = (ms) => run ? sport.clock(ms) + ' /km' : (3600000 / ms).toFixed(1).replace('.', ',') + ' km/h';
    return `<details class="t-splits"${modeOf(t) === 'run' ? ' open' : ''}><summary>⏱ Kilometer-Zwischenzeiten (${sp.length})</summary>
      <table class="st-table"><tr><th>km</th><th>${run ? 'Pace' : 'Tempo'}</th><th>Zeit gesamt</th></tr>
      ${sp.map((ms, i) => `<tr class="${ms === best ? 'best' : ''}"><td>${i + 1}</td><td>${val(ms)}${ms === best ? ' 🏆' : ''}</td><td>${sport.clock(sp.slice(0, i + 1).reduce((a, b) => a + b, 0))}</td></tr>`).join('')}
      </table></details>`;
  }

  /* ---------- Ziele je Kategorie (Woche / Monat) ---------- */
  const GOAL_KEY = 'outdoorNavi.goals';
  let goals = {};
  try { goals = JSON.parse(localStorage.getItem(GOAL_KEY)) || {}; } catch (e) {}
  const goalOf = (cat, per) => (goals[cat] && +goals[cat][per]) || 0;
  function setGoal(cat, per, cb) {
    const cur = goalOf(cat, per);
    const v = prompt(`${MODE_ICON[cat]} ${MODE_NAME[cat]}: Ziel pro ${per === 'week' ? 'Woche' : 'Monat'} in km (0 = kein Ziel):`, cur || '');
    if (v == null) return;
    const km = Math.max(0, parseFloat(String(v).replace(',', '.')) || 0);
    goals[cat] = Object.assign({}, goals[cat], { [per]: km });
    try { localStorage.setItem(GOAL_KEY, JSON.stringify(goals)); } catch (e) {}
    cb();
  }
  function goalBar(km, goal) {
    const pct = Math.min(100, Math.round(km / goal * 100));
    return `<div class="goal-bar${km >= goal ? ' done' : ''}"><i style="width:${pct}%"></i></div>`;
  }
  // Strecke der laufenden Woche / des laufenden Monats in einer Kategorie
  function currentKm(list, per) {
    const now = new Date();
    const from = per === 'month' ? new Date(now.getFullYear(), now.getMonth(), 1)
      : new Date(now.getFullYear(), now.getMonth(), now.getDate() - ((now.getDay() + 6) % 7));
    return list.filter((t) => t.start >= from.getTime()).reduce((s, t) => s + t.stats.distance / 1000, 0);
  }

  /* ---------- Persönliche Bestwerte je Kategorie ---------- */
  function bestsHtml(list, cat) {
    if (!list.length) return '';
    const f1 = (v) => v.toLocaleString('de-DE', { maximumFractionDigits: 1 });
    const maxBy = (fn) => list.reduce((b, t) => (fn(t) > fn(b) ? t : b), list[0]);
    const day = (t) => new Date(t.start).toLocaleDateString('de-DE');
    const rows = [];
    const longest = maxBy((t) => t.stats.distance);
    rows.push(['Längste Tour', f1(longest.stats.distance / 1000) + ' km', day(longest)]);
    const climb = maxBy((t) => t.stats.up || 0);
    if (climb.stats.up) rows.push(['Meiste Höhenmeter', '↗ ' + Math.round(climb.stats.up).toLocaleString('de-DE') + ' m', day(climb)]);
    const dura = maxBy((t) => t.stats.activeMs || 0);
    rows.push(['Längste Zeit in Bewegung', dur(dura.stats.activeMs), day(dura)]);
    const fast = list.filter((t) => t.stats.distance >= 1000);
    if (fast.length) {
      const f = fast.reduce((b, t) => (t.stats.avg > b.stats.avg ? t : b), fast[0]);
      rows.push(['Höchster Schnitt', kmh(f.stats.avg), day(f)]);
    }
    if (window.sport && (cat === 'run' || cat === 'walk' || cat === 'bike')) {
      const dists = cat === 'bike' ? [[10000, '10 km'], [20000, '20 km'], [50000, '50 km']]
        : cat === 'run' ? [[1000, '1 km'], [5000, '5 km'], [10000, '10 km'], [21097, 'Halbmarathon']] : [[5000, '5 km'], [10000, '10 km']];
      dists.forEach(([m, label]) => {
        let best = null, bt = null;
        list.forEach((t) => { const ms = sport.fastest(t.points, m); if (ms != null && (best == null || ms < best)) { best = ms; bt = t; } });
        if (best != null) rows.push([`Schnellste ${label}`, sport.clock(best) + (cat === 'bike' || m === 1000 ? '' : ` (${sport.clock(best / (m / 1000))} /km)`), day(bt)]);
      });
    }
    return `<h4>🏆 Bestwerte ${MODE_NAME[cat]}</h4>
      <table class="st-table bests">${rows.map((r) => `<tr><td>${r[0]}</td><td><b>${r[1]}</b></td><td><small>${r[2]}</small></td></tr>`).join('')}</table>`;
  }

  /* ---------- Statistik: Wochen / Monate ---------- */
  const kcalOf = (t) => isMotor(t) ? 0 : t.stats.kcal != null ? t.stats.kcal
    : (window.fitness && fitness.profile() ? Math.round(fitness.calcKcal(t.points, { activity: fitness.actFor(modeOf(t)), hr: t.hr }) || 0) : 0);
  function periodKey(ts, mode) {
    const d = new Date(ts);
    if (mode === 'month') return { key: d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'),
      label: d.toLocaleDateString('de-DE', { month: 'short' }) + (d.getMonth() === 0 ? ' ' + String(d.getFullYear()).slice(2) : '') };
    // Woche ab Montag
    const m = new Date(d.getFullYear(), d.getMonth(), d.getDate() - ((d.getDay() + 6) % 7));
    // Kalenderwoche nach ISO 8601
    const th = new Date(m.getFullYear(), m.getMonth(), m.getDate() + 3);
    const w1 = new Date(th.getFullYear(), 0, 4);
    const kw = 1 + Math.round(((th - w1) / 864e5 - 3 + ((w1.getDay() + 6) % 7)) / 7);
    return { key: m.toISOString().slice(0, 10), label: 'KW ' + kw, start: m };
  }
  function renderStats(allList, mode, cat) {
    freeUrls();
    cat = MODE_ICON[cat] ? cat : 'walk';
    const tours = allList.filter((t) => modeOf(t) === cat);   // jede Kategorie getrennt
    const motorCat = cat === 'moto' || cat === 'car';
    const N = 12;
    // die letzten 12 Wochen bzw. Monate (auch leere) anlegen
    const now = new Date(), periods = [];
    for (let i = N - 1; i >= 0; i--) {
      const d = mode === 'month' ? new Date(now.getFullYear(), now.getMonth() - i, 15) : new Date(now.getTime() - i * 7 * 864e5);
      const p = periodKey(d.getTime(), mode);
      periods.push(Object.assign(p, { km: 0, up: 0, kcal: 0, n: 0, ms: 0 }));
    }
    const byKey = Object.fromEntries(periods.map((p) => [p.key, p]));
    tours.forEach((t) => {
      const p = byKey[periodKey(t.start, mode).key];
      if (!p) return;
      p.km += t.stats.distance / 1000; p.up += t.stats.up || 0; p.kcal += kcalOf(t); p.n++; p.ms += t.stats.activeMs || 0;
    });
    const maxKm = Math.max(1, ...periods.map((p) => p.km));
    const sum = periods.reduce((s, p) => ({ km: s.km + p.km, up: s.up + p.up, kcal: s.kcal + p.kcal, n: s.n + p.n, ms: s.ms + p.ms }), { km: 0, up: 0, kcal: 0, n: 0, ms: 0 });
    const year = now.getFullYear();
    const yr = tours.filter((t) => new Date(t.start).getFullYear() === year)
      .reduce((s, t) => ({ km: s.km + t.stats.distance / 1000, up: s.up + (t.stats.up || 0), n: s.n + 1 }), { km: 0, up: 0, n: 0 });
    const f1 = (v) => v.toLocaleString('de-DE', { maximumFractionDigits: 1 });
    const f0 = (v) => Math.round(v).toLocaleString('de-DE');
    const BW = 100 / N;
    el('toursBody').innerHTML = `
      <div class="st-cats">${Object.keys(MODE_ICON).map((m) => `<button data-cat="${m}" class="${m === cat ? 'primary' : ''}" title="${MODE_NAME[m]}">${MODE_ICON[m]}<small>${MODE_NAME[m]}</small></button>`).join('')}</div>
      <h4 class="st-head">${MODE_ICON[cat]} ${MODE_NAME[cat]}</h4>
      <div class="st-tabs">
        <button data-m="week" class="${mode === 'week' ? 'primary' : ''}">Wochen</button>
        <button data-m="month" class="${mode === 'month' ? 'primary' : ''}">Monate</button>
      </div>
      ${(() => {
        const goal = goalOf(cat, mode), km = currentKm(tours, mode), per = mode === 'week' ? 'diese Woche' : 'diesen Monat';
        return goal ? `<div class="goal-line"><span>🎯 Ziel ${per}: <b>${f1(km)} / ${f1(goal)} km</b>${km >= goal ? ' ✔ geschafft!' : ` · noch ${f1(goal - km)} km`}</span>
            <button class="small-btn" id="goalEdit" title="Ziel ändern">✎</button></div>${goalBar(km, goal)}`
          : `<button class="small-btn goal-set" id="goalEdit">🎯 Ziel pro ${mode === 'week' ? 'Woche' : 'Monat'} festlegen</button>`;
      })()}
      <svg class="st-chart" viewBox="0 0 100 60" preserveAspectRatio="none">
        ${periods.map((p, i) => { const h = p.km / maxKm * 50; return `<rect x="${i * BW + BW * 0.15}" y="${54 - h}" width="${BW * 0.7}" height="${Math.max(h, p.km ? 0.8 : 0)}" rx="0.6" class="${i === N - 1 ? 'cur' : ''}"><title>${p.label}: ${f1(p.km)} km</title></rect>`; }).join('')}
      </svg>
      <div class="st-labels">${periods.map((p, i) => `<span>${i % 2 === (N - 1) % 2 ? p.label : ''}</span>`).join('')}</div>
      <p class="hint">Balken: Kilometer je ${mode === 'week' ? 'Woche' : 'Monat'} (letzte ${N}). Höchster Wert: ${f1(maxKm)} km.</p>
      <div class="t-stats">
        <div><span>Touren (${N} ${mode === 'week' ? 'Wo.' : 'Mon.'})</span><b>${sum.n}</b></div>
        <div><span>Strecke</span><b>${f1(sum.km)} km</b></div>
        <div><span>Aufstieg</span><b>↗ ${f0(sum.up)} m</b></div>
        <div><span>In Bewegung</span><b>${dur(sum.ms)}</b></div>
        ${motorCat ? '' : `<div class="t-kcal"><span>Kalorien (Schätzung)</span><b>🔥 ≈ ${f0(sum.kcal)} kcal</b></div>`}
      </div>
      <h4>${mode === 'week' ? 'Wochen' : 'Monate'} im Einzelnen</h4>
      <table class="st-table"><tr><th></th><th>Touren</th><th>km</th><th>↗ m</th>${motorCat ? '<th>Zeit</th>' : '<th>kcal</th>'}</tr>
        ${periods.slice().reverse().filter((p) => p.n).map((p) => `<tr><td>${p.label}</td><td>${p.n}</td><td>${f1(p.km)}</td><td>${f0(p.up)}</td><td>${motorCat ? dur(p.ms) : f0(p.kcal)}</td></tr>`).join('') || `<tr><td colspan="5">Keine ${MODE_NAME[cat]}-Touren in diesem Zeitraum</td></tr>`}
      </table>
      <p class="t-sum">${MODE_ICON[cat]} Jahr ${year}: ${yr.n} Tour${yr.n === 1 ? '' : 'en'} · ${f1(yr.km)} km · ↗ ${f0(yr.up)} m</p>
      ${bestsHtml(tours, cat)}`;
    el('goalEdit').onclick = () => setGoal(cat, mode, () => renderStats(allList, mode, cat));
    el('toursBody').querySelectorAll('.st-tabs button').forEach((b) => { b.onclick = () => renderStats(allList, b.dataset.m, cat); });
    el('toursBody').querySelectorAll('.st-cats button').forEach((b) => { b.onclick = () => renderStats(allList, mode, b.dataset.cat); });
    el('toursTitle').textContent = 'Statistik';
    el('toursBack').hidden = false;
  }

  /* ---------- Detailansicht ---------- */
  let shownLayer = null, shownId = null;

  async function openDetail(id) {
    const t = await getTour(id);
    if (!t) return renderList();
    freeUrls();
    const s = t.stats;
    const photos = await tourPhotos(t);
    const imgUrl = t.image ? blobUrl(t.image) : null;
    el('toursTitle').textContent = 'Tour';
    el('toursBack').hidden = false;
    el('toursBody').innerHTML = `
      <div class="t-name"><b id="tName">${esc(t.name)}</b><button class="small-btn" id="tRename" title="Umbenennen">✎</button></div>
      <p class="t-date">${dateStr(t.start)} · ${timeStr(t.start)} – ${timeStr(t.end)} Uhr</p>
      ${imgUrl ? `<img class="t-image" id="tImage" src="${imgUrl}" alt="Gesamtstrecke der Tour" title="Antippen zum Vergrößern">` : ''}
      <div class="t-stats">
        <div><span>Strecke</span><b>${fmtKm(s.distance)} km</b></div>
        <div><span>In Bewegung</span><b>${dur(s.activeMs)}</b></div>
        <div><span>Gesamtzeit</span><b>${dur(s.totalMs)}</b></div>
        <div><span>Ø Geschwindigkeit</span><b>${kmh(s.avg)}</b></div>
        <div><span>Höchstgeschw.</span><b>${s.maxSpeed ? kmh(s.maxSpeed) : '–'}</b></div>
        <div><span>Aufstieg</span><b>↗ ${s.up} m</b></div>
        <div><span>Abstieg</span><b>↘ ${s.down} m</b></div>
        <div><span>Höhe min / max</span><b>${s.minEle != null ? s.minEle + ' / ' + s.maxEle + ' m' : '–'}</b></div>
        ${(() => {
          if (isMotor(t)) return `<div class="t-kcal"><span>Fortbewegung</span><b>${modeIcon(t)} ${MODE_NAME[modeOf(t)]}</b></div>`;
          // Ältere Touren ohne gespeicherten Wert: mit den aktuellen Fitnessdaten nachrechnen
          const k = kcalOf(t) || (s.kcal != null ? s.kcal : null);
          return `<div class="t-kcal"><span>Kalorien (Schätzung)${s.activity ? ' · ' + fitness.activityName(s.activity) : ''}</span><b>${k != null ? '🔥 ≈ ' + k.toLocaleString('de-DE') + ' kcal' : '<small>Fitnessdaten im Menü eintragen</small>'}</b></div>`;
        })()}
        ${s.hrAvg ? `<div><span>Puls Ø / max</span><b>❤ ${s.hrAvg} / ${s.hrMax}</b></div>` : ''}
        ${s.leanMax ? `<div><span>Max. Schräglage</span><b>📐 L ${s.leanMax.l}° · R ${s.leanMax.r}°</b></div>` : ''}
      </div>
      <canvas id="tProfile" height="80"></canvas>
      ${splitsHtml(t)}
      <h4>Fotos dieser Tour (${photos.length})</h4>
      ${photos.length ? `<div class="t-photos">${photos.map((p) => `<img data-pid="${p.id}" src="${blobUrl(p.thumb)}" alt="">`).join('')}</div>` : '<p class="hint">Noch keine Fotos. Während der Aufzeichnung mit 📷 fotografieren – oder hier nachträglich hinzufügen.</p>'}
      <label class="filebtn t-addphotos">＋ Fotos zu dieser Tour hinzufügen<input type="file" id="tPhotoInput" accept="image/*,.heic,.heif" multiple hidden></label>
      <div class="pl-buttons">
        <button id="tNav" class="primary" title="Diese Strecke als Route laden und mit Navigation nachfahren">🧭 Als Route navigieren</button>
        <button id="tNavBack" title="Dieselbe Strecke in Gegenrichtung navigieren">↩ Rückweg</button>
      </div>
      <div class="pl-buttons">
        <button id="tShow">${shownId === t.id ? 'Von Karte entfernen' : '🗺 Auf Karte zeigen'}</button>
        <button id="tGpx">GPX</button>
        <button id="tShare">Bild teilen</button>
      </div>
      <button id="tDel" class="danger">Tour löschen</button>`;

    // Profil erst zeichnen, wenn das Layout steht (sonst Breite 0 auf manchen Handys)
    requestAnimationFrame(() => drawProfile(el('tProfile'), t.points));
    if (imgUrl) el('tImage').onclick = () => openImage(el('tImage').src);
    repairImage(t).then((fixed) => {
      const img = el('tImage');
      if (fixed && img) img.src = blobUrl(fixed.image);
    });
    // Fotos nachträglich hinzufügen: fest mit dieser Tour verknüpft; ohne GPS wird der Ort
    // aus der Tourstrecke zur Aufnahmezeit bestimmt
    el('tPhotoInput').onchange = async (e) => {
      const files = [...e.target.files]; e.target.value = '';
      if (!files.length) return;
      toast('Fotos werden gespeichert…');
      await photoStore.import(files, false, { tourId: t.id, track: t.points });
      openDetail(t.id);
    };
    el('toursBody').querySelectorAll('.t-photos img').forEach((img) => {
      img.onclick = () => photoStore.openViewer(img.dataset.pid, photos.map((p) => p.id));
    });
    el('tRename').onclick = async () => {
      const n = prompt('Name der Tour:', t.name);
      if (n && n.trim()) { t.name = n.trim(); await putTour(t); el('tName').textContent = t.name; }
    };
    el('tShow').onclick = () => {
      if (shownId === t.id) { hideOnMap(); el('tShow').textContent = '🗺 Auf Karte zeigen'; return; }
      showOnMap(t);
    };
    const navTour = (reverse) => {
      if (!window.useTrackAsRoute) return;
      hideOnMap();
      setOpen(false);
      useTrackAsRoute(t.points, { name: t.name, mode: modeOf(t), seconds: Math.round((t.stats.activeMs || 0) / 1000), go: true, reverse });
    };
    el('tNav').onclick = () => navTour(false);
    el('tNavBack').onclick = () => navTour(true);
    el('tGpx').onclick = () => exportGpx(t);
    el('tShare').onclick = () => shareImage(t);
    el('tDel').onclick = async () => {
      if (!confirm(`„${t.name}“ wirklich löschen? Das kann nicht rückgängig gemacht werden.`)) return;
      if (shownId === t.id) hideOnMap();
      await delTour(t.id); toast('Tour gelöscht'); renderList();
    };
  }

  function drawProfile(cv, points) {
    const pts = []; let d = 0;
    points.forEach((p, i) => { if (i) d += haversine(points[i - 1], p); if (p[2] != null) pts.push([d, p[2]]); });
    if (pts.length < 2) { cv.hidden = true; return; }
    const dpr = window.devicePixelRatio || 1, w = cv.clientWidth || 300, h = cv.clientHeight || 80;
    cv.width = w * dpr; cv.height = h * dpr;
    const g = cv.getContext('2d'); g.scale(dpr, dpr);
    const min = Math.min(...pts.map((p) => p[1])), max = Math.max(...pts.map((p) => p[1]));
    const span = Math.max(max - min, 20), total = pts[pts.length - 1][0] || 1, padL = 40;
    const x = (v) => padL + (v / total) * (w - padL - 2), y = (e) => 6 + (1 - (e - min) / span) * (h - 22);
    g.beginPath(); g.moveTo(x(0), h - 16); pts.forEach((p) => g.lineTo(x(p[0]), y(p[1]))); g.lineTo(x(total), h - 16); g.closePath();
    g.fillStyle = 'rgba(214,51,42,0.18)'; g.fill();
    g.beginPath(); pts.forEach((p, i) => (i ? g.lineTo : g.moveTo).call(g, x(p[0]), y(p[1])));
    g.strokeStyle = '#d6332a'; g.lineWidth = 2; g.stroke();
    g.fillStyle = getComputedStyle(document.body).color; g.font = '11px system-ui, sans-serif';
    g.textBaseline = 'top'; g.fillText(Math.round(max) + ' m', 0, 2);
    g.textBaseline = 'bottom'; g.fillText(Math.round(min) + ' m', 0, h - 14);
    g.fillText('0', padL, h); g.textAlign = 'right'; g.fillText(fmtKm(total, 1) + ' km', w - 2, h);
  }

  function showOnMap(t) {
    hideOnMap();
    const segs = []; let cur = [];
    t.points.forEach((p) => { if (p[4] && cur.length) { segs.push(cur); cur = []; } cur.push([p[0], p[1]]); });
    segs.push(cur);
    shownLayer = L.layerGroup([
      L.polyline(segs, { color: '#fff', weight: 9, opacity: 0.8, interactive: false }),
      L.polyline(segs, { color: '#e8590c', weight: 5, opacity: 0.95, interactive: false }),
      L.circleMarker(segs[0][0], { radius: 8, color: '#fff', weight: 3, fillColor: '#2f8a3a', fillOpacity: 1 }).bindTooltip('Start'),
      L.circleMarker(cur[cur.length - 1], { radius: 8, color: '#fff', weight: 3, fillColor: '#1d241f', fillOpacity: 1 }).bindTooltip('Ziel')
    ]).addTo(map);
    shownId = t.id;
    setOpen(false);
    follow = false;
    map.fitBounds(L.latLngBounds(t.points.map((p) => [p[0], p[1]])), { paddingTopLeft: [20, 160], paddingBottomRight: [20, 100] });
    toast(`„${t.name}“ wird angezeigt (orange)`);
  }
  function hideOnMap() { if (shownLayer) map.removeLayer(shownLayer); shownLayer = null; shownId = null; }

  function exportGpx(t) {
    let seg = '';
    const segs = [];
    t.points.forEach((p) => {
      if (p[4] && seg) { segs.push(seg); seg = ''; }
      seg += `<trkpt lat="${p[0].toFixed(7)}" lon="${p[1].toFixed(7)}">${p[2] != null ? `<ele>${(+p[2]).toFixed(1)}</ele>` : ''}<time>${new Date(p[3]).toISOString()}</time></trkpt>\n`;
    });
    segs.push(seg);
    const gpx = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="Outdoor Navi" xmlns="http://www.topografix.com/GPX/1/1">
  <trk><name>${esc(t.name)}</name>
${segs.map((s) => `    <trkseg>\n${s}    </trkseg>`).join('\n')}
  </trk>
</gpx>`;
    download(new Blob([gpx], { type: 'application/gpx+xml' }), fileBase(t) + '.gpx');
  }
  const fileBase = (t) => 'tour-' + new Date(t.start).toISOString().slice(0, 10) + '-' + fmtKm(t.stats.distance, 1).replace(',', '_') + 'km';
  function download(blob, name) { saveFile(blob, name); }
  async function shareImage(t) {
    if (!t.image) return toast('Für diese Tour gibt es kein Bild.');
    const file = new File([t.image], fileBase(t) + '.jpg', { type: 'image/jpeg' });
    const text = `${t.name}: ${fmtKm(t.stats.distance)} km, ${dur(t.stats.activeMs)}, ↗ ${t.stats.up} m`;
    try {
      if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file], title: t.name, text }); return; }
    } catch (e) { if (e.name === 'AbortError') return; }
    download(t.image, file.name);   // Fallback: Bild speichern
  }

  // Tourbild bildschirmfüllend (einfach, mit Schließen per Tipp)
  function openImage(url) {
    const ov = document.createElement('div');
    ov.className = 't-full';
    ov.innerHTML = `<img src="${url}" alt=""><button class="v-btn v-close" title="Schließen">✕</button>`;
    ov.onclick = () => ov.remove();
    document.body.appendChild(ov);
  }

  /* ---------- Panel ---------- */
  function setOpen(v) {
    el('tours').hidden = !v;
    if (v) { el('menu').hidden = true; renderList(); } else freeUrls();
  }
  el('btnTours').onclick = () => setOpen(true);
  el('toursClose').onclick = () => setOpen(false);
  el('toursBack').onclick = renderList;

  /* ---------- Beim Start: bereits beendete, noch nicht gespeicherte Tour sichern ---------- */
  if (!state.running && state.points.length >= 2 && !state.savedId) {
    window.saveTour(state).then((id) => { if (id) { state.savedId = id; save(); } });
  }
})();
