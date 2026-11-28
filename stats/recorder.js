/* Pure state machine for the dwell recorder. No DOM, no timers, so node can test it.

   Feed it the normalised GIS train list (Metro.gisTrains()) every poll together with
   the client time, and it returns the events and intervals that poll produced.

   Per train it tracks: at which platform it is (station code + track), when it got
   there, whether its doors are open and since when. From that:
     events:    arrival, stopped, doors_open, doors_close, departure
     intervals: dwell (doors open -> close), platform (arrival -> departure),
                headway (door-open to door-open, same station+track+line),
                layover (platform time at the train's own terminal)
   A 4 s poll can miss states (a train can go from "motion" to "doors open" between
   polls, or from doors open straight to gone), so every transition is inferred from
   whatever the two observations show, and intervals that had to be closed without
   seeing the closing state are flagged inferred=true. */

const Recorder = (() => {
  "use strict";

  const VANISH_MS = 20000;      // not seen for this long while at a platform -> departed
  const FORGET_MS = 15 * 60000; // drop a train's state after this long unseen
  const MAX_HEADWAY_MS = 90 * 60000;
  const STALE_POLLS = 3;        // feed timestamps unchanged this many polls -> stale, ignore

  function create(opts) {
    const resolve = opts.resolve;   // (train) -> { code, name } | null  (which platform it is at)
    const states = {};              // trainId -> state
    const lastOpen = {};            // station|track|line -> { ts, trainId }
    let lastMaxGis = null, sameGisPolls = 0;

    function key(code, track, line) { return code + "|" + track + "|" + line; }

    function update(trains, now) {
      const events = [], intervals = [];
      // Stale feed: the newest GIS timestamp did not move for several polls.
      let maxGis = null;
      for (const t of trains) if (t.time && (!maxGis || t.time > maxGis)) maxGis = t.time;
      if (maxGis && maxGis === lastMaxGis) sameGisPolls++; else sameGisPolls = 0;
      lastMaxGis = maxGis;
      if (sameGisPolls >= STALE_POLLS) return { events, intervals, stale: true };

      const seen = new Set();
      for (const t of trains) {
        if (!t.id) continue;
        seen.add(t.id);
        const here = t.at ? resolve(t) : null;   // { code, name } or null
        const prev = states[t.id];
        const base = { trainId: t.id, line: t.line || "--", cars: t.cars, dest: t.dest || null, destName: t.destName || null, gisTime: t.time || null };

        if (prev && prev.code && (!here || here.code !== prev.code || t.track !== prev.track)) {
          // left the previous platform (or jumped to another one between polls)
          depart(prev, now, events, intervals, !here ? false : true);
        }
        if (here) {
          let st = states[t.id];
          if (!st || !st.code) {
            st = states[t.id] = Object.assign({ id: t.id, code: here.code, name: here.name, track: t.track, line: t.line || "--", cars: t.cars,
              dest: t.dest || null, destName: t.destName || null, dest0: t.dest || null, arrivedAt: now, arrivedMoving: !!t.at.motion,
              stoppedAt: t.at.motion ? null : now, doorsOpen: false, doorsOpenAt: null, everOpened: false, lastSeen: now, gisTime: t.time || null }, {});
            events.push(Object.assign({ ts: now, kind: "arrival", station: here.code, stationName: here.name, track: t.track, moving: !!t.at.motion }, base));
            if (!t.at.motion) events.push(Object.assign({ ts: now, kind: "stopped", station: here.code, stationName: here.name, track: t.track }, base));
          } else if (st.stoppedAt == null && !t.at.motion) {
            st.stoppedAt = now;
            events.push(Object.assign({ ts: now, kind: "stopped", station: st.code, stationName: st.name, track: st.track }, base));
          }
          st.lastSeen = now; st.gisTime = t.time || st.gisTime; st.cars = t.cars; st.line = t.line || st.line;
          if (t.dest) st.dest = t.dest; if (t.destName) st.destName = t.destName;
          const open = !!t.at.doors;
          if (open && !st.doorsOpen) {
            st.doorsOpen = true; st.doorsOpenAt = now; st.everOpened = true; st.doorSide = t.at.doors; st.manual = !!t.at.manual;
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
        } else if (prev) {
          prev.lastSeen = now; prev.gisTime = t.time || prev.gisTime;
          if (!prev.code) { /* between stations, nothing to do */ }
        } else {
          states[t.id] = { id: t.id, code: null, lastSeen: now, gisTime: t.time || null };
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
      events.push(Object.assign({ ts: now, kind: "departure", station: st.code, stationName: st.name, track: st.track, inferred: !!(jumped || vanished), vanished: !!vanished }, base));
      const platform = now - st.arrivedAt;
      intervals.push({ ts: now, kind: "platform", station: st.code, stationName: st.name, track: st.track, line: st.line, ms: platform, trainId: st.id, cars: st.cars, dest: st.dest, everOpened: st.everOpened, inferred: !!(jumped || vanished) });
      // Terminal layover: the train's destination is this station, or it changed destination while here.
      const stationCodes = opts.codesOf ? opts.codesOf(st.code) : [st.code];
      const atTerminal = (st.dest && stationCodes.includes(st.dest)) || (st.dest0 && stationCodes.includes(st.dest0)) || (st.dest0 && st.dest && st.dest0 !== st.dest);
      if (atTerminal) intervals.push({ ts: now, kind: "layover", station: st.code, stationName: st.name, track: st.track, line: st.line, ms: platform, trainId: st.id, cars: st.cars, dest: st.dest, inferred: !!(jumped || vanished) });
      st.code = null; st.doorsOpen = false; st.everOpened = false; st.dest0 = null;
    }

    function live(now) {
      const out = [];
      for (const st of Object.values(states)) {
        if (!st.code) continue;
        out.push({ id: st.id, line: st.line, cars: st.cars, station: st.code, stationName: st.name, track: st.track, dest: st.dest, destName: st.destName,
          arrivedAt: st.arrivedAt, stopped: st.stoppedAt != null, doorsOpen: st.doorsOpen, doorsOpenAt: st.doorsOpenAt, doorSide: st.doorSide, everOpened: st.everOpened,
          platformMs: now - st.arrivedAt, doorsMs: st.doorsOpen ? now - st.doorsOpenAt : null, lastSeen: st.lastSeen });
      }
      return out;
    }

    function reset() { for (const k of Object.keys(states)) delete states[k]; for (const k of Object.keys(lastOpen)) delete lastOpen[k]; lastMaxGis = null; sameGisPolls = 0; }

    return { update, live, reset, _states: states };
  }

  return { create, VANISH_MS, FORGET_MS, MAX_HEADWAY_MS };
})();

if (typeof module !== "undefined") module.exports = Recorder;
