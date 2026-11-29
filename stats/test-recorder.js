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
// A train record. `x` is an eastward offset in meters from a fixed point (0 = standing still).
const LON0 = -77.04, LAT0 = 38.9;
const T = (id, at, extra = {}) => Object.assign({ id, cars: 8, line: "OR", track: "C1", dest: "D13", destName: "NEW CARROLLTON",
  lon: LON0 + (extra.x || 0) / (111320 * Math.cos(LAT0 * Math.PI / 180)), lat: LAT0, at }, extra);
let sec = 0;
const stamp = (s) => { const d = new Date(2026, 10, 28, 16, 0, s); return (d.getMonth() + 1) + "/" + d.getDate() + "/" + d.getFullYear() + " " + ((d.getHours() + 11) % 12 + 1) + ":" + String(d.getMinutes()).padStart(2, "0") + ":" + String(d.getSeconds()).padStart(2, "0") + (d.getHours() < 12 ? " AM" : " PM"); };
function tick(rec, trains) { sec += 4; return rec.update(trains.map((t) => Object.assign({}, t, { time: stamp(sec) })), sec * 1000); }
const kinds = (r) => r.events.map((e) => e.kind).join(",") + " / " + r.intervals.map((i) => i.kind + "=" + i.ms / 1000).join(",");
const at = (doors, motion, station = "C03", track = "1") => ({ station, track, doors, motion: !!motion });

// 0. Timestamp parsing covers hour wrap and AM/PM ordering
{
  assert.ok(Recorder.gisMs("11/28/2026 10:00:00 AM") < Recorder.gisMs("11/28/2026 4:00:00 PM"));
  assert.ok(Recorder.gisMs("11/28/2026 11:59:59 PM") < Recorder.gisMs("11/29/2026 12:00:01 AM"));
  assert.strictEqual(Recorder.gisMs(null), 0);
  console.log("0 timestamps         ok");
}

// 1. Normal stop: between stations -> approaching (bare state, still moving) -> standing -> doors open -> close -> gone
{
  const rec = mk(); sec = 0;
  let r = tick(rec, [T("1", null, { x: 400 })]); assert.strictEqual(kinds(r), " / ");
  r = tick(rec, [T("1", at(null, false), { x: 150 })]); assert.strictEqual(kinds(r), "in_limits / ");   // 250 m in 4 s: not a stop
  assert.strictEqual(r.events[0].inferred, false);
  assert.strictEqual(rec.live(sec * 1000)[0].state, "moving");
  r = tick(rec, [T("1", at(null, false), { x: 0 })]); assert.strictEqual(kinds(r), " / ");              // still moving (150 m)
  r = tick(rec, [T("1", at(null, false), { x: 0 })]); assert.strictEqual(kinds(r), "stopped / ");        // same position: standing
  assert.strictEqual(r.events[0].evidence, "position");
  assert.strictEqual(rec.live(sec * 1000)[0].state, "standing");
  r = tick(rec, [T("1", at("right", false), { x: 0 })]); assert.strictEqual(kinds(r), "doors_open / ");
  r = tick(rec, [T("1", at("right", false), { x: 0 })]); assert.strictEqual(kinds(r), " / ");
  r = tick(rec, [T("1", at(null, false), { x: 0 })]); assert.strictEqual(kinds(r), "doors_close / dwell=8");
  assert.strictEqual(r.intervals[0].inferred, false);
  r = tick(rec, [T("1", at(null, true), { x: 60 })]); assert.strictEqual(kinds(r), " / ");               // pulling out
  assert.strictEqual(rec.live(sec * 1000)[0].state, "leaving");
  r = tick(rec, [T("1", null, { x: 400 })]); assert.strictEqual(kinds(r), "departure / limits=28");
  assert.strictEqual(r.intervals[0].stood, true);
  assert.strictEqual(rec.live(sec * 1000).length, 0);
  console.log("1 normal stop        ok");
}

// 2. Bare state while running through: never "stopped", never a dwell, limits interval marked stood=false
{
  const rec = mk(); sec = 0;
  tick(rec, [T("2", null, { x: 600 })]);
  let r = tick(rec, [T("2", at(null, false), { x: 400 })]); assert.strictEqual(kinds(r), "in_limits / ");
  r = tick(rec, [T("2", at(null, false), { x: 250 })]); assert.strictEqual(kinds(r), " / ");
  r = tick(rec, [T("2", at(null, false), { x: 100 })]); assert.strictEqual(kinds(r), " / ");
  r = tick(rec, [T("2", null, { x: -100 })]); assert.strictEqual(kinds(r), "departure / limits=12");
  assert.strictEqual(r.intervals[0].stood, false);
  assert.strictEqual(r.intervals[0].everOpened, false);
  console.log("2 run-through        ok");
}

