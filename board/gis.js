/* Live train positions from WMATA's own GIS server (the layer behind their train map).
   Undocumented, no key, no CORS; it does answer JSONP (callback=), so a static page
   can read it with a <script> tag. It updates every second or two and, unlike the
   developer API, says when a train is standing at a platform and whether its doors
   are open. See GIS-FEED.md. Everything here degrades to nothing if the server goes
   away: the board keeps running on the official predictions alone.
   JSONP transport and DESCRIPTION parsing come from ../common.js (Metro.jsonp,
   Metro.parseDesc), which the board loads without calling Metro.topbar(). */

const Gis = (() => {
  "use strict";

  const QUERY_URL = Metro.GIS + "TRAIN_LOC_WMS_PUB/MapServer/0/query";
  const FIELDS = "ITT,CARNO,TRACKLINE,TRACKNAME,DEST_STATION,DESTSTATIONCODE,DESCRIPTION,DATE_TIME";
  const RADIUS_M = 300;        // nearest two stations sharing a track letter are ~490 m apart
  const POLL_MS = 4000;        // the server updates every 1-2 s; be polite to it
  const TIMEOUT_MS = 8000;

  let timer = null;
  let current = null;           // { station, letters, onUpdate }
  let failures = 0;
  let statusCb = () => {};
  let last = [];
  let busy = false;             // a poll is in flight (visibilitychange must not start a second one)
  let lastKey = "";             // what the board was last told, minus fields that change every poll

  function queryUrl(station) {
    const p = new URLSearchParams({
      where: "1=1",
      geometry: station.x + "," + station.y,
      geometryType: "esriGeometryPoint",
      inSR: "4326",
      distance: String(RADIUS_M),
      units: "esriSRUnit_Meter",
      outFields: FIELDS,
      returnGeometry: "true",
      outSR: "4326",
      f: "json",
    });
    return QUERY_URL + "?" + p.toString();
  }

  async function tick() {
    if (!current || busy) return;
    const mine = current;
    const { station, letters, onUpdate } = mine;
    if (document.hidden) { schedule(); return; }
    busy = true;
    try {
      const data = await Metro.jsonp(queryUrl(station), TIMEOUT_MS);
      if (current !== mine) return;   // stopped or restarted meanwhile; see finally
      if (data.error) throw new Error(data.error.message || "server error");
      const trains = [];
      for (const f of data.features || []) {
        const a = f.attributes;
        const at = Metro.parseDesc(a.DESCRIPTION);
        // A train is "at this platform" when the feed names a main track ("B2", not a
        // crossover code like "CO_D-8") whose line letter matches one of the station's
        // codes (Farragut North is on A tracks, Farragut West 300 m away on C tracks).
        if (!at || !/^[A-N]\d$/.test(a.TRACKNAME || "") || !letters.has(a.TRACKNAME[0])) continue;
        trains.push({
          id: a.ITT,
          cars: a.CARNO,
          line: Metro.GIS_LINE[a.TRACKLINE] || null,
          track: a.TRACKNAME,
          dest: a.DESTSTATIONCODE,
          destName: a.DEST_STATION,
          doors: at.doors,
          manual: at.manual,
          motion: at.motion,
          time: a.DATE_TIME,
          lon: f.geometry && f.geometry.x,
          lat: f.geometry && f.geometry.y,
        });
      }
      failures = 0;
      // Timestamps and coordinates move every poll; only tell the board when
      // something it displays (train, line, cars, destination, track, doors) changed.
      const key = JSON.stringify(trains.map((t) => [t.id, t.line, t.cars, t.dest, t.destName, t.track, t.doors, t.manual, t.motion]));
      last = trains;
      statusCb(describe(trains), false);
      if (key !== lastKey) { lastKey = key; onUpdate(trains); }
    } catch (e) {
      if (current !== mine) return;
      failures++;
      if (last.length) { last = []; lastKey = ""; onUpdate([]); }
      statusCb("live feed: " + e.message + (failures >= 3 ? "  ·  retrying every minute" : ""), true);
    } finally {
      busy = false;
      // start() for another station while this poll was in flight could not poll (busy),
      // so poll it now; otherwise schedule the next poll for whatever is current.
      if (current && current !== mine) tick();
      else schedule();
    }
  }

  function describe(trains) {
    if (!trains.length) return "live feed: no train at platform";
    return "live feed: " + trains.map((t) =>
      (t.line || "--") + " " + t.cars + " " + (t.destName || "?") + " on track " + t.track[1] +
      (t.doors ? ", doors open " + t.doors : t.motion ? ", moving" : ", in station limits")
    ).join("; ");
  }

  function schedule() {
    clearTimeout(timer);
    if (!current) return;
    // Back off hard after repeated failures so a dead server costs nothing.
    timer = setTimeout(tick, failures >= 3 ? 60000 : POLL_MS);
  }

  // Returns true when polling (re)started for a different station.
  function start(station, onUpdate) {
    if (current && current.station === station) { current.onUpdate = onUpdate; return false; }
    stop();
    current = { station, letters: new Set(station.c.map((c) => c[0])), onUpdate };
    failures = 0;
    statusCb("live feed: connecting…", false);
    tick();
    return true;
  }

  function stop() {
    clearTimeout(timer);
    timer = null;
    current = null;
    last = [];
    lastKey = "";
    statusCb("live feed: off", false);
  }

  function onStatus(fn) { statusCb = fn; }

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && current && !busy) { clearTimeout(timer); tick(); }
  });

  return { start, stop, onStatus, parseDesc: Metro.parseDesc, get trains() { return last; }, get active() { return !!current; } };
})();
