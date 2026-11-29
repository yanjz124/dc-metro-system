/* Node harness for the board: loads the real scripts under a minimal DOM stub and
   checks settings parsing, platform/level splitting, the live door cue, render and
   frame dedupe, and refresh races. Run: node board/test-board.js [?query] */
"use strict";
const fs = require("fs"), path = require("path"), assert = require("assert");
const root = path.join(__dirname, "..");

function makeDom(query, storedBoard) {
  const els = {};
  const mk = (id) => els[id] || (els[id] = {
    id, value: "", textContent: "", innerHTML: "", className: "", hidden: false, style: {}, dataset: {},
    children: [], listeners: {}, scrollWidth: 0, clientWidth: 100,
    addEventListener(ev, fn) { (this.listeners[ev] = this.listeners[ev] || []).push(fn); },
    appendChild(c) { this.children.push(c); return c; }, focus() {}, remove() {},
    attrs: {}, setAttribute(k, v) { this.attrs[k] = String(v); }, closest() { return null; },
    querySelectorAll() { return []; }, getContext() { return ctx; },
    classList: { add() {}, remove() {}, toggle() {} },
    fire(ev) { for (const fn of this.listeners[ev] || []) fn({ target: this, preventDefault() {} }); },
  });
  const ctx = { setTransform() {}, fillRect() {}, beginPath() {}, arc() {}, fill() {}, createRadialGradient() { return { addColorStop() {} }; } };
  const store = { metroBoard: JSON.stringify(storedBoard || {}) };
  const timers = [];
  const win = {
    innerWidth: 1920, innerHeight: 1080, devicePixelRatio: 1,
    addEventListener() {}, btoa: (s) => Buffer.from(s, "binary").toString("base64"),
    localStorage: { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; } },
    location: { search: query || "" },
    history: { replaceState(a, b, url) { win.location.search = url; } },
    document: {
      hidden: false, title: "", body: mk("body"), head: mk("head"),
      documentElement: { style: { setProperty() {} }, requestFullscreen() { return Promise.resolve(); } },
      getElementById: (id) => mk(id), createElement: (tag) => mk("el" + Math.random()),
      querySelector: () => null,   // common.js looks for its own <script> tag to find /data
      addEventListener(ev, fn) { (this.listeners[ev] = this.listeners[ev] || []).push(fn); }, listeners: {},
    },
    setTimeout: (fn, ms) => { const t = { fn, ms, cleared: false }; timers.push(t); return t; },
    clearTimeout: (t) => { if (t) t.cleared = true; },
    URLSearchParams, AbortController, WebSocket: function () { throw new Error("no ws in test"); },
    console, Date, Math, JSON, Object, Array, Number, String, Set, Map, Promise, Error, Uint8Array, parseInt, RegExp, Symbol,
    navigator: {}, performance: { now: () => Date.now() },
    fetchQueue: [], timers, store, els,
  };
  win.window = win;
  win.fetch = (url, opts) => new Promise((resolve, reject) => {
    const req = { url, opts, resolve, reject };
    if (opts && opts.signal) opts.signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
    // The alerts poll (Incidents) is not what the refresh tests count; answer it empty.
    if (/Incidents/.test(String(url))) { resolve({ ok: true, status: 200, json: async () => ({ Incidents: [] }) }); return; }
    win.fetchQueue.push(req);
  });
  return win;
}

function load(win) {
  const vm = require("vm");
  const ctx = vm.createContext(win);
  for (const f of ["stations.js", "common.js", "board/ledfont.js", "board/led.js", "board/hardware.js", "board/gis.js", "board/app.js"])
    vm.runInContext(fs.readFileSync(path.join(root, f), "utf8"), ctx, { filename: f });
  return ctx;
}
const reply = (req, trains) => req.resolve({ ok: true, json: async () => ({ Trains: trains }) });
const tick = () => new Promise((r) => setImmediate(r));
// Arrays cross the vm boundary with a different prototype, so compare by value.
const same = (a, b, msg) => assert.strictEqual(JSON.stringify(a), JSON.stringify(b), msg);