// 3. Missed states: between stations -> doors open straight away (entry, stop and open in one poll)
{
  const rec = mk(); sec = 0;
  tick(rec, [T("3", null, { x: 300 })]);
  let r = tick(rec, [T("3", at("left", false), { x: 0 })]);
  assert.strictEqual(kinds(r), "in_limits,stopped,doors_open / ");
  assert.strictEqual(r.events[1].evidence, "doors");
  r = tick(rec, [T("3", at(null, true), { x: 30 })]);   // doors closed and already moving
  assert.strictEqual(kinds(r), "doors_close / dwell=4");
  r = tick(rec, [T("3", null, { x: 300 })]); assert.strictEqual(kinds(r), "departure / limits=8");
  console.log("3 missed states      ok");
}

// 4. Doors open straight to gone: the close is inferred at the departure poll
{
  const rec = mk(); sec = 0;
  tick(rec, [T("4", at(null, true), { x: 100 })]);
  tick(rec, [T("4", at("both", false), { x: 0 })]);
  const r = tick(rec, [T("4", null, { x: 400 })]);
  assert.strictEqual(kinds(r), "doors_close,departure / dwell=4,limits=8");
  assert.strictEqual(r.intervals[0].inferred, true);
  assert.strictEqual(r.events[0].inferred, true);
  console.log("4 open -> gone       ok");
}

// 5. Train vanishes from the feed while doors are open: departure after VANISH_MS at lastSeen
{
  const rec = mk(); sec = 0;
  tick(rec, [T("5", at("left", false))]);
  let r = tick(rec, []); assert.strictEqual(kinds(r), " / ");            // 4 s unseen, not yet
  r = tick(rec, []); r = tick(rec, []); r = tick(rec, []); r = tick(rec, []);  // 20 s unseen
  assert.strictEqual(kinds(r), "doors_close,departure / dwell=0,limits=0");
  assert.strictEqual(r.events[1].vanished, true);
  assert.strictEqual(r.intervals[1].ts, 4000);   // departure stamped at last sighting
  console.log("5 vanished           ok");
}

// 6. Headway: two trains opening doors at the same station/track/line 116 s apart; a third on the other track does not count
{
  const rec = mk(); sec = 0;
  tick(rec, [T("6", at("right", false))]);
  tick(rec, [T("6", null, { x: 500 })]);
  sec = 116;
  let r = tick(rec, [T("7", at("right", false)), T("8", at("right", false, "C03", "2"), { track: "C2" })]);
  const hw = r.intervals.filter((i) => i.kind === "headway");
  assert.strictEqual(hw.length, 1); assert.strictEqual(hw[0].ms, 116000); assert.strictEqual(hw[0].prevTrainId, "6"); assert.strictEqual(hw[0].trainId, "7");
  // same train reopening its doors is not a headway
  r = tick(rec, [T("7", at(null, false))]);
  r = tick(rec, [T("7", at("right", false))]);
  assert.strictEqual(r.intervals.filter((i) => i.kind === "headway").length, 0);
  console.log("6 headway            ok");
}

// 7. Headway memory seeded from stored events (after a reload)
{
  const rec = mk(); sec = 0;
  rec.seedOpens([{ ts: 0, trainId: "90", station: "C03", track: "C1", line: "OR" }]);
  const r = tick(rec, [T("91", at("left", false))]);
  const hw = r.intervals.filter((i) => i.kind === "headway");
  assert.strictEqual(hw.length, 1); assert.strictEqual(hw[0].prevTrainId, "90"); assert.strictEqual(hw[0].ms, 4000);
  console.log("7 seeded headway     ok");
}

