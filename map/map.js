/* Live system map: every train on WMATA's own track model, over OpenStreetMap by default.
   Tracks and platforms come from /data (static copies of the GIS layers), trains
   from the GIS train layer via JSONP every 3 s, interpolated between polls. */

(function () {
  "use strict";

  const POLL_MS = 3000;
  const ANIM_MS = 2500;        // fallback glide time when a train's speed is not known yet
  const SNAP_M = 40;
  const SPEED_WINDOW_MS = 60000;   // fixes kept per train for the speed estimate
  const SPEED_IDLE_S = 20;         // seconds without a position change before "no movement"
  const SPEED_MIN_SPAN_S = 25;     // position changes must span this long before a speed is shown
  const JUMP_M = 600;              // a step longer than this is the id moving to another consist
  // Web Mercator meters are stretched by 1/cos(lat) at DC; MERC_K converts real meters to projected.
  const MERC_K = 1 / Math.cos(38.9 * Math.PI / 180);
  const SNAP_P = SNAP_M * MERC_K;
  const R = 6378137, WORLD = 2 * Math.PI * R;
  const $ = (id) => document.getElementById(id);

  // ---------- settings ----------
  let stored = {};
  try { stored = JSON.parse(localStorage.getItem("metroMap") || "{}") || {}; } catch (_) { stored = {}; }
  const settings = Object.assign({ lines: { RD: true, OR: true, YL: true, GR: true, BL: true, SV: true }, nonrev: true, yards: true, labels: true, follow: false, side: true, basemap: "osm" }, stored);
  if (!/^(none|esri|osm)$/.test(settings.basemap)) settings.basemap = "osm";
  // Settings saved before the base map became the default still hold "none"; apply the new default once.
  if (!stored.v2) { settings.basemap = "osm"; settings.v2 = true; }
  // Settings saved by an older version may lack a line; an absent entry shows as "on", so store it that way
  // (otherwise the first click on such a chip flips undefined -> true and appears to do nothing).
  for (const code of Object.keys(Metro.LINES)) settings.lines[code] = settings.lines[code] !== false;
  const NONREV = "#b04cf0";   // non-revenue trains: violet, nothing like the Silver Line gray
  function badge(d) { return d.revenue && d.line ? Metro.lineBadge(d.line) : '<span class="ln NR">NR</span>'; }
  function persist() { localStorage.setItem("metroMap", JSON.stringify(settings)); }

  // ---------- chrome ----------
  Metro.topbar("Live map", '<span class="status" id="trainCount"></span>');
  const main = $("mapMain");
  const canvas = $("map");
  const ctx = canvas.getContext("2d");
  const tip = $("tip");
  const side = $("side");
  // On a phone the panel would cover the map, so it starts collapsed there unless the
  // user has chosen otherwise on this device.
  if (stored.side == null && window.innerWidth < 700) settings.side = false;
  side.classList.toggle("hidden", !settings.side);
  let userMoved = false;      // once the user pans/zooms, fit() no longer runs automatically
  $("sideToggle").addEventListener("click", () => {
    settings.side = side.classList.contains("hidden");
    side.classList.toggle("hidden", !settings.side);
    persist();
    if (!userMoved) fit(); else { staticDirty = true; dirty = true; }
  });

  const LINE_WORDS = { RED: "RD", ORANGE: "OR", SILVER: "SV", BLUE: "BL", YELLOW: "YL", GREEN: "GR" };
  const chips = $("lineFilters");
  for (const code of Object.keys(Metro.LINES)) {
    const l = document.createElement("label");
    l.className = "on";
    l.innerHTML = '<input type="checkbox">' + Metro.lineBadge(code);
    l.classList.toggle("on", settings.lines[code] !== false);
    l.querySelector("input").checked = settings.lines[code] !== false;
    l.addEventListener("click", (e) => {
      e.preventDefault();
      settings.lines[code] = !settings.lines[code];
      l.classList.toggle("on", settings.lines[code]);
      persist(); dirty = true; refreshLists();
    });
    chips.appendChild(l);
  }
  for (const [id, key] of [["nonrev", "nonrev"], ["yards", "yards"], ["labels", "labels"], ["follow", "follow"]]) {
    $(id).checked = !!settings[key];
    $(id).addEventListener("change", () => {
      settings[key] = $(id).checked; persist(); refreshLists();
      staticDirty = true; dirty = true;   // follow itself recenters in frame()
    });
  }
  $("basemap").value = settings.basemap;
  $("basemap").addEventListener("change", () => {
    settings.basemap = $("basemap").value; persist(); syncAttribution();
    // Tiles of the source no longer shown are dead weight (and with "none" the cache must be empty).
    for (const k of [...tiles.keys()]) if (!k.startsWith(settings.basemap + "/")) dropTile(k);
    staticDirty = true; dirty = true;
  });
  function syncAttribution() {
    const a = $("attrib");
    const text = { esri: "Tiles © Esri, HERE, Garmin, © OpenStreetMap contributors", osm: "\u00a9 OpenStreetMap contributors" }[settings.basemap];
    a.hidden = !text;
    a.textContent = text || "";
  }
  syncAttribution();

  // ---------- geometry ----------
  // view: center in projected meters, scale in px per meter
  const view = { cx: 0, cy: 0, scale: 0.02 };
  let W = 0, H = 0, dpr = 1;
  let staticLayer = null;      // offscreen canvas with tracks, platforms, stations
  let staticDirty = true;
  let dirty = true;

  function toScreen(x, y) { return [(x - view.cx) * view.scale + W / 2, (y - view.cy) * view.scale + H / 2]; }
  function fromScreen(sx, sy) { return [(sx - W / 2) / view.scale + view.cx, (sy - H / 2) / view.scale + view.cy]; }

  let segs = [];        // { kind, colors[], pts:[[x,y]...] (meters), bbox, raw }
  let platforms = [];   // [[x,y]...] rings
  let stations = [];    // { s, x, y, major }
  let bbox = null;

  function classify(t) {
    if (!t) return "yard";
    if (t === "MAIN TRACK" || t === "TAIL TRACK") return "main";
    if (/CROSSOVER|POCKET|CONNECTOR|BYPASS TRACK$/.test(t) && !/STORAGE/.test(t)) return "xover";
    return "yard";
  }
  function colorsFor(seg) {
    const out = [];
    if (seg.sv) for (const w of seg.sv.toUpperCase().match(/RED|ORANGE|SILVER|BLUE|YELLOW|GREEN/g) || []) if (!out.includes(LINE_WORDS[w])) out.push(LINE_WORDS[w]);
    if (!out.length && seg.ln && Metro.TRACK_LETTER_LINES[seg.ln]) return Metro.TRACK_LETTER_LINES[seg.ln];
    return out;
  }

  async function loadStatic() {
    const [tracks, plats] = await Promise.all([Metro.data("tracks"), Metro.data("platforms")]);
    let minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity;
    for (const t of tracks) {
      const kind = classify(t.t);
      const colors = kind === "main" ? colorsFor(t) : [];
      for (const path of t.p) {
        const pts = path.map(([lon, lat]) => Metro.toMerc(lon, lat));
        let bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity;
        for (const [x, y] of pts) { bx0 = Math.min(bx0, x); by0 = Math.min(by0, y); bx1 = Math.max(bx1, x); by1 = Math.max(by1, y); }
        segs.push({ kind, colors, pts, bbox: [bx0, by0, bx1, by1], raw: t });
        if (kind !== "yard") { minx = Math.min(minx, bx0); miny = Math.min(miny, by0); maxx = Math.max(maxx, bx1); maxy = Math.max(maxy, by1); }
      }
    }
    bbox = [minx, miny, maxx, maxy];
    for (const p of plats) for (const ring of p.rings) platforms.push(ring.map(([lon, lat]) => Metro.toMerc(lon, lat)));
    for (const s of STATIONS) {
      const [x, y] = Metro.toMerc(s.x, s.y);
      stations.push({ s, x, y, major: s.c.length > 1 || s.l.length > 1 });
    }
  }

  // ---------- drawing ----------
  function resize() {
    dpr = window.devicePixelRatio || 1;
    W = main.clientWidth; H = main.clientHeight;
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
    canvas.style.width = W + "px"; canvas.style.height = H + "px";
    staticDirty = true; dirty = true;
  }

  function offsetPoly(pts, d) {
    const out = new Array(pts.length);
    for (let i = 0; i < pts.length; i++) {
      let nx = 0, ny = 0;
      if (i > 0) { const dx = pts[i][0] - pts[i - 1][0], dy = pts[i][1] - pts[i - 1][1], l = Math.hypot(dx, dy) || 1; nx -= dy / l; ny += dx / l; }
      if (i < pts.length - 1) { const dx = pts[i + 1][0] - pts[i][0], dy = pts[i + 1][1] - pts[i][1], l = Math.hypot(dx, dy) || 1; nx -= dy / l; ny += dx / l; }
      const l = Math.hypot(nx, ny) || 1;
      out[i] = [pts[i][0] + nx / l * d, pts[i][1] + ny / l * d];
    }
    return out;
  }
  function strokePts(c, pts) {
    c.beginPath();
    c.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) c.lineTo(pts[i][0], pts[i][1]);
    c.stroke();
  }
  // Same for a polyline in projected meters: projects inline, no per-segment array per frame
  // (the static layer is redrawn on every pan step, 1,300 segments each time).
  function strokeProj(c, pts) {
    const k = view.scale, ox = W / 2 - view.cx * k, oy = H / 2 - view.cy * k;
    c.beginPath();
    c.moveTo(pts[0][0] * k + ox, pts[0][1] * k + oy);
    for (let i = 1; i < pts.length; i++) c.lineTo(pts[i][0] * k + ox, pts[i][1] * k + oy);
    c.stroke();
  }
  function visible(b, pad) {
    const [x0, y0] = toScreen(b[0], b[1]), [x1, y1] = toScreen(b[2], b[3]);
    return x1 >= -pad && x0 <= W + pad && y1 >= -pad && y0 <= H + pad;
  }

  function drawStatic() {
    if (!staticLayer) staticLayer = document.createElement("canvas");
    // Resizing a canvas reallocates its bitmap; only do that when the size really changed
    // (this runs on every pan and zoom step, and on every tile load).
    if (staticLayer.width !== canvas.width || staticLayer.height !== canvas.height) { staticLayer.width = canvas.width; staticLayer.height = canvas.height; }
    const c = staticLayer.getContext("2d");
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.clearRect(0, 0, W, H);
    drawTiles(c);
    c.lineCap = "round"; c.lineJoin = "round";
    const z = view.scale;
    const wMain = Math.min(9, Math.max(2.5, z * 60));
    const wX = Math.min(6, Math.max(1.5, z * 40));
    const wY = Math.min(4, Math.max(0.8, z * 25));

    // yards first (under everything)
    if (settings.yards) {
      c.strokeStyle = "#2a3a66"; c.lineWidth = wY;
      for (const s of segs) if (s.kind === "yard" && visible(s.bbox, 20)) strokeProj(c, s.pts);
    }
    c.strokeStyle = "#6c7aa3"; c.lineWidth = wX;
    for (const s of segs) if (s.kind === "xover" && visible(s.bbox, 20)) strokeProj(c, s.pts);

    // Main tracks are drawn a little subdued so the trains (full color, white outline) read on top.
    c.globalAlpha = 0.62;

    for (const s of segs) {
      if (s.kind !== "main" || !visible(s.bbox, 40)) continue;
      const cols = s.colors.length ? s.colors : ["NA"];
      if (cols.length === 1) {
        c.strokeStyle = cols[0] === "NA" ? "#8a93a8" : Metro.LINES[cols[0]].color; c.lineWidth = wMain;
        strokeProj(c, s.pts);
      } else {
        const pts = s.pts.map(([x, y]) => toScreen(x, y));
        const w = Math.max(1.5, wMain * 0.6);
        const step = w * 1.05;
        cols.forEach((code, i) => {
          const d = (i - (cols.length - 1) / 2) * step;
          c.strokeStyle = Metro.LINES[code].color; c.lineWidth = w;
          strokePts(c, offsetPoly(pts, d));
        });
      }
    }
    c.globalAlpha = 1;

    if (z > 0.08) {
      c.fillStyle = "rgba(255,255,255,0.22)";
      for (const ring of platforms) {
        c.beginPath();
        ring.forEach(([x, y], i) => { const [sx, sy] = toScreen(x, y); i ? c.lineTo(sx, sy) : c.moveTo(sx, sy); });
        c.closePath(); c.fill();
      }
    }

    // stations
    const r = Math.min(7, Math.max(2.5, z * 50));
    const showLabels = settings.labels && z > 0.012;
    c.font = "600 " + Math.min(14, Math.max(10, z * 120)).toFixed(0) + "px Helvetica Neue, Helvetica, Arial, sans-serif";
    c.textBaseline = "middle";
    for (const st of stations) {
      const [sx, sy] = toScreen(st.x, st.y);
      if (sx < -60 || sx > W + 60 || sy < -20 || sy > H + 20) continue;
      c.beginPath(); c.arc(sx, sy, st.major ? r * 1.25 : r, 0, Math.PI * 2);
      c.fillStyle = "#fff"; c.fill();
      c.lineWidth = 1.5; c.strokeStyle = "#061a48"; c.stroke();
      if (showLabels && (z > 0.045 || st.major)) {
        c.fillStyle = "rgba(255,255,255,0.9)";
        c.strokeStyle = "rgba(6,26,72,0.9)"; c.lineWidth = 3;
        c.strokeText(st.s.n, sx + r + 4, sy);
        c.fillText(st.s.n, sx + r + 4, sy);
      }
    }
    staticDirty = false;
  }

  // ---------- base map tiles (optional, no key) ----------
  const tiles = new Map();          // "src/z/x/y" -> Image (insertion order = age)
  const TILE_CAP = 400;
  function tileUrl(src, z, x, y) {
    // Esri World Dark Gray: {z}/{y}/{x}, no key needed, attribution required, max zoom 16.
    if (src === "esri") return "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/" + z + "/" + y + "/" + x;
    return "https://tile.openstreetmap.org/" + z + "/" + x + "/" + y + ".png";
  }
  const TILE_RETRY_MS = 30000;      // a tile that failed to load (network blip, 429) is asked for again after this
  // Remove a tile from the cache. One still downloading is abandoned (an empty src aborts the
  // fetch) so an evicted tile neither costs bandwidth nor triggers a redraw when it lands.
  function dropTile(key) {
    const img = tiles.get(key);
    if (!img) return;
    tiles.delete(key);
    if (!img.ok && !img.failed) { img.onload = img.onerror = null; img.src = ""; }
  }
  function getTile(src, z, x, y) {
    const key = src + "/" + z + "/" + x + "/" + y;
    let img = tiles.get(key);
    if (img) {
      if (img.failed && Date.now() - img.failed > TILE_RETRY_MS) { tiles.delete(key); img = null; }
      else { tiles.delete(key); tiles.set(key, img); return img; }   // re-insert: eviction is oldest-used first, not oldest-loaded
    }
    img = new Image();
    img.decoding = "async";
    img.onload = () => { img.ok = true; staticDirty = true; dirty = true; };   // the next frame redraws from the cache for the current view
    img.onerror = () => { img.failed = Date.now(); };
    img.src = tileUrl(src, z, x, y);
    tiles.set(key, img);
    while (tiles.size > TILE_CAP) dropTile(tiles.keys().next().value);
    return img;
  }
  // A loaded ancestor of tile z/x/y (cache only, nothing is fetched): drawn scaled up while
  // the real tile is still loading, so zooming does not flash to a blank map.
  function parentTile(src, z, x, y) {
    for (let dz = 1; dz <= 3 && z - dz >= 0; dz++) {
      const p = tiles.get(src + "/" + (z - dz) + "/" + (x >> dz) + "/" + (y >> dz));
      if (p && p.ok) return { img: p, dz };
    }
    return null;
  }
  function drawTiles(c) {
    const src = settings.basemap;
    if (src === "none") return;
    // one tile pixel ~ one device pixel (neither source serves @2x tiles, so hi-dpi screens step up a zoom)
    let z = Math.round(Math.log2(view.scale * WORLD * dpr / 256));
    z = Math.max(0, Math.min(src === "esri" ? 16 : 19, z));
    const n = Math.pow(2, z);
    const size = view.scale * WORLD / n;                 // css px per tile at this view
    const [mx0, my0] = fromScreen(0, 0), [mx1, my1] = fromScreen(W, H);
    const [tx0, ty0] = Metro.mercToTile(mx0, my0, z), [tx1, ty1] = Metro.mercToTile(mx1, my1, z);
    const xa = Math.max(0, Math.floor(tx0)), xb = Math.min(n - 1, Math.floor(tx1));
    const ya = Math.max(0, Math.floor(ty0)), yb = Math.min(n - 1, Math.floor(ty1));
    if (xb - xa > 40 || yb - ya > 40) return;            // absurd range (should not happen with the zoom choice)
    for (let x = xa; x <= xb; x++) {
      for (let y = ya; y <= yb; y++) {
        const img = getTile(src, z, x, y);
        const px = x / n * WORLD - WORLD / 2, py = y / n * WORLD - WORLD / 2;
        const [sx, sy] = toScreen(px, py);
        if (img.ok) { c.drawImage(img, sx, sy, size + 0.6, size + 0.6); continue; }
        const p = parentTile(src, z, x, y);
        if (p) {
          const f = 1 << p.dz, tw = p.img.naturalWidth / f, th = p.img.naturalHeight / f;
          c.drawImage(p.img, (x % f) * tw, (y % f) * th, tw, th, sx, sy, size + 0.6, size + 0.6);
        }
      }
    }
    c.fillStyle = src === "esri" ? "rgba(6,26,72,0.45)" : "rgba(6,26,72,0.72)";
    c.fillRect(0, 0, W, H);
  }

  // ---------- trains ----------
  const trains = new Map();   // id -> { d (latest data), fx, fy, tx, ty, t0, dur, alpha, gone, snap, hist, speed }
  let lastUpdate = null;
  let selectedId = null;
  let hoverId = null;
  let lastPointer = null;     // last hover position, so the tooltip can be refreshed after a poll

  // The feed's positions step from track circuit to track circuit (150-200 m) and
  // then sit still for a few fixes, so each new position is glided to over the time
  // the train would really take at its estimated speed; a 2.5 s ease is the fallback.
  function pos(tr, now) {
    const k = Math.min(1, (now - tr.t0) / (tr.dur || ANIM_MS));
    const e = tr.dur ? k : (k < 1 ? 1 - Math.pow(1 - k, 2) : 1);
    return [tr.fx + (tr.tx - tr.fx) * e, tr.fy + (tr.ty - tr.fy) * e];
  }
  function lineOk(d) {
    if (!d.revenue || !d.line) return settings.nonrev;
    return settings.lines[d.line] !== false;
  }

  async function update() {
    let list;
    try {
      list = await Metro.gisTrains();
    } catch (e) {
      Metro.status("feed: " + e.message, true);
      return;
    }
    const now = performance.now();
    const seen = new Set();
    for (const d of list) {
      if (d.lon == null) continue;
      const [x, y] = Metro.toMerc(d.lon, d.lat);
      seen.add(d.id);
      let tr = trains.get(d.id);
      if (!tr) {
        tr = { d, fx: x, fy: y, tx: x, ty: y, t0: now, dur: 0, alpha: 0, gone: false, snap: null,
          line: d.line, lineName: d.lineName, revenue: d.revenue, pending: null,
          hist: gisMs(d.time) ? [{ t: gisMs(d.time), lon: d.lon, lat: d.lat }] : [], speed: null, fixAt: gisMs(d.time) || 0 };
        trains.set(d.id, tr);
      } else {
        const [cx, cy] = pos(tr, now);
        // Speed is not in the feed. Positions step from track circuit to track circuit
        // (0 m for a few fixes, then 150-200 m in one) while each train's timestamp
        // advances every 2-5 s whether it moves or not. A single step is therefore
        // meaningless; the estimate is the path between the first and the last position
        // change in the last 60 s, divided by the time between those changes, which
        // needs at least two changes. The bare "Station- Track N;" state is NOT a stop
        // (trains carry it while approaching and departing at speed), so it never
        // zeroes the speed; open doors do.
        const tNow = gisMs(d.time);
        // A step far longer than any circuit is the id being reassigned to another consist
        // (common at terminals, and when an id comes back while its marker is still fading
        // out): restart the history and do not glide there.
        const hop = Metro.distM(d.lon, d.lat, tr.d.lon, tr.d.lat);
        let jumped = hop > JUMP_M;
        if (jumped) tr.hist = [];
        if (tNow) {
          const last = tr.hist[tr.hist.length - 1];
          if (!last || tNow > last.t) {
            tr.hist.push({ t: tNow, lon: d.lon, lat: d.lat });
            while (tr.hist.length > 1 && tNow - tr.hist[0].t > SPEED_WINDOW_MS) tr.hist.shift();
            const moves = [];   // fixes at which the position changed, with the step length
            for (let i = 1; i < tr.hist.length; i++) {
              const m = Metro.distM(tr.hist[i - 1].lon, tr.hist[i - 1].lat, tr.hist[i].lon, tr.hist[i].lat);
              if (m > 1) moves.push({ t: tr.hist[i].t, m });
            }
            tr.moves = moves.length;
            // Each change is only seen at the next poll, so the interval between two of
            // them is uncertain by a few seconds; a span of 25 s keeps that under ~20%.
            if (moves.length >= 2 && moves[moves.length - 1].t - moves[0].t >= SPEED_MIN_SPAN_S * 1000) {
              let path = 0;
              for (let i = 1; i < moves.length; i++) path += moves[i].m;
              tr.speedDt = (moves[moves.length - 1].t - moves[0].t) / 1000;
              tr.speed = path / tr.speedDt;
            } else if (moves.length >= 2) {
              tr.speedDt = (tNow - tr.hist[0].t) / 1000;
              tr.speed = null;   // moving, but not enough span yet for a number
            } else {
              tr.speedDt = (tNow - tr.hist[0].t) / 1000;
              tr.speed = tr.speedDt >= SPEED_IDLE_S ? 0 : null;   // one or no change yet: standing, or still measuring
            }
          }
          tr.fixAt = tNow;
        }
        if (d.at && d.at.doors) { tr.speed = 0; tr.speedDt = SPEED_IDLE_S; tr.moves = 0; }   // doors open: standing, whatever the fixes said
        tr.fx = cx; tr.fy = cy; tr.tx = x; tr.ty = y; tr.t0 = now; tr.gone = false;
        if (jumped) { tr.fx = x; tr.fy = y; tr.dur = 0; }
        else if (hop > 1 && tr.speed > 2) tr.dur = Math.max(1000, Math.min(15000, hop / tr.speed * 1000));
        else tr.dur = 0;
        // TRACKLINE is the operational assignment and can flip for a poll or two while a
        // run is turned or reassigned; only adopt a new line after two consecutive polls.
        const key = (d.line || "") + "|" + d.lineName + "|" + d.revenue;
        const shown = (tr.line || "") + "|" + tr.lineName + "|" + tr.revenue;
        if (key === shown) tr.pending = null;
        else if (tr.pending === key) { tr.line = d.line; tr.lineName = d.lineName; tr.revenue = d.revenue; tr.pending = null; }
        else tr.pending = key;
        tr.d = Object.assign({}, d, { line: tr.line, lineName: tr.lineName, revenue: tr.revenue, reportedLine: d.lineName });
      }
      tr.snap = snapTrain(d, x, y);
    }
    for (const [id, tr] of trains) if (!seen.has(id)) tr.gone = true;
    feedNewest = list.reduce((m, d) => Math.max(m, gisMs(d.time)), 0);
    lastUpdate = new Date();
    const inService = list.filter((d) => d.revenue && d.lon != null).length;
    Metro.status("updated " + Metro.fmtTime(lastUpdate));
    $("trainCount").textContent = inService + " trains in service";
    refreshLists();
    if (selectedId && trains.has(selectedId)) showSelected();
    if (hoverId && lastPointer) hover(lastPointer[0], lastPointer[1]);   // the tooltip shows this poll's state, not the last one's
    dirty = true;
  }

  let feedNewest = 0;
  // GIS DATE_TIME is "11/28/2026 3:29:33 PM" (Eastern). Only differences are used, so it
  // is parsed as if UTC; an explicit parse avoids depending on Date.parse's handling of
  // that format, which is engine specific.
  const GIS_TIME = /^(\d{1,2})\/(\d{1,2})\/(\d{4}) (\d{1,2}):(\d{2}):(\d{2}) ([AP]M)$/i;
  function gisMs(t) {
    const m = GIS_TIME.exec(t || "");
    if (!m) return 0;
    let h = +m[4] % 12; if (m[7].toUpperCase() === "PM") h += 12;
    return Date.UTC(+m[3], +m[1] - 1, +m[2], h, +m[5], +m[6]);
  }
  function speedText(tr) {
    // A fix much older than the rest of the feed means this train's position is not
    // being updated; say so rather than reporting a speed from stale data.
    if (feedNewest && tr.fixAt && feedNewest - tr.fixAt > 12000) return "no position fix for " + Math.round((feedNewest - tr.fixAt) / 1000) + " s";
    if (tr.speed == null) return "speed: measuring";
    const mph = tr.speed * 2.23694;
    if (mph < 1.5) {
      if (tr.d.at && tr.d.at.doors) return "standing";
      return tr.moves === 1 ? "crawling (one circuit in " + Math.round(tr.speedDt) + " s)" : "no movement in " + Math.round(tr.speedDt) + " s";
    }
    return "~" + Math.round(Math.min(75, mph) / 5) * 5 + " mph (" + Math.round(tr.speedDt) + " s avg)";
  }

  // Official TrainPositions (developer API, with the key): circuit id, run number and
  // seconds at location, joined on TrainId = the GIS ITT. Optional: if the shared demo
  // key is throttled the rows simply stay absent.
  const official = new Map();
  let officialAt = null;
  async function updateOfficial() {
    try {
      const d = await Metro.api("TrainPositions/TrainPositions?contentType=json");
      official.clear();
      for (const t of d.TrainPositions || []) official.set(t.TrainId, { circuit: t.CircuitId, run: t.TrainNumber, secs: t.SecondsAtLocation, service: t.ServiceType, dirNum: t.DirectionNum });
      officialAt = Date.now();
    } catch (_) { /* keep the last join; it ages out below */ }
    if (hoverId) dirty = true;
  }
  function officialText(id) {
    const o = official.get(id);
    if (!o || Date.now() - officialAt > 60000) return null;
    const parts = ["circuit " + o.circuit];
    if (o.run && o.run !== "000") parts.push("run " + o.run);
    if (o.secs != null) parts.push(o.secs + " s at this location");
    if (o.service && o.service !== "Normal") parts.push(o.service === "NoPassengers" ? "no passengers" : o.service.toLowerCase());
    return parts.join(" · ");
  }

  // Distance from a point to a polyline, in projected meters; returns { d, frac } with frac along the path.
  function distToPoly(pts, x, y) {
    let best = Infinity, bestFrac = 0, acc = 0, total = 0;
    for (let i = 1; i < pts.length; i++) total += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    for (let i = 1; i < pts.length; i++) {
      const [ax, ay] = pts[i - 1], [bx, by] = pts[i];
      const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy;
      let t = L2 ? ((x - ax) * dx + (y - ay) * dy) / L2 : 0;
      t = Math.max(0, Math.min(1, t));
      const d = Math.hypot(ax + t * dx - x, ay + t * dy - y);
      if (d < best) { best = d; bestFrac = total ? (acc + t * Math.sqrt(L2)) / total : 0; }
      acc += Math.sqrt(L2);
    }
    return { d: best, frac: bestFrac };
  }
  function snapTrain(d, x, y) {
    let best = null, bestD = SNAP_P, bestFrac = 0;
    let matchBest = null, matchD = SNAP_P, matchFrac = 0;
    for (const s of segs) {
      const b = s.bbox;
      if (x < b[0] - SNAP_P || x > b[2] + SNAP_P || y < b[1] - SNAP_P || y > b[3] + SNAP_P) continue;
      const r = distToPoly(s.pts, x, y);
      if (r.d < bestD) { bestD = r.d; best = s; bestFrac = r.frac; }
      if (d.track && s.raw.c === d.track && r.d < matchD) { matchD = r.d; matchBest = s; matchFrac = r.frac; }
    }
    const s = matchBest || best;
    if (!s) return null;
    const frac = matchBest ? matchFrac : bestFrac;
    const chm = s.raw.fc != null && s.raw.tc != null ? s.raw.fc + (s.raw.tc - s.raw.fc) * frac : null;
    return { seg: s, dist: (matchBest ? matchD : bestD) / MERC_K, chm };
  }
  function nodeStation(node) {
    if (!node) return null;
    const m = /^([A-N]\d\d)/.exec(node);
    return m ? Metro.stationName(m[1]) : null;
  }
  function whereText(tr) {
    const sn = tr.snap;
    if (!sn) return "off the track model";
    const t = sn.seg.raw;
    const near = nodeStation(t.f) || nodeStation(t.to);
    let s = (t.t || "track").toLowerCase() + " " + t.c;
    if (near) s += " near " + near;
    if (sn.chm != null) s += ", chain " + Math.round(sn.chm);
    return s;
  }
  function doorText(d) {
    if (!d.at) return "between stations";
    let s = "at " + d.at.station + (d.at.track ? ", track " + d.at.track : "");
    if (d.at.doors) s += ", doors open " + d.at.doors;
    else if (d.at.motion) s += ", moving";
    else s += ", in station limits";
    if (d.at.manual) s += " (manual)";
    return s;
  }

  // ---------- side lists ----------
  function refreshLists() {
    const counts = {};
    let off = [], doors = [];
    for (const tr of trains.values()) {
      if (tr.gone) continue;
      const d = tr.d;
      if (d.revenue && d.line) counts[d.line] = (counts[d.line] || 0) + 1;
      if (!lineOk(d)) continue;
      if (tr.snap && tr.snap.seg.kind !== "main") off.push(tr);
      if (d.at && d.at.doors) doors.push(tr);
    }
    $("counts").innerHTML = Object.keys(Metro.LINES).map((l) => Metro.lineBadge(l) + " " + (counts[l] || 0)).join(" &nbsp; ");
    const item = (tr, extra) => '<li data-id="' + Metro.esc(tr.d.id) + '">' + badge(tr.d) + " " + Metro.esc(tr.d.cars || "?") + " cars to " + Metro.esc(tr.d.destName || "no passengers") +
      '<span class="muted">' + Metro.esc(extra) + "</span></li>";
    $("offMain").innerHTML = off.length ? off.map((tr) => item(tr, whereText(tr))).join("") : '<li class="muted">none</li>';
    $("doorsOpen").innerHTML = doors.length ? doors.map((tr) => item(tr, doorText(tr.d))).join("") : '<li class="muted">none</li>';
  }
  side.addEventListener("click", (e) => {
    const li = e.target.closest("li[data-id]");
    if (!li) return;
    select(li.dataset.id);
    const tr = trains.get(selectedId);
    if (tr) setView({ cx: tr.tx, cy: tr.ty, scale: Math.max(view.scale, 0.15) });
  });

  function select(id) {
    selectedId = id && trains.has(id) ? id : null;
    $("selected").hidden = !selectedId;
    if (selectedId) { showSelected(); if (side.classList.contains("hidden")) { side.classList.remove("hidden"); } }
    dirty = true;
  }
  function showSelected() {
    const tr = trains.get(selectedId);
    if (!tr) return;
    const d = tr.d;
    $("selId").textContent = d.id;
    const rows = [
      ["Line", (d.line ? Metro.lineBadge(d.line) + " " + Metro.esc(d.lineName) : Metro.esc(d.lineName || "non-revenue")) +
        (tr.pending ? ' <span class="muted">(feed now says ' + Metro.esc(d.reportedLine) + ")</span>" : "")],
      ["Cars", Metro.esc(d.cars || "?")],
      ["Destination", Metro.esc(d.destName || "no passengers") + (d.dest ? " (" + Metro.esc(d.dest) + ")" : "")],
      ["Track", Metro.esc(d.track || "?") + (d.dir ? ", direction " + Metro.esc(d.dir) : "")],
      ["State", Metro.esc(doorText(d))],
      ["On", Metro.esc(whereText(tr)) + (tr.snap ? " (" + Math.round(tr.snap.dist) + " m off the line)" : "")],
      ["Speed", speedText(tr) || "not yet measured"],
      ["Official", officialText(d.id) || "not available (positions feed throttled or off)"],
      ["Heading", d.heading != null ? Math.round(d.heading) + "°" : "?"],
      ["Position", d.lat != null ? d.lat.toFixed(5) + ", " + d.lon.toFixed(5) : "?"],
      ["GIS time", Metro.esc(d.time)],
    ];
    $("selBody").innerHTML = "<dl>" + rows.map(([k, v]) => "<dt>" + k + "</dt><dd>" + v + "</dd>").join("") + "</dl>";
  }
  $("selClose").addEventListener("click", () => select(null));

  // ---------- train drawing ----------
  function drawTrains(now) {
    const z = view.scale;
    ctx.save();
    for (const [id, tr] of trains) {
      if (tr.gone) { tr.alpha -= 0.04; if (tr.alpha <= 0) { trains.delete(id); if (selectedId === id) select(null); continue; } }
      else if (tr.alpha < 1) tr.alpha = Math.min(1, tr.alpha + 0.06);
      const d = tr.d;
      // A train that is filtered out or off screen must not keep the screen position it
      // had when it was last drawn: hitTest would still find it there.
      tr.sx = tr.sy = null;
      if (!lineOk(d)) continue;
      const [x, y] = pos(tr, now);
      const [sx, sy] = toScreen(x, y);
      if (sx < -50 || sx > W + 50 || sy < -50 || sy > H + 50) continue;
      const len = Math.max(18, (d.cars || 6) * 23 * MERC_K * z);
      const wid = Math.max(9, Math.min(18, len * 0.3));
      const h = ((d.heading || 0) * Math.PI) / 180;
      ctx.save();
      ctx.translate(sx, sy);
      ctx.rotate(h);               // heading 0 = north = up on screen; rotate so the body's long axis points along the heading
      ctx.globalAlpha = tr.alpha;
      const color = d.revenue && d.line ? Metro.LINES[d.line].color : NONREV;
      // body: long axis vertical (pointing up = heading)
      // One outline path: rounded body plus a nose. Stroked dark then white so the
      // train separates from a track of the same color and from any base map.
      const nose = Math.max(5, wid * 0.55), r = Math.min(wid / 2, 5);
      ctx.beginPath();
      ctx.moveTo(-wid / 2, -len / 2 + r);
      ctx.lineTo(-wid / 2, len / 2 - r); ctx.quadraticCurveTo(-wid / 2, len / 2, -wid / 2 + r, len / 2);
      ctx.lineTo(wid / 2 - r, len / 2); ctx.quadraticCurveTo(wid / 2, len / 2, wid / 2, len / 2 - r);
      ctx.lineTo(wid / 2, -len / 2 + r);
      ctx.lineTo(0, -len / 2 - nose);
      ctx.closePath();
      const hi = id === selectedId || id === hoverId;
      ctx.lineJoin = "round";
      ctx.lineWidth = hi ? 6 : 4.5; ctx.strokeStyle = "rgba(0,0,0,0.75)"; ctx.stroke();
      ctx.lineWidth = hi ? 3 : 2; ctx.strokeStyle = hi ? "#ffd100" : "#fff"; ctx.stroke();
      ctx.fillStyle = color; ctx.fill();
      // bright nose tip marks the direction of travel
      ctx.beginPath(); ctx.moveTo(-wid / 2 + 1, -len / 2 + 1); ctx.lineTo(0, -len / 2 - nose + 1.5); ctx.lineTo(wid / 2 - 1, -len / 2 + 1); ctx.closePath();
      ctx.fillStyle = "rgba(255,255,255,0.9)"; ctx.fill();
      // door edges when at a platform
      if (d.at && d.at.doors) {
        ctx.strokeStyle = "#2ee57a"; ctx.lineWidth = 3;
        if (d.at.doors === "left" || d.at.doors === "both") { ctx.beginPath(); ctx.moveTo(-wid / 2 - 2, -len / 2 + 2); ctx.lineTo(-wid / 2 - 2, len / 2 - 2); ctx.stroke(); }
        if (d.at.doors === "right" || d.at.doors === "both") { ctx.beginPath(); ctx.moveTo(wid / 2 + 2, -len / 2 + 2); ctx.lineTo(wid / 2 + 2, len / 2 - 2); ctx.stroke(); }
      } else if (d.at) {
        ctx.beginPath(); ctx.arc(0, 0, Math.max(2, wid * 0.22), 0, Math.PI * 2); ctx.fillStyle = "rgba(255,255,255,0.85)"; ctx.fill();
      }
      ctx.restore();
      if (z > 0.1) {
        ctx.font = "700 11px Helvetica Neue, Helvetica, Arial, sans-serif";
        ctx.textAlign = "center"; ctx.textBaseline = "middle";
        ctx.globalAlpha = tr.alpha;
        ctx.fillStyle = color === Metro.LINES.YL.color || color === Metro.LINES.SV.color ? "#000" : "#fff";   // dark digit on the two light bodies only (a violet non-revenue body gets white)
        ctx.fillText(String(d.cars || ""), sx, sy);
        ctx.globalAlpha = 1;
      }
      tr.sx = sx; tr.sy = sy; tr.len = len; tr.wid = wid;
    }
    ctx.restore();
  }
  function frame(now) {
    requestAnimationFrame(frame);
    let moving = false;
    for (const tr of trains.values()) if (now - tr.t0 < (tr.dur || ANIM_MS) || tr.gone || tr.alpha < 1) { moving = true; break; }
    // Follow: keep the selected train's current (glided) position at the center, so the
    // view moves with it instead of jumping to each new fix ahead of the marker.
    if (settings.follow && selectedId && trains.has(selectedId)) {
      const f = trains.get(selectedId);
      const [fx, fy] = pos(f, now);
      if (fx !== view.cx || fy !== view.cy) { view.cx = fx; view.cy = fy; userMoved = true; staticDirty = true; }
    }
    if (!dirty && !moving && !staticDirty) return;
    if (staticDirty) drawStatic();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    ctx.drawImage(staticLayer, 0, 0, W, H);
    drawTrains(now);
    dirty = false;
  }

  // ---------- interaction ----------
  // The part of the canvas not covered by the side panel (the topbar sits above the canvas already).
  function visibleRect() {
    const open = !side.classList.contains("hidden") && side.offsetWidth < W - 80;
    return { x: 0, y: 0, w: open ? W - side.offsetWidth : W, h: H };
  }
  function fit() {
    if (!bbox) return;
    const pad = 40;
    const r = visibleRect();
    // clamp like setView: a window narrower than the padding would otherwise give a negative scale
    view.scale = Math.max(0.003, Math.min(3, Math.min((r.w - pad * 2) / (bbox[2] - bbox[0]), (r.h - pad * 2) / (bbox[3] - bbox[1]))));
    // put the system's center at the center of the visible rectangle, not of the whole canvas
    view.cx = (bbox[0] + bbox[2]) / 2 + (W / 2 - (r.x + r.w / 2)) / view.scale;
    view.cy = (bbox[1] + bbox[3]) / 2 + (H / 2 - (r.y + r.h / 2)) / view.scale;
    staticDirty = true; dirty = true;
  }
  function setView(v) {
    if (v.cx != null) view.cx = v.cx;
    if (v.cy != null) view.cy = v.cy;
    if (v.scale != null) view.scale = Math.max(0.003, Math.min(3, v.scale));
    userMoved = true;
    staticDirty = true; dirty = true;
  }
  function redraw() { staticDirty = true; dirty = true; }
  function zoomAt(factor, sx, sy) {
    userMoved = true;
    const [mx, my] = fromScreen(sx, sy);
    view.scale = Math.max(0.003, Math.min(3, view.scale * factor));
    const [nx, ny] = fromScreen(sx, sy);
    view.cx += mx - nx; view.cy += my - ny;
    staticDirty = true; dirty = true;
  }
  $("zin").addEventListener("click", () => zoomAt(1.5, W / 2, H / 2));
  $("zout").addEventListener("click", () => zoomAt(1 / 1.5, W / 2, H / 2));
  $("zfit").addEventListener("click", () => { userMoved = false; fit(); });
  $("zfull").addEventListener("click", toggleFullscreen);
  function toggleFullscreen() {
    if (document.fullscreenElement) document.exitFullscreen();
    else document.documentElement.requestFullscreen().catch(() => {});
  }

  canvas.addEventListener("wheel", (e) => {
    e.preventDefault();
    // Firefox reports wheel steps in lines (deltaMode 1, about 3 per notch), not pixels
    const dy = e.deltaMode === 1 ? e.deltaY * 40 : e.deltaMode === 2 ? e.deltaY * H : e.deltaY;
    zoomAt(Math.pow(1.0015, -dy), e.offsetX, e.offsetY);
  }, { passive: false });
  canvas.addEventListener("dblclick", (e) => zoomAt(2, e.offsetX, e.offsetY));

  const pointers = new Map();
  let dragStart = null, pinchStart = null, moved = false;
  canvas.addEventListener("pointerdown", (e) => {
    canvas.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, [e.offsetX, e.offsetY]);
    moved = false;
    if (pointers.size === 1) { dragStart = { x: e.offsetX, y: e.offsetY, cx: view.cx, cy: view.cy }; canvas.classList.add("dragging"); }
    else if (pointers.size === 2) { const [a, b] = [...pointers.values()]; pinchStart = { d: Math.hypot(a[0] - b[0], a[1] - b[1]), scale: view.scale, mid: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] }; dragStart = null; }
  });
  canvas.addEventListener("pointermove", (e) => {
    if (pointers.has(e.pointerId)) pointers.set(e.pointerId, [e.offsetX, e.offsetY]);
    if (pointers.size === 2 && pinchStart) {
      const [a, b] = [...pointers.values()];
      const d = Math.hypot(a[0] - b[0], a[1] - b[1]);
      const f = (pinchStart.scale * d / pinchStart.d) / view.scale;
      zoomAt(f, pinchStart.mid[0], pinchStart.mid[1]);
      moved = true;
      return;
    }
    if (dragStart && pointers.size === 1) {
      const dx = e.offsetX - dragStart.x, dy = e.offsetY - dragStart.y;
      if (Math.abs(dx) + Math.abs(dy) > 3) moved = true;
      view.cx = dragStart.cx - dx / view.scale; view.cy = dragStart.cy - dy / view.scale;
      userMoved = true;
      if (settings.follow) { settings.follow = false; $("follow").checked = false; persist(); }
      staticDirty = true; dirty = true;
      return;
    }
    lastPointer = [e.offsetX, e.offsetY];
    hover(e.offsetX, e.offsetY);
  });
  const endPointer = (e) => {
    pointers.delete(e.pointerId);
    if (pointers.size < 2) pinchStart = null;
    if (pointers.size === 0) {
      canvas.classList.remove("dragging");
      if (!moved && dragStart) { const id = hitTest(e.offsetX, e.offsetY); select(id); }
      dragStart = null;
    }
  };
  canvas.addEventListener("pointerup", endPointer);
  canvas.addEventListener("pointercancel", endPointer);
  canvas.addEventListener("pointerleave", () => { lastPointer = null; if (!dragStart) { hoverId = null; tip.hidden = true; canvas.classList.remove("hover"); dirty = true; } });

  function hitTest(sx, sy) {
    let best = null, bd = Infinity;
    for (const [id, tr] of trains) {
      if (tr.gone || tr.sx == null || !lineOk(tr.d)) continue;
      const d = Math.hypot(tr.sx - sx, tr.sy - sy);
      const r = Math.max(10, tr.len / 2);
      if (d < r && d < bd) { bd = d; best = id; }
    }
    return best;
  }
  function hover(sx, sy) {
    const id = hitTest(sx, sy);
    if (id !== hoverId) { hoverId = id; dirty = true; }
    canvas.classList.toggle("hover", !!id);
    if (!id) { tip.hidden = true; return; }
    const tr = trains.get(id), d = tr.d;
    const m = (t) => '<br><span class="muted">' + Metro.esc(t) + "</span>";
    const sp = speedText(tr), of = officialText(d.id);
    tip.innerHTML = badge(d) + " <b>" + Metro.esc(d.cars) + " cars</b> to " + Metro.esc(d.destName || "no passengers") +
      m(doorText(d)) +
      m("train " + d.id + " · track " + (d.track || "?") + (sp ? " · " + sp : "") + (d.heading != null ? " · heading " + Math.round(d.heading) + "°" : "")) +
      (of ? m(of) : "") +
      m(whereText(tr)) +
      m("GIS " + (d.time || "").replace(/^\S+\s/, ""));
    tip.hidden = false;
    const tw = tip.offsetWidth, th = tip.offsetHeight;
    tip.style.left = Math.max(4, Math.min(W - tw - 8, sx + 14)) + "px";
    tip.style.top = Math.max(4, Math.min(H - th - 8, sy - th / 2)) + "px";
  }

  document.addEventListener("keydown", (e) => {
    if (e.target.tagName === "INPUT" || e.target.tagName === "SELECT" || e.target.tagName === "TEXTAREA") return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;   // leave ctrl+F (find), ctrl+plus (browser zoom) and friends alone
    if (e.key === "f" || e.key === "F") { e.preventDefault(); toggleFullscreen(); }
    else if (e.key === "+" || e.key === "=") zoomAt(1.5, W / 2, H / 2);
    else if (e.key === "-" || e.key === "_") zoomAt(1 / 1.5, W / 2, H / 2);
    else if (e.key === "0") { userMoved = false; fit(); }
    else if (e.key === "Escape") select(null);
  });

  const onResize = () => { resize(); if (!userMoved) fit(); };
  if (window.ResizeObserver) new ResizeObserver(onResize).observe(main);
  else window.addEventListener("resize", onResize);

  // ---------- start ----------
  resize();
  Metro.status("loading track model…");
  loadStatic().then(() => {
    // ?station=CODE (from the stations page) opens on that station at a legible zoom;
    // it is a one-off view, not a saved setting.
    const focus = Metro.station(new URLSearchParams(location.search).get("station") || "");
    if (focus) { const [x, y] = Metro.toMerc(focus.x, focus.y); setView({ cx: x, cy: y, scale: 0.3 }); }
    else fit();
    requestAnimationFrame(frame);
    Metro.poll(update, POLL_MS);
    Metro.poll(updateOfficial, 10000);
  }).catch((e) => Metro.status("could not load track data: " + e.message, true));

  // MetroMap.setView({ cx, cy, scale }) recenters (cx/cy from Metro.toMerc); fit() refits to the visible area.
  window.MetroMap = { view, trains, segs, settings, tiles, fit, setView, redraw, select, update };
})();
