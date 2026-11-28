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
    win.fetchQueue.push(req);
  });
  return win;
}

function load(win) {
  const vm = require("vm");
  const ctx = vm.createContext(win);
  for (const f of ["stations.js", "board/ledfont.js", "board/led.js", "board/hardware.js", "board/gis.js", "board/app.js"])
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
  assert.strictEqual(w.MetroBoard.settings.station, "C01");
  assert.strictEqual(w.MetroBoard.settings.level, "C01", "lower-level code in the URL selects that level");
  assert.strictEqual(w.MetroBoard.settings.rows, null, "?rows=abc means default, not 1");
  assert.strictEqual(w.MetroBoard.settings.group, "all", "invalid group falls back");

  w = makeDom("?station=A01", { level: "C01" });
  load(w);
  assert.strictEqual(w.MetroBoard.settings.level, "all", "URL naming the station overrides a saved level");

  w = makeDom("", { station: "ZZ9", level: "C01", rows: "7" });
  load(w);
  assert.strictEqual(w.MetroBoard.settings.station, "A01", "unknown saved station falls back to Metro Center");
  assert.strictEqual(w.MetroBoard.settings.level, "C01", "saved level honored when the URL names no station");
  assert.strictEqual(w.MetroBoard.settings.rows, 7);

  // ---- 2. splitGroups at a two-level station ----
  w = makeDom("?station=A01&live=off", {});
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

  console.log("board harness: all checks passed");
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
