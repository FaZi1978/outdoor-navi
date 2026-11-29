'use strict';
/* =========================================================
   Antippen von Schutzgebieten und Sperrgebieten → Info-Fenster
   - Schutzgebiete: amtliche Sachdaten des Bundesamts für Naturschutz
     (WMS GetFeatureInfo): Art, Name, Fläche, Jahr, Verordnung,
     bei Biosphärenreservaten auch die Zone (Kern/Pflege/Entwicklung).
   - Militärische Sperrgebiete: Treffer wird direkt an der gezeichneten
     Fläche erkannt; die genaue Art (Truppenübungsplatz, Kaserne …)
     wird aus OpenStreetMap (Overpass) nachgeladen, wenn erreichbar.
   ========================================================= */
(function () {
  const BFN = 'https://geodienste.bfn.de/ogc/wms/schutzgebiet';
  // Reihenfolge: zuletzt am zuverlässigsten erreichbarer Server zuerst
  const OVERPASS = ['https://maps.mail.ru/osm/tools/overpass/api/interpreter', 'https://overpass-api.de/api/interpreter',
    'https://overpass.private.coffee/api/interpreter'];
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  // BfN-Ebene → Darstellung; Reihenfolge der Anzeige: NSG, Biosphäre, LSG
  const KIND = {
    Naturschutzgebiete: { title: 'Naturschutzgebiet (NSG)', color: '#db1414', order: 1,
      rule: 'Strengster Flächenschutz: Wege nicht verlassen, Hunde an die Leine, nichts pflücken oder entnehmen, kein Feuer, kein Zelten. Genaue Regeln stehen in der Verordnung.' },
    Biosphaerenreservate: { title: 'Biosphärenreservat', color: '#8f33c7', order: 2,
      rule: 'UNESCO-Modellregion für Mensch und Natur. Regeln hängen von der Zone ab.' },
    Landschaftsschutzgebiete: { title: 'Landschaftsschutzgebiet (LSG)', color: '#1a9e33', order: 3,
      rule: 'Schützt Landschaftsbild und Erholungswert. Betreten ist meist erlaubt; Veränderungen der Landschaft sind verboten.' }
  };
  const ZONE = {
    Kernzone: 'Kernzone – Natur bleibt sich selbst überlassen, Betreten oft nur auf Wegen oder gar nicht erlaubt',
    Pflegezone: 'Pflegezone – schützt Kulturlandschaft, Wege nicht verlassen',
    Entwicklungszone: 'Entwicklungszone – Lebens- und Wirtschaftsraum, kaum Einschränkungen'
  };
  const MIL = {
    training_area: 'Truppenübungsplatz', barracks: 'Kaserne', danger_area: 'Gefahrenbereich (z. B. Schießgebiet)',
    range: 'Schießplatz', airfield: 'Militärflugplatz', ammunition: 'Munitionsdepot', naval_base: 'Marinestützpunkt',
    base: 'Militärstützpunkt', bunker: 'Bunker', checkpoint: 'Kontrollpunkt', office: 'Militärische Dienststelle',
    obstacle_course: 'Hindernisbahn', trench: 'Schützengraben', depot: 'Depot'
  };

  /* ---------- Schutzgebiete: Sachdaten vom BfN ---------- */
  async function bfnInfo(latlng) {
    const visible = (window.schutzLayers || []).filter((l) => map.hasLayer(l)).map((l) => l.wmsParams.layers);
    if (!visible.length) return [];
    const layers = visible.includes('Biosphaerenreservate') ? [...visible, 'Biosphaerenreservate_Zonierung'] : visible;
    const d = 0.0004 * Math.pow(2, Math.max(0, 14 - map.getZoom()));   // Suchfenster passend zur Zoomstufe
    const bbox = [latlng.lat - d, latlng.lng - d, latlng.lat + d, latlng.lng + d].join(',');
    const url = `${BFN}?service=WMS&version=1.3.0&request=GetFeatureInfo&styles=&crs=EPSG:4326&width=101&height=101&i=50&j=50`
      + `&layers=${layers.join(',')}&query_layers=${layers.join(',')}&bbox=${bbox}&info_format=application/geo%2Bjson&feature_count=10`;
    const res = await fetch(url, { referrerPolicy: 'no-referrer' });
    const j = await res.json();
    return j.features || [];
  }

  function bfnHtml(features) {
    const zones = {};
    features.filter((f) => f.layerName === 'Biosphaerenreservate_Zonierung')
      .forEach((f) => { zones[f.properties.BFN_ID] = f.properties.ZONIERUNG; });
    return features.filter((f) => KIND[f.layerName])
      .sort((a, b) => KIND[a.layerName].order - KIND[b.layerName].order)
      .map((f) => {
        const k = KIND[f.layerName], p = f.properties;
        const ha = parseFloat(p.FLAECHE);
        const link = p.LEG_LINK && /^https?:/.test(p.LEG_LINK.trim()) ? p.LEG_LINK.trim() : null;
        const zone = zones[p.BFN_ID];
        const facts = [
          isFinite(ha) ? `${ha.toLocaleString('de-DE', { maximumFractionDigits: 0 })} ha` : null,
          p.JAHR && p.JAHR !== 'Null' ? `seit ${esc(p.JAHR)}` : null,
          p.BL ? esc(p.BL) : null,
          p.IUCN_KAT && p.IUCN_KAT.trim() ? `IUCN ${esc(p.IUCN_KAT)}` : null
        ].filter(Boolean).join(' · ');
        return `<div class="ai-item">
          <div class="ai-kind"><span class="ai-dot" style="background:${k.color}"></span>${k.title}</div>
          <b>${esc(p.NAME)}</b>
          ${zone ? `<div class="ai-zone">${esc(ZONE[zone] || zone)}</div>` : ''}
          ${facts ? `<small>${facts}</small>` : ''}
          <p>${k.rule}</p>
          ${link ? `<a href="${esc(link)}" target="_blank" rel="noopener">Verordnung / Details ↗</a>` : ''}
        </div>`;
      }).join('');
  }

  /* ---------- Sperrgebiete: Treffer an der gezeichneten Fläche ---------- */
  function militaryHit(latlng) {
    const lyr = window.militaryLayer;
    if (!lyr || !window.militaryGroup || !map.hasLayer(window.militaryGroup) || map.getZoom() < 9) return false;
    const z = lyr._tileZoom;
    if (z == null) return false;
    const ts = lyr.getTileSize().x;
    const pt = map.project(latlng, z);
    const tx = Math.floor(pt.x / ts), ty = Math.floor(pt.y / ts);
    const tile = lyr._tiles && lyr._tiles[`${tx}:${ty}:${z}`];
    const cv = tile && tile.el;
    if (!cv || !cv.getContext) return false;
    const sc = cv.width / ts;
    const px = Math.floor((pt.x - tx * ts) * sc), py = Math.floor((pt.y - ty * ts) * sc);
    try {
      const data = cv.getContext('2d').getImageData(Math.max(0, px - 1), Math.max(0, py - 1), 3, 3).data;
      for (let i = 3; i < data.length; i += 4) if (data[i] > 20) return true;
    } catch (e) {}
    return false;
  }

  // Genaue Art aus OpenStreetMap (Overpass) – Server sind oft ausgelastet, daher kurz und mit Ausweichservern
  async function militaryDetails(latlng) {
    const q = `[out:json][timeout:10];is_in(${latlng.lat.toFixed(6)},${latlng.lng.toFixed(6)})->.a;(area.a[landuse=military];area.a[military];);out tags;`;
    for (const ep of OVERPASS) {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 7000);
      try {
        const res = await fetch(ep, { method: 'POST', body: 'data=' + encodeURIComponent(q),
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, signal: ctl.signal });
        clearTimeout(timer);
        if (!res.ok) continue;
        const j = await res.json();
        return j.elements || [];
      } catch (e) { clearTimeout(timer); }
    }
    return null;   // kein Server erreichbar
  }

  function militaryHtml(latlng, els) {
    const osm = `https://www.openstreetmap.org/query?lat=${latlng.lat.toFixed(5)}&lon=${latlng.lng.toFixed(5)}`;
    let body;
    if (els === undefined) body = '<small class="ai-load">Genaue Art wird geladen…</small>';
    else if (els && els.length) {
      body = els.map((e) => {
        const t = e.tags || {};
        const kind = MIL[t.military] || (t.military ? t.military : 'Militärisches Gelände');
        return `<b>${esc(t.name || kind)}</b>${t.name ? `<small>${esc(kind)}</small>` : ''}`
          + (t.operator ? `<small>Betreiber: ${esc(t.operator)}</small>` : '');
      }).join('');
    } else body = '<small>Genaue Art derzeit nicht abrufbar (OpenStreetMap-Server ausgelastet).</small>';
    return `<div class="ai-item">
      <div class="ai-kind"><span class="ai-dot" style="background:#000"></span>Militärisches Sperrgebiet</div>
      ${body}
      <p>Betreten verboten bzw. nur auf freigegebenen Wegen. Bei Übungsbetrieb Lebensgefahr (Schießen, Blindgänger) – Warnschilder und Absperrungen beachten.</p>
      <a href="${osm}" target="_blank" rel="noopener">In OpenStreetMap ansehen ↗</a>
    </div>`;
  }

  /* ---------- Warnung beim Betreten (während einer Tour) ----------
     Prüft alle 15 s bzw. nach 40 m: Naturschutzgebiet, Kernzone eines Biosphärenreservats,
     Nationalpark (amtliche BfN-Daten, online) und militärisches Sperrgebiet (gezeichnete
     Fläche, auch offline). Beim Betreten: Vibration + Hinweis; beim Verlassen: kurzer Hinweis.
     Landschaftsschutzgebiete lösen keine Warnung aus (zu großflächig, kaum Verbote). */
  let inside = new Map();          // key -> Beschreibung
  let lastCheck = { t: 0, p: null }, checking = false;
  async function zonesAt(latlng) {
    const found = new Map();
    if (militaryHit(latlng)) found.set('mil', '⛔ Militärisches Sperrgebiet – Betreten verboten!');
    // Mit Motorrad/Auto (auf Straßen) keine Schutzgebietswarnungen – nur Sperrgebiete
    if (navigator.onLine && !(window.travel && travel.cfg.motor)) {
      const L1 = 'Naturschutzgebiete,Biosphaerenreservate_Zonierung,Nationalparke';
      const d = 0.0002;
      const bbox = [latlng.lat - d, latlng.lng - d, latlng.lat + d, latlng.lng + d].join(',');
      const url = `${BFN}?service=WMS&version=1.3.0&request=GetFeatureInfo&styles=&crs=EPSG:4326&width=101&height=101&i=50&j=50`
        + `&layers=${L1}&query_layers=${L1}&bbox=${bbox}&info_format=application/geo%2Bjson&feature_count=10`;
      const j = await (await fetch(url, { referrerPolicy: 'no-referrer' })).json();
      (j.features || []).forEach((f) => {
        const p = f.properties || {};
        if (f.layerName === 'Naturschutzgebiete') found.set('nsg' + p.BFN_ID, `🟥 Naturschutzgebiet „${p.NAME}“ – Wege nicht verlassen`);
        if (f.layerName === 'Nationalparke') found.set('np' + p.BFN_ID, `🌲 Nationalpark „${p.NAME}“ – Wege nicht verlassen`);
        if (f.layerName === 'Biosphaerenreservate_Zonierung' && p.ZONIERUNG === 'Kernzone')
          found.set('kz' + p.BFN_ID, `🟪 Kernzone Biosphärenreservat „${p.NAME}“ – Betreten oft verboten`);
      });
      // Außerhalb Deutschlands: streng geschützte Gebiete aus der WDPA
      if (window.wdpa) {
        try {
          (await wdpa.query(latlng, ['nsg'])).forEach((w) =>
            found.set('w' + w.id, `🟥 ${desigDe(w)} „${w.name}“ – Wege nicht verlassen, Regeln vor Ort beachten`));
        } catch (e) {}
      }
    }
    return found;
  }

  /* ---------- Europa (WDPA): Bezeichnungen auf Deutsch ---------- */
  const DESIG = [
    [/^National Park/i, 'Nationalpark'], [/Nature Reserve|Natural Reserve/i, 'Naturreservat'],
    [/Natural Monument|Natural monument|Classified natural/i, 'Naturdenkmal'], [/Landscape Protection Area/i, 'Landschaftsschutzgebiet'],
    [/Protected Landscape/i, 'Geschützte Landschaft'], [/Landscape Park/i, 'Landschaftspark'], [/Regional (Nature |Natural )?Park/i, 'Regionaler Naturpark'],
    [/Nature Park|Natural Park/i, 'Naturpark'], [/Biosphere/i, 'UNESCO-Biosphärenreservat'], [/Habitats protection|Biotope/i, 'Biotopschutzgebiet'],
    [/Special Area of Conservation|Habitats Directive/i, 'Natura-2000-Gebiet (FFH)'], [/Birds Directive/i, 'Vogelschutzgebiet (Natura 2000)'],
    [/Wildlife|Game Reserve/i, 'Wildschutzgebiet'], [/Forest Reserve/i, 'Waldreservat']
  ];
  const desigDe = (w) => { const d = w.desigEng || ''; const m = DESIG.find(([re]) => re.test(d)); return m ? m[1] : (d || 'Schutzgebiet'); };
  const COUNTRY = { AUT: 'Österreich', CHE: 'Schweiz', FRA: 'Frankreich', ITA: 'Italien', NLD: 'Niederlande', BEL: 'Belgien',
    LUX: 'Luxemburg', DNK: 'Dänemark', POL: 'Polen', CZE: 'Tschechien', SVK: 'Slowakei', SVN: 'Slowenien', HRV: 'Kroatien',
    HUN: 'Ungarn', ESP: 'Spanien', PRT: 'Portugal', GBR: 'Großbritannien', IRL: 'Irland', NOR: 'Norwegen', SWE: 'Schweden',
    FIN: 'Finnland', ROU: 'Rumänien', BGR: 'Bulgarien', GRC: 'Griechenland', LIE: 'Liechtenstein', BIH: 'Bosnien-Herzegowina',
    SRB: 'Serbien', MNE: 'Montenegro', ALB: 'Albanien', MKD: 'Nordmazedonien', EST: 'Estland', LVA: 'Lettland', LTU: 'Litauen', ISL: 'Island' };
  const WRULE = {
    nsg: 'Streng geschütztes Gebiet: Wege nicht verlassen, Tiere nicht stören, nichts entnehmen, kein Feuer, oft kein Zelten/Biwakieren. Die genauen Regeln legt das jeweilige Land fest.',
    lsg: 'Schützt Landschaft und Erholungswert. Betreten ist meist erlaubt; Eingriffe in die Landschaft sind verboten.',
    bio: 'UNESCO-Modellregion für Mensch und Natur. Regeln hängen von der Zone ab.'
  };
  const WKIND = { nsg: ['Streng geschütztes Gebiet', '#db1414'], lsg: ['Landschaftsschutz', '#1a9e33'], bio: ['Biosphärenreservat', '#8f33c7'] };
  function wdpaHtml(list) {
    const order = { nsg: 1, bio: 2, lsg: 3 };
    return list.sort((a, b) => order[a.cat] - order[b.cat]).map((w) => {
      const [kind, color] = WKIND[w.cat];
      const facts = [
        w.km2 ? `${(w.km2 * 100).toLocaleString('de-DE', { maximumFractionDigits: 0 })} ha` : null,
        w.year ? `seit ${w.year}` : null,
        COUNTRY[(w.iso3 || '').slice(0, 3)] || w.iso3,
        w.iucn && !/Not/.test(w.iucn) ? `IUCN ${esc(w.iucn)}` : null
      ].filter(Boolean).join(' · ');
      // Bezeichnung in Landessprache nur zeigen, wenn sie sich von der deutschen/englischen unterscheidet
      const same = (a, b) => (a || '').toLowerCase().replace(/\s/g, '') === (b || '').toLowerCase().replace(/\s/g, '');
      const local = w.desig && !same(w.desig, w.desigEng) && !same(w.desig, desigDe(w)) ? ` <small>(${esc(w.desig)})</small>` : '';
      return `<div class="ai-item">
        <div class="ai-kind"><span class="ai-dot" style="background:${color}"></span>${kind} – ${esc(desigDe(w))}${local}</div>
        <b>${esc(w.name)}</b>
        ${facts ? `<small>${facts}</small>` : ''}
        <p>${WRULE[w.cat]}</p>
        <a href="https://www.protectedplanet.net/${encodeURIComponent(w.id)}" target="_blank" rel="noopener">Details (Protected Planet) ↗</a>
      </div>`;
    }).join('');
  }
  setInterval(async () => {
    if (checking || typeof state === 'undefined' || !state.running || state.paused || !lastFix || lastFix.acc > 50) return;
    const p = lastFix.p;
    if (Date.now() - lastCheck.t < 15000 && lastCheck.p && haversine(lastCheck.p, p) < 40) return;
    checking = true; lastCheck = { t: Date.now(), p };
    try {
      const now = await zonesAt(L.latLng(p[0], p[1]));
      const entered = [...now].filter(([k]) => !inside.has(k));
      const left = [...inside].filter(([k]) => !now.has(k));
      if (entered.length) {
        if (navigator.vibrate) navigator.vibrate([300, 150, 300]);
        toast('⚠ Du betrittst: ' + entered.map(([, v]) => v).join(' · '), 8000);
      } else if (left.length) {
        toast('Gebiet verlassen: ' + left.map(([, v]) => v.split(' –')[0]).join(' · '), 4000);
      }
      inside = now;
    } catch (e) { /* offline/Serverfehler: beim nächsten Mal erneut */ }
    checking = false;
  }, 5000);

  /* ---------- Antippen ---------- */
  let seq = 0;
  map.on('click', async (e) => {
    if (window.plannerOpen || window.photoPlacing) return;               // Tipp gehört Routenplaner / Fotos
    if (window.tilesClosedAt && Date.now() - window.tilesClosedAt < 400) return;   // Tipp hat nur Kacheln geschlossen
    if (window.hutClickAt && Date.now() - window.hutClickAt < 400) return;         // Tipp galt einer Hütte
    const my = ++seq;
    const mil = militaryHit(e.latlng);
    const anySchutz = (window.schutzLayers || []).some((l) => map.hasLayer(l));
    if (!mil && !anySchutz) return;
    if (!navigator.onLine && !mil) return;

    let schutzHtml = '', euHtml = '', milEls;
    const popup = L.popup({ maxWidth: 300, autoPanPaddingTopLeft: [10, 170], autoPanPaddingBottomRight: [10, 100], className: 'area-pop' });
    const draw = () => {
      const html = (mil ? militaryHtml(e.latlng, milEls) : '') + schutzHtml + euHtml;
      if (!html) return;
      popup.setLatLng(e.latlng).setContent(html);
      if (!map.hasLayer(popup)) popup.openOn(map);
    };
    if (mil) draw();

    const jobs = [];
    if (anySchutz && navigator.onLine) {
      jobs.push(bfnInfo(e.latlng).then((f) => { if (my === seq) { schutzHtml = bfnHtml(f); draw(); } }).catch(() => {}));
      if (window.wdpa) jobs.push(wdpa.query(e.latlng).then((l) => { if (my === seq) { euHtml = wdpaHtml(l); draw(); } }).catch(() => {}));
    }
    if (mil) {
      if (!navigator.onLine) { milEls = null; draw(); }
      else jobs.push(militaryDetails(e.latlng).then((els) => { if (my === seq) { milEls = els; draw(); } }));
    }
    await Promise.all(jobs);
  });
})();
