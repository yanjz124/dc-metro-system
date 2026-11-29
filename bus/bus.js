/* Bus bay departure board for a Metrorail station.
   Stops: data/busstops.json (WMATA GIS bus stops flagged as at a rail station), joined to
   the station list by position. Predictions: the official NextBus API (CORS). Live buses
   nearby: the GIS bus layer via JSONP. */
(function () {
  "use strict";

  const PRED_MS = 30000;      // predictions per stop
  // Spacing between the per-bay calls: the shared demo key is throttled per second across
  // all its users; a personal key allows 10 calls/s, so its sweep need not crawl.
  const callGap = () => (Metro.hasOwnKey() ? 150 : 1100);
  const NEAR_MS = 10000;      // live bus positions
  const NEAR_M = 1200;
  const MAX_STOPS = 16;       // a station with more bays than this gets the first 16, sorted
  const STALE_MS = 90000;     // a bay whose last good fetch is older than this says so
  const RETIRED_RECHECK_MS = 6 * 3600000;   // a stop WMATA answers 400 for is asked again this rarely
  const DEFAULT_STATION = "C07";   // Pentagon has the most bays

  const $ = (id) => document.getElementById(id);
  const params = new URLSearchParams(location.search);
  let stationCode = (params.get("station") || localStorage.getItem("busStation") || DEFAULT_STATION).toUpperCase();
  if (!Metro.station(stationCode)) stationCode = DEFAULT_STATION;   // a stale or mistyped code must not blank the page

  Metro.topbar("Bus bays", '<select id="stationSel" title="Station"></select><button id="fullBtn" title="full screen (F)"><svg class="ico" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 3H5a2 2 0 0 0-2 2v3M16 3h3a2 2 0 0 1 2 2v3M8 21H5a2 2 0 0 1-2-2v-3M16 21h3a2 2 0 0 0 2-2v-3"/></svg></button>');
  const toggleFullscreen = () => { if (document.fullscreenElement) document.exitFullscreen(); else if (document.documentElement.requestFullscreen) document.documentElement.requestFullscreen().catch(() => {}); };
  $("fullBtn").addEventListener("click", toggleFullscreen);
  if (!document.documentElement.requestFullscreen) $("fullBtn").hidden = true;   // iOS Safari
  const sel = $("stationSel");
  Metro.fillStationSelect(sel, stationCode);
  sel.addEventListener("change", () => { setStation(sel.value); });

  let stopsByStation = null;   // station c[0] -> [stop]
  let preds = {};              // stopId -> { data | error, at (last attempt), okAt (last success), retired (400: stop id unknown to WMATA) }
  let predPoll = null, nearPoll = null;
  let routeNames = {};
  let sweep = 0;               // bumps on every station change so an in-flight sweep stops
  let nearLast = null;         // { html, at } of the last successful live-bus render

  function setStation(code) {
    const st = Metro.station(code) || Metro.station(DEFAULT_STATION);
    stationCode = st.c[0];
    sel.value = stationCode;
    localStorage.setItem("busStation", stationCode);
    const q = new URLSearchParams(location.search); q.set("station", stationCode);
    history.replaceState(null, "", "?" + q.toString());
    document.title = st.n + " bus bays · DC Metro System";
    preds = {};
    nearLast = null;
    renderBays();
    $("near").innerHTML = '<div class="muted">Loading live buses…</div>';
    $("nearNote").textContent = "";
    restartPredictions();
    if (nearPoll) nearPoll.stop();
    nearPoll = Metro.poll(fetchNear, NEAR_MS);
  }
  // Abandon the running sweep (it checks the token after every await) and start a new one now.
  function restartPredictions() {
    sweep++;
    if (predPoll) predPoll.stop();
    predPoll = Metro.poll(fetchPredictions, PRED_MS);
  }

  // Bay names in the stop data are inconsistent (" Bus Bay E", "BUS BAY 101 (LOWER LEVEL)",
  // "Bay U13"). Show them one way and sort them naturally: Bay A, Bay B, Bay U2, Bay U13.
  function bayName(b, id) {
    let s = String(b || "").trim();
    if (!s) return "Stop " + id;
    s = s.replace(/^bus\s+bay\s+/i, "Bay ").replace(/^bay\s+/i, "Bay ");
    s = s.replace(/^Bay (\w{1,3})\b/, (m, t) => "Bay " + t.toUpperCase());   // "bay b" -> "Bay B"
    return s.replace(/\(([^)]*)\)/g, (m, inner) => "(" + inner.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase()) + ")");
  }
  function bayKey(b) {
    return bayName(b, "").replace(/\d+/g, (n) => n.padStart(4, "0")).toUpperCase();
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
  const throttled = (msg) => /429|rate limit|too many/i.test(msg || "");

  // One call per bay, spaced out for the shared key. A sweep belongs to the station it
  // started for: a station change or a hidden tab ends it early, and Metro.poll never
  // starts a second sweep while one is running.
  // A 400 means WMATA no longer knows the stop id (the bay was retired or renumbered since
  // the GIS export): the bay is shown as not in service and left alone for hours instead of
  // costing a call every sweep. A 500 or a timeout keeps the bay's last rows with a note.
  async function fetchPredictions() {
    const mine = sweep;
    const all = stops().slice(0, MAX_STOPS);
    if (!all.length) return;
    const st = Metro.station(stationCode);
    const list = all.filter((s) => { const p = preds[s.id]; return !(p && p.retired && Date.now() - p.at < RETIRED_RECHECK_MS); });
    if (!list.length) { Metro.status(st.n + " · no stop here is in service"); return; }
    Metro.status(st.n + " · polling " + list.length + " stops…");
    let ok = 0, err = null;
    for (let i = 0; i < list.length; i++) {
      if (mine !== sweep || document.hidden) return;
      const s = list[i];
      let d = null, e = null;
      for (let attempt = 0; attempt < 3 && !d; attempt++) {
        try { d = await Metro.api("NextBusService.svc/json/jPredictions?StopID=" + s.id); }
        catch (x) { e = x; if (!throttled(x.message) || attempt === 2) break; await sleep(1500 * (attempt + 1)); }
        if (mine !== sweep) return;
      }
      const now = Date.now();
      if (d) { preds[s.id] = { data: d, at: now, okAt: now }; ok++; }
      else if (e && e.status === 400) { preds[s.id] = { retired: true, error: e.message, at: now }; }
      else { preds[s.id] = Object.assign(preds[s.id] || {}, { error: e ? e.message : "no data", at: now }); err = e ? e.message : "no data"; }
      renderBay(s);
      if (i < list.length - 1) await sleep(callGap());
    }
    if (mine !== sweep) return;
    const retiredNow = all.filter((s) => preds[s.id] && preds[s.id].retired).length;
    const note = retiredNow ? " · " + retiredNow + " not in service" : "";
    if (err && throttled(err)) {
      Metro.status(st.n + " · " + ok + "/" + list.length + " stops" + note + " · shared demo key is busy, keeping last data", true);
    } else if (err) {
      Metro.status(st.n + " · " + ok + "/" + list.length + " stops" + note + " · " + err, true);
    } else {
      Metro.status(st.n + " · " + list.length + " stops" + note + " · updated " + Metro.fmtTime() + (Metro.hasOwnKey() ? "" : " · demo key"));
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

  // Replace one bay's section after its fetch instead of rebuilding the whole list
  // (13 rebuilds per sweep at Pentagon would reset scroll and re-measure everything).
  function renderBay(s) {
    const old = document.getElementById("bay-" + s.id);
    if (!old) { renderBays(); return; }
    const tmp = document.createElement("div");
    tmp.innerHTML = baySection(s);
    old.replaceWith(tmp.firstElementChild);
    fitDestinations();
  }

  // "South to Pentagon" -> a small compass prefix and the destination, so the name dominates.
  // Also accepts "Southbound to X", "South - X", "To X" and plain text (no prefix).
  const DIR_GLYPH = { NORTH: "N", SOUTH: "S", EAST: "E", WEST: "W" };
  function splitDirection(text) {
    const t = String(text || "").trim();
    let m = /^(north|south|east|west)(?:bound)?\s*(?:-|:|to|toward|towards)?\s+(.+)$/i.exec(t);
    if (m) return { dir: DIR_GLYPH[m[1].toUpperCase()], dest: m[2] };
    m = /^(?:to|toward|towards)\s+(.+)$/i.exec(t);
    if (m) return { dir: "", dest: m[1] };
    return { dir: "", dest: t };
  }

  // Shrink destination text to fit its cell before letting it ellipsize (same idea as the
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

  function ageText(ms) {
    const s = Math.round(ms / 1000);
    return s < 120 ? s + " s" : Math.round(s / 60) + " min";
  }

  function baySection(s) {
    const p = preds[s.id];
    const stopName = p && p.data && p.data.StopName ? p.data.StopName : s.name;
    let stale = "";
    if (p && p.retired) stale = ' · <span class="stale">not in service</span>';
    else if (p && p.data && p.error) stale = ' · <span class="stale">update failed · showing ' + ageText(Date.now() - p.okAt) + " old</span>";
    else if (p && p.okAt && Date.now() - p.okAt > STALE_MS) stale = ' · <span class="stale">' + ageText(Date.now() - p.okAt) + " old</span>";
    let rows;
    if (!p) rows = '<tr><td colspan="3" class="empty">Loading…</td></tr>';
    else if (p.retired) rows = '<tr><td colspan="3" class="empty">WMATA has no predictions for this stop id (bay retired or renumbered since the stop data was exported)</td></tr>';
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
    return '<section class="bay" id="bay-' + Metro.esc(s.id) + '"><h2>' + Metro.esc(bayName(s.bay, s.id)) + '<span class="stop">' + Metro.esc(stopName) + " · stop " + Metro.esc(s.id) + stale + "</span></h2>" +
      '<table><colgroup><col class="c-route"><col><col class="c-min"></colgroup>' +
      '<thead><tr><th>Route</th><th>Destination</th><th class="min">Min</th></tr></thead><tbody>' + rows + "</tbody></table></section>";
  }

  // Live buses within NEAR_M of the station from the GIS bus layer. That layer times out
  // often; a failure keeps the last good list on screen with its age, and Metro.poll
  // never overlaps requests (the JSONP timeout equals the poll interval).
  async function fetchNear() {
    const mine = stationCode;   // not the sweep token: a key change restarts the sweep, not this
    const st = Metro.station(stationCode);
    const el = $("near");
    try {
      const d = await Metro.gis("BUS_LOC_WMS", 0, {
        geometry: st.x + "," + st.y, geometryType: "esriGeometryPoint", inSR: "4326",
        distance: String(NEAR_M), units: "esriSRUnit_Meter",
        outFields: "VEHICLENUMBER,ROUTENAME,DIRECTIONDESCRIPTION,SPEED,HDGDEG,NEXTSTOPID,CURRENTSTOPID,LOCATIONUPDATEDTS",
      });
      if (mine !== stationCode) return;
      const stopIds = new Set(stops().map((s) => String(s.id)));
      const buses = (d.features || []).map((f) => {
        const a = f.attributes;
        return {
          id: a.VEHICLENUMBER, route: a.ROUTENAME, dir: a.DIRECTIONDESCRIPTION, speed: a.SPEED, hdg: a.HDGDEG,
          next: a.NEXTSTOPID, cur: a.CURRENTSTOPID, ts: a.LOCATIONUPDATEDTS,
          dist: f.geometry ? Metro.distM(f.geometry.x, f.geometry.y, st.x, st.y) : Infinity,
        };
      }).sort((a, b) => a.dist - b.dist);
      const html = !buses.length ? '<div class="muted">No buses within ' + (NEAR_M / 1000).toFixed(1) + " km right now.</div>" :
        buses.map((b) => {
          const here = stopIds.has(String(b.next)) || stopIds.has(String(b.cur));
          const age = b.ts ? Math.round((Date.now() - b.ts) / 1000) : null;
          return '<div class="bus"><span class="route">' + Metro.esc(b.route || "?") + '</span><span class="dir">' + Metro.esc(b.dir || routeNames[b.route] || "") +
            '</span><span class="dist">' + (!Number.isFinite(b.dist) ? "" : b.dist < 1000 ? Math.round(b.dist) + " m" : (b.dist / 1000).toFixed(1) + " km") + "</span>" +
            '<span class="sub">bus ' + Metro.esc(b.id) + " · " + (b.speed == null ? "" : Math.round(b.speed) + " mph · ") + compass(b.hdg) +
            (here ? " · <b>next stop is a bay here</b>" : "") + (age != null && age > 120 ? " · position " + Math.round(age / 60) + " min old" : "") + "</span></div>";
        }).join("");
      nearLast = { html, at: Date.now() };
      el.innerHTML = html;
      $("nearNote").textContent = "within " + (NEAR_M / 1000).toFixed(1) + " km · " + Metro.fmtTime();
    } catch (e) {
      if (mine !== stationCode) return;
      if (nearLast) {
        el.innerHTML = nearLast.html;
        $("nearNote").textContent = "feed " + e.message + " · showing " + ageText(Date.now() - nearLast.at) + " old";
      } else {
        el.innerHTML = '<div class="err">Live bus feed: ' + Metro.esc(e.message) + "</div>";
        $("nearNote").textContent = "";
      }
    }
  }
  function compass(deg) {
    const n = Number(deg);
    if (deg == null || !Number.isFinite(n)) return "";
    return ["N", "NE", "E", "SE", "S", "SW", "W", "NW"][Math.round((((n % 360) + 360) % 360) / 45) % 8];
  }

  // Keys: F fullscreen. Cursor hides when idle, like the rail board.
  document.addEventListener("keydown", (e) => {
    if (e.target.tagName === "INPUT" || e.target.tagName === "SELECT") return;
    if (e.key === "f" || e.key === "F") { e.preventDefault(); toggleFullscreen(); }
  });
  let idleTimer = null;
  function wake() { document.body.classList.remove("idle"); clearTimeout(idleTimer); idleTimer = setTimeout(() => document.body.classList.add("idle"), 4000); }
  ["mousemove", "mousedown", "touchstart", "keydown"].forEach((ev) => document.addEventListener(ev, wake, { passive: true }));
  wake();
  // A new key: start a fresh prediction sweep now (the running one is abandoned by the sweep
  // token; Metro.poll's "now" would be a no-op while the old sweep is busy). The rows on
  // screen and the live-bus list stay; the GIS feed does not use the key.
  document.addEventListener("metro:key", restartPredictions);

  (async () => {
    try { await loadStops(); } catch (e) { $("bays").innerHTML = '<div class="notice err">Could not load stop data: ' + Metro.esc(e.message) + "</div>"; return; }
    loadRouteNames();
    setStation(stationCode);
  })();
})();
