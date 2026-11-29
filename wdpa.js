'use strict';
/* =========================================================
   Schutzgebiete in ganz Europa (außerhalb Deutschlands)
   Quelle: World Database on Protected Areas (WDPA, UNEP-WCMC & IUCN).
   In Deutschland gelten weiter die genaueren amtlichen BfN-Daten –
   deutsche Einträge (iso3 = DEU) werden hier ausgeblendet.
   Zuordnung zu den Farben der App:
     rot     = streng geschützt (IUCN Ia, Ib, II, III, IV – z. B. Nationalpark, Naturreservat)
     grün    = Landschaftsschutz (IUCN V)
     violett = UNESCO-Biosphärenreservat
   Die WDPA-Ebenen folgen automatisch den Schaltern NSG / LSG / Biosphäre.
   ========================================================= */
(function () {
  const BASE = 'https://data-gis.unep-wcmc.org/server/rest/services/ProtectedSites/The_World_Database_of_Protected_Areas/MapServer';
  const NOT_DE = "iso3 NOT LIKE '%DEU%'";
  // Manche Länder melden Nationalparks/Reservate ohne IUCN-Kategorie → zusätzlich über die Bezeichnung
  const STRICT = "(iucn_cat IN ('Ia','Ib','II','III','IV') OR desig_eng LIKE '%National Park%' OR desig_eng LIKE '%Nature Reserve%')";
  const LANDSCAPE = "(iucn_cat = 'V' OR desig_eng LIKE '%Landscape%')";
  const CATS = {
    nsg: { where: `${NOT_DE} AND ${STRICT}`, rgb: [219, 20, 20] },
    lsg: { where: `${NOT_DE} AND ${LANDSCAPE} AND NOT ${STRICT}`, rgb: [26, 158, 51] },
    bio: { where: `${NOT_DE} AND desig_eng = 'UNESCO-MAB Biosphere Reserve'`, rgb: [143, 51, 199] }
  };
  const R = 20037508.342789244;   // Halbe Weltbreite in Web-Mercator-Metern

  // Kachel = Kartenbild aus dem ArcGIS-Dienst (eigene Farben per „dynamicLayers“)
  const WdpaLayer = L.TileLayer.extend({
    initialize(cat, opts) {
      const c = CATS[cat];
      const dyn = [{ id: 1, source: { type: 'mapLayer', mapLayerId: 1 }, definitionExpression: c.where,
        drawingInfo: { renderer: { type: 'simple', symbol: { type: 'esriSFS', style: 'esriSFSSolid', color: [...c.rgb, 34],
          outline: { type: 'esriSLS', style: 'esriSLSSolid', color: [...c.rgb, 230], width: 1.3 } } } } }];
      this._dyn = encodeURIComponent(JSON.stringify(dyn));
      L.TileLayer.prototype.initialize.call(this, '', opts);
    },
    getTileUrl(c) {
      const ts = this.getTileSize().x, z = c.z;
      const span = 2 * R / Math.pow(2, z) * (ts / 256);   // Breite einer Kachel in Metern
      const minx = -R + c.x * span, maxy = R - c.y * span;
      const bbox = [minx, maxy - span, minx + span, maxy].map((v) => v.toFixed(1)).join(',');
      return `${BASE}/export?bbox=${bbox}&bboxSR=3857&imageSR=3857&size=${ts},${ts}&format=png32&transparent=true&f=image&dynamicLayers=${this._dyn}`;
    }
  });

  const keys = ['lsg', 'bio', 'nsg'];   // gleiche Reihenfolge wie window.schutzLayers (BfN)
  const layers = keys.map((k) => new WdpaLayer(k, {
    tileSize: 512, maxZoom: 19, maxNativeZoom: 15, pane: 'sg-' + k, crossOrigin: true, updateWhenIdle: false,
    minZoom: 5, className: 'wdpa',
    attribution: 'Schutzgebiete Europa: © <a href="https://www.protectedplanet.net">UNEP-WCMC & IUCN (WDPA)</a>'
  }));
  window.wdpaLayers = layers;

  // An die BfN-Schalter koppeln: ein Schalter = Deutschland (BfN) + Europa (WDPA)
  (window.schutzLayers || []).forEach((bfn, i) => {
    const w = layers[i];
    if (map.hasLayer(bfn)) w.addTo(map);
    map.on('layeradd', (e) => { if (e.layer === bfn && !map.hasLayer(w)) w.addTo(map); });
    map.on('layerremove', (e) => { if (e.layer === bfn && map.hasLayer(w)) map.removeLayer(w); });
  });

  /* ---------- Abfrage an einem Punkt (Antippen, Warnung) ---------- */
  // Liefert [{cat, name, desig, iucn, km2, year, iso3}] für die sichtbaren (bzw. angegebenen) Kategorien
  async function query(latlng, cats) {
    const want = cats || keys.filter((k, i) => window.schutzLayers && map.hasLayer(window.schutzLayers[i]));
    if (!want.length) return [];
    const where = want.map((k) => `(${CATS[k].where})`).join(' OR ');
    const url = `${BASE}/1/query?geometry=${latlng.lng.toFixed(5)},${latlng.lat.toFixed(5)}&geometryType=esriGeometryPoint&inSR=4326`
      + `&spatialRel=esriSpatialRelIntersects&where=${encodeURIComponent(where)}`
      + '&outFields=name,desig,desig_eng,iucn_cat,iso3,status_yr,gis_area,site_id&returnGeometry=false&f=json';
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 8000);
    try {
      const j = await (await fetch(url, { signal: ctl.signal })).json();
      return (j.features || []).map((f) => {
        const a = f.attributes;
        const d = a.desig_eng || '';
        const strict = ['Ia', 'Ib', 'II', 'III', 'IV'].includes(a.iucn_cat) || /National Park|Nature Reserve/.test(d);
        const cat = d === 'UNESCO-MAB Biosphere Reserve' ? 'bio' : strict ? 'nsg' : 'lsg';
        return { cat, id: a.site_id, name: a.name, desig: a.desig, desigEng: a.desig_eng, iucn: a.iucn_cat,
          km2: a.gis_area, year: a.status_yr, iso3: a.iso3 };
      });
    } finally { clearTimeout(timer); }
  }
  window.wdpa = { query, layers };
})();
