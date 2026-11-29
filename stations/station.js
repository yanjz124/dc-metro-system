/* Station reference: entrances, platform plan, bus bays, links to the live pages.
   Data from WMATA's GIS (data/entrances.json, data/platforms.json, data/stations-gis.json,
   data/busstops.json) joined to the station list. Platform polygons are matched by position
   (nearest station to the polygon centroid), which covers all 98 stations; eight station
   names are spelled differently in the GIS so a name match would miss them. */
(function () {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const params = new URLSearchParams(location.search);
  let code = (params.get("station") || "").toUpperCase();

  Metro.topbar("Stations", '<select id="stationSel" title="Station"><option value="">All stations…</option></select>');
  const sel = $("stationSel");
  for (const s of STATIONS) {
    const o = document.createElement("option");
    o.value = s.c[0]; o.textContent = s.n + "  (" + s.l.join("/") + ")";
    sel.appendChild(o);
  }
  sel.addEventListener("change", () => show(sel.value));

  let entrances, platforms, gisStations, busstops;
  const LINE_FULL = { RED: "RD", ORANGE: "OR", YELLOW: "YL", GREEN: "GR", BLUE: "BL", SILVER: "SV" };

  function bayName(b, id) {
    let t = String(b || "").trim();
    if (!t) return "stop " + id;
    t = t.replace(/^bus\s+bay\s+/i, "Bay ").replace(/^bay\s+/i, "Bay ");
    t = t.replace(/^Bay (\w{1,3})/, (m, x) => "Bay " + x.toUpperCase());   // "bay b" -> "Bay B"
    return t.replace(/\(([^)]*)\)/g, (m, inner) => "(" + inner.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase()) + ")");
  }
  function bayKey(b) { return bayName(b, "").replace(/\d+/g, (n) => n.padStart(4, "0")).toUpperCase(); }

  function centroid(rings) {
    const pts = rings.flat();
    return [pts.reduce((a, p) => a + p[0], 0) / pts.length, pts.reduce((a, p) => a + p[1], 0) / pts.length];
  }

  async function load() {
    [entrances, platforms, gisStations, busstops] = await Promise.all([
      Metro.data("entrances"), Metro.data("platforms"), Metro.data("stations-gis"), Metro.data("busstops"),
    ]);
    for (const p of platforms) { const c = centroid(p.rings); const st = Metro.nearestStation(c[0], c[1], 400); p.code = st ? st.c[0] : null; }
    for (const b of busstops) { const st = Metro.nearestStation(b.x, b.y, 500); b.code = st ? st.c[0] : null; }
  }

  function show(c) {
    const st = c ? Metro.station(c) : null;
    code = st ? st.c[0] : "";
    sel.value = code;
    const q = new URLSearchParams(location.search);
    if (code) q.set("station", code); else q.delete("station");
    history.replaceState(null, "", location.pathname + (q.toString() ? "?" + q.toString() : ""));
    if (!entrances) return;   // picked from the select before the data arrived: the loader renders it
    if (!st) { renderLanding(); return; }
    renderStation(st);
  }

  function renderLanding() {
    document.title = "Stations · DC Metro System";
    Metro.status(STATIONS.length + " stations");
    const groups = {};
    for (const s of STATIONS) for (const l of s.l) (groups[l] = groups[l] || []).push(s);
    const order = ["RD", "OR", "SV", "BL", "YL", "GR"];
    $("main").innerHTML = '<div class="wrap landing"><h1>Metrorail stations</h1>' +
      '<p class="intro">Pick a station for its entrances, platform plan, bus bays and the live pages. Transfer stations appear under each line they serve.</p>' +
      order.filter((l) => groups[l]).map((l) =>
        '<section class="linegroup"><h2>' + Metro.lineBadge(l) + Metro.esc(Metro.LINES[l].name) + " Line <span class=\"muted\">· " + groups[l].length + " stations</span></h2><ul>" +
        groups[l].map((s) => '<li><a href="?station=' + s.c[0] + '">' + Metro.esc(s.n) +
          s.l.filter((x) => x !== l).map((x) => " " + Metro.lineBadge(x)).join("") + "</a></li>").join("") + "</ul></section>").join("") + "</div>";
  }

  function iconsFor(type) {
    const t = (type || "").toUpperCase();
    const out = [];
    if (/ELEVATOR/.test(t)) out.push('<span class="ico elev" title="Elevator">&#8645; elevator</span>');
    if (/ESCALATOR/.test(t)) out.push('<span class="ico esc" title="Escalator">&#8599; escalator</span>');
    if (/STAIR/.test(t)) out.push('<span class="ico" title="Stairway">stairs</span>');
    if (/TUNNEL|BRIDGE|PASSAGEWAY|BUILDING|GARAGE/.test(t)) out.push('<span class="ico">' + Metro.esc(t.toLowerCase()) + "</span>");
    if (!out.length) out.push('<span class="ico">' + Metro.esc(t.toLowerCase() || "entrance") + "</span>");
    return out.join("");
  }
  function title(s) { return String(s || "").toLowerCase().replace(/(^|[\s\-\/&(])([a-z])/g, (m, p, c) => p + c.toUpperCase()).replace(/(^|\s)([A-Za-z])'([a-z])/g, (m, p, a, c) => p + a.toUpperCase() + "'" + c.toUpperCase()).replace(/\bNw\b/g, "NW").replace(/\bNe\b/g, "NE").replace(/\bSw\b/g, "SW").replace(/\bSe\b/g, "SE").replace(/\bDc\b/g, "DC").replace(/\bMd\b/g, "MD").replace(/\bVa\b/g, "VA"); }

  function renderStation(st) {
    document.title = st.n + " · Stations · DC Metro System";
    const codes = st.c;
    const gis = gisStations.filter((g) => codes.includes(g.code));
    const ents = entrances.filter((e) => codes.includes(e.code)).sort((a, b) => a.name.localeCompare(b.name));
    const plats = platforms.filter((p) => p.code === st.c[0]);
    const bays = busstops.filter((b) => b.code === st.c[0]);
    const planBays = bays.filter((b) => Metro.distM(b.x, b.y, st.x, st.y) <= 250);
    const ground = [...new Set(gis.map((g) => g.ground))].map((g) => (g || "").toLowerCase().replace(" station", "")).join(" / ");
    const addr = gis[0] ? title(gis[0].addr) : "";
    const plural = (n, w) => n + " " + w + (n === 1 ? "" : "s");
    Metro.status(plural(ents.length, "entrance") + " · " + plural(plats.length, "platform") + " · " + plural(bays.length, "bus bay"));

    $("main").innerHTML = '<div class="wrap">' +
      "<h1>" + Metro.esc(st.n) + " " + st.l.map(Metro.lineBadge).join(" ") + '<span class="codes">' + codes.join(" · ") + "</span></h1>" +
      '<p class="facts">' + Metro.esc(ground || "") + (addr ? " · " + Metro.esc(addr) : "") +
      (codes.length > 1 ? " · two levels: " + codes.map((c, i) => c + " (" + st.cl[i].join("/") + ")").join(", ") : "") + "</p>" +
      '<div class="links">' +
      '<a href="../board/?station=' + st.c[0] + '">Platform sign</a>' +
      (bays.length ? '<a href="../bus/?station=' + st.c[0] + '">Bus bays (' + bays.length + ")</a>" : "") +
      '<a class="secondary" href="../map/?station=' + st.c[0] + '">Live map</a>' +
      '<a class="secondary" href="../diagram/?station=' + st.c[0] + '">Track diagram</a>' +
      '<a class="secondary" href="../stats/?station=' + st.c[0] + '">Dwell &amp; headways</a>' +
      "</div>" +
      '<div class="grid">' +
      '<div class="card"><h2>Plan</h2><svg id="plan" viewBox="0 0 600 420"></svg><div class="legend" id="legend"></div></div>' +
      '<div class="card"><h2>Entrances</h2>' + entranceTable(ents) +
      (bays.length ? '<h2 style="margin-top:16px">Bus bays</h2><p class="muted" style="margin:0;font-size:14px">' + bays.slice().sort((a, b) => bayKey(a.bay).localeCompare(bayKey(b.bay))).map((b) => Metro.esc(bayName(b.bay, b.id))).join(" · ") + "</p>" : "") +
      "</div></div></div>";
    drawPlan(st, plats, ents, planBays, bays);
  }

  function entranceTable(ents) {
    if (!ents.length) return '<p class="muted">No entrance records.</p>';
    return '<table class="data"><thead><tr><th></th><th>Entrance</th><th>Type</th></tr></thead><tbody>' +
      ents.map((e, i) => "<tr><td class=\"n\">" + (i + 1) + "</td><td>" + Metro.esc(title(e.name) || title(e.desc)) +
        (e.addr ? '<div class="addr">' + Metro.esc(title(e.addr)) + "</div>" : "") + "</td><td class=\"type\">" + iconsFor(e.type) +
        (e.access && !/STREET/.test(e.access) ? '<span class="ico">' + Metro.esc(e.access.toLowerCase()) + "</span>" : "") + "</td></tr>").join("") +
      "</tbody></table>";
  }

  // Plan: platform polygons, entrances numbered, nearby bus bays, station point. Equirectangular
  // (Metro.toMerc: Web Mercator meters, y down), north up. Only `bays` (within 250 m) are framed and drawn; the
  // far ones in `allBays` would zoom the plan out until the platform is a sliver, so the legend
  // just counts them.
  function drawPlan(st, plats, ents, bays, allBays) {
    allBays = allBays || bays;
    const svg = $("plan");
    const pts = [];
    for (const p of plats) for (const r of p.rings) for (const q of r) pts.push(q);
    for (const e of ents) pts.push([e.x, e.y]);
    for (const b of bays) pts.push([b.x, b.y]);
    pts.push([st.x, st.y]);
    // Web Mercator so the OpenStreetMap tiles underneath line up exactly.
    const xy = pts.map((p) => Metro.toMerc(p[0], p[1]));
    const MK = 1 / Math.cos(st.y * Math.PI / 180);   // Mercator meters per real meter here
    let minX = Math.min(...xy.map((p) => p[0])), maxX = Math.max(...xy.map((p) => p[0]));
    let minY = Math.min(...xy.map((p) => p[1])), maxY = Math.max(...xy.map((p) => p[1]));
    const pad = 30;
    const W = 600, H = 420;
    const spanX = Math.max(maxX - minX, 120), spanY = Math.max(maxY - minY, 80);
    const k = Math.min((W - 2 * pad) / spanX, (H - 2 * pad) / spanY);
    const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
    const P = (lon, lat) => { const [x, y] = Metro.toMerc(lon, lat); return [(W / 2 + (x - cx) * k).toFixed(1), (H / 2 + (y - cy) * k).toFixed(1)]; };
    let out = "";
    // Dimmed OpenStreetMap tiles under the plan: pick the zoom whose tiles are about
    // 256 plan pixels wide, cover the view, then a navy wash so the geometry reads on top.
    {
      const WORLD = 2 * Math.PI * 6378137;
      let z = Math.max(0, Math.min(19, Math.round(Math.log2(k * WORLD / 256))));
      const tilesAt = (zz) => {
        const n = Math.pow(2, zz), tileM = WORLD / n;
        const [tx0, ty0] = Metro.mercToTile(cx - (W / 2) / k, cy - (H / 2) / k, zz);
        const [tx1, ty1] = Metro.mercToTile(cx + (W / 2) / k, cy + (H / 2) / k, zz);
        return { n, tileM, x0: Math.floor(tx0), x1: Math.floor(tx1), y0: Math.floor(ty0), y1: Math.floor(ty1) };
      };
      let t = tilesAt(z);
      while (z > 0 && (t.x1 - t.x0 + 1) * (t.y1 - t.y0 + 1) > 30) t = tilesAt(--z);
      for (let ty = Math.max(0, t.y0); ty <= Math.min(t.n - 1, t.y1); ty++) {
        for (let tx = Math.max(0, t.x0); tx <= Math.min(t.n - 1, t.x1); tx++) {
          const mx = tx * t.tileM - WORLD / 2, my = ty * t.tileM - WORLD / 2;
          out += '<image href="https://tile.openstreetmap.org/' + z + "/" + tx + "/" + ty + '.png" x="' + (W / 2 + (mx - cx) * k).toFixed(2) + '" y="' + (H / 2 + (my - cy) * k).toFixed(2) +
            '" width="' + (t.tileM * k + 0.5).toFixed(2) + '" height="' + (t.tileM * k + 0.5).toFixed(2) + '" preserveAspectRatio="none"/>';
        }
      }
      out += '<rect x="0" y="0" width="' + W + '" height="' + H + '" fill="#08153a" fill-opacity="0.58"/>';
      out += '<text x="' + (W / 2) + '" y="' + (H - 6) + '" fill="#9fb0d8" fill-opacity="0.8" font-size="9" text-anchor="middle">&#169; OpenStreetMap contributors</text>';
    }
    // scale bar (100 m or 50 m), in real meters
    const barM = spanX / MK * 0.5 > 150 ? 100 : 50;
    out += '<line x1="' + pad + '" y1="' + (H - 14) + '" x2="' + (pad + barM * MK * k).toFixed(1) + '" y2="' + (H - 14) + '" stroke="#9fb0d8" stroke-width="2"/>' +
      '<text x="' + pad + '" y="' + (H - 20) + '" fill="#9fb0d8" font-size="11">' + barM + " m</text>" +
      '<text x="' + (W - pad) + '" y="' + (H - 18) + '" fill="#9fb0d8" font-size="11" text-anchor="end">N &#8593;</text>';
    for (const p of plats) {
      const ln = Metro.LINES[LINE_FULL[(p.line || "").trim().toUpperCase()]];   // "GREEN, YELLOW" (shared) stays gray
      const col = ln ? ln.color : "#6b7aa8";
      for (const r of p.rings) out += '<polygon points="' + r.map((q) => P(q[0], q[1]).join(",")).join(" ") + '" fill="' + col + '" fill-opacity="0.55" stroke="' + col + '" stroke-width="1.5"><title>Platform · ' + Metro.esc(p.name) + " (" + Metro.esc(p.line) + ")</title></polygon>";
    }
    for (const b of bays) { const [x, y] = P(b.x, b.y); out += '<rect x="' + (x - 5) + '" y="' + (y - 5) + '" width="10" height="10" fill="#ffd100" stroke="#061a48"><title>' + Metro.esc(bayName(b.bay, b.id)) + "</title></rect>"; }
    ents.forEach((e, i) => {
      const [x, y] = P(e.x, e.y);
      const elev = /ELEVATOR/.test(e.type || "");
      out += '<circle cx="' + x + '" cy="' + y + '" r="9" fill="' + (elev ? "#2a5bb8" : "#ffffff") + '" stroke="#061a48" stroke-width="1.5"><title>' + Metro.esc(title(e.name)) + " · " + Metro.esc((e.type || "").toLowerCase()) + "</title></circle>" +
        '<text x="' + x + '" y="' + (+y + 3.5) + '" text-anchor="middle" font-size="10" font-weight="700" fill="' + (elev ? "#fff" : "#061a48") + '" pointer-events="none">' + (i + 1) + "</text>";
    });
    { const [x, y] = P(st.x, st.y); out += '<circle cx="' + x + '" cy="' + y + '" r="4" fill="none" stroke="#ffffff" stroke-width="1.5" stroke-dasharray="2 2"><title>Station point (WMATA API)</title></circle>'; }
    svg.innerHTML = out;
    const far = allBays.length - bays.length;
    $("legend").innerHTML = '<i style="background:#6b7aa8"></i>platform (colored by line; gray when shared by several lines) &nbsp; <i style="background:#fff"></i>entrance (numbered as in the table) &nbsp; ' +
      '<i style="background:#2a5bb8"></i>entrance with elevator &nbsp; <i style="background:#ffd100;border-radius:0"></i>bus bay' +
      (plats.length ? "" : " &nbsp; <span class=\"err\">no platform polygon for this station</span>") +
      (far > 0 ? " &nbsp; <span class=\"muted\">" + far + " bus stop" + (far === 1 ? "" : "s") + " more than 250 m away not drawn</span>" : "");
  }

  (async () => {
    try { await load(); } catch (e) { $("main").innerHTML = '<div class="wrap err">Could not load station data: ' + Metro.esc(e.message) + "</div>"; return; }
    show(code);
  })();
})();