// 8. Terminal layover: train arrives at its own destination, sits, changes destination, leaves
{
  const rec = mk(); sec = 0;
  tick(rec, [T("9", null, { track: "D1", x: 300 })]);
  tick(rec, [T("9", at(null, true, "D13"), { track: "D1", x: 80 })]);
  tick(rec, [T("9", at("left", false, "D13"), { track: "D1" })]);
  tick(rec, [T("9", at("left", false, "D13"), { track: "D1", dest: "K08", destName: "VIENNA" })]);
  tick(rec, [T("9", at(null, false, "D13"), { track: "D1", dest: "K08", destName: "VIENNA" })]);
  const r = tick(rec, [T("9", null, { track: "D1", dest: "K08", destName: "VIENNA", x: 300 })]);
  assert.strictEqual(kinds(r), "departure / limits=16,layover=16");
  assert.strictEqual(r.intervals[1].dest, "K08");
  assert.strictEqual(r.intervals[1].inferred, false);
  console.log("8 terminal layover   ok");
}

// 9. Stale feed: GIS timestamps frozen for 3 polls -> updates ignored, no phantom departures
{
  const rec = mk(); sec = 0;
  const frozen = (t) => Object.assign({}, t, { time: stamp(4) });
  const same = [frozen(T("10", at("right", false)))];
  rec.update(same, 4000);
  let r = rec.update(same, 8000);   // 1st repeat
  r = rec.update(same, 12000);      // 2nd repeat
  assert.strictEqual(r.stale, false);
  r = rec.update(same, 16000);      // 3rd repeat -> stale
  assert.strictEqual(r.stale, true); assert.strictEqual(r.events.length, 0);
  assert.strictEqual(rec.live(16000).length, 1);      // still considered in limits
  // feed resumes with a new timestamp: processed normally again
  r = rec.update([T("10", null, { time: stamp(20), x: 400 })], 20000);
  assert.strictEqual(r.stale, false); assert.strictEqual(kinds(r), "doors_close,departure / dwell=16,limits=16");
  console.log("9 stale feed         ok");
}

// 10. Jump: seen at one station, next poll already at another (both events in one poll)
{
  const rec = mk(); sec = 0;
  tick(rec, [T("11", at("right", false))]);
  const r = tick(rec, [T("11", at(null, false, "D13"), { track: "D1", x: 5000 })]);
  assert.strictEqual(kinds(r), "doors_close,departure,in_limits / dwell=4,limits=4");
  assert.strictEqual(r.events[1].inferred, true);
  console.log("10 station jump      ok");
}

// 11. Already inside limits on the first poll: entry and limits interval are inferred (entry time unknown)
{
  const rec = mk(); sec = 0;
  let r = tick(rec, [T("12", at("left", false))]);
  assert.strictEqual(kinds(r), "in_limits,stopped,doors_open / ");
  assert.strictEqual(r.events[0].inferred, true);
  assert.strictEqual(rec.live(sec * 1000)[0].entryInferred, true);
  r = tick(rec, [T("12", at(null, false))]);
  r = tick(rec, [T("12", null, { x: 400 })]);
  assert.strictEqual(kinds(r), "departure / limits=8");
  assert.strictEqual(r.intervals[0].inferred, true);
  // a train that arrives later is not inferred
  r = tick(rec, [T("13", null, { x: 400 })]);
  r = tick(rec, [T("13", at(null, true), { x: 100 })]);
  assert.strictEqual(r.events[0].inferred, false);
  console.log("11 first poll        ok");
}

// 12. Repeated fix (same timestamp) says nothing about motion: no "stopped" from it
{
  const rec = mk(); sec = 0;
  tick(rec, [T("14", null, { x: 300 })]);
  tick(rec, [T("14", at(null, false), { x: 100 })]);
  const r = rec.update([Object.assign(T("14", at(null, false), { x: 100 }), { time: stamp(sec) })], sec * 1000 + 4000);   // same GIS time
  assert.strictEqual(kinds(r), " / ");
  assert.strictEqual(rec.live(sec * 1000 + 4000)[0].state, "moving");
  console.log("12 repeated fix      ok");
}

// 13. Live view while doors open
{
  const rec = mk(); sec = 0;
  tick(rec, [T("15", at(null, false))]);
  tick(rec, [T("15", at("left", false))]);
  const l = rec.live(20000);
  assert.strictEqual(l.length, 1); assert.strictEqual(l[0].limitsMs, 16000); assert.strictEqual(l[0].doorsMs, 12000); assert.strictEqual(l[0].doorSide, "left");
  assert.strictEqual(l[0].state, "doors open");
  console.log("13 live view         ok");
}

console.log("all recorder tests passed");