(async () => {
  // ---- 1. settings parsing ----
  let w = makeDom("?station=C01&rows=abc&group=9", { level: "A01", rows: "7" });
  load(w);
  assert.strictEqual(w.MetroBoard.settings.station, "A01", "station is kept as its first code");
  assert.strictEqual(w.MetroBoard.settings.level, "C01", "lower-level code in the URL selects that level");
  assert.strictEqual(w.MetroBoard.settings.rows, null, "?rows=abc means default, not 1");
  assert.strictEqual(w.MetroBoard.settings.group, "1", "invalid group falls back to one platform");

  w = makeDom("?station=A01", { level: "C01" });
  load(w);
  assert.strictEqual(w.MetroBoard.settings.level, "A01", "URL naming the station overrides a saved level (default: first level)");

  w = makeDom("", { station: "ZZ9", level: "C01", rows: "7" });
  load(w);
  assert.strictEqual(w.MetroBoard.settings.station, "A01", "unknown saved station falls back to Metro Center");
  assert.strictEqual(w.MetroBoard.settings.level, "C01", "saved level honored when the URL names no station");
  assert.strictEqual(w.MetroBoard.settings.rows, 7);

  // A stored lower-level code with no level (older saved settings) must round-trip as
  // both levels, not come back as the lower level only.
  w = makeDom("", { station: "C01" });
  load(w);
  assert.strictEqual(w.MetroBoard.settings.station, "A01");
  assert.strictEqual(w.MetroBoard.settings.level, "A01");

  // A corrupt saved blob (or a stored "null") must not throw at load and blank the sign.
  for (const bad of ["{not json", "null"]) {
    w = makeDom("?station=B10&live=off", {}); w.store.metroBoard = bad;
    load(w);
    assert.strictEqual(w.MetroBoard.settings.station, "B10", "board loads with corrupt saved settings: " + bad);
  }

  // ---- 1b. the Apply button: blank rows mean the look's default, out of range clamps ----
  w = makeDom("?station=B10&live=off", {});
  load(w);
  const el = (id) => w.document.getElementById(id);
  const fill = (v) => { el("station").value = "B10"; el("group").value = "mix"; el("theme").value = "led"; el("rows").value = v;
    el("hw").value = "none"; el("hwUrl").value = ""; el("live").value = "off"; el("level").value = ""; el("save").fire("click"); };
  fill("");
  assert.strictEqual(w.MetroBoard.settings.rows, null, "blank rows field means default, not 1");
  assert.strictEqual(w.MetroBoard.settings.theme, "led");
  assert.strictEqual(w.MetroBoard.settings.group, "mix");
  assert.strictEqual(w.MetroBoard.settings.level, "B10", "a single-level station always uses its own code as the level");
  fill("20");
  assert.strictEqual(w.MetroBoard.settings.rows, 12, "rows clamp to 12");
  fill("3");
  assert.strictEqual(w.MetroBoard.settings.rows, null, "the look's default row count is stored as null");
  assert.ok(/station=B10/.test(w.location.search) && /group=mix/.test(w.location.search) && !/rows=/.test(w.location.search), "URL mirrors the settings: " + w.location.search);

  // ---- 2. splitGroups at a two-level station ----
  w = makeDom("?station=A01&level=all&group=all&live=off", {});
  load(w);
  const T = (Line, Destination, Min, Group, LocationCode, extra) => Object.assign({ Line, Destination, Min, Group, LocationCode, Car: "8", DestinationCode: null }, extra);
  const trains = [T("RD", "Glenmont", "3", "1", "A01"), T("RD", "Shady Grove", "BRD", "2", "A01"), T("BL", "Largo", "1", "1", "C01"), T("SV", "Ashburn", "", "2", "C01")];
  let g = w.MetroBoard.splitGroups(trains);
  same(g.map((x) => x.code + x.g + ":" + x.list.length), ["A011:1", "A012:1", "C011:1", "C012:1"]);
  w.MetroBoard.settings.group = "mix";
  g = w.MetroBoard.splitGroups(trains);
  same(g.map((x) => x.code + x.g + ":" + x.list.map((t) => t.Min).join(",")), ["A01mix:BRD,3", "C01mix:1,"], "mix sorts BRD first and blanks last");
  w.MetroBoard.settings.level = "C01"; w.MetroBoard.settings.group = "1";
  g = w.MetroBoard.splitGroups(trains);
  same(g.map((x) => x.code + x.g + ":" + x.list.length), ["C011:1"]);
  w.MetroBoard.settings.level = "all"; w.MetroBoard.settings.group = "all";

  // ---- 3. applyLive ----
  const G = (line, destName, doors, motion, id, extra) => Object.assign({ id, line, destName, doors, motion, dest: null, track: "A1", cars: 8 }, extra);
  const rows = [T("OR", "New Crlton", "9", "1", "C01"), T("OR", "NewCrlton", "2", "1", "C01"), T("SV", "NEW CARROLLTON", "ARR", "1", "C01"), T("BL", "Largo", "3", "1", "C01"), T("YL", "Hntingtn", "1", "2", "C01"), T("RD", "Glenmont", "1", "1", "A01")];
  const show = () => w.MetroBoard.applyLive(rows).map((t) => t.Line + " " + t.Min + (t.live ? "*" : "")).join(", ");
  w.MetroBoard.setLive([G("OR", "NEW CARROLLTON", "left", false, "7")]);
  assert.strictEqual(show(), "OR 9, OR BRD*, SV ARR, BL 3, YL 1, RD 1", "doors open promotes only the soonest matching row of that line");
  w.MetroBoard.setLive([G("OR", "NEW CARROLLTON", null, true, "7")]);
  assert.strictEqual(show(), "OR 9, OR BRD*, SV ARR, BL 3, YL 1, RD 1", "BRD sticks while the train stays (creeping forward)");
  w.MetroBoard.setLive([G("SV", "NEW CARROLLTON", null, false, "8"), G("BL", "DOWNTOWN LARGO", null, false, "9"), G("YL", "HUNTINGTON", null, true, "10"), G("RD", "GLENMONT", null, false, "11")]);
  assert.strictEqual(show(), "OR 9, OR 2, SV ARR, BL 3, YL ARR*, RD ARR*", "bare in-limits state never means BRD; 1 min becomes ARR; 3 min untouched");
  w.MetroBoard.setLive([G(null, null, "left", false, "12")]);
  assert.strictEqual(show(), "OR 9, OR 2, SV ARR, BL 3, YL 1, RD 1", "non-revenue train (no destination) matches nothing");
  w.MetroBoard.setLive([G("GR", "NEW CARROLLTON", "left", false, "13")]);
  assert.strictEqual(show(), "OR 9, OR 2, SV ARR, BL 3, YL 1, RD 1", "line mismatch matches nothing");
  const two = [T("RD", "Glenmont", "BRD", "1", "A01"), T("RD", "Glenmont", "4", "1", "A01")];
  w.MetroBoard.setLive([G("RD", "GLENMONT", null, false, "20"), G("RD", "GLENMONT", "left", false, "21")]);
  same(w.MetroBoard.applyLive(two).map((t) => t.Min), ["BRD", "4"], "the train with open doors takes the BRD row; the approaching one leaves 4 min alone");
  w.MetroBoard.setLive([G("SV", "NEW CARROLLTON", "both", false, "14", { dest: "D13" })]);
  const byCode = w.MetroBoard.applyLive([T("SV", "???", "4", "1", "C01", { DestinationCode: "D13" })]);
  assert.strictEqual(byCode[0].Min, "BRD", "DestinationCode match works when names differ");
  w.MetroBoard.setLive([]);

  // ---- 4. render dedupe and frame dedupe ----
  let frames = 0; w.MetroBoard.onFrame(() => frames++);
  const f0 = frames;
  w.MetroBoard.render(rows); w.MetroBoard.render(rows.slice()); w.MetroBoard.render(rows.map((t) => Object.assign({}, t)));
  assert.strictEqual(frames, f0 + 1, "identical content renders and publishes once");
  w.MetroBoard.render(rows.slice(1));
  assert.strictEqual(frames, f0 + 1, "a change on another board does not re-send the first board's frame");
  w.MetroBoard.render(rows.filter((t) => t.Line !== "RD"));
  assert.strictEqual(frames, f0 + 2, "a change on the first board publishes again");
  w.MetroBoard.render(rows);
  const fr = w.MetroBoard.hardware.lastFrame;
  assert.strictEqual(fr.w, 117); assert.strictEqual(fr.h, 38);
  assert.strictEqual(Buffer.from(fr.pixels, "base64").length, 117 * 38, "pixels are w*h bytes");
  assert.strictEqual(fr.code, "A01"); assert.strictEqual(fr.platform, "1");
  assert.strictEqual(w.MetroBoard.hardware.publish([["red", "off"], [null, "amber"]], [], { station: "x", platform: "1", code: "y" }).pixels, Buffer.from([1, 0, 0, 2]).toString("base64"), "palette indexes row-major");
  w.MetroBoard.render([T("RD", "Shady Grove", "5", "2", "A01")]);
  assert.strictEqual(w.MetroBoard.splitGroups([T("RD", "Shady Grove", "5", "2", "A01")]).length, 1, "an empty stacked board is not drawn");
  assert.strictEqual(w.MetroBoard.hardware.lastFrame.platform, "1", "the hardware frame stays on platform 1 when its board is empty");
  same(w.MetroBoard.hardware.lastFrame.lines, [], "and carries no rows");
  w.MetroBoard.settings.group = "2";
  w.MetroBoard.render([T("RD", "Shady Grove", "5", "2", "A01")]);
  assert.strictEqual(w.MetroBoard.hardware.lastFrame.platform, "2", "a selected platform is what the frame describes");
  w.MetroBoard.settings.group = "all";
  // LED look: the canvas section names its rows for assistive tech
  w.MetroBoard.settings.theme = "led";
  w.MetroBoard.render([T("RD", "Shady Grove", "5", "1", "A01")], true);
  const ledSec = w.els.boards.children[w.els.boards.children.length - 1];
  assert.strictEqual(ledSec.attrs.role, "img");
  assert.strictEqual(ledSec.attrs["aria-label"], "RD 8 Shady Gr 5");
  w.MetroBoard.settings.theme = "lcd";

  // ---- 5. refresh race: a forced refresh supersedes the one in flight ----
  w = makeDom("?station=B10&live=off", {});
  load(w);
  await tick();
  assert.strictEqual(w.fetchQueue.length, 1, "initial fetch issued");
  const first = w.fetchQueue[0];
  w.MetroBoard.settings.station = "B11";
  const p2 = w.MetroBoard.refresh(true);
  await tick();
  assert.strictEqual(w.fetchQueue.length, 2, "forced refresh issues a new fetch");
  assert.ok(first.opts.signal.aborted, "the superseded request was aborted");
  reply(w.fetchQueue[1], [T("RD", "Shady Grove", "2", "2", "B11")]);
  await p2; await tick();
  assert.strictEqual(w.document.title, "Glenmont · Metro Board");
  const live = w.timers.filter((t) => !t.cleared && t.ms === 20000);
  assert.strictEqual(live.length, 1, "exactly one 20 s refresh timer scheduled, not two");
  // late reply from the aborted request must not render
  reply(first, [T("RD", "Glenmont", "9", "1", "B10")]);
  await tick(); await tick();
  assert.strictEqual(w.MetroBoard.hardware.lastFrame.code, "B11", "stale response ignored");

  // ---- 6. GIS poller: a station change while a poll is in flight must not stop polling ----
  w = makeDom("?station=B10", {});
  const ctx6 = load(w);
  const gisKeys = () => Object.keys(w).filter((k) => /^__jsonp\d+_/.test(k) && typeof w[k] === "function");
  assert.strictEqual(gisKeys().length, 1, "one JSONP request in flight after load (via Metro.jsonp)");
  assert.ok(w.timers.some((t) => !t.cleared && t.ms === 8000), "the board's 8 s JSONP timeout is passed through to Metro.jsonp");
  assert.ok(/callback=__jsonp\d+_/.test(w.els.head.children[0].src) && /distance=300/.test(w.els.head.children[0].src), "script tag carries the callback and the 300 m radius: " + w.els.head.children[0].src);
  assert.strictEqual(w.document.body.children.length, 0, "loading common.js adds no top bar or dialog to the board");
  const firstCb = gisKeys()[0];
  w.MetroBoard.settings.station = "B11";
  w.MetroBoard.refresh(true);   // Gis.start(B11) while the B10 poll is still in flight
  assert.ok(w.MetroBoard.gis.active);
  w[firstCb]({ features: [{ attributes: { ITT: "1", CARNO: 8, TRACKLINE: "Red", TRACKNAME: "B1", DEST_STATION: "GLENMONT", DESTSTATIONCODE: "B11", DESCRIPTION: "Wheaton- Track 1;  Doors open left" }, geometry: { x: 0, y: 0 } }] });
  await tick();
  const pending = gisKeys().filter((k) => k !== firstCb);
  assert.strictEqual(pending.length, 1, "the new station is polled as soon as the stale poll returns");
  same(w.MetroBoard.gis.trains, [], "the stale station's trains were not applied to the new one");
  // the live cue wires through: a reply for the new station promotes a row
  w[pending[0]]({ features: [{ attributes: { ITT: "2", CARNO: 8, TRACKLINE: "Red", TRACKNAME: "B2", DEST_STATION: "SHADY GROVE", DESTSTATIONCODE: "A15", DESCRIPTION: "Glenmont- Track 2;  Doors open right" }, geometry: { x: 0, y: 0 } }] });
  await tick();
  assert.strictEqual(w.MetroBoard.gis.trains.length, 1);
  assert.strictEqual(w.MetroBoard.applyLive([T("RD", "Shady Grove", "3", "2", "B11")])[0].Min, "BRD");
  assert.strictEqual(w.MetroBoard.gis.trains[0].doors, "right");
  assert.strictEqual(typeof w[firstCb], "function", "a late reply to the superseded request finds a no-op, not a missing function");
  w[firstCb]({});   // must not throw
  // parseDesc: station names with dashes split on "- Track", not the first dash
  const pd = w.MetroBoard.gis.parseDesc;
  assert.strictEqual(pd("Franconia-Springfield- Track 2;  motion;").station, "Franconia-Springfield");
  assert.strictEqual(pd("Franconia-Springfield- Track 2;  motion;").motion, true);
  same([pd("Fort Totten Upper- Track 1;").doors, pd("Fort Totten Upper- Track 1;").station, pd("Fort Totten Upper- Track 1;").track], [null, "Fort Totten Upper", "1"]);
  assert.strictEqual(pd("Farragut West- Track 1;  Doors operating manually; Doors open bothsides").doors, "both");
  assert.strictEqual(pd("Farragut West- Track 1;  Doors operating manually; Doors open bothsides").manual, true);
  assert.strictEqual(pd(null), null, "null between stations");
  // (a top-level const in a classic script is not a property of window, so ask the context)
  assert.strictEqual(pd, require("vm").runInContext("Metro.parseDesc", ctx6), "the board parses DESCRIPTION with the shared helper, not a copy");

  // ---- 7. common.js on a page without stations.js: helpers degrade, nothing throws ----
  w = makeDom("", {});
  const vm = require("vm"), ctx = vm.createContext(w);
  vm.runInContext(fs.readFileSync(path.join(root, "common.js"), "utf8"), ctx, { filename: "common.js" });
  const M = vm.runInContext("Metro", ctx);
  assert.strictEqual(M.station("A01"), null);
  assert.strictEqual(M.stationName("A01"), "A01", "falls back to the code");
  assert.strictEqual(M.nearestStation(-77.03, 38.9), null);
  const sel = w.document.createElement("select"); M.fillStationSelect(sel, "A01");
  assert.strictEqual(sel.children.length, 0);
  assert.strictEqual(M.base, "./", "no script tag found means data/ is read relative to the page");
  assert.ok(Math.abs(M.distM(-77.0529, 39.0384, -77.0511, 39.03856) - 156) < 3, "distM Wheaton check");

  console.log("board harness: all checks passed");
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
