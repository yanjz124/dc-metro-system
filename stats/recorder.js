/* Pure state machine for the dwell recorder. No DOM, no timers, so node can test it.

   Feed it the normalized GIS train list (Metro.gisTrains()) every poll together with
   the client time, and it returns the events and intervals that poll produced.

   What the feed actually says (measured, see GIS-FEED.md):
   - `at` is null between stations and non-null while a train is within a station's
     limits. The bare state (no doors, no "motion") is NOT a stop: trains carry it
     while approaching and departing at speed. Only open doors, or a position that
     does not move between two fixes, prove the train is standing.
   - Each train's GIS timestamp advances every 2-5 s whether it moves or not, so
     consecutive fixes with advancing timestamps and a position change under 3 m
     mean "standing".

   Per train it tracks: which station limits it is in (station code + track), when it
   entered, its last position fix, whether it has been seen standing, whether its
   doors are open and since when. From that:
     events:    in_limits (entered a station's limits), stopped (first evidence of
                standing: doors open or no movement between fixes), doors_open,
                doors_close, departure (left the limits)
     intervals: dwell   (doors open -> close)
                limits  (entered -> left the station's limits)
                headway (door-open to door-open, same station+track+line)
                layover (time in limits at the train's own terminal)
   A 4 s poll can miss states (doors can open and close between polls, a train can go
   from doors open straight to gone), so every transition is inferred from whatever
   the two observations show, and intervals that had to be closed without seeing the
   closing state are flagged inferred=true. Trains already inside station limits on
   the recorder's first poll get inferred=true on their entry and limits interval,
   since the entry time is unknown. */

