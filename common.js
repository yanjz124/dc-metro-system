/* DC Metro System: shared helpers for every page.
   - the official WMATA API (CORS, api_key header; the shared demo key by default)
   - WMATA's undocumented GIS server (no CORS, but JSONP works; see GIS-FEED.md)
   - static reference data under /data, the station list, line colours, a top bar
   Requires stations.js (STATIONS) to be loaded first. */

const Metro = (() => {
  "use strict";

  const DEMO_KEY = "e13626d03d8e4c03ac07f95541b3091b";
  const API = "https://api.wmata.com/";
  const GIS = "https://gisservices.wmata.com/gisservices/rest/services/Public/";

  // Where this file lives, so pages in subfolders can find /data and each other.
  const base = (() => {
    const s = document.querySelector('script[src$="common.js"]');
    return s ? s.src.replace(/common\.js$/, "") : "./";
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
        let msg = r.status + " " + r.statusText;
        try { msg = (await r.json()).message || msg; } catch (_) {}
        throw new Error(msg);
      }
      return await r.json();
    } catch (e) {
      throw e.name === "AbortError" ? new Error("request timed out") : e;
    } finally { clearTimeout(t); }
  }

  // ---------- JSONP (for the GIS server) ----------
  let seq = 0;
  function jsonp(url, timeoutMs = 10000) {
    return new Promise((resolve, reject) => {
      const name = "__jsonp" + (++seq) + "_" + Date.now().toString(36);
      const s = document.createElement("script");
      let done = false;
      const finish = (fn, v) => { if (done) return; done = true; clearTimeout(t); delete window[name]; s.remove(); fn(v); };
      const t = setTimeout(() => finish(reject, new Error("timed out")), timeoutMs);
      window[name] = (data) => finish(resolve, data);
      s.onerror = () => finish(reject, new Error("script failed to load"));
      s.src = url + (url.includes("?") ? "&" : "?") + "callback=" + name;
      document.head.appendChild(s);
    });
  }

  // Query a GIS layer: Metro.gis("TRAIN_LOC_WMS_PUB", 0, { where: "1=1", outFields: "*" })
  async function gis(service, layer, params = {}) {
    const p = new URLSearchParams(Object.assign({ where: "1=1", outFields: "*", outSR: "4326", f: "json" }, params));
    const data = await jsonp(GIS + service + "/MapServer/" + layer + "/query?" + p.toString());
    if (data && data.error) throw new Error(data.error.message || "GIS error");
    return data;
  }

  // Live trains from the GIS layer, normalised. See GIS-FEED.md for the raw fields.
  function parseDesc(d) {
    if (!d) return null;
    const m = /Track\s*(\d)/i.exec(d);
    const lower = d.toLowerCase();
    let doors = null;
    if (/doors open both/.test(lower)) doors = "both";
    else if (/doors open left/.test(lower)) doors = "left";
    else if (/doors open right/.test(lower)) doors = "right";
    return { station: d.split("-")[0].trim(), track: m ? m[1] : null, doors, manual: /manually/.test(lower), motion: /motion/.test(lower) };
  }
  async function gisTrains(params = {}) {
    const data = await gis("TRAIN_LOC_WMS_PUB", 0, Object.assign({ outFields: "ITT,DATE_TIME,CARNO,TRACKLINE,TRACKNAME,DEST_STATION,DESTSTATIONCODE,DESCRIPTION,DIRECTION,TRIP_DIRECTION" }, params));
    return (data.features || []).map((f) => {
      const a = f.attributes;
      const at = parseDesc(a.DESCRIPTION);
      return {
        id: a.ITT, time: a.DATE_TIME, cars: a.CARNO,
        line: GIS_LINE[a.TRACKLINE] || null, lineName: a.TRACKLINE, revenue: a.TRACKLINE !== "Non-revenue",
        track: a.TRACKNAME, dest: a.DESTSTATIONCODE, destName: a.DEST_STATION,
        heading: a.DIRECTION, dir: a.TRIP_DIRECTION, desc: a.DESCRIPTION,
        at,   // null between stations; { station, track, doors, manual, motion } at a platform
        lon: f.geometry ? f.geometry.x : null, lat: f.geometry ? f.geometry.y : null,
      };
    });
  }

  // ---------- static data ----------
  const cache = {};
  function data(name) {
    if (!cache[name]) cache[name] = fetch(base + "data/" + name + ".json").then((r) => { if (!r.ok) throw new Error("data/" + name + ".json " + r.status); return r.json(); });
    return cache[name];
  }

  // ---------- stations ----------
  const byCode = {};
  for (const s of (typeof STATIONS !== "undefined" ? STATIONS : [])) for (const c of s.c) byCode[c] = s;
  function station(code) { return byCode[code] || null; }
  function stationName(code) { const s = byCode[code]; return s ? s.n : code; }
  function nearestStation(lon, lat, maxM = 500) {
    let best = null, bd = Infinity;
    for (const s of STATIONS) {
      const d = distM(lon, lat, s.x, s.y);
      if (d < bd) { bd = d; best = s; }
    }
    return bd <= maxM ? best : null;
  }
  function distM(lon1, lat1, lon2, lat2) {
    const kx = 111320 * Math.cos((lat1 + lat2) / 2 * Math.PI / 180);
    return Math.hypot((lon1 - lon2) * kx, (lat1 - lat2) * 110540);
  }
  function fillStationSelect(sel, value) {
    sel.innerHTML = "";
    for (const s of STATIONS) {
      const o = document.createElement("option");
      o.value = s.c[0];
      o.textContent = s.n + "  (" + s.l.join("/") + ")";
      sel.appendChild(o);
    }
    if (value && byCode[value]) sel.value = byCode[value].c[0];
  }

  // ---------- page chrome ----------
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c])); }
  function lineBadge(code) { const c = LINES[code] ? code : "NA"; return '<span class="ln ' + c + '">' + esc(LINES[code] ? code : "--") + "</span>"; }

  // Top bar: home link, title, a status slot, an API key button. Pages call Metro.topbar("Live map").
  function topbar(title, extraHtml = "") {
    document.body.classList.add("page");
    const h = document.createElement("header");
    h.className = "topbar";
    h.innerHTML = '<a class="home" href="' + base + '">&#8962; DC Metro System</a><span class="title">' + esc(title) + "</span>" +
      '<span class="spacer"></span>' + extraHtml + '<span class="status" id="topStatus"></span><button id="keyBtn" title="WMATA API key">key</button>';
    document.body.insertBefore(h, document.body.firstChild);
    const dlg = document.createElement("div");
    dlg.id = "keyDlg"; dlg.hidden = true;
    dlg.innerHTML = '<div class="box"><h3>WMATA API key</h3>' +
      "<p>By default every page uses the shared demo key WMATA publishes, which is rate limited across all its users. " +
      'A free key from <a href="https://developer.wmata.com/" target="_blank" rel="noopener">developer.wmata.com</a> (default tier: 10 calls/s, 50,000/day, far more than these pages use) makes everything reliable. Stored only in this browser, sent only to api.wmata.com.</p>' +
      '<input id="keyInput" type="password" autocomplete="off" placeholder="leave blank for the shared demo key">' +
      '<div class="row"><button class="ctl" id="keyCancel">Cancel</button><button class="ctl" id="keySave">Save</button></div></div>';
    document.body.appendChild(dlg);
    const btn = h.querySelector("#keyBtn");
    const refresh = () => { btn.textContent = hasOwnKey() ? "key: yours" : "key: demo"; };
    refresh();
    btn.addEventListener("click", () => { dlg.querySelector("#keyInput").value = localStorage.getItem("wmataKey") || ""; dlg.hidden = false; dlg.querySelector("#keyInput").focus(); });
    dlg.querySelector("#keyCancel").addEventListener("click", () => { dlg.hidden = true; });
    dlg.querySelector("#keySave").addEventListener("click", () => { setKey(dlg.querySelector("#keyInput").value); dlg.hidden = true; refresh(); document.dispatchEvent(new Event("metro:key")); });
    dlg.addEventListener("click", (e) => { if (e.target === dlg) dlg.hidden = true; });
    return h;
  }
  function status(text, isErr) {
    const el = document.getElementById("topStatus");
    if (!el) return;
    el.textContent = text;
    el.style.color = isErr ? "#ffd0d0" : "";
  }

  // Poll helper: runs fn now and every ms, pauses while the tab is hidden, never overlaps.
  function poll(fn, ms) {
    let timer = null, busy = false, stopped = false;
    async function run() {
      clearTimeout(timer);
      if (stopped) return;
      if (document.hidden) { timer = setTimeout(run, ms); return; }
      if (!busy) { busy = true; try { await fn(); } catch (_) {} finally { busy = false; } }
      timer = setTimeout(run, ms);
    }
    document.addEventListener("visibilitychange", () => { if (!document.hidden && !stopped) run(); });
    run();
    return { stop() { stopped = true; clearTimeout(timer); }, now: run };
  }

  // Geometry helpers for maps: equirectangular projection scaled to metres around DC.
  const KX = 111320 * Math.cos(38.9 * Math.PI / 180), KY = 110540;
  function toXY(lon, lat) { return [lon * KX, -lat * KY]; }   // y down, metres

  // Web Mercator (EPSG:3857) in metres, y down, so raster tiles line up exactly.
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
    data, station, stationName, nearestStation, distM, fillStationSelect, esc, lineBadge, topbar, status, poll, toXY, toMerc, fromMerc, mercToTile, fmtTime };
})();
