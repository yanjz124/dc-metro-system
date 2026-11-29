/* Metro Board: a replica of the WMATA platform arrival sign.
   Data: https://api.wmata.com/StationPrediction.svc/json/GetPrediction/{codes}
   Everything runs in the browser; the API sends CORS headers, so no backend is needed.
   Two looks: "lcd" (current full-color screens) and "led" (classic red/amber dot matrix).
   The window is the sign: no bezel, no status text; everything else lives in the panel. */

(function () {
  "use strict";

  // Shared demo key published on https://developer.wmata.com/products. Rate limited.
  const DEMO_KEY = Metro.DEMO_KEY;
  const REFRESH_MS = 20000;
  const API = "https://api.wmata.com/StationPrediction.svc/json/GetPrediction/";
  const DEFAULT_ROWS = { lcd: 5, led: 3 };   // the real signs: 5 rows on LCD, 3 on LED
  const HW_ROWS = 3;                         // frames for a physical board use the classic 3 rows

  const $ = (id) => document.getElementById(id);
  const boardsEl = $("boards");
  const panel = $("panel");

  // ---------- settings ----------
  const params = new URLSearchParams(location.search);
  // A corrupt saved blob must not leave the page blank; it is simply replaced on the next Apply.
  const stored = (() => { try { return JSON.parse(localStorage.getItem("metroBoard") || "{}") || {}; } catch (_) { return {}; } })();
  const pick = (k, re, dflt) => {
    const v = params.get(k) || stored[k];
    return re.test(v) ? v : dflt;
  };

  const settings = {
    station: params.get("station") || stored.station || "A01",
    // Level: at the four two-level transfer stations, which level's boards to show
    // ("all" = both, stacked). A station code naming the second level implies it.
    level: "all",
    group: pick("group", /^(all|mix|1|2)$/, "1"),   // one platform by default; mix = one list for both tracks, as on an island platform
    theme: pick("theme", /^(lcd|led)$/, "lcd"),
    rows: params.has("rows") ? rowsOrNull(params.get("rows")) : rowsOrNull(stored.rows),
    hw: pick("hw", /^(none|ws|serial)$/, "none"),
    hwUrl: String(params.get("hwUrl") || stored.hwUrl || ""),
    live: pick("live", /^(on|off)$/, "on"),   // door-state cue from WMATA's GIS feed
  };

  function rows() { return settings.rows || DEFAULT_ROWS[settings.theme]; }

  // An unknown station code (typo, a station renamed) falls back to Metro Center
  // rather than being carried around in the URL and localStorage.
  {
    const st = findStation(settings.station);
    if (!st.c.includes(settings.station)) settings.station = st.c[0];
    // Level: an explicit ?level= wins; then a URL naming the second level's code
    // (?station=C01 is Metro Center's lower level); then the saved level, but only
    // when the URL did not name the station, so a bookmark means what it says.
    // Default is a single level (the first code), so the board is one sign; "all" stacks both.
    const urlLevel = params.get("level");
    const validLevel = (v) => v === "all" || st.c.includes(v);
    if (urlLevel && validLevel(urlLevel)) settings.level = urlLevel;
    else if (params.has("station") && st.c.indexOf(settings.station) > 0) settings.level = settings.station;
    else if (!params.has("station") && validLevel(stored.level)) settings.level = stored.level;
    else settings.level = st.c[0];
    // Keep the station as its first code; the level carries which platforms to show.
    // Otherwise a stored "C01" with level "all" would persist as ?station=C01 and reload
    // as the lower level only.
    settings.station = st.c[0];
  }
  // Codes of the levels to show for the current station.
  function levelCodes(station) {
    return station.c.includes(settings.level) ? [settings.level] : station.c;
  }

  // Rows setting: an integer 1-12, or null meaning the look's default.
  function rowsOrNull(v) {
    const n = parseInt(v, 10);
    return Number.isFinite(n) && n >= 1 && n <= 12 ? n : null;
  }

  function persist() {
    localStorage.setItem("metroBoard", JSON.stringify({
      station: settings.station, level: settings.level, group: settings.group, theme: settings.theme,
      rows: settings.rows, hw: settings.hw, hwUrl: settings.hwUrl, live: settings.live,
    }));
    const q = new URLSearchParams();
    q.set("station", settings.station);
    if (settings.level !== findStation(settings.station).c[0]) q.set("level", settings.level);
    if (settings.group !== "1") q.set("group", settings.group);
    if (settings.theme !== "lcd") q.set("theme", settings.theme);
    if (settings.rows) q.set("rows", String(settings.rows));
    if (settings.live !== "on") q.set("live", settings.live);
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

  // The level selector only appears for stations with two levels.
  const levelSel = $("level");
  function syncLevel() {
    const st = findStation(stationSel.value);
    levelSel.innerHTML = "";
    $("levelLabel").style.display = st.c.length > 1 ? "" : "none";
    if (st.c.length < 2) return;
    const add = (v, text) => { const o = document.createElement("option"); o.value = v; o.textContent = text; levelSel.appendChild(o); };
    add("all", "Both levels (stacked)");
    st.c.forEach((code, i) => add(code, st.cl[i].join("/") + " level  (" + code + ")"));
    levelSel.value = settings.level === "all" || st.c.includes(settings.level) ? settings.level : st.c[0];
  }
  stationSel.addEventListener("change", syncLevel);

  function openPanel() {
    stationSel.value = findStation(settings.station).c[0];
    syncLevel();
    $("group").value = settings.group;
    $("theme").value = settings.theme;
    $("rows").value = rows();
    $("hw").value = settings.hw;
    $("hwUrl").value = settings.hwUrl;
    $("live").value = settings.live;
    syncHwUrl();
    panel.hidden = false;
    stationSel.focus();
  }
  function closePanel() { panel.hidden = true; }
  function syncHwUrl() { $("hwUrlLabel").style.display = $("hw").value === "ws" ? "" : "none"; }

  $("gear").addEventListener("click", openPanel);
  $("close").addEventListener("click", closePanel);
  $("theme").addEventListener("change", () => { $("rows").value = DEFAULT_ROWS[$("theme").value]; });
  $("hw").addEventListener("change", syncHwUrl);
  $("save").addEventListener("click", () => {
    const stationChanged = findStation(stationSel.value) !== findStation(settings.station);
    settings.station = stationSel.value;
    { const st = findStation(settings.station); settings.level = st.c.length > 1 && (levelSel.value === "all" || st.c.includes(levelSel.value)) ? levelSel.value : st.c[0]; }
    settings.group = $("group").value;
    settings.theme = $("theme").value;
    // A blank or unparsable rows field means the look's default, not 1.
    const n = parseInt($("rows").value, 10);
    const r = Number.isFinite(n) ? Math.min(12, Math.max(1, n)) : DEFAULT_ROWS[settings.theme];
    settings.rows = r === DEFAULT_ROWS[settings.theme] ? null : r;
    const hwChanged = settings.hw !== $("hw").value || settings.hwUrl !== $("hwUrl").value.trim();
    settings.hw = $("hw").value;
    settings.hwUrl = $("hwUrl").value.trim();
    settings.live = $("live").value;
    persist();
    if (hwChanged || (settings.hw === "serial" && Hardware.mode !== "serial")) applyHardware(true);
    closePanel();
    if (stationChanged) { gisTrains = []; berthed.clear(); }
    // Show the new look, rows or platform now rather than after the next fetch; a new
    // station clears the old one's trains so they are not shown under its name.
    render(stationChanged ? [] : lastTrains, true);
    refresh(true);
  });

  document.addEventListener("keydown", (e) => {
    const inPanel = e.target.tagName === "INPUT" || e.target.tagName === "SELECT" ||
      (e.target.closest && e.target.closest("#panel"));
    if (inPanel) {
      if (e.key === "Escape") closePanel();
      return;
    }
    if (e.key === "s" || e.key === "S") { e.preventDefault(); panel.hidden ? openPanel() : closePanel(); }
    if (e.key === "Escape") closePanel();
    if (e.key === "f" || e.key === "F") { e.preventDefault(); toggleFullscreen(); }
  });

  function toggleFullscreen() {
    if (document.fullscreenElement) document.exitFullscreen();
    else if (document.documentElement.requestFullscreen) document.documentElement.requestFullscreen().catch(() => {});
  }
  $("fullBtn").addEventListener("click", () => { closePanel(); toggleFullscreen(); });
  // iOS Safari has no page full-screen API; say so instead of a dead button.
  if (!document.documentElement.requestFullscreen) { $("fullBtn").disabled = true; $("fullBtn").textContent = "Full screen: add to Home Screen on iPhone"; }

  // Hide the cursor and the gear after a few seconds without mouse movement.
  let idleTimer = null;
  function wake() {
    document.body.classList.remove("idle");
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => { if (panel.hidden) document.body.classList.add("idle"); }, 3000);
  }
  ["mousemove", "mousedown", "touchstart", "keydown"].forEach((ev) => document.addEventListener(ev, wake, { passive: true }));
  wake();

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

  // One board per platform. At a two-level station each level (LocationCode) has
  // its own platforms 1 and 2, so the real signs there are four separate screens.
  function splitGroups(trains) {
    const station = findStation(settings.station);
    const codes = levelCodes(station);
    const want = settings.group === "all" ? ["1", "2"] : [settings.group];
    const out = [];
    for (const code of codes) {
      for (const g of want) {
        const list = trains.filter((t) => (g === "mix" || t.Group === g) && (station.c.length < 2 || t.LocationCode === code));
        list.sort((a, b) => minVal(a.Min) - minVal(b.Min));
        if (settings.group === "all" && list.length === 0 && trains.length) continue;
        out.push({ g, code, list });
      }
    }
    if (!out.length) out.push({ g: want[0], code: codes[0], list: [] });
    return out;
  }

  // The API spells the same terminal several ways ("Shady Grove", "Shady Grv",
  // "SHADY GROVE"), and goes all-caps for trains sitting at a terminal. The signs
  // show one spelling, so map by the letters alone and fall back to title case.
  const DEST_CANON = {
    NEWCARROLLTON: "New Crlton", NEWCRLTON: "New Crlton", NEWCRLTN: "New Crlton",
    SHADYGROVE: "Shady Grove", SHADYGRV: "Shady Grove", SHADYGR: "Shady Grove",
    MTVERNONSQ: "Mt Vern Sq", MTVERNSQ: "Mt Vern Sq", MTVERNONSQ7THST: "Mt Vern Sq", MTVERNONSQUARE: "Mt Vern Sq",
    HUNTINGTON: "Huntington", HNTINGTN: "Huntington",
    FRANCONIA: "Franconia", FRANCONIASPRINGFIELD: "Franconia", FRNCONIA: "Franconia",
    BRANCHAV: "Branch Av", BRANCHAVE: "Branch Av", BRANCHAVENUE: "Branch Av",
    GREENBELT: "Greenbelt", GLENMONT: "Glenmont", ASHBURN: "Ashburn",
    VIENNA: "Vienna", VIENNAFAIRFAXGMU: "Vienna", LARGO: "Largo", DOWNTOWNLARGO: "Largo", LARGOTOWNCENTER: "Largo",
    WIEHLE: "Wiehle", WIEHLERESTONEAST: "Wiehle", SILVERSPRING: "Silver Spring",
    SILVERSPG: "Silver Spring", GROSVENOR: "Grosvenor", GROSVENORSTRATHMORE: "Grosvenor",
    FTTOTTEN: "Ft Totten", FORTTOTTEN: "Ft Totten", NOMAGALLAUDETU: "NoMa", NOMA: "NoMa",
    MEDICALCENTER: "Med Ctr", MEDCTR: "Med Ctr", NOPASSENGER: "No Passenger",
    TRAIN: "Train", STADIUMARMORY: "Stadium", STADIUM: "Stadium", TWINBROOK: "Twinbrook",
    ROCKVILLE: "Rockville", WFALLSCH: "W Falls Ch", WESTFALLSCHURCH: "W Falls Ch",
    RHODEISLANDAVE: "Rhode Is Ave", RHODEISLANDAVENUE: "Rhode Is Ave", BALLSTON: "Ballston", BALLSTONMU: "Ballston",
  };
  // What the real sign prints. WMATA documents the API's Destination field as "similar
  // to what is displayed on the signs at stations": the short form en route ("New
  // Crlton") and the full name in capitals at a terminal ("NEW CARROLLTON"), which is
  // also how the terminal screens read. Shown verbatim; destText() below is the
  // normalized form used only for matching and for the LED abbreviations.
  function signDest(t) {
    return String(t.Destination || t.DestinationName || "").replace(/\s+/g, " ").trim();
  }
  // A terminal shows departures: every destination in capitals (the feed's own signal).
  function isTerminalList(list) {
    return list.length > 0 && list.every((t) => { const d = signDest(t); return /[A-Z]/.test(d) && d === d.toUpperCase(); });
  }

  function destText(t) {
    const raw = t.Destination || t.DestinationName || "";
    const key = raw.toUpperCase().replace(/[^A-Z0-9]/g, "");
    if (DEST_CANON[key]) return DEST_CANON[key];
    if (raw === raw.toUpperCase() && /[A-Z]/.test(raw))
      return raw.toLowerCase().replace(/(^|[\s\-\/])([a-z])/g, (m, p, c) => p + c.toUpperCase());
    return raw;
  }

  const LINE_RE = /^(RD|OR|YL|GR|BL|SV)$/;
  // Bullet text: the current screens show the Red Line as a single "R"; the other
  // lines keep their two-letter codes (GR, YL, OR, BL, SV).
  const BULLET = { RD: "R", OR: "OR", YL: "YL", GR: "GR", BL: "BL", SV: "SV" };

  // ---------- LCD theme ----------
  function rowHtml(t) {
    const line = LINE_RE.test(t.Line) ? t.Line : "NA";
    const car = t.Car && t.Car !== "-" ? t.Car : "-";
    const carCls = car === "8" ? "car eight" : "car";
    const min = t.Min == null ? "" : t.Min;
    return (
      "<tr>" +
      '<td class="ln"><span class="bullet ' + line + '">' + (line === "NA" ? "–" : BULLET[line]) + "</span></td>" +
      '<td class="' + carCls + '">' + esc(car) + "</td>" +
      '<td class="dest">' + esc(signDest(t)) + "</td>" +
      '<td class="min">' + esc(min) + "</td>" +
      "</tr>"
    );
  }

  function boardHtml(trains) {
    return (
      '<section class="board lcd">' +
      "<table><colgroup>" +
      '<col class="col-ln"><col class="col-car"><col><col class="col-min">' +
      "</colgroup><thead><tr><th>LN</th><th>CAR</th><th>DESTINATION</th><th>MIN</th></tr></thead>" +
      "<tbody>" + trains.slice(0, rows()).map(rowHtml).join("") + "</tbody></table>" +
      "</section>"
    );
  }

  function renderLcd(groups) {
    boardsEl.innerHTML = groups.map(({ list }) => boardHtml(list)).join("");
    fitLcd(groups.length);
  }

  // ---------- terminal departure screen ----------
  // At a terminal the real screen is not the list: it shows the next departure as
  // four centered lines ("ORANGE LINE / NEW CARROLLTON / LEAVING / 15 MINUTES") with
  // the line bullet at the left and an alert band along the bottom.
  const LINE_NAME = { RD: "RED", OR: "ORANGE", YL: "YELLOW", GR: "GREEN", BL: "BLUE", SV: "SILVER" };
  let alertText = "wmata.com/metroalerts";
  function terminalHtml(list) {
    const t = list[0];
    const line = LINE_RE.test(t.Line) ? t.Line : "NA";
    const min = t.Min == null ? "" : String(t.Min);
    const when = min === "BRD" ? "BOARDING" : min === "ARR" ? "ARRIVING" : min === "" ? "" : min + (min === "1" ? " MINUTE" : " MINUTES");
    return (
      '<section class="board terminal">' +
      '<div class="tmain"><span class="tbullet ' + line + '">' + (line === "NA" ? "" : LINE_NAME[line][0]) + "</span>" +
      '<div class="tlines"><div>' + (line === "NA" ? "" : LINE_NAME[line] + " LINE") + "</div><div>" + esc(signDest(t)) + "</div><div>LEAVING</div><div>" + esc(when) + "</div></div></div>" +
      '<div class="tband">' + esc(alertText) + "</div>" +
      "</section>"
    );
  }
  function renderTerminal(groups) {
    boardsEl.innerHTML = groups.map(({ list }) => terminalHtml(list)).join("");
    document.documentElement.style.setProperty("--th", (window.innerHeight / groups.length).toFixed(1) + "px");
  }
  // The band carries the current rail alert for this station's lines, if any.
  async function pollAlerts() {
    try {
      const d = await Metro.api("Incidents.svc/json/Incidents");
      const lines = findStation(settings.station).l;
      const hit = (d.Incidents || []).find((i) => (i.LinesAffected || "").split(";").map((s) => s.trim()).some((l) => lines.includes(l)));
      const next = hit ? hit.Description : "wmata.com/metroalerts";
      if (next !== alertText) { alertText = next; render(lastTrains, true); }
    } catch (_) { /* keep the last text */ }
  }
  Metro.poll(pollAlerts, 120000);

  // Geometry from the photos: on a 16:9 screen the header plus five rows fill about
  // 85% of the height, leaving roughly one row of margin at the bottom. So each
  // board gets (rows + 2) slots of pitch; the header takes 0.85 of one, the
  // margin the rest. Then shrink if a narrow window would clip any cell.
  function fitLcd(n) {
    const slots = rows() + 2;
    // Height sets the pitch on a landscape screen; on a portrait phone the width does
    // (a 16:9 screen is never width-limited by this cap).
    let pitch = Math.min(window.innerHeight / n / slots, window.innerWidth / 10);
    const root = document.documentElement.style;
    const apply = () => { root.setProperty("--pitch", pitch.toFixed(2) + "px"); root.setProperty("--fs", (pitch * 0.74).toFixed(2) + "px"); };
    apply();
    // Text width scales with the pitch, so dividing by the worst overflow ratio lands
    // in one or two passes; each pass is one forced layout.
    for (let i = 0; i < 4 && pitch > 12; i++) {
      const over = overflowRatio();
      if (over <= 1) break;
      pitch = Math.max(12, pitch / over * 0.98);
      apply();
    }
  }
  function overflowRatio() {
    let worst = 1;
    for (const cell of boardsEl.querySelectorAll("th, td"))
      if (cell.clientWidth > 0 && cell.scrollWidth > cell.clientWidth) worst = Math.max(worst, cell.scrollWidth / cell.clientWidth);
    return worst;
  }

  // ---------- LED theme ----------
  // The old signs had an 8-character destination field. These are the abbreviations
  // they used where known; anything else is squeezed by dropping spaces, then vowels.
  const LED_DEST = {
    "New Crlton": "NewCrltn", "Silver Spring": "SilvrSpg", "Shady Grove": "Shady Gr",
    "Mt Vern Sq": "MtVernSq", "Huntington": "Hntingtn", "Greenbelt": "Grnbelt",
    "Branch Av": "BranchAv", "Grosvenor": "Grosvnor", "Ft Totten": "FtTotten",
    "NoMa": "N.Y. Ave", "Med Ctr": "Med Ctr", "No Passenger": "No Psngr",
    "Franconia": "Frnconia", "Rhode Is Ave": "RI Ave", "W Falls Ch": "W FallsC",
    "Rockville": "Rockvlle", "Twinbrook": "Twinbrok",
  };
  function ledDest(t) {
    let d = destText(t);
    if (LED_DEST[d]) return LED_DEST[d];
    if (d.length <= 8) return d;
    d = d.replace(/\s+/g, "");
    if (d.length <= 8) return d;
    for (let i = d.length - 1; i > 0 && d.length > 8; i--) {
      if (/[aeiou]/.test(d[i]) && /[a-z]/i.test(d[i - 1])) d = d.slice(0, i) + d.slice(i + 1);
    }
    return d.slice(0, 8);
  }
  function ledLines(list, n) {
    return list.slice(0, n).map((t) => ({
      ln: LINE_RE.test(t.Line) ? t.Line : "--",
      car: t.Car && t.Car !== "-" ? t.Car : "-",
      dest: ledDest(t),
      min: t.Min == null ? "" : t.Min,
    }));
  }

  function renderLed(groups) {
    boardsEl.innerHTML = "";
    const n = groups.length;
    const availH = window.innerHeight / n;
    const availW = window.innerWidth;
    for (const { list } of groups) {
      const sec = document.createElement("section");
      sec.className = "board led";
      const lines = ledLines(list, rows());
      sec.setAttribute("role", "img");
      sec.setAttribute("aria-label", lines.length ? lines.map((l) => [l.ln, l.car, l.dest, l.min].join(" ")).join(", ") : "no trains");
      const canvas = document.createElement("canvas");
      sec.appendChild(canvas);
      boardsEl.appendChild(sec);
      const { grid, w, h } = LED.layout(lines, rows());
      LED.draw(canvas, grid, w, h, availW, availH);
    }
  }

  // ---------- live door-state cue ----------
  // WMATA's GIS feed (gis.js) says which trains are standing at this station and
  // whether their doors are open, a second or two after it happens. The official
  // predictions only catch up at the next 20 s poll. Where a train at the platform
  // matches a prediction row (same destination code, same line) the row is promoted
  // the way the real sign would show it: doors open -> BRD, within station limits
  // and due -> ARR. The feed's bare "Station- Track N;" state is not a stop (trains
  // carry it while approaching at speed), so only open doors ever mean BRD.
  // Nothing is invented: rows are only ever promoted, never added or removed, and
  // a train that reached BRD keeps it until it leaves the platform (an 8-car train
  // berthing often reports "motion" again as it creeps forward; the real sign does
  // not flip back to ARR for that). Predictions carry DestinationCode only about
  // half the time, so trains are matched by destination name, normalized the same
  // way the board displays it.
  let gisTrains = [];
  const berthed = new Set();   // feed ids of trains shown as BRD, until they leave
  const isNum = (m) => /^\d+$/.test(m);
  function applyLive(trains) {
    const here = new Set(gisTrains.map((g) => g.id));
    for (const id of berthed) if (!here.has(id)) berthed.delete(id);
    if (!gisTrains.length) return trains;
    const out = trains.slice();
    const used = new Set();
    for (const g of gisTrains) if (g.doors) berthed.add(g.id);
    // A train standing with its doors open claims the soonest matching row before a
    // second train of the same line and destination that is only approaching; otherwise
    // the approaching one could take the API's BRD row and the berthed one the next.
    const order = gisTrains.filter((g) => g.destName)
      .sort((a, b) => (berthed.has(b.id) ? 1 : 0) - (berthed.has(a.id) ? 1 : 0));
    for (const g of order) {
      const gDest = destText({ Destination: g.destName });
      let best = -1;
      for (let i = 0; i < out.length; i++) {
        const t = out[i];
        if (used.has(i)) continue;
        const sameCode = t.DestinationCode && g.dest && t.DestinationCode === g.dest;
        if (!sameCode && destText(t) !== gDest) continue;
        if (g.line && LINE_RE.test(t.Line) && t.Line !== g.line) continue;
        if (best < 0 || minVal(t.Min) < minVal(out[best].Min)) best = i;
      }
      if (best < 0) continue;
      used.add(best);
      const t = out[best];
      let min = t.Min;
      if (berthed.has(g.id)) min = "BRD";
      else if (isNum(t.Min) && +t.Min <= 1) min = "ARR";
      if (min !== t.Min) out[best] = Object.assign({}, t, { Min: min, live: true });
    }
    return out;
  }

  function syncLive(station) {
    if (settings.live === "on") {
      const restarted = Gis.start(station, (list) => { gisTrains = list; render(lastTrains); });
      if (restarted) { gisTrains = []; berthed.clear(); }
    } else {
      Gis.stop();
      berthed.clear();
      if (gisTrains.length) { gisTrains = []; render(lastTrains); }
    }
  }
  Gis.onStatus((s, isErr) => {
    const el = $("liveStatus");
    el.textContent = s;
    el.className = "status" + (isErr ? " err" : "");
  });

  // ---------- render dispatch ----------
  // The GIS cue can call render every 4 s; rebuilding the DOM (and running the LCD
  // fit loop, which forces layout) when nothing visible changed is wasted work, so
  // the displayed content is keyed and identical renders are skipped.
  let lastTrains = [];
  let lastRenderKey = "";
  function renderKey(station, groups) {
    return [settings.theme, rows(), window.innerWidth, window.innerHeight, station.c[0],
      groups.map((g) => g.code + "/" + g.g + ":" + g.list.slice(0, rows()).map((t) => [t.Line, t.Car, signDest(t), t.Min].join("|")).join(";")).join("#"), alertText].join("~");
  }
  function render(trains, force) {
    lastTrains = trains;
    const station = findStation(settings.station);
    const groups = splitGroups(applyLive(trains));
    const key = renderKey(station, groups);
    if (!force && key === lastRenderKey) return;
    lastRenderKey = key;
    document.body.dataset.theme = settings.theme;
    if (settings.theme === "led") renderLed(groups);
    else if (groups.every((g) => isTerminalList(g.list))) renderTerminal(groups);
    else renderLcd(groups);
    document.title = station.n + " · Metro Board";
    publishFrame(station, groups);
  }

  // A physical board is one sign for one platform: platform 1 (or the one selected) of
  // the first level shown. With both platforms stacked, an empty board is not drawn on
  // screen, but the physical sign must not switch to the other platform's trains then.
  function publishFrame(station, groups) {
    const code = levelCodes(station)[0];
    const g = settings.group === "all" ? "1" : settings.group;
    const found = groups.find((x) => x.code === code && x.g === g);
    const list = found ? found.list : [];
    const lines = ledLines(list, HW_ROWS);
    const { grid } = LED.layout(lines, HW_ROWS);
    Hardware.remember(grid);
    Hardware.publish(grid, lines, { station: station.n, platform: g, code });
  }

  const hwStatusEl = $("hwStatus");
  Hardware.onStatus((s) => { hwStatusEl.textContent = s; });
  function applyHardware(userGesture) {
    if (settings.hw === "ws") {
      if (settings.hwUrl) Hardware.connectWs(settings.hwUrl);
      else { Hardware.disconnect(); hwStatusEl.textContent = "hardware: enter a WebSocket URL and press Apply"; }
    } else if (settings.hw === "serial") {
      // Browsers only open a serial port from a click, so on page load we can only ask.
      if (userGesture) Hardware.connectSerial(115200);
      else hwStatusEl.textContent = "hardware: serial port not open yet; open settings and press Apply to pick it";
    } else Hardware.disconnect();
  }

  let resizeTimer = null;
  window.addEventListener("resize", () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => render(lastTrains, true), 80);
  });

  // ---------- data ----------
  let timer = null;
  let inflight = null;

  // A forced refresh (Apply, tab shown again) supersedes any request in flight: the
  // old one is aborted and, whatever it returns, it neither renders nor reschedules.
  async function refresh(force) {
    if (inflight && !force) return;
    clearTimeout(timer);
    // A hidden tab keeps its last data and refreshes the moment it is shown again
    // (visibilitychange below); the GIS poller pauses the same way.
    if (document.hidden && !force) { timer = setTimeout(refresh, REFRESH_MS); return null; }
    if (inflight) inflight.abort();
    const station = findStation(settings.station);
    syncLive(station);
    const key = Metro.key();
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
      if (inflight !== ctrl) return null;
      render(data.Trains || []);
      status(station.n + "  ·  updated " + new Date().toLocaleTimeString() + (Metro.hasOwnKey() ? "" : "  ·  shared demo key"), false);
      return data.Trains || [];
    } catch (e) {
      if (inflight !== ctrl) return null;
      status("Error: " + (e.name === "AbortError" ? "request timed out" : e.message) + "  ·  retrying in 20 s", true);
      return null;
    } finally {
      clearTimeout(t0);
      if (inflight === ctrl) {
        inflight = null;
        clearTimeout(timer);
        timer = setTimeout(refresh, REFRESH_MS);
      }
    }
  }

  function status(text, isErr) {
    const el = $("pstatus");
    el.textContent = text;
    el.className = "status" + (isErr ? " err" : "");
  }

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) refresh(true);
  });

  // Debugging and integration hook:
  //   MetroBoard.settings.station = "B10"; MetroBoard.refresh(true)
  //   MetroBoard.onFrame(frame => ...)   // every refresh, the LED dot grid + text rows
  //   MetroBoard.gis.trains                 // trains the GIS feed shows at this station
  window.MetroBoard = {
    settings, refresh, render, ledDest, destText, applyLive, splitGroups,
    onFrame: Hardware.onFrame, hardware: Hardware, gis: Gis,
    setLive(list) { gisTrains = list; render(lastTrains); },
  };

  render([]);
  applyHardware(false);
  refresh(true);
})();
