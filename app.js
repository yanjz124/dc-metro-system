/* Metro Board: a replica of the WMATA platform arrival sign.
   Data: https://api.wmata.com/StationPrediction.svc/json/GetPrediction/{codes}
   Everything runs in the browser; the API sends CORS headers, so no backend is needed.
   Two looks: "lcd" (current full-colour screens) and "led" (classic red/amber dot matrix). */

(function () {
  "use strict";

  // Shared demo key published on https://developer.wmata.com/products. Rate limited.
  const DEMO_KEY = "e13626d03d8e4c03ac07f95541b3091b";
  const REFRESH_MS = 20000;
  const API = "https://api.wmata.com/StationPrediction.svc/json/GetPrediction/";
  const DEFAULT_ROWS = { lcd: 6, led: 3 };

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
    theme: /^(lcd|led)$/.test(params.get("theme") || stored.theme) ? (params.get("theme") || stored.theme) : "lcd",
    rows: params.has("rows") ? clampInt(params.get("rows"), 1, 12) : (stored.rows || null),
    key: localStorage.getItem("wmataKey") || "",
  };

  function rows() { return settings.rows || DEFAULT_ROWS[settings.theme]; }

  function clampInt(v, lo, hi) {
    const n = parseInt(v, 10);
    return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : lo;
  }

  function persist() {
    localStorage.setItem("metroBoard", JSON.stringify({
      station: settings.station, group: settings.group, theme: settings.theme, rows: settings.rows,
    }));
    if (settings.key) localStorage.setItem("wmataKey", settings.key);
    else localStorage.removeItem("wmataKey");
    const q = new URLSearchParams();
    q.set("station", settings.station);
    if (settings.group !== "all") q.set("group", settings.group);
    if (settings.theme !== "lcd") q.set("theme", settings.theme);
    if (settings.rows) q.set("rows", String(settings.rows));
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
    $("theme").value = settings.theme;
    $("rows").value = rows();
    $("key").value = settings.key;
    panel.hidden = false;
    stationSel.focus();
  }
  function closePanel() { panel.hidden = true; }

  $("gear").addEventListener("click", openPanel);
  $("close").addEventListener("click", closePanel);
  $("theme").addEventListener("change", () => { $("rows").value = DEFAULT_ROWS[$("theme").value]; });
  $("save").addEventListener("click", () => {
    settings.station = stationSel.value;
    settings.group = $("group").value;
    settings.theme = $("theme").value;
    const r = clampInt($("rows").value, 1, 12);
    settings.rows = r === DEFAULT_ROWS[settings.theme] ? null : r;
    settings.key = $("key").value.trim();
    persist();
    closePanel();
    document.body.dataset.theme = settings.theme;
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

  // ---------- shared ----------
  function esc(s) {
    return String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  }

  // The API's Group field is the platform (1 or 2). Sort within a platform by minutes,
  // treating BRD and ARR as 0 and blanks last, which is how the real sign orders them.
  function minVal(m) {
    if (m === "BRD" || m === "ARR") return -1;
    const n = parseInt(m, 10);
    return Number.isFinite(n) ? n : 9999;
  }

  function splitGroups(trains) {
    const groups = { 1: [], 2: [] };
    for (const t of trains) (groups[t.Group] || groups[1]).push(t);
    for (const g of Object.values(groups)) g.sort((a, b) => minVal(a.Min) - minVal(b.Min));
    const want = settings.group === "all" ? ["1", "2"] : [settings.group];
    const out = [];
    for (const g of want) {
      const list = groups[g];
      if (settings.group === "all" && list.length === 0 && trains.length) continue;
      out.push({ g, list });
    }
    if (!out.length) out.push({ g: want[0], list: [] });
    return out;
  }

  function caption(station, g, list) {
    const dests = [...new Set(list.map(destText).filter(Boolean))];
    return station.n + "  ·  Platform " + g + (dests.length ? "  ·  to " + dests.join(" / ") : "");
  }

  // The API spells the same terminal several ways ("Shady Grove", "Shady Grv",
  // "SHADY GROVE"), and goes all-caps for trains sitting at a terminal. The signs
  // show one spelling, so map by the letters alone and fall back to title case.
  const DEST_CANON = {
    NEWCARROLLTON: "New Crlton", NEWCRLTON: "New Crlton", NEWCRLTN: "New Crlton",
    SHADYGROVE: "Shady Grove", SHADYGRV: "Shady Grove", SHADYGR: "Shady Grove",
    MTVERNONSQ: "Mt Vern Sq", MTVERNSQ: "Mt Vern Sq", MTVERNONSQ7THST: "Mt Vern Sq",
    HUNTINGTON: "Huntington", HNTINGTN: "Huntington",
    FRANCONIA: "Franconia", FRANCONIASPRINGFIELD: "Franconia", FRNCONIA: "Franconia",
    BRANCHAV: "Branch Av", BRANCHAVE: "Branch Av",
    GREENBELT: "Greenbelt", GLENMONT: "Glenmont", ASHBURN: "Ashburn",
    VIENNA: "Vienna", VIENNAFAIRFAXGMU: "Vienna", LARGO: "Largo", DOWNTOWNLARGO: "Largo",
    WIEHLE: "Wiehle", WIEHLERESTONEAST: "Wiehle", SILVERSPRING: "Silver Spring",
    SILVERSPG: "Silver Spring", GROSVENOR: "Grosvenor", GROSVENORSTRATHMORE: "Grosvenor",
    FTTOTTEN: "Ft Totten", FORTTOTTEN: "Ft Totten", NOMAGALLAUDETU: "NoMa", NOMA: "NoMa",
    MEDICALCENTER: "Med Ctr", MEDCTR: "Med Ctr", NOPASSENGER: "No Passenger",
    TRAIN: "Train", STADIUMARMORY: "Stadium", STADIUM: "Stadium", TWINBROOK: "Twinbrook",
    ROCKVILLE: "Rockville", WFALLSCH: "W Falls Ch", WESTFALLSCHURCH: "W Falls Ch",
    RHODEISLANDAVE: "Rhode Is Ave", BALLSTON: "Ballston", BALLSTONMU: "Ballston",
  };
  function destText(t) {
    const raw = t.Destination || t.DestinationName || "";
    const key = raw.toUpperCase().replace(/[^A-Z0-9]/g, "");
    if (DEST_CANON[key]) return DEST_CANON[key];
    if (raw === raw.toUpperCase() && /[A-Z]/.test(raw))
      return raw.toLowerCase().replace(/(^|[\s\-\/])([a-z])/g, (m, p, c) => p + c.toUpperCase());
    return raw;
  }

  // ---------- LCD theme ----------
  function rowHtml(t) {
    const line = /^(RD|OR|YL|GR|BL|SV)$/.test(t.Line) ? t.Line : "NA";
    const car = t.Car && t.Car !== "-" ? t.Car : "-";
    const carCls = car === "8" ? "car eight" : "car";
    const dest = destText(t);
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

  function boardHtml(trains, cap) {
    let body = trains.slice(0, rows()).map(rowHtml).join("");
    if (!body) body = '<tr class="empty"><td colspan="4">No trains</td></tr>';
    return (
      '<section class="board lcd">' +
      "<table><colgroup>" +
      '<col class="col-ln"><col class="col-car"><col><col class="col-min">' +
      "</colgroup><thead><tr><th>LN</th><th>CAR</th><th>DESTINATION</th><th class=\"col-min\">MIN</th></tr></thead>" +
      "<tbody>" + body + "</tbody></table>" +
      (cap ? '<div class="caption">' + esc(cap) + "</div>" : "") +
      "</section>"
    );
  }

  function renderLcd(station, groups) {
    boardsEl.innerHTML = groups.map(({ g, list }) => boardHtml(list, caption(station, g, list))).join("");
    boardsEl.dataset.n = String(groups.length);
    fitFont();
  }

  // Pick the largest font that fits every board on screen: width-limited on wide
  // screens, height-limited when two platform boards are stacked or rows is high.
  function fitFont() {
    const n = Math.max(1, parseInt(boardsEl.dataset.n || "1", 10));
    const linesPerBoard = (rows() + 1) * 1.25 + 1.0; // rows + header + caption/padding
    const totalEm = n * linesPerBoard + (n - 1) * 0.6 + 0.8;  // gaps + outer padding
    const byHeight = window.innerHeight / totalEm;
    const byWidth = window.innerWidth * 0.062;
    let fs = Math.max(14, Math.min(72, byHeight, byWidth));
    document.documentElement.style.setProperty("--fs", fs.toFixed(1) + "px");
    // Then shrink until no cell is clipped (long destinations, narrow windows).
    for (let i = 0; i < 10 && fs > 14 && anyClipped(); i++) {
      fs *= 0.95;
      document.documentElement.style.setProperty("--fs", fs.toFixed(1) + "px");
    }
  }
  function anyClipped() {
    for (const cell of boardsEl.querySelectorAll("th, td"))
      if (cell.scrollWidth > cell.clientWidth) return true;
    return false;
  }

  // ---------- LED theme ----------
  // The old signs had an 8-character destination field. These are the abbreviations
  // they used where known; anything else is squeezed by dropping spaces, then vowels.
  const LED_DEST = {
    "New Crlton": "NewCrltn", "Silver Spring": "SilvrSpg", "Silver Spg": "SilvrSpg",
    "Shady Grove": "Shady Gr", "Mt Vern Sq": "MtVernSq", "Huntington": "Hntingtn",
    "Hntingtn": "Hntingtn", "Greenbelt": "Grnbelt", "Branch Av": "BranchAv",
    "Branch Ave": "BranchAv", "Grosvenor": "Grosvnor", "Ft Totten": "FtTotten",
    "Fort Totten": "FtTotten", "NoMa-Gallaudet": "N.Y. Ave", "NoMa": "N.Y. Ave",
    "Med Ctr": "Med Ctr", "Medical Ctr": "Med Ctr", "No Passenger": "No Psngr",
    "Franconia": "Frnconia", "Rhode Is Ave": "RI Ave", "Rhode Island": "RI Ave",
    "W Falls Ch": "W FallsC", "Rockville": "Rockvlle", "Twinbrook": "Twinbrok",
    "Stadium": "Stadium", "Wiehle": "Wiehle", "Dwntwn Largo": "Largo", "Downtown Largo": "Largo",
  };
  function ledDest(t) {
    let d = destText(t);
    if (LED_DEST[d]) return LED_DEST[d];
    if (d.length <= 8) return d;
    d = d.replace(/\s+/g, "");
    if (d.length <= 8) return d;
    // drop lowercase vowels from the right until it fits
    for (let i = d.length - 1; i > 0 && d.length > 8; i--) {
      if (/[aeiou]/.test(d[i]) && /[a-z]/i.test(d[i - 1])) d = d.slice(0, i) + d.slice(i + 1);
    }
    return d.slice(0, 8);
  }

  function renderLed(station, groups) {
    boardsEl.innerHTML = "";
    boardsEl.dataset.n = String(groups.length);
    const n = groups.length;
    const gap = 16;
    const availH = (boardsEl.clientHeight - gap * (n - 1) - 24) / n;
    const availW = boardsEl.clientWidth - 24;
    for (const { g, list } of groups) {
      const sec = document.createElement("section");
      sec.className = "board led";
      const canvas = document.createElement("canvas");
      sec.appendChild(canvas);
      const cap = document.createElement("div");
      cap.className = "caption";
      cap.textContent = caption(station, g, list);
      sec.appendChild(cap);
      boardsEl.appendChild(sec);
      const lines = list.slice(0, rows()).map((t) => ({
        ln: /^(RD|OR|YL|GR|BL|SV)$/.test(t.Line) ? t.Line : "--",
        car: t.Car && t.Car !== "-" ? t.Car : "-",
        dest: ledDest(t),
        min: t.Min == null ? "" : t.Min,
      }));
      // bezel padding is 10px + 6px border on each side; caption ~18px
      LED.draw(canvas, lines, rows(), availW - 32, availH - 32 - 18);
    }
  }

  // ---------- render dispatch ----------
  let lastTrains = [];
  function render(trains) {
    lastTrains = trains;
    const station = findStation(settings.station);
    const groups = splitGroups(trains);
    document.body.dataset.theme = settings.theme;
    if (settings.theme === "led") renderLed(station, groups);
    else renderLcd(station, groups);
    document.title = station.n + " · Metro Board";
  }

  let resizeTimer = null;
  window.addEventListener("resize", () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => render(lastTrains), 80);
  });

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
      return data.Trains || [];
    } catch (e) {
      status("Error: " + (e.name === "AbortError" ? "request timed out" : e.message) + "  ·  retrying", true);
      return null;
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

  // Small debugging hook: MetroBoard.settings.station = "B10"; MetroBoard.refresh(true)
  window.MetroBoard = { settings, refresh, render, ledDest, destText };

  render([]);
  refresh(true);
})();
