# DC Metro System

Live views of Washington's Metrorail, built only on what WMATA publishes: the
[developer API](https://developer.wmata.com/) and the ArcGIS server behind
WMATA's own train map. Pure static HTML, CSS and JavaScript on GitHub Pages:
no backend, no build step, no account.

**Live: https://yanjz124.github.io/dc-metro-system/**

| Page | What it is |
| --- | --- |
| [Hub](https://yanjz124.github.io/dc-metro-system/) | Feed status, current rail incidents, entrances to everything below |
| [Platform sign](https://yanjz124.github.io/dc-metro-system/board/) | The arrival sign on the platform, replicated full screen: current LCD look or the classic LED dot matrix. Reacts the second a train opens its doors. Can drive a physical LED board |
| [Live map](https://yanjz124.github.io/dc-metro-system/map/) | Every train on WMATA's real track geometry over OpenStreetMap (or Esri dark gray, or none), animated between 3 s polls, with door state, derived speed, circuit and run number; crossovers, pocket tracks and yards called out |
| [Track diagram](https://yanjz124.github.io/dc-metro-system/diagram/) | Control-room schematic: each line as two tracks of track circuits, stations, interlockings, crossovers, and the circuits occupied right now |
| [Bus bays](https://yanjz124.github.io/dc-metro-system/bus/) | The bus side of a rail station: every bay with its next departures and the buses approaching |
| [Dwell & headways](https://yanjz124.github.io/dc-metro-system/stats/) | Records door open and close times while open and turns them into dwell times, headways and terminal layovers. Numbers WMATA does not publish |
| [Stations](https://yanjz124.github.io/dc-metro-system/stations/) | Platform plan, entrances with elevator and escalator access, address, above or below ground, bus bays |

Started as a replica of one platform sign (the `board/` page) and grew into the
rest once it turned out how much the feeds contain. Not affiliated with WMATA.

## How it stays front-end only

- The official API sends CORS headers, so pages call it directly with an `api_key`.
- WMATA's GIS server does not send CORS headers, but it answers JSONP (`callback=`),
  so a `<script>` tag reads it with no proxy. It is undocumented and could change;
  every page degrades to the official API or to its last data when it fails.
  What is on that server, and which page uses which layer, is in [GIS-FEED.md](GIS-FEED.md).
- Reference data that rarely changes (the track model, track circuits, standard
  routes, platforms, entrances, bus stops at stations) is exported once into
  `data/` so pages load instantly and the live servers only carry live traffic.
- Base map tiles come from OpenStreetMap or Esri, both free with attribution and
  no key. Nothing is fetched unless a base map is selected (OSM is the default).

## Use your own API key (recommended)

Without a key of your own, every page uses WMATA's shared public demo key. It is
shared by everyone on the internet and rate limited as a whole, so pages can
stall on 429 errors or sit on stale data at busy times. A personal key is free
and takes about two minutes:

1. Sign up at https://developer.wmata.com/signup/.
2. Open **Products**, choose **Default Tier** and click **Subscribe**. The
   default tier allows 10 calls per second and 50,000 per day; the whole site
   open all day uses well under 20,000, so the higher tier is never needed.
3. Open your **Profile**, find the subscription and click **Show** next to
   **Primary key**.
4. On any page of the site click the amber **add your API key** button in the
   top bar (or the banner on the hub), paste the key and save.

The key is stored only in your browser's localStorage and is sent only to
`api.wmata.com`. The top-bar button turns to "key: yours" on every page. Saving
an empty box returns to the demo key. The bus page benefits most (one call per
bay); the board, map and diagram also poll the official API.

## The platform sign (`/board/`)

The window is the sign: no bezel, no caption, no status text on the board.
Full screen on a 16:9 monitor it is laid out like the real screen: header bar,
five rows, a row's worth of margin at the bottom. Two looks:

- **LCD** replicates the current full-color screens: blue header bar, colored
  line bullets (the Red Line as a single `R`, the others as `GR`, `YL`, `OR`,
  `BL`, `SV`), green digit for 8-car trains, white Helvetica text on dark navy.
  Colors were sampled from photographs of the real screens.
- **LED** replicates the classic three-row dot-matrix signs: red `LN CAR DEST MIN`
  header, amber rows, eight-character destinations such as `NewCrltn` and
  `SilvrSpg`, drawn dot by dot on a canvas with a 5x7 matrix font.

Press **S** (or move the mouse and click the gear) for settings: station, level
(at the four two-level transfer stations: Metro Center, Gallery Place, L'Enfant
Plaza, Fort Totten), platform (one platform is the default, so the window is one
sign; both stacked, or one list as on an island platform), look, rows, the live
door cue and the hardware output. The API key is shared with the other pages
and set from the hub. **F** toggles fullscreen. The cursor and gear hide after
three seconds. Settings are saved in the browser and mirrored in the URL:

```
?station=B10                Wheaton, platform 1 (the default: one sign)
?station=B10&group=2        Wheaton, platform 2
?station=B10&group=all      Wheaton, both platforms, one sign each, stacked
?station=B10&group=mix      Wheaton, both tracks in one list, like an island-platform sign
?station=A01                Metro Center, upper level (Red), platform 1
?station=A01&level=C01      Metro Center, lower level (Blue/Orange/Silver)
?station=A01&level=all&group=all   Metro Center, all four platforms stacked
?station=C01&theme=led      Metro Center lower level, classic LED sign
?station=E05&rows=8         Georgia Ave-Petworth, 8 rows per board
?station=C03&live=off       Farragut West, predictions only (no GIS door cue)
```

**Live door cue.** The official predictions refresh every 20 s, so a train can
open its doors well before the sign says `BRD`. The board also reads the GIS
train layer every 4 s for the selected station and promotes the matching row the
way the real sign would: doors open at the platform → `BRD`; within the station's
limits with 1 min showing → `ARR`. The feed's bare "at station" state is not a
stop (trains carry it while approaching at speed), so only open doors ever mean
`BRD`, which then sticks until the train leaves. Rows are only ever promoted,
never invented or removed. A hidden tab stops both polls and refreshes the
moment it is shown again.

**Physical LED board.** Every refresh, and every door-cue change, produces a
frame for a hardware sign: the classic three-row dot grid (117 x 38 dots,
four-color palette) plus the text rows, over a WebSocket as JSON, over Web
Serial as a small binary packet, or in-page with `MetroBoard.onFrame(fn)`.
See [HARDWARE.md](HARDWARE.md).

**What is and is not replicated.** Line, car count, destination and minutes come
from the predictions, including `ARR` and `BRD`. Trains are split by the API's
`Group` field (platform side) and, at two-level stations, by level; one
platform is shown by default. The API
spells terminals several ways (`Shady Grove`, `Shady Grv`, `SHADY GROVE`), so
destinations are shown exactly as the feed's `Destination` field, which WMATA
documents as what the signs display: the short form en route (`New Crlton`) and
the full name in capitals at a terminal (`NEW CARROLLTON`). When every train at
the platform is a departure (all capitals, the feed's own signal for a terminal),
the board switches to the terminal screen: four centered lines (`ORANGE LINE /
NEW CARROLLTON / LEAVING / 15 MINUTES`) on black with the line bullet and an
alert band showing the current rail alert for those lines. The crowding icons on the
newer screens are not in any public feed, so they are omitted. The typeface on
the real screens is Helvetica Bold; the page falls back to Arial Bold on
Windows, which differs in small details.

## The other pages, briefly

- **Live map.** Tracks are the GIS track model (1,299 segments: main tracks
  colored by service line, crossovers and pockets light gray, yards dim gray),
  projected to Web Mercator so tiles line up. Trains are snapped to the nearest
  segment with a matching track code, which is how the "off the main line" list
  catches single-tracking and yard moves. Speed is not published: GIS positions
  step one track circuit at a time, so it is averaged over at least 25 s of
  circuit moves within the last minute, shown as "measuring" until then, and
  trains glide at that speed between fixes. Circuit, run number and seconds at location come
  from the official Train Positions feed joined on the train id. A train's line
  color changes only after the feed reports the new value in two consecutive
  polls, because run reassignments toggle briefly. Non-revenue trains are violet.
- **Track diagram.** Built from the official Standard Routes (ordered circuits
  per line and track, with station codes) and the Track Circuits graph (3,345
  circuits with neighbors; a circuit with two neighbors on one side is a
  switch). Crossover circuits themselves are not published, so paired switch
  stubs on track 1 and 2 are drawn as a crossover. Positions every 10 s, GIS
  door state every 4 s, incidents every 60 s. `?line=RD` or `?station=B01`.
- **Bus bays.** Stops at rail stations come from the GIS bus-stop layer joined
  to stations by position; departures from the NextBus predictions endpoint,
  one call per bay every 30 s; approaching buses from the GIS bus layer, which is
  the least reliable feed here.
- **Dwell & headways.** A state machine per train over the GIS `DESCRIPTION`
  field and position: entered station limits, stopped (only on evidence: doors
  open or no movement between fixes), doors open, doors closed, left station
  limits. Dwell is doors open to closed; "time in limits" is entry to exit and
  includes the approach and pull-out. Persisted to IndexedDB, records only
  while the tab is open, exports to CSV.
- **Stations.** Platform polygons, entrances and bus bays from GIS; a plan
  drawn in SVG over dimmed OpenStreetMap tiles (Web Mercator, so they line up);
  links into the live pages.

## Files

| File | Purpose |
| --- | --- |
| `index.html` | Hub page |
| `common.js`, `common.css` | Shared helpers (API key, JSONP with a concurrency cap, GIS queries, data loading, station list, top bar, projections) and look |
| `stations.js` | Station list from the Rail Station Information API, paired platforms merged, with coordinates and lines per level |
| `data/tracks.json` | GIS track model, simplified to ~0.4 m (type, nodes, chain markers, geometry) |
| `data/circuits.json`, `data/routes.json` | Official Track Circuits graph and Standard Routes, compacted |
| `data/platforms.json`, `data/entrances.json`, `data/busstops.json`, `data/stations-gis.json` | GIS reference layers |
| `board/` | The sign: `index.html`, `style.css`, `app.js`, `led.js`, `ledfont.js`, `hardware.js`, `gis.js` (uses `common.js` for JSONP and `DESCRIPTION` parsing, but not its top bar); `test-board.js` is a Node harness (`node board/test-board.js`) |
| `map/`, `diagram/`, `bus/`, `stats/`, `stations/` | One page each, self-contained apart from the shared files |
| `GIS-FEED.md` | What is on WMATA's GIS server and how each page uses it |
| `HARDWARE.md` | Frame formats for a physical LED board |

## Phones and tablets

Every page lays out for a phone (the top bar wraps, panels stack or start
collapsed, tables scroll inside their cards). Keyboard shortcuts have touch
equivalents: the board's gear (tap the screen to show it) and its Full screen
button, the map's buttons at the left and pinch/drag, the diagram's zoom and
full-screen buttons, the bus board's full-screen button. iPhone Safari has no
page full-screen API, so for a true full-screen sign use Share, **Add to Home
Screen**, and open it from the icon; the site ships a web app manifest so it
launches without browser chrome. Android Chrome supports the buttons directly.

## Deploying a change

GitHub Pages caches each file for 10 minutes independently, so a browser can
pair a fresh page with a stale script. Every page references its scripts and
stylesheets with a `?v=` stamp; run `python bump-assets.py` before committing a
change to any `.js` or `.css` file so the stamp moves with it.

## Running locally

Any static file server works, for example from the repository root:

```
python -m http.server 8765
```

then open `http://127.0.0.1:8765/`. Web Serial (for the hardware board) needs
`https://` or `localhost`.

To refresh the reference data: `stations.js` comes from
`https://api.wmata.com/Rail.svc/json/jStations` (merge entries whose
`StationTogether1` point at each other, add `cl`, `x`, `y`); `data/circuits.json`
and `data/routes.json` from the Train Positions API's `TrackCircuits` and
`StandardRoutes`; the rest from the GIS layers named in `GIS-FEED.md`.

## History

The repository was `metro-board` while it was only the platform sign; it was
renamed `dc-metro-system` when the hub and the other pages arrived.
