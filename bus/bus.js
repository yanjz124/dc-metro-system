/* Bus bay departure board for a Metrorail station.
   Stops: data/busstops.json (WMATA GIS bus stops flagged as at a rail station), joined to
   the station list by position. Predictions: the official NextBus API (CORS). Live buses
   nearby: the GIS bus layer via JSONP. */
(function () {
  "use strict";

  const PRED_MS = 30000;      // predictions per stop
  const CALL_GAP_MS = 1100;   // the shared demo key is throttled per second across all its users
  const NEAR_MS = 10000;      // live bus positions
  const NEAR_M = 1200;
  const MAX_STOPS = 16;       // a station with more bays than this gets the first 16, sorted

  const $ = (id) => document.getElementById(id);
  const params = new URLSearchParams(location.search);
  let stationCode = params.get("station") || localStorage.getItem("busStation") || "C07"; // Pentagon has the most bays

  Metro.topbar("Bus bays", '<select id="stationSel" title="Station"></select>');
  const sel = $("stationSel");
  Metro.fillStationSelect(sel, stationCode);
  sel.addEventListener("change", () => { setStation(sel.value); });

  let stopsByStation = null;   // station c[0] -> [stop]
  let preds = {};              // stopId -> { data | error, at }
  let predPoll = null, nearPoll = null;
  let routeNames = {};

  function setStation(code) {
    const st = Metro.station(code);
    if (!st) return;
    stationCode = st.c[0];
    localStorage.setItem("busStation", stationCode);
    const q = new URLSearchParams(location.search); q.set("station", stationCode);
    history.replaceState(null, "", "?" + q.toString());
    document.title = st.n + " bus bays · DC Metro System";
    preds = {};
    renderBays();
    if (predPoll) predPoll.stop();
    if (nearPoll) nearPoll.stop();
    predPoll = Metro.poll(fetchPredictions, PRED_MS);
    nearPoll = Metro.poll(fetchNear, NEAR_MS);
  }

  // Natural sort for bay names: "Bay A", "Bay B", "Bay U2", "Bay U13".
  function bayKey(b) {
    return String(b || "").replace(/\d+/g, (n) => n.padStart(4, "0")).toUpperCase();
  }
  function stops() { return (stopsByStation && stopsByStation[stationCode]) || []; }

  async function loadStops() {
    const raw = await Metro.data("busstops");
    stopsByStation = {};
    for (const s of raw) {
      const st = Metro.nearestStation(s.x, s.y, 500);   // verified: all 248 attach, max 340 m
      if (!st) continue;
      (stopsByStation[st.c[0]] = stopsByStation[st.c[0]] || []).push(s);
    }
    for (const list of Object.values(stopsByStation)) list.sort((a, b) => bayKey(a.bay).localeCompare(bayKey(b.bay)));
  }

  async function loadRouteNames() {
    try {
      const cached = JSON.parse(localStorage.getItem("busRoutes") || "null");
      if (cached && Date.now() - cached.at < 86400000) { routeNames = cached.names; return; }
    } catch (_) {}
    try {
      const d = await Metro.api("Bus.svc/json/jRoutes");
      routeNames = {};
      for (const r of d.Routes || []) routeNames[r.RouteID] = r.LineDescription || r.Name;
      localStorage.setItem("busRoutes", JSON.stringify({ at: Date.now(), names: routeNames }));
    } catch (_) { /* names are decoration only */ }
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function fetchPredictions() {
    const list = stops().slice(0, MAX_STOPS);
    if (!list.length) return;
    let ok = 0, err = null;
    for (const s of list) {
      let d = null, e = null;
      for (let attempt = 0; attempt < 3 && !d; attempt++) {
        try { d = await Metro.api("NextBusService.svc/json/jPredictions?StopID=" + s.id); }
        catch (x) { e = x; if (!/rate limit/i.test(x.message)) break; await sleep(1500 * (attempt + 1)); }
      }
      if (d) { preds[s.id] = { data: d, at: Date.now() }; ok++; }
      else { preds[s.id] = Object.assign(preds[s.id] || {}, { error: e ? e.message : "no data", at: Date.now() }); err = e ? e.message : "no data"; }
      renderBays();
      await sleep(CALL_GAP_MS);
    }
    const st = Metro.station(stationCode);
    if (err && /429|rate|quota|limit/i.test(err)) {
      Metro.status(st.n + " · " + ok + "/" + list.length + " stops · shared demo key is busy, keeping last data", true);
    } else if (err) {
      Metro.status(st.n + " · " + ok + "/" + list.length + " stops · " + err, true);
    } else {
      Metro.status(st.n + " · " + list.length + " stops · updated " + Metro.fmtTime() + (Metro.hasOwnKey() ? "" : " · demo key"));
    }
  }

  function renderBays() {
    const st = Metro.station(stationCode);
    const list = stops();
    const el = $("bays");
    if (!stopsByStation) { el.innerHTML = '<div class="notice muted">Loading…</div>'; return; }
    if (!list.length) {
      const have = STATIONS.filter((s) => stopsByStation[s.c[0]]).map((s) =>
        '<li><a href="?station=' + s.c[0] + '">' + Metro.esc(s.n) + "</a> (" + stopsByStation[s.c[0]].length + ")</li>").join("");
      el.innerHTML = '<div class="notice">' + Metro.esc(st.n) + " has no bus bays in WMATA's stop data (buses stop on the street instead)." +
        "<p>Stations with bays:</p><ul>" + have + "</ul></div>";
      return;
    }
    const shown = list.slice(0, MAX_STOPS);
    el.innerHTML = shown.map(baySection).join("") +
      (list.length > MAX_STOPS ? '<p class="muted">' + (list.length - MAX_STOPS) + " more bays not shown.</p>" : "");
    fitDestinations();
  }

  // "South to Pentagon" -> a small compass prefix and the destination, so the name dominates.
  const DIR_GLYPH = { NORTH: "N &#9650;", SOUTH: "S &#9660;", EAST: "E &#9654;", WEST: "W &#9664;" };
  function splitDirection(text) {
    const m = /^(north|south|east|west)\s+(?:to|toward|towards)\s+(.+)$/i.exec(text.trim());
    if (!m) return { dir: "", dest: text };
    return { dir: DIR_GLYPH[m[1].toUpperCase()], dest: m[2] };
  }

  // Shrink destination text to fit its cell before letting it ellipsise (same idea as the
  // rail board's fit loop). A full-screen 16:9 window never needs the ellipsis.
  function fitDestinations() {
    const root = document.documentElement.style;
    root.setProperty("--destfs", "1em");
    const cells = [...document.querySelectorAll("#bays td.dest")];
    if (!cells.length) return;
    let fs = 1;
    const clipped = () => cells.some((c) => c.scrollWidth > c.clientWidth);
    for (let i = 0; i < 12 && fs > 0.55 && clipped(); i++) { fs *= 0.94; root.setProperty("--destfs", fs.toFixed(3) + "em"); }
  }
  let fitTimer = null;
  window.addEventListener("resize", () => { clearTimeout(fitTimer); fitTimer = setTimeout(fitDestinations, 80); });

  function baySection(s) {
    const p = preds[s.id];
    const stopName = p && p.data && p.data.StopName ? p.data.StopName : s.name;
    let rows;
    if (!p) rows = '<tr><td colspan="3" class="empty">Loading…</td></tr>';
    else if (!p.data) rows = '<tr><td colspan="3" class="err">' + Metro.esc(p.error) + "</td></tr>";
    else {
      const ps = (p.data.Predictions || []).slice().sort((a, b) => a.Minutes - b.Minutes).slice(0, 6);
      rows = ps.length ? ps.map((x) => {
        const min = x.Minutes <= 0 ? "NOW" : String(x.Minutes);
        const { dir, dest } = splitDirection(x.DirectionText || routeNames[x.RouteID] || "");
        return "<tr><td><span class=\"route\">" + Metro.esc(x.RouteID) + "</span></td><td class=\"dest\" title=\"" + Metro.esc(x.DirectionText || "") + "\">" +
          (dir ? '<span class="dir">' + dir + "</span>" : "") + Metro.esc(dest) + '</td><td class="min' + (x.Minutes <= 0 ? " now" : "") + '">' + min + "</td></tr>";
      }).join("") : '<tr><td colspan="3" class="empty">No buses predicted' + (p.error ? " · " + Metro.esc(p.error) : "") + "</td></tr>";
    }
    return '<section class="bay"><h2>' + Metro.esc(s.bay || "Stop " + s.id) + '<span class="stop">' + Metro.esc(stopName) + " · stop " + s.id + "</span></h2>" +
      '<table><colgroup><col class="c-route"><col><col class="c-min"></colgroup>' +
      '<thead><tr><th>Route</th><th>Destination</th><th class="min">Min</th></tr></thead><tbody>' + rows + "</tbody></table></section>";
  }

  async function fetchNear() {
    const st = Metro.station(stationCode);
    const el = $("near");
    try {
      const d = await Metro.gis("BUS_LOC_WMS", 0, {
        geometry: st.x + "," + st.y, geometryType: "esriGeometryPoint", inSR: "4326",
        distance: String(NEAR_M), units: "esriSRUnit_Meter",
        outFields: "VEHICLENUMBER,ROUTENAME,DIRECTIONDESCRIPTION,SPEED,HDGDEG,NEXTSTOPID,CURRENTSTOPID,LOCATIONUPDATEDTS",
      });
      const stopIds = new Set(stops().map((s) => String(s.id)));
      const buses = (d.features || []).map((f) => {
        const a = f.attributes;
        return {
          id: a.VEHICLENUMBER, route: a.ROUTENAME, dir: a.DIRECTIONDESCRIPTION, speed: a.SPEED, hdg: a.HDGDEG,
          next: a.NEXTSTOPID, cur: a.CURRENTSTOPID, ts: a.LOCATIONUPDATEDTS,
          dist: f.geometry ? Metro.distM(f.geometry.x, f.geometry.y, st.x, st.y) : null,
        };
      }).sort((a, b) => (a.dist || 0) - (b.dist || 0));
      $("nearNote").textContent = "within " + (NEAR_M / 1000).toFixed(1) + " km · " + Metro.fmtTime();
      if (!buses.length) { el.innerHTML = '<div class="muted">No buses within ' + (NEAR_M / 1000).toFixed(1) + " km right now.</div>"; return; }
      el.innerHTML = buses.map((b) => {
        const here = stopIds.has(String(b.next)) || stopIds.has(String(b.cur));
        const age = b.ts ? Math.round((Date.now() - b.ts) / 1000) : null;
        return '<div class="bus"><span class="route">' + Metro.esc(b.route || "?") + '</span><span class="dir">' + Metro.esc(b.dir || routeNames[b.route] || "") +
          '</span><span class="dist">' + (b.dist == null ? "" : b.dist < 1000 ? Math.round(b.dist) + " m" : (b.dist / 1000).toFixed(1) + " km") + "</span>" +
          '<span class="sub">bus ' + Metro.esc(b.id) + " · " + (b.speed == null ? "" : Math.round(b.speed) + " mph · ") + compass(b.hdg) +
          (here ? " · <b>next stop is a bay here</b>" : "") + (age != null && age > 120 ? " · position " + Math.round(age / 60) + " min old" : "") + "</span></div>";
      }).join("");
    } catch (e) {
      el.innerHTML = '<div class="err">Live bus feed: ' + Metro.esc(e.message) + "</div>";
    }
  }
  function compass(deg) {
    if (deg == null || isNaN(deg)) return "";
    return ["N", "NE", "E", "SE", "S", "SW", "W", "NW"][Math.round((((deg % 360) + 360) % 360) / 45) % 8];
  }

  // Keys: F fullscreen. Cursor hides when idle, like the rail board.
  document.addEventListener("keydown", (e) => {
    if (e.target.tagName === "INPUT" || e.target.tagName === "SELECT") return;
    if (e.key === "f" || e.key === "F") { e.preventDefault(); document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen().catch(() => {}); }
  });
  let idleTimer = null;
  function wake() { document.body.classList.remove("idle"); clearTimeout(idleTimer); idleTimer = setTimeout(() => document.body.classList.add("idle"), 4000); }
  ["mousemove", "mousedown", "touchstart", "keydown"].forEach((ev) => document.addEventListener(ev, wake, { passive: true }));
  wake();
  document.addEventListener("metro:key", () => { if (predPoll) predPoll.now(); });

  (async () => {
    try { await loadStops(); } catch (e) { $("bays").innerHTML = '<div class="notice err">Could not load stop data: ' + Metro.esc(e.message) + "</div>"; return; }
    loadRouteNames();
    setStation(stationCode);
  })();
})();
