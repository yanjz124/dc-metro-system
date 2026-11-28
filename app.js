/* Metro Board: a replica of the WMATA platform arrival sign.
   Data: https://api.wmata.com/StationPrediction.svc/json/GetPrediction/{codes}
   Everything runs in the browser; the API sends CORS headers, so no backend is needed. */

(function () {
  "use strict";

  // Shared demo key published on https://developer.wmata.com/products. Rate limited.
  const DEMO_KEY = "e13626d03d8e4c03ac07f95541b3091b";
  const REFRESH_MS = 20000;
  const API = "https://api.wmata.com/StationPrediction.svc/json/GetPrediction/";

  const $ = (id) => document.getElementById(id);
  const boardsEl = $("boards");
  const statusEl = $("status");
  const panel = $("panel");

  // ---------- settings ----------
  const params = new URLSearchParams(location.search);
  const stored = JSON.parse(localStorage.getItem("metroBoard") || "{}");

  const settings = {
    station: params.get("station") || stored.station || "A01",
    group: params.get("group") || stored.group || "all",
    rows: clampInt(params.get("rows") || stored.rows || 6, 1, 12),
    key: localStorage.getItem("wmataKey") || "",
  };

  function clampInt(v, lo, hi) {
    const n = parseInt(v, 10);
    return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : lo;
  }

  function persist() {
    localStorage.setItem("metroBoard", JSON.stringify({
      station: settings.station, group: settings.group, rows: settings.rows,
    }));
    if (settings.key) localStorage.setItem("wmataKey", settings.key);
    else localStorage.removeItem("wmataKey");
    const q = new URLSearchParams();
    q.set("station", settings.station);
    if (settings.group !== "all") q.set("group", settings.group);
    if (settings.rows !== 6) q.set("rows", String(settings.rows));
    history.replaceState(null, "", "?" + q.toString());
  }

  function findStation(code) {
    return STATIONS.find((s) => s.c.includes(code)) || STATIONS.find((s) => s.c[0] === "A01");
  }

  // ---------- settings panel ----------
  const stationSel = $("station");
  for (const s of STATIONS) {
    const o = document.createElement("option");
    o.value = s.c[0];
    o.textContent = s.n + "  (" + s.l.join("/") + ")";
    stationSel.appendChild(o);
  }

  function openPanel() {
    stationSel.value = findStation(settings.station).c[0];
    $("group").value = settings.group;
    $("rows").value = settings.rows;
    $("key").value = settings.key;
    panel.hidden = false;
    stationSel.focus();
  }
  function closePanel() { panel.hidden = true; }

  $("gear").addEventListener("click", openPanel);
  $("close").addEventListener("click", closePanel);
  $("save").addEventListener("click", () => {
    settings.station = stationSel.value;
    settings.group = $("group").value;
    settings.rows = clampInt($("rows").value, 1, 12);
    settings.key = $("key").value.trim();
    persist();
    closePanel();
    refresh(true);
  });

  document.addEventListener("keydown", (e) => {
    if (e.target.tagName === "INPUT" || e.target.tagName === "SELECT") {
      if (e.key === "Escape") closePanel();
      return;
    }
    if (e.key === "s" || e.key === "S") { e.preventDefault(); panel.hidden ? openPanel() : closePanel(); }
    if (e.key === "Escape") closePanel();
    if (e.key === "f" || e.key === "F") { e.preventDefault(); toggleFullscreen(); }
  });

  function toggleFullscreen() {
    if (document.fullscreenElement) document.exitFullscreen();
    else document.documentElement.requestFullscreen().catch(() => {});
  }

  // ---------- rendering ----------
  function esc(s) {
    return String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  }

  function rowHtml(t) {
    const line = /^(RD|OR|YL|GR|BL|SV)$/.test(t.Line) ? t.Line : "NA";
    const car = t.Car && t.Car !== "-" ? t.Car : "-";
    const carCls = car === "8" ? "car eight" : "car";
    const dest = t.Destination || t.DestinationName || "";
    const min = t.Min == null ? "" : t.Min;
    return (
      "<tr>" +
      '<td class="ln"><span class="bullet ' + line + '">' + (line === "NA" ? "--" : line) + "</span></td>" +
      '<td class="' + carCls + '">' + esc(car) + "</td>" +
      '<td class="dest">' + esc(dest) + "</td>" +
      '<td class="min">' + esc(min) + "</td>" +
      "</tr>"
    );
  }

  function boardHtml(trains, caption) {
    let rows = trains.slice(0, settings.rows).map(rowHtml).join("");
    if (!rows) rows = '<tr class="empty"><td colspan="4">No trains</td></tr>';
    return (
      '<section class="board">' +
      "<table><colgroup>" +
      '<col class="col-ln"><col class="col-car"><col><col class="col-min">' +
      "</colgroup><thead><tr><th>LN</th><th>CAR</th><th>DESTINATION</th><th class=\"col-min\">MIN</th></tr></thead>" +
      "<tbody>" + rows + "</tbody></table>" +
      (caption ? '<div class="caption">' + esc(caption) + "</div>" : "") +
      "</section>"
    );
  }

  // The API's Group field is the platform (1 or 2). Sort within a platform by minutes,
  // treating BRD and ARR as 0 and blanks last, which is how the real sign orders them.
  function minVal(m) {
    if (m === "BRD" || m === "ARR") return -1;
    const n = parseInt(m, 10);
    return Number.isFinite(n) ? n : 9999;
  }

  function render(trains) {
    const station = findStation(settings.station);
    const groups = { 1: [], 2: [] };
    for (const t of trains) (groups[t.Group] || groups[1]).push(t);
    for (const g of Object.values(groups)) g.sort((a, b) => minVal(a.Min) - minVal(b.Min));

    const parts = [];
    const want = settings.group === "all" ? ["1", "2"] : [settings.group];
    for (const g of want) {
      const list = groups[g];
      if (settings.group === "all" && list.length === 0 && trains.length) continue;
      const dests = [...new Set(list.map((t) => t.DestinationName || t.Destination).filter(Boolean))];
      const cap = station.n + "  ·  Platform " + g + (dests.length ? "  ·  to " + dests.join(" / ") : "");
      parts.push(boardHtml(list, cap));
    }
    if (!parts.length) parts.push(boardHtml([], station.n));
    boardsEl.innerHTML = parts.join("");
    boardsEl.dataset.n = String(parts.length);
    document.title = station.n + " · Metro Board";
    fitFont();
  }

  // Pick the largest font that fits every board on screen: width-limited on wide
  // screens, height-limited when two platform boards are stacked or rows is high.
  function fitFont() {
    const n = Math.max(1, parseInt(boardsEl.dataset.n || "1", 10));
    const linesPerBoard = (settings.rows + 1) * 1.25 + 1.0; // rows + header + caption/padding
    const totalEm = n * linesPerBoard + (n - 1) * 0.6 + 0.8;  // gaps + outer padding
    const byHeight = window.innerHeight / totalEm;
    const byWidth = window.innerWidth * 0.052;
    const fs = Math.max(14, Math.min(72, byHeight, byWidth));
    document.documentElement.style.setProperty("--fs", fs.toFixed(1) + "px");
  }
  window.addEventListener("resize", fitFont);

  // ---------- data ----------
  let timer = null;
  let inflight = null;

  async function refresh(force) {
    if (inflight && !force) return;
    clearTimeout(timer);
    const station = findStation(settings.station);
    const key = settings.key || DEMO_KEY;
    const url = API + station.c.join(",");
    const ctrl = new AbortController();
    inflight = ctrl;
    const t0 = setTimeout(() => ctrl.abort(), 15000);
    try {
      const r = await fetch(url, { headers: { api_key: key }, signal: ctrl.signal, cache: "no-store" });
      if (!r.ok) {
        let msg = r.status + " " + r.statusText;
        try { msg = (await r.json()).message || msg; } catch (_) {}
        throw new Error(msg);
      }
      const data = await r.json();
      render(data.Trains || []);
      status("Updated " + new Date().toLocaleTimeString() + (settings.key ? "" : "  ·  shared demo key"), false);
    } catch (e) {
      status("Error: " + (e.name === "AbortError" ? "request timed out" : e.message) + "  ·  retrying", true);
    } finally {
      clearTimeout(t0);
      inflight = null;
      timer = setTimeout(refresh, REFRESH_MS);
    }
  }

  function status(text, isErr) {
    statusEl.textContent = text;
    statusEl.className = isErr ? "err" : "";
  }

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) refresh(true);
  });

  render([]);
  refresh(true);
})();