const Recorder = (() => {
  "use strict";

  const VANISH_MS = 20000;      // not seen for this long while in limits -> departed
  const FORGET_MS = 15 * 60000; // drop a train's state after this long unseen
  const MAX_HEADWAY_MS = 90 * 60000;
  const STALE_POLLS = 3;        // feed timestamps unchanged this many polls -> stale, ignore
  const STAND_M = 3;            // moved less than this between fixes -> standing
  const MOVE_M = 10;            // moved more than this -> moving again

  // "11/28/2026 3:29:33 PM" -> ms. Falls back to a manual parse when Date.parse declines.
  function gisMs(t) {
    if (!t) return 0;
    const ms = Date.parse(t);
    if (Number.isFinite(ms)) return ms;
    const m = /(\d+)\/(\d+)\/(\d+)\s+(\d+):(\d+):(\d+)\s*(AM|PM)?/i.exec(t);
    if (!m) return 0;
    let h = +m[4];
    if (m[7]) { if (/pm/i.test(m[7]) && h < 12) h += 12; if (/am/i.test(m[7]) && h === 12) h = 0; }
    return new Date(+m[3], +m[1] - 1, +m[2], h, +m[5], +m[6]).getTime();
  }
  function distM(lon1, lat1, lon2, lat2) {
    const kx = 111320 * Math.cos((lat1 + lat2) / 2 * Math.PI / 180);
    return Math.hypot((lon1 - lon2) * kx, (lat1 - lat2) * 110540);
  }

  function create(opts) {
    const resolve = opts.resolve;   // (train) -> { code, name } | null  (which station limits it is in)
    const states = {};              // trainId -> state
    const lastOpen = {};            // station|track|line -> { ts, trainId }
    let lastMaxGis = 0, sameGisPolls = 0, polls = 0;

    function key(code, track, line) { return code + "|" + track + "|" + line; }

    // Seed the headway memory from stored doors_open events, so the first headway
    // after a reload is not lost. events: [{ ts, trainId, station, track, line }]
    function seedOpens(events) {
      for (const e of events) {
        const k = key(e.station, e.track, e.line);
        if (!lastOpen[k] || e.ts > lastOpen[k].ts) lastOpen[k] = { ts: e.ts, trainId: e.trainId };
      }
    }

    function update(trains, now) {
      const events = [], intervals = [];
      const firstPoll = polls === 0;
      polls++;
      // Stale feed: the newest GIS timestamp did not move for several polls.
      let maxGis = 0;
      for (const t of trains) { const ms = gisMs(t.time); if (ms > maxGis) maxGis = ms; }
      if (maxGis && maxGis === lastMaxGis) sameGisPolls++; else sameGisPolls = 0;
      lastMaxGis = maxGis;
      if (sameGisPolls >= STALE_POLLS) return { events, intervals, stale: true };

      const seen = new Set();
      for (const t of trains) {
        if (!t.id) continue;
        seen.add(t.id);
        const here = t.at ? resolve(t) : null;   // { code, name } or null
        const st = states[t.id] || (states[t.id] = { id: t.id, code: null, lastSeen: now, gisTime: null, fix: null, moved: null });
        const base = { trainId: t.id, line: t.line || "--", cars: t.cars, dest: t.dest || null, destName: t.destName || null, gisTime: t.time || null };

        // Movement between this fix and the previous one, only when both have a position
        // and the GIS timestamp advanced (a repeated fix says nothing about motion).
        const fixMs = gisMs(t.time);
        let moved = null;
        if (t.lon != null && t.lat != null && fixMs) {
          if (st.fix && fixMs > st.fix.t) moved = distM(st.fix.lon, st.fix.lat, t.lon, t.lat);
          if (!st.fix || fixMs > st.fix.t) st.fix = { t: fixMs, lon: t.lon, lat: t.lat };
        }
        if (moved != null) st.moved = moved;

        if (st.code && (!here || here.code !== st.code || t.track !== st.track)) {
          // left the previous station's limits (or jumped to another one between polls)
          depart(st, now, events, intervals, !!here, false);
        }
        if (here) {
          if (!st.code) {
            Object.assign(st, { code: here.code, name: here.name, track: t.track, line: t.line || "--", cars: t.cars,
              dest: t.dest || null, destName: t.destName || null, dest0: t.dest || null, arrivedAt: now, entryInferred: firstPoll,
              stoppedAt: null, standing: false, movingAgain: false, doorsOpen: false, doorsOpenAt: null, everOpened: false, doorSide: null, manual: false });
            events.push(Object.assign({ ts: now, kind: "in_limits", station: here.code, stationName: here.name, track: t.track, inferred: firstPoll }, base));
          }
          st.lastSeen = now; st.gisTime = t.time || st.gisTime; st.cars = t.cars; st.line = t.line || st.line;
          if (t.dest) st.dest = t.dest; if (t.destName) st.destName = t.destName;
          const open = !!t.at.doors;
          // Standing: doors open, or no movement between two advancing fixes.
          if (moved != null) st.standing = moved < STAND_M; else if (open) st.standing = true;
          if ((open || (moved != null && moved < STAND_M)) && st.stoppedAt == null) {
            st.stoppedAt = now;
            events.push(Object.assign({ ts: now, kind: "stopped", station: st.code, stationName: st.name, track: st.track, evidence: open ? "doors" : "position" }, base));
          }
          if (!open && st.stoppedAt != null && moved != null && moved >= MOVE_M) st.movingAgain = true;
          if (open && !st.doorsOpen) {
            st.doorsOpen = true; st.doorsOpenAt = now; st.everOpened = true; st.doorSide = t.at.doors; st.manual = !!t.at.manual; st.movingAgain = false;
            events.push(Object.assign({ ts: now, kind: "doors_open", station: st.code, stationName: st.name, track: st.track, side: t.at.doors, manual: !!t.at.manual }, base));
            const k = key(st.code, st.track, st.line);
            const lo = lastOpen[k];
            if (lo && now - lo.ts > 0 && now - lo.ts <= MAX_HEADWAY_MS && lo.trainId !== t.id) {
              intervals.push({ ts: now, kind: "headway", station: st.code, stationName: st.name, track: st.track, line: st.line, ms: now - lo.ts, trainId: t.id, prevTrainId: lo.trainId, inferred: false });
            }
            lastOpen[k] = { ts: now, trainId: t.id };
          } else if (!open && st.doorsOpen) {
            closeDoors(st, now, events, intervals, false, base);
          }
        } else {
          st.lastSeen = now; st.gisTime = t.time || st.gisTime;
        }
      }
      // Trains that vanished from the feed.
      for (const id of Object.keys(states)) {
        const st = states[id];
        if (seen.has(id)) continue;
        if (st.code && now - st.lastSeen >= VANISH_MS) depart(st, st.lastSeen, events, intervals, false, true);
        if (now - st.lastSeen >= FORGET_MS) delete states[id];
      }
      return { events, intervals, stale: false };
    }

    function closeDoors(st, now, events, intervals, inferred, base) {
      base = base || { trainId: st.id, line: st.line, cars: st.cars, dest: st.dest, destName: st.destName, gisTime: st.gisTime };
      st.doorsOpen = false;
      events.push(Object.assign({ ts: now, kind: "doors_close", station: st.code, stationName: st.name, track: st.track, inferred }, base));
      intervals.push({ ts: now, kind: "dwell", station: st.code, stationName: st.name, track: st.track, line: st.line, ms: now - st.doorsOpenAt, trainId: st.id, cars: st.cars, dest: st.dest, inferred });
      st.doorsClosedAt = now;
    }

    function depart(st, now, events, intervals, jumped, vanished) {
      const base = { trainId: st.id, line: st.line, cars: st.cars, dest: st.dest, destName: st.destName, gisTime: st.gisTime };
      if (st.doorsOpen) closeDoors(st, now, events, intervals, true, base);
      const inferred = !!(jumped || vanished || st.entryInferred);
      events.push(Object.assign({ ts: now, kind: "departure", station: st.code, stationName: st.name, track: st.track, inferred: !!(jumped || vanished), vanished: !!vanished }, base));
      const limits = now - st.arrivedAt;
      intervals.push({ ts: now, kind: "limits", station: st.code, stationName: st.name, track: st.track, line: st.line, ms: limits, trainId: st.id, cars: st.cars, dest: st.dest, everOpened: st.everOpened, stood: st.stoppedAt != null, inferred });
      // Terminal layover: the train's destination is this station, or it changed destination while here.
      const stationCodes = opts.codesOf ? opts.codesOf(st.code) : [st.code];
      const atTerminal = (st.dest && stationCodes.includes(st.dest)) || (st.dest0 && stationCodes.includes(st.dest0)) || (st.dest0 && st.dest && st.dest0 !== st.dest);
      if (atTerminal) intervals.push({ ts: now, kind: "layover", station: st.code, stationName: st.name, track: st.track, line: st.line, ms: limits, trainId: st.id, cars: st.cars, dest: st.dest, inferred });
      st.code = null; st.doorsOpen = false; st.everOpened = false; st.dest0 = null; st.stoppedAt = null; st.standing = false; st.movingAgain = false; st.entryInferred = false;
    }

    function live(now) {
      const out = [];
      for (const st of Object.values(states)) {
        if (!st.code) continue;
        const state = st.doorsOpen ? "doors open" : st.standing ? "standing" : st.movingAgain ? "leaving" : st.moved != null && st.moved >= STAND_M ? "moving" : "in limits";
        out.push({ id: st.id, line: st.line, cars: st.cars, station: st.code, stationName: st.name, track: st.track, dest: st.dest, destName: st.destName,
          arrivedAt: st.arrivedAt, entryInferred: !!st.entryInferred, state, stopped: st.stoppedAt != null, doorsOpen: st.doorsOpen, doorsOpenAt: st.doorsOpenAt, doorSide: st.doorSide, everOpened: st.everOpened,
          limitsMs: now - st.arrivedAt, doorsMs: st.doorsOpen ? now - st.doorsOpenAt : null, lastSeen: st.lastSeen });
      }
      return out;
    }

    function reset() {
      for (const k of Object.keys(states)) delete states[k];
      for (const k of Object.keys(lastOpen)) delete lastOpen[k];
      lastMaxGis = 0; sameGisPolls = 0; polls = 0;
    }

    return { update, live, reset, seedOpens, _states: states };
  }

  return { create, gisMs, distM, VANISH_MS, FORGET_MS, MAX_HEADWAY_MS, STAND_M, MOVE_M };
})();

if (typeof module !== "undefined") module.exports = Recorder;
