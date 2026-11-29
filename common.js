/* DC Metro System: shared helpers for every page.
   - the official WMATA API (CORS, api_key header; the shared demo key by default)
   - WMATA's undocumented GIS server (no CORS, but JSONP works; see GIS-FEED.md)
   - static reference data under /data, the station list, line colors, a top bar
   Requires stations.js (STATIONS) to be loaded first. */

const Metro = (() => {
  "use strict";

  const DEMO_KEY = "e13626d03d8e4c03ac07f95541b3091b";
  const API = "https://api.wmata.com/";
  const GIS = "https://gisservices.wmata.com/gisservices/rest/services/Public/";

  // Where this file lives, so pages in subfolders can find /data and each other.
  const base = (() => {
    const s = document.currentScript || document.querySelector('script[src*="common.js"]');
    return s && s.src ? s.src.replace(/common\.js(\?.*)?(#.*)?$/, "") : "./";
  })();

  const LINES = {
    RD: { name: "Red", color: "#BF0D3E" },
    OR: { name: "Orange", color: "#ED8B00" },
    YL: { name: "Yellow", color: "#FFD100" },
    GR: { name: "Green", color: "#00B140" },
    BL: { name: "Blue", color: "#009CDE" },
    SV: { name: "Silver", color: "#919D9D" },
  };
  const GIS_LINE = { Red: "RD", Orange: "OR", Yellow: "YL", Green: "GR", Blue: "BL", Silver: "SV" };
  // Track letter (first char of a track code or station code) -> service lines on it.
  const TRACK_LETTER_LINES = { A: ["RD"], B: ["RD"], C: ["BL", "OR", "SV"], D: ["BL", "OR", "SV"], E: ["GR", "YL"], F: ["GR", "YL"], G: ["BL", "SV"], J: ["BL"], K: ["OR", "SV"], N: ["SV"] };

  // ---------- API key ----------
  function key() { return localStorage.getItem("wmataKey") || DEMO_KEY; }
  function hasOwnKey() { return !!localStorage.getItem("wmataKey"); }
  function setKey(k) { k = (k || "").trim(); if (k) localStorage.setItem("wmataKey", k); else localStorage.removeItem("wmataKey"); }

  // ---------- official API ----------
  async function api(path, opts = {}) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), opts.timeout || 15000);
    try {
      const r = await fetch(API + path, { headers: { api_key: key() }, signal: ctrl.signal, cache: "no-store" });
      if (!r.ok) {
        // WMATA's gateway answers 429 with {"message":"Rate limit is exceeded. Try again in N seconds."}
        // and 401 with {"message":"Access denied due to invalid subscription key..."}; use that text.
        let msg = r.status === 429 ? "rate limit exceeded (shared demo key is busy)" : r.status + " " + r.statusText;
        try { const body = await r.json(); if (body && (body.message || body.Message)) msg = body.message || body.Message; } catch (_) {}
        const err = new Error(msg); err.status = r.status; throw err;
      }
      try { return await r.json(); }
      catch (_) { throw new Error("unexpected response (not JSON)"); }
    } catch (e) {
      throw e.name === "AbortError" ? new Error("request timed out") : e;
    } finally { clearTimeout(t); }
  }

  // ---------- JSONP (for the GIS server) ----------
  let seq = 0, inflight = 0;
  const JSONP_MAX = 8;   // a hung server (the bus layer does this) must not pile up script tags
  function jsonp(url, timeoutMs = 10000) {
    return new Promise((resolve, reject) => {
      if (inflight >= JSONP_MAX) { reject(new Error("too many pending requests")); return; }
      inflight++;
      const name = "__jsonp" + (++seq) + "_" + Date.now().toString(36);
      const s = document.createElement("script");
      let done = false;
      const finish = (fn, v) => {
        if (done) return;
        done = true; inflight--;
        clearTimeout(t);
        s.remove();
        // A reply that lands after the timeout must not throw "window[name] is not a function".
        window[name] = () => {};
        setTimeout(() => { delete window[name]; }, 60000);
        fn(v);
      };
      const t = setTimeout(() => finish(reject, new Error("timed out")), timeoutMs);
      window[name] = (data) => finish(resolve, data);
      s.onerror = () => finish(reject, new Error("script failed to load"));
      s.src = url + (url.includes("?") ? "&" : "?") + "callback=" + name;
      document.head.appendChild(s);
    });
  }

  // Query a GIS layer: Metro.gis("TRAIN_LOC_WMS_PUB", 0, { where: "1=1", outFields: "*" }, timeoutMs)
  async function gis(service, layer, params = {}, timeoutMs = 10000) {
    const p = new URLSearchParams(Object.assign({ where: "1=1", outFields: "*", outSR: "4326", f: "json" }, params));
    // URLSearchParams writes spaces as "+", which ArcGIS accepts, but %20 is what its own
    // clients send; use that so where clauses like "MSTN_ID IS NOT NULL" are unambiguous.
    const data = await jsonp(GIS + service + "/MapServer/" + layer + "/query?" + p.toString().replace(/\+/g, "%20"), timeoutMs);
    if (data && data.error) throw new Error(data.error.message || "GIS error");
    return data;
  }

  // Live trains from the GIS layer, normalized. See GIS-FEED.md for the raw fields.
  // DESCRIPTION is null between stations. At a station it reads "<station>- Track N;"
  // followed by "motion;" (pulling in or out), "Doors open left|right|bothsides",
  // "Doors operating manually", or nothing. Nothing means the train is within the
  // station's limits: it may be approaching at speed, berthed with doors closed, or
  // departing. Only an open-doors state means it is standing at the platform.
  function parseDesc(d) {
    if (!d) return null;
    const m = /Track\s*(\d)/i.exec(d);
    const lower = d.toLowerCase();
    let doors = null;
    if (/doors open both/.test(lower)) doors = "both";
    else if (/doors open left/.test(lower)) doors = "left";
    else if (/doors open right/.test(lower)) doors = "right";
    // Split on the "- Track" separator, not the first dash: "Franconia-Springfield- Track 2".
    const station = (m ? d.slice(0, m.index) : d.split(";")[0]).replace(/[-\s]+$/, "").trim();
    return { station, track: m ? m[1] : null, doors, manual: /manually/.test(lower), motion: /motion/.test(lower) };
  }
  async function gisTrains(params = {}) {
    const data = await gis("TRAIN_LOC_WMS_PUB", 0, Object.assign({ outFields: "ITT,DATE_TIME,CARNO,TRACKLINE,TRACKNAME,DEST_STATION,DESTSTATIONCODE,DESCRIPTION,DIRECTION,TRIP_DIRECTION" }, params));
    return (data.features || []).map((f) => {
      const a = f.attributes;
      const at = parseDesc(a.DESCRIPTION);
      return {
        id: a.ITT, time: a.DATE_TIME, cars: a.CARNO == null ? null : Number(a.CARNO),
        line: GIS_LINE[a.TRACKLINE] || null, lineName: a.TRACKLINE, revenue: a.TRACKLINE !== "Non-revenue",
        track: a.TRACKNAME, dest: a.DESTSTATIONCODE, destName: a.DEST_STATION,
        heading: a.DIRECTION, dir: a.TRIP_DIRECTION, desc: a.DESCRIPTION,
        at,   // null between stations; { station, track, doors, manual, motion } within station limits
        lon: f.geometry ? f.geometry.x : null, lat: f.geometry ? f.geometry.y : null,
      };
    });
  }

  // ---------- static data ----------
  const cache = {};
  function data(name) {
    if (!cache[name]) {
      cache[name] = fetch(base + "data/" + name + ".json")
        .then((r) => { if (!r.ok) throw new Error("data/" + name + ".json " + r.status); return r.json(); })
        .catch((e) => { delete cache[name]; throw e; });   // a failed load is retried on the next call
    }
    return cache[name];
  }

  // ---------- stations ----------
  const stations = typeof STATIONS !== "undefined" ? STATIONS : [];
  const byCode = {};
  for (const s of stations) for (const c of s.c) byCode[c] = s;
  function station(code) { return byCode[code] || null; }
  function stationName(code) { const s = byCode[code]; return s ? s.n : code; }
  function nearestStation(lon, lat, maxM = 500) {
    let best = null, bd = Infinity;
    for (const s of stations) {
      const d = distM(lon, lat, s.x, s.y);
      if (d < bd) { bd = d; best = s; }
    }
    return bd <= maxM ? best : null;
  }
  // Flat-earth distance, good to ~0.1% over the system (a degree of latitude is
  // 111,015 m at 39 N; a degree of longitude 111,320 m times cos(lat)).
  function distM(lon1, lat1, lon2, lat2) {
    const kx = 111320 * Math.cos((lat1 + lat2) / 2 * Math.PI / 180);
    return Math.hypot((lon1 - lon2) * kx, (lat1 - lat2) * 111015);
  }
  function fillStationSelect(sel, value) {
    sel.innerHTML = "";
    for (const s of stations) {
      const o = document.createElement("option");
      o.value = s.c[0];
      o.textContent = s.n + "  (" + s.l.join("/") + ")";
      sel.appendChild(o);
    }
    if (value && byCode[value]) sel.value = byCode[value].c[0];
  }

  // ---------- page chrome ----------
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); }
  function lineBadge(code) { const c = LINES[code] ? code : "NA"; return '<span class="ln ' + c + '">' + esc(LINES[code] ? code : "--") + "</span>"; }

  // The API key dialog, built once on first use. Saving fires "metro:key" on the
  // document so a page can refetch with the new key at once. Metro.keyDialog() opens it.
  let keyDlg = null;
  function keyDialog() {
    if (!keyDlg) {
      const dlg = keyDlg = document.createElement("div");
      dlg.id = "keyDlg"; dlg.hidden = true;
      dlg.setAttribute("role", "dialog"); dlg.setAttribute("aria-labelledby", "keyDlgTitle");
      dlg.innerHTML = '<div class="box"><h3 id="keyDlgTitle">Use your own WMATA API key</h3>' +
        "<p>Without one, every page uses WMATA's shared demo key, which everyone on the internet shares and which " +
        "returns errors under load. Your own key is free, takes about two minutes, and makes every page reliable.</p>" +
        '<ol class="steps">' +
        '<li>Open <a href="https://developer.wmata.com/signup/" target="_blank" rel="noopener">developer.wmata.com/signup</a> and create an account.</li>' +
        '<li>Go to <a href="https://developer.wmata.com/products" target="_blank" rel="noopener">Products</a>, choose <b>Default Tier</b>, and click <b>Subscribe</b> (free; 10 calls per second, 50,000 per day, far more than this site uses).</li>' +
        '<li>Open your <a href="https://developer.wmata.com/profile" target="_blank" rel="noopener">Profile</a>, find the subscription and click <b>Show</b> next to <b>Primary key</b>.</li>' +
        "<li>Paste the key below and save.</li></ol>" +
        '<p class="muted">The key is stored only in this browser and sent only to api.wmata.com. Leave the box blank and save to go back to the demo key.</p>' +
        '<input id="keyInput" type="password" autocomplete="off" aria-label="WMATA API key" placeholder="paste your primary key here">' +
        '<div class="row"><button class="ctl" id="keyCancel">Cancel</button><button class="ctl" id="keySave">Save</button></div></div>';
      document.body.appendChild(dlg);
      const save = () => { setKey(dlg.querySelector("#keyInput").value); dlg.hidden = true; document.dispatchEvent(new Event("metro:key")); };
      dlg.querySelector("#keyCancel").addEventListener("click", () => { dlg.hidden = true; });
      dlg.querySelector("#keySave").addEventListener("click", save);
      dlg.querySelector("#keyInput").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); save(); } });
      dlg.addEventListener("click", (e) => { if (e.target === dlg) dlg.hidden = true; });
      document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !dlg.hidden) { dlg.hidden = true; e.stopPropagation(); } }, true);
    }
    keyDlg.querySelector("#keyInput").value = localStorage.getItem("wmataKey") || "";
    keyDlg.hidden = false;
    keyDlg.querySelector("#keyInput").focus();
  }

  // Top bar: home link, title, a status slot, an API key button. Pages call Metro.topbar("Live map").
  function topbar(title, extraHtml = "") {
    document.body.classList.add("page");
    const h = document.createElement("header");
    h.className = "topbar";
    h.innerHTML = '<a class="home" href="' + base + '">&#8962; DC Metro System</a><span class="title">' + esc(title) + "</span>" +
      '<span class="spacer"></span>' + extraHtml + '<span class="status" id="topStatus" aria-live="polite"></span><button id="keyBtn" title="WMATA API key">key</button>';
    document.body.insertBefore(h, document.body.firstChild);
    const btn = h.querySelector("#keyBtn");
    const refresh = () => { btn.textContent = hasOwnKey() ? "key: yours" : "add your API key"; btn.classList.toggle("demo", !hasOwnKey()); };
    refresh();
    btn.addEventListener("click", keyDialog);
    document.addEventListener("metro:key", refresh);
    return h;
  }
  function status(text, isErr) {
    const el = document.getElementById("topStatus");
    if (!el) return;
    el.textContent = text;
    el.style.color = isErr ? "#ffd0d0" : "";
  }

  // Poll helper: runs fn now and every ms, pauses while the tab is hidden, never overlaps.
  // Errors thrown by fn are passed to onError when given, otherwise swallowed (pages
  // report feed errors in their own status line).
  // now() runs fn at once; if a run is in progress it queues exactly one rerun for
  // when that run finishes (a key change mid-fetch should not wait a whole interval).
  function poll(fn, ms, onError) {
    let timer = null, busy = false, stopped = false, again = false;
    async function run() {
      clearTimeout(timer);
      if (stopped) return;
      if (document.hidden) { timer = setTimeout(run, ms); return; }
      if (busy) { again = true; return; }
      busy = true;
      try { await fn(); } catch (e) { if (onError) onError(e); } finally { busy = false; }
      if (stopped) return;
      if (again) { again = false; run(); return; }
      timer = setTimeout(run, ms);
    }
    const onVis = () => { if (!document.hidden && !stopped) run(); };
    document.addEventListener("visibilitychange", onVis);
    run();
    return { stop() { stopped = true; again = false; clearTimeout(timer); document.removeEventListener("visibilitychange", onVis); }, now: run };
  }

  // Geometry helpers for maps: equirectangular projection scaled to meters around DC.
  const KX = 111320 * Math.cos(38.9 * Math.PI / 180), KY = 111015;
  function toXY(lon, lat) { return [lon * KX, -lat * KY]; }   // y down, meters

  // Web Mercator (EPSG:3857) in meters, y down, so raster tiles line up exactly.
  const R = 6378137;
  function toMerc(lon, lat) {
    return [R * lon * Math.PI / 180, -R * Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360))];
  }
  function fromMerc(x, y) {
    return [x / R * 180 / Math.PI, (2 * Math.atan(Math.exp(-y / R)) - Math.PI / 2) * 180 / Math.PI];
  }
  // Tile coordinate of a Mercator point at zoom z (fractional).
  function mercToTile(x, y, z) {
    const n = Math.pow(2, z), w = 2 * Math.PI * R;
    return [(x + w / 2) / w * n, (y + w / 2) / w * n];
  }

  function fmtTime(d = new Date()) { return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit", second: "2-digit" }); }

  return { DEMO_KEY, API, GIS, base, LINES, GIS_LINE, TRACK_LETTER_LINES, key, hasOwnKey, setKey, api, jsonp, gis, gisTrains, parseDesc,
    data, station, stationName, nearestStation, distM, fillStationSelect, esc, lineBadge, topbar, keyDialog, status, poll, toXY, toMerc, fromMerc, mercToTile, fmtTime };
})();
