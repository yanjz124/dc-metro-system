// node stats/test-recorder.js  — synthetic sequences through the recorder state machine
const Recorder = require("./recorder.js");
const assert = require("assert");

const STATIONS = { C03: { code: "C03", name: "Farragut West", codes: ["C03"] }, D13: { code: "D13", name: "New Carrollton", codes: ["D13"] } };
function mk() {
  return Recorder.create({
    resolve: (t) => STATIONS[t.at.station] || null,
    codesOf: (code) => STATIONS[code] ? STATIONS[code].codes : [code],
  });
}
const T = (id, at, extra = {}) => Object.assign({ id, time: "11/28/2026 4:00:" + String(extra.sec || 0).padStart(2, "0") + " PM", cars: 8, line: "OR", track: "C1", dest: "D13", destName: "NEW CARROLLTON", lon: 0, lat: 0, at }, extra);
let sec = 0;
function tick(rec, trains) { sec += 4; return rec.update(trains.map((t) => Object.assign({}, t, { time: "11/28/2026 4:00:" + String(sec).padStart(2, "0") + " PM" })), sec * 1000); }
const kinds = (r) => r.events.map((e) => e.kind).join(",") + " / " + r.intervals.map((i) => i.kind + "=" + i.ms / 1000).join(",");

// 1. Normal stop: between stations -> motion -> stopped -> doors open -> doors close -> gone
{
  const rec = mk(); sec = 0;
  let r = tick(rec, [T("1", null)]); assert.strictEqual(kinds(r), " / ");
  r = tick(rec, [T("1", { station: "C03", track: "1", doors: null, motion: true })]); assert.strictEqual(kinds(r), "arrival / ");
  r = tick(rec, [T("1", { station: "C03", track: "1", doors: null, motion: false })]); assert.strictEqual(kinds(r), "stopped / ");
  r = tick(rec, [T("1", { station: "C03", track: "1", doors: "right", motion: false })]); assert.strictEqual(kinds(r), "doors_open / ");
  r = tick(rec, [T("1", { station: "C03", track: "1", doors: "right", motion: false })]); assert.strictEqual(kinds(r), " / ");
  r = tick(rec, [T("1", { station: "C03", track: "1", doors: null, motion: false })]); assert.strictEqual(kinds(r), "doors_close / dwell=8");
  assert.strictEqual(r.intervals[0].inferred, false);
  r = tick(rec, [T("1", null)]); assert.strictEqual(kinds(r), "departure / platform=20");
  assert.strictEqual(rec.live(sec * 1000).length, 0);
  console.log("1 normal stop        ok");
}

// 2. Missed motion state: between stations -> doors open straight away (stop and motion skipped)
{
  const rec = mk(); sec = 0;
  tick(rec, [T("2", null)]);
  let r = tick(rec, [T("2", { station: "C03", track: "1", doors: "left", motion: false })]);
  assert.strictEqual(kinds(r), "arrival,stopped,doors_open / ");
  r = tick(rec, [T("2", { station: "C03", track: "1", doors: null, motion: true })]);   // doors closed and already moving
  assert.strictEqual(kinds(r), "doors_close / dwell=4");
  r = tick(rec, [T("2", null)]); assert.strictEqual(kinds(r), "departure / platform=8");
  console.log("2 missed motion      ok");
}

// 3. Doors open straight to gone: the close is inferred at the departure poll
{
  const rec = mk(); sec = 0;
  tick(rec, [T("3", { station: "C03", track: "1", doors: null, motion: true })]);
  tick(rec, [T("3", { station: "C03", track: "1", doors: "both", motion: false })]);
  const r = tick(rec, [T("3", null)]);
  assert.strictEqual(kinds(r), "doors_close,departure / dwell=4,platform=8");
  assert.strictEqual(r.intervals[0].inferred, true);
  assert.strictEqual(r.events[0].inferred, true);
  console.log("3 open -> gone       ok");
}

// 4. Train vanishes from the feed while doors are open: departure after VANISH_MS at lastSeen
{
  const rec = mk(); sec = 0;
  tick(rec, [T("4", { station: "C03", track: "1", doors: "left", motion: false })]);
  let r = tick(rec, []); assert.strictEqual(kinds(r), " / ");            // 4 s unseen, not yet
  r = tick(rec, []); r = tick(rec, []); r = tick(rec, []); r = tick(rec, []);  // 20 s unseen
  assert.strictEqual(kinds(r), "doors_close,departure / dwell=0,platform=0");
  assert.strictEqual(r.events[1].vanished, true);
  assert.strictEqual(r.intervals[1].ts, 4000);   // departure stamped at last sighting
  console.log("4 vanished           ok");
}

