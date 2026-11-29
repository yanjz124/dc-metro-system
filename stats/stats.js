/* Dwell & headways: polls the GIS train layer every 4 s, runs it through recorder.js,
   persists events and intervals in IndexedDB (localStorage fallback) and renders tables.
   The aggregate tables are rebuilt once per poll that produced records; only the live
   table and its timers tick every second. Counts are kept incrementally so the ticking
   never scans the record store. */
(function () {
  "use strict";

  const POLL_MS = 4000;
  const CAP = 50000;              // stored records (events + intervals)
  const DB_NAME = "metroStats", STORE = "records", META = "meta";

  // ---------- storage ----------
  const store = (() => {
    let db = null, useLocal = false;
    const LS_KEY = "metroStats.records", LS_META = "metroStats.meta";
    function open() {
      return new Promise((resolve) => {
        if (!window.indexedDB) { useLocal = true; return resolve(); }
        const req = indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = () => {
          const d = req.result;
          if (!d.objectStoreNames.contains(STORE)) d.createObjectStore(STORE, { keyPath: "id", autoIncrement: true }).createIndex("ts", "ts");
          if (!d.objectStoreNames.contains(META)) d.createObjectStore(META, { keyPath: "k" });
        };
        req.onsuccess = () => { db = req.result; resolve(); };
        req.onerror = () => { useLocal = true; resolve(); };
      });
    }
    function tx(name, mode) { return db.transaction(name, mode).objectStore(name); }
    function reqP(r) { return new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); }
    async function add(records) {
      if (!records.length) return;
      if (useLocal) {
        const all = lsAll().concat(records);
        const dropped = Math.max(0, all.length - CAP / 10);
        all.splice(0, dropped);
        localStorage.setItem(LS_KEY, JSON.stringify(all));
        return dropped;
      }
      const os = tx(STORE, "readwrite");
      for (const r of records) os.add(r);
      await new Promise((res, rej) => { os.transaction.oncomplete = res; os.transaction.onerror = () => rej(os.transaction.error); });
      return 0;
    }
    async function all() {
      if (useLocal) return lsAll();
      return reqP(tx(STORE).getAll());
    }
    function lsAll() { try { return JSON.parse(localStorage.getItem(LS_KEY) || "[]"); } catch (_) { return []; } }
    async function count() { return useLocal ? lsAll().length : reqP(tx(STORE).count()); }
    // Over the cap: delete the oldest records (lowest keys) down to 95% of it. Returns how many went.
    async function trim() {
      if (useLocal) return 0;
      const n = await count();
      if (n <= CAP) return 0;
      let toDelete = n - CAP + Math.floor(CAP * 0.05), deleted = 0;
      await new Promise((res) => {
        const req = tx(STORE, "readwrite").openCursor();
        req.onsuccess = () => {
          const c = req.result;
          if (!c || toDelete-- <= 0) return res();
          c.delete(); deleted++; c.continue();
        };
        req.onerror = () => res();
      });
      return deleted;
    }
    async function clear() {
      if (useLocal) { localStorage.removeItem(LS_KEY); localStorage.removeItem(LS_META); return; }
      await reqP(tx(STORE, "readwrite").clear());
      await reqP(tx(META, "readwrite").clear());
    }
    async function getMeta(k, dflt) {
      if (useLocal) { try { const m = JSON.parse(localStorage.getItem(LS_META) || "{}"); return k in m ? m[k] : dflt; } catch (_) { return dflt; } }
      const r = await reqP(tx(META).get(k));
      return r ? r.v : dflt;
    }
    async function setMeta(k, v) {
      if (useLocal) { let m = {}; try { m = JSON.parse(localStorage.getItem(LS_META) || "{}"); } catch (_) {} m[k] = v; localStorage.setItem(LS_META, JSON.stringify(m)); return; }
      await reqP(tx(META, "readwrite").put({ k, v }));
    }
    return { open, add, all, count, trim, clear, getMeta, setMeta, get local() { return useLocal; } };
  })();

  // ---------- station resolution ----------
  // The feed names the station whose limits the train is in; that name is the key, because
  // it stays the same for the whole visit. Position alone would flip between "GIS:<name>"
  // and a code as the train nears the station point (limits reach past 300 m), which the
  // recorder would count as a departure and a new entry. Position is only the fallback
  // for a name the index does not know; an unknown name then stays "GIS:<name>" throughout.
  // The GIS station layer's spellings are added as aliases once data/stations-gis.json loads.
  let stationIdx = Recorder.stationIndex(STATIONS);
  Metro.data("stations-gis").then((gis) => { stationIdx = Recorder.stationIndex(STATIONS, gis.map((g) => [g.name, g.code])); }).catch(() => {});
  function resolve(t) {
    const name = t.at && t.at.station ? t.at.station : "";
    let s = stationIdx.find(name);
    if (!s && !name && t.lon != null && t.lat != null) s = Metro.nearestStation(t.lon, t.lat, 300);
    if (s) return { code: Recorder.codeFor(s, t.track), name: s.n };
    return { code: "GIS:" + (name || "unknown"), name: name || "unknown" };
  }
  function codesOf(code) { const s = Metro.station(code); return s ? s.c : [code]; }

  const rec = Recorder.create({ resolve, codesOf });

  // ---------- state ----------
  let records = [];          // everything loaded + recorded (events and intervals), in time order
  let eventCount = 0, intervalCount = 0;   // kept incrementally; renderRun ticks every second
  let recording = true;
  let sessionStart = Date.now(), sessionAccum = 0, previousTotal = 0;
  const params = new URLSearchParams(location.search);
  const stationParam = (params.get("station") || "").toUpperCase();
  let stationFilter = Metro.station(stationParam) ? Metro.station(stationParam).c[0] : "";
  let lastGood = null;       // last successful poll time
  let pollCount = 0, staleCount = 0;

  // ---------- topbar ----------
  Metro.topbar("Dwell & headways",
    '<button id="recBtn" class="on">Pause</button><button id="exportBtn">Export CSV</button><button id="clearBtn">Clear</button>' +
    '<select id="stationFilter"><option value="">All stations</option></select>');
  const filterSel = document.getElementById("stationFilter");
  for (const s of STATIONS) { const o = document.createElement("option"); o.value = s.c[0]; o.textContent = s.n; filterSel.appendChild(o); }
  filterSel.value = stationFilter;
  filterSel.addEventListener("change", () => {
    stationFilter = filterSel.value;
    const q = new URLSearchParams(location.search);
    if (stationFilter) q.set("station", stationFilter); else q.delete("station");
    history.replaceState(null, "", location.pathname + (q.toString() ? "?" + q.toString() : ""));
    renderTables(); renderLive();
  });

  document.getElementById("recBtn").addEventListener("click", () => {
    recording = !recording;
    const b = document.getElementById("recBtn");
    b.textContent = recording ? "Pause" : "Record";
    b.classList.toggle("on", recording);
    if (recording) { sessionStart = Date.now(); rec.reset(); seedOpens(); if (poller) poller.now(); }
    else { sessionAccum += Date.now() - sessionStart; saveRuntime(); }
    renderLive();
  });
  document.getElementById("clearBtn").addEventListener("click", async () => {
    if (!confirm("Delete all recorded events and intervals from this browser? This cannot be undone.")) return;
    await store.clear();
    records = []; eventCount = intervalCount = 0; previousTotal = 0; sessionAccum = 0; sessionStart = Date.now();
    rec.reset();
    renderTables(); renderLive(); renderRun();
  });
  document.getElementById("exportBtn").addEventListener("click", exportCsv);

  // ---------- polling ----------
  let poller = null;
  async function pollOnce() {
    if (!recording) return;
    let trains;
    try {
      trains = await Metro.gisTrains();
    } catch (e) {
      Metro.status("feed: " + e.message, true);
      return;
    }
    const now = Date.now();
    pollCount++;
    const r = rec.update(trains, now);
    if (r.stale) { staleCount++; Metro.status("feed stale (timestamps not advancing) · " + Metro.fmtTime(), true); renderLive(); return; }
    lastGood = now;
    const fresh = r.events.map((e) => Object.assign({ rec: "event" }, e)).concat(r.intervals.map((i) => Object.assign({ rec: "interval" }, i)));
    if (fresh.length) {
      for (const f of fresh) { records.push(f); if (f.rec === "event") eventCount++; else intervalCount++; }
      store.add(fresh).then((dropped) => { forget(dropped); if (pollCount % 50 === 0) return store.trim().then(forget); })
        .catch((e) => Metro.status("could not save: " + e.message, true));
      renderTables();
    }
    const live = rec.live(now);
    Metro.status(trains.length + " trains · " + live.length + " in station limits · " + Metro.fmtTime(new Date(now)) + (store.local ? " · localStorage" : ""), false);
    renderLive(live);
    if (pollCount % 8 === 0) saveRuntime();
  }

  // The store dropped its n oldest records (same order as `records`): drop them here too, so
  // memory does not outgrow the cap over a long session and the counts stay those of the store.
  function forget(n) {
    if (!n) return;
    for (const r of records.splice(0, n)) { if (r.rec === "event") eventCount--; else intervalCount--; }
    renderRun();
  }
  function seedOpens() { rec.seedOpens(records.filter((r) => r.rec === "event" && r.kind === "doors_open")); }

  // ---------- runtime accounting ----------
  function runtimeMs() { return sessionAccum + (recording ? Date.now() - sessionStart : 0); }
  async function saveRuntime() {
    await store.setMeta("totalMs", previousTotal + runtimeMs());
    renderRun();
  }
  window.addEventListener("pagehide", () => { saveRuntime(); });

  // ---------- rendering ----------
  const $ = (id) => document.getElementById(id);
  function fmtDur(ms) {
    if (ms == null || !isFinite(ms)) return "";
    const s = Math.round(ms / 1000);
    if (s < 60) return s + " s";
    const m = Math.floor(s / 60), r = s % 60;
    if (m < 60) return m + ":" + String(r).padStart(2, "0");
    return Math.floor(m / 60) + "h " + String(m % 60).padStart(2, "0") + "m";
  }
  function fmtMin(ms) { return (ms / 60000).toFixed(1) + " min"; }
  function quant(arr, q) {
    if (!arr.length) return null;
    const a = arr.slice().sort((x, y) => x - y);
    const i = (a.length - 1) * q, lo = Math.floor(i), hi = Math.ceil(i);
    return a[lo] + (a[hi] - a[lo]) * (i - lo);
  }
  function stationLabel(code) { const s = Metro.station(code); return s ? s.n : code.replace(/^GIS:/, ""); }
  function matchesFilter(r) {
    if (!stationFilter) return true;
    const s = Metro.station(stationFilter);
    return s ? s.c.includes(r.station) : r.station === stationFilter;
  }

  function renderRun() {
    const total = previousTotal + runtimeMs();
    $("runinfo").innerHTML = "Recorder <b>" + (recording ? "running" : "paused") + "</b>: " + fmtDur(runtimeMs()) + " this session, " +
      fmtDur(total) + " in total across sessions · " + eventCount + " events, " + intervalCount + " intervals stored" +
      (staleCount ? " · " + staleCount + " stale polls skipped" : "") +
      (recording && lastGood && Date.now() - lastGood > 5 * POLL_MS ? ' · <span class="err">last good poll ' + fmtDur(Date.now() - lastGood) + " ago</span>" : "") + ".";
  }

  const STATE_TAG = { "doors open": "open", standing: "stand", leaving: "moving", moving: "moving", "in limits": "" };
  function renderLive(live) {
    if (document.hidden && !live) return;   // the 1 s tick has nothing to show to a hidden tab
    const now = Date.now();
    live = (live || rec.live(now)).filter((l) => matchesFilter({ station: l.station })).sort((a, b) => a.stationName.localeCompare(b.stationName) || String(a.track).localeCompare(String(b.track)));
    const tb = $("live").querySelector("tbody");
    tb.innerHTML = live.map((l) => {
      const state = '<span class="tag ' + STATE_TAG[l.state] + '">' + Metro.esc(l.state === "doors open" ? "doors open " + l.doorSide : l.state) + "</span>";
      return "<tr>" +
        "<td>" + Metro.lineBadge(l.line) + "</td><td>" + Metro.esc(l.cars) + "</td><td>" + Metro.esc(l.stationName) + "</td><td>" + Metro.esc(l.track) + "</td>" +
        "<td>" + Metro.esc(l.dest ? Metro.stationName(l.dest) : (l.destName || "")) + "</td><td>" + state + (l.everOpened && !l.doorsOpen ? '<span class="tag">boarded</span>' : "") + "</td>" +
        '<td class="num">' + (l.entryInferred ? "≥ " : "") + fmtDur(now - l.arrivedAt) + '</td><td class="num">' + (l.doorsOpen ? fmtDur(now - l.doorsOpenAt) : "") + "</td></tr>";
    }).join("");
    $("liveEmpty").style.display = live.length ? "none" : "";
    $("liveCount").textContent = live.length ? live.length + " train" + (live.length === 1 ? "" : "s") : "";
    renderRun();
  }

  // Sortable table helper: columns = [{ key, label, num, fmt }], rows = objects. Remembers sort per table.
  const sortState = {};
  function table(id, columns, rows, defaultSort) {
    const st = sortState[id] || (sortState[id] = { key: defaultSort, asc: false });
    const col = columns.find((c) => c.key === st.key) || columns[0];
    rows = rows.slice().sort((a, b) => {
      const x = a[col.key], y = b[col.key];
      const r = typeof x === "number" && typeof y === "number" ? x - y : String(x == null ? "" : x).localeCompare(String(y == null ? "" : y));
      return st.asc ? r : -r;
    });
    const el = $(id);
    el.innerHTML = "<thead><tr>" + columns.map((c) => '<th class="sortable' + (c.num ? " num" : "") + (c.key === st.key ? " sorted" + (st.asc ? " asc" : "") : "") + '" data-key="' + c.key + '">' + Metro.esc(c.label) + "</th>").join("") + "</tr></thead>" +
      "<tbody>" + rows.map((r) => "<tr>" + columns.map((c) => "<td" + (c.num ? ' class="num"' : "") + ">" + (c.fmt ? c.fmt(r[c.key], r) : Metro.esc(r[c.key])) + "</td>").join("") + "</tr>").join("") + "</tbody>";
    if (!rows.length) el.innerHTML += '<tbody><tr><td colspan="' + columns.length + '" class="empty">Nothing recorded yet.</td></tr></tbody>';
    el.querySelectorAll("th.sortable").forEach((th) => th.addEventListener("click", () => {
      if (st.key === th.dataset.key) st.asc = !st.asc; else { st.key = th.dataset.key; st.asc = false; }
      renderTables();
    }));
  }

  function renderTables() {
    const iv = records.filter((r) => r.rec === "interval" && matchesFilter(r));
    const group = (kind, keyFn) => {
      const g = {};
      for (const r of iv) {
        if (r.kind !== kind) continue;
        const k = keyFn(r);
        (g[k] || (g[k] = { key: k, station: r.station, stationName: stationLabel(r.station), track: r.track, line: r.line, vals: [], last: null, lastTs: 0, inferred: 0 })).vals.push(r.ms);
        const e = g[k]; if (r.ts >= e.lastTs) { e.lastTs = r.ts; e.last = r.ms; } if (r.inferred) e.inferred++;
      }
      return Object.values(g).map((e) => Object.assign(e, { n: e.vals.length, median: quant(e.vals, 0.5), p90: quant(e.vals, 0.9), min: Math.min.apply(null, e.vals), max: Math.max.apply(null, e.vals) }));
    };
    const dur = (v) => fmtDur(v);
    const nFmt = (n, r) => n + (r.inferred ? ' <span class="tag" title="intervals whose end was inferred">' + r.inferred + " inf</span>" : "");

    table("dwell", [
      { key: "stationName", label: "Station" }, { key: "track", label: "Track" }, { key: "n", label: "N", num: true, fmt: nFmt },
      { key: "median", label: "Median", num: true, fmt: dur }, { key: "p90", label: "P90", num: true, fmt: dur }, { key: "max", label: "Max", num: true, fmt: dur }, { key: "last", label: "Last", num: true, fmt: dur },
    ], group("dwell", (r) => r.station + "|" + r.track), "n");

    table("headway", [
      { key: "stationName", label: "Station" }, { key: "track", label: "Track" }, { key: "line", label: "Line", fmt: (v) => Metro.lineBadge(v) }, { key: "n", label: "N", num: true },
      { key: "median", label: "Median", num: true, fmt: fmtMin }, { key: "min", label: "Min", num: true, fmt: fmtMin }, { key: "max", label: "Max", num: true, fmt: fmtMin }, { key: "last", label: "Last", num: true, fmt: fmtMin },
    ], group("headway", (r) => r.station + "|" + r.track + "|" + r.line), "n");

    table("limits", [
      { key: "stationName", label: "Station" }, { key: "track", label: "Track" }, { key: "n", label: "N", num: true, fmt: nFmt },
      { key: "median", label: "Median", num: true, fmt: dur }, { key: "p90", label: "P90", num: true, fmt: dur }, { key: "max", label: "Max", num: true, fmt: dur }, { key: "last", label: "Last", num: true, fmt: dur },
    ], group("limits", (r) => r.station + "|" + r.track), "n");

    table("layover", [
      { key: "stationName", label: "Terminal" }, { key: "track", label: "Track" }, { key: "line", label: "Line", fmt: (v) => Metro.lineBadge(v) }, { key: "n", label: "N", num: true, fmt: nFmt },
      { key: "median", label: "Median", num: true, fmt: dur }, { key: "max", label: "Max", num: true, fmt: dur }, { key: "last", label: "Last", num: true, fmt: dur },
    ], group("layover", (r) => r.station + "|" + r.track + "|" + r.line), "n");

    // per line
    const byLine = {};
    for (const r of records) {
      if (!matchesFilter(r)) continue;
      const L = byLine[r.line] || (byLine[r.line] = { line: r.line, trains: new Set(), dwell: [], headway: [], limits: [] });
      L.trains.add(r.trainId);
      if (r.rec === "interval" && L[r.kind]) L[r.kind].push(r.ms);
    }
    table("lines", [
      { key: "line", label: "Line", fmt: (v) => Metro.lineBadge(v) }, { key: "trains", label: "Trains seen", num: true },
      { key: "dwellN", label: "Dwells", num: true }, { key: "dwellMed", label: "Median dwell", num: true, fmt: dur },
      { key: "limMed", label: "Median time in limits", num: true, fmt: dur },
      { key: "hwN", label: "Headways", num: true }, { key: "hwMed", label: "Median headway", num: true, fmt: fmtMin },
    ], Object.values(byLine).map((L) => ({ line: L.line, trains: L.trains.size, dwellN: L.dwell.length, dwellMed: quant(L.dwell, 0.5), limMed: quant(L.limits, 0.5), hwN: L.headway.length, hwMed: quant(L.headway, 0.5) })), "trains");

    // recent events
    const ev = records.filter((r) => r.rec === "event" && matchesFilter(r)).slice(-40).reverse();
    $("recent").innerHTML = ev.map((e) => {
      const t = new Date(e.ts).toLocaleTimeString([], { hour: "numeric", minute: "2-digit", second: "2-digit" });
      let what = { in_limits: "entered station limits", stopped: "stopped", doors_open: "doors open", doors_close: "doors closed", departure: "left station limits" }[e.kind] || e.kind;
      if (e.kind === "doors_open") what += " " + (e.side || "") + (e.manual ? " (manual)" : "");
      if (e.kind === "stopped") what += e.evidence === "legacy" ? " (old record: not measured, bare station state)" : e.evidence ? " (" + e.evidence + ")" : "";
      if (e.inferred) what += e.kind === "in_limits" ? " (entry time unknown)" : " (time inferred)";
      if (e.vanished) what += " (left feed)";
      return "<li>" + t + " · " + Metro.lineBadge(e.line) + " " + Metro.esc(e.cars) + " to " + Metro.esc(e.dest ? Metro.stationName(e.dest) : (e.destName || "?")) +
        " · <b>" + Metro.esc(stationLabel(e.station)) + "</b> " + Metro.esc(e.track) + " · " + Metro.esc(what) + "</li>";
    }).join("");
    $("eventCount").textContent = eventCount + " events";
    renderRun();
  }

  // ---------- CSV export ----------
  // UTF-8 BOM so Excel does not read the file as ANSI, CRLF line ends (RFC 4180).
  function csv(rows, cols) {
    const q = (v) => { v = v == null ? "" : String(v); return /[",\r\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
    return "\uFEFF" + cols.join(",") + "\r\n" + rows.map((r) => cols.map((c) => q(c === "time" ? new Date(r.ts).toISOString() : c === "stationName" ? stationLabel(r.station) : r[c])).join(",")).join("\r\n") + "\r\n";
  }
  function download(name, text) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
    a.download = name; document.body.appendChild(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }
  function exportCsv() {
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
    const ev = records.filter((r) => r.rec === "event");
    const iv = records.filter((r) => r.rec === "interval");
    download("metro-events-" + stamp + ".csv", csv(ev, ["time", "ts", "gisTime", "kind", "trainId", "line", "cars", "station", "stationName", "track", "dest", "destName", "side", "manual", "evidence", "inferred", "vanished"]));
    download("metro-intervals-" + stamp + ".csv", csv(iv, ["time", "ts", "kind", "ms", "trainId", "prevTrainId", "line", "cars", "station", "stationName", "track", "dest", "everOpened", "stood", "inferred"]));
  }

  // ---------- boot ----------
  (async () => {
    await store.open();
    try { records = await store.all(); } catch (_) { records = []; }
    records.sort((a, b) => a.ts - b.ts);
    for (const r of records) {
      // records written before the station-limits rework used these names
      if (r.kind === "platform") r.kind = "limits";
      if (r.kind === "arrival") r.kind = "in_limits";
      // the old recorder called every bare "at station" state a stop; those carry no evidence
      if (r.kind === "stopped" && !r.evidence) r.evidence = "legacy";
      if (r.rec === "event") eventCount++; else intervalCount++;
    }
    // Remember the last door opening per station/track/line so the first headway after a reload is not lost.
    seedOpens();
    previousTotal = await store.getMeta("totalMs", 0);
    renderTables(); renderLive();
    poller = Metro.poll(pollOnce, POLL_MS);
    setInterval(renderLive, 1000);
  })();

  window.MetroStats = { get records() { return records; }, recorder: rec, store };
})();