// 5. Headway: two trains opening doors at the same station/track/line 120 s apart; a third on the other track does not count
{
  const rec = mk(); sec = 0;
  tick(rec, [T("5", { station: "C03", track: "1", doors: "right", motion: false })]);
  tick(rec, [T("5", null)]);
  sec = 116;
  let r = tick(rec, [T("6", { station: "C03", track: "1", doors: "right", motion: false }), T("7", { station: "C03", track: "2", doors: "right", motion: false }, { track: "C2" })]);
  const hw = r.intervals.filter((i) => i.kind === "headway");
  assert.strictEqual(hw.length, 1); assert.strictEqual(hw[0].ms, 116000); assert.strictEqual(hw[0].prevTrainId, "5"); assert.strictEqual(hw[0].trainId, "6");
  // same train reopening its doors is not a headway
  r = tick(rec, [T("6", { station: "C03", track: "1", doors: null, motion: false })]);
  r = tick(rec, [T("6", { station: "C03", track: "1", doors: "right", motion: false })]);
  assert.strictEqual(r.intervals.filter((i) => i.kind === "headway").length, 0);
  console.log("5 headway            ok");
}

// 6. Terminal layover: train arrives at its own destination, sits, changes destination, leaves
{
  const rec = mk(); sec = 0;
  tick(rec, [T("8", { station: "D13", track: "1", doors: null, motion: true }, { track: "D1" })]);
  tick(rec, [T("8", { station: "D13", track: "1", doors: "left", motion: false }, { track: "D1" })]);
  tick(rec, [T("8", { station: "D13", track: "1", doors: "left", motion: false }, { track: "D1", dest: "K08", destName: "VIENNA" })]);
  tick(rec, [T("8", { station: "D13", track: "1", doors: null, motion: false }, { track: "D1", dest: "K08", destName: "VIENNA" })]);
  const r = tick(rec, [T("8", null, { track: "D1", dest: "K08", destName: "VIENNA" })]);
  assert.strictEqual(kinds(r), "departure / platform=16,layover=16");
  assert.strictEqual(r.intervals[1].dest, "K08");
  console.log("6 terminal layover   ok");
}

// 7. Stale feed: GIS timestamps frozen for 3 polls -> updates ignored, no phantom departures
{
  const rec = mk(); sec = 0;
  const frozen = (t) => Object.assign({}, t, { time: "11/28/2026 4:00:04 PM" });
  const same = [frozen(T("9", { station: "C03", track: "1", doors: "right", motion: false }))];
  rec.update(same, 4000);
  let r = rec.update(same, 8000);   // 1st repeat
  r = rec.update(same, 12000);      // 2nd repeat
  assert.strictEqual(r.stale, false);
  r = rec.update(same, 16000);      // 3rd repeat -> stale
  assert.strictEqual(r.stale, true); assert.strictEqual(r.events.length, 0);
  assert.strictEqual(rec.live(16000).length, 1);      // still considered at the platform
  // feed resumes with a new timestamp: processed normally again
  r = rec.update([T("9", null, { time: "11/28/2026 4:00:20 PM" })], 20000);
  assert.strictEqual(r.stale, false); assert.strictEqual(kinds(r), "doors_close,departure / dwell=16,platform=16");
  console.log("7 stale feed         ok");
}

// 8. Jump: seen at one platform, next poll already at another (both events in one poll)
{
  const rec = mk(); sec = 0;
  tick(rec, [T("10", { station: "C03", track: "1", doors: "right", motion: false })]);
  const r = tick(rec, [T("10", { station: "D13", track: "1", doors: null, motion: false }, { track: "D1" })]);
  assert.strictEqual(kinds(r), "doors_close,departure,arrival,stopped / dwell=4,platform=4");
  console.log("8 platform jump      ok");
}

// 9. Live view while doors open
{
  const rec = mk(); sec = 0;
  tick(rec, [T("11", { station: "C03", track: "1", doors: null, motion: false })]);
  tick(rec, [T("11", { station: "C03", track: "1", doors: "left", motion: false })]);
  const l = rec.live(20000);
  assert.strictEqual(l.length, 1); assert.strictEqual(l[0].platformMs, 16000); assert.strictEqual(l[0].doorsMs, 12000); assert.strictEqual(l[0].doorSide, "left");
  console.log("9 live view          ok");
}

console.log("all recorder tests passed");
