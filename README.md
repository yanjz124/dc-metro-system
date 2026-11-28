# Metro System

Live views of Washington's Metrorail built only on what WMATA publishes: the
[developer API](https://developer.wmata.com/) and the GIS server behind WMATA's
own train map. Pure static HTML, CSS and JavaScript on GitHub Pages: no backend,
no account, nothing to deploy.

Live: https://yanjz124.github.io/metro-board/

| Page | What it is |
| --- | --- |
| [`/`](https://yanjz124.github.io/metro-board/) | Hub: feed status, current rail incidents, entrances to everything below |
| [`/board/`](https://yanjz124.github.io/metro-board/board/) | The platform arrival sign, full screen (details below) |
| [`/map/`](https://yanjz124.github.io/metro-board/map/) | Every train on the real track geometry over OpenStreetMap (or Esri dark gray, or no base map), moving every few seconds, with door state; crossovers, pockets and yards |
| [`/diagram/`](https://yanjz124.github.io/metro-board/diagram/) | Control-room track diagram: lines as two tracks of circuits, stations, interlockings, occupied circuits lit |
| [`/bus/`](https://yanjz124.github.io/metro-board/bus/) | Bus bays at a rail station with next departures and the buses approaching |
| [`/stats/`](https://yanjz124.github.io/metro-board/stats/) | Records door open/close times while open; dwell times, headways and terminal layovers |
| [`/stations/`](https://yanjz124.github.io/metro-board/stations/) | Station reference: platform plan, entrances with elevator/escalator access, address, bus bays |

How it stays front-end only: the official API sends CORS headers, and the GIS
server, which does not, answers JSONP (`callback=`), so a `<script>` tag reads it
with no proxy. Static reference data (track model, circuits, routes, entrances,
platforms, bus stops) lives in `data/` and is regenerated from the same sources.
Every page shares `common.js` (API key, JSONP, data loading, station list, top
bar) and `common.css`.

## API key and rate limits

Pages use WMATA's shared public demo key unless you add your own on any page
(the key button in the top bar, or the board's settings). A free key on the
default tier allows 10 calls/s and 50,000 calls/day; the whole site open all day
uses well under 20,000, so Tier 4 is never needed. The demo key is shared by
everyone and returns 429 under load, which the pages ride out by keeping their
last data. The bus page benefits most from a personal key (one call per bay).

## The platform sign (`/board/`)

The window is the sign. There is no bezel, no caption and no status text on the
board; everything else lives in the settings panel. Put it full screen on a 16:9
monitor and it is laid out like the real screen: header bar at the top, five rows,
a row's worth of margin at the bottom.

Two looks are included:

- **LCD** replicates the current full-colour screens: blue header bar, coloured line
  bullets (the Red Line as a single `R`, the others as `GR`, `YL`, `OR`, `BL`, `SV`),
  green digit for 8-car trains, white Helvetica text on dark navy. Colours were
  sampled from photographs of the real screens.
- **LED** replicates the classic three-row dot-matrix signs: red `LN CAR DEST MIN`
  header, amber rows, eight-character destinations such as `NewCrltn` and
  `SilvrSpg`, drawn dot by dot on a canvas with a 5x7 matrix font.

## Use it

Press **S** (or move the mouse and click the gear) to open settings: station,
level (at the four two-level transfer stations: Metro Center, Gallery Place,
L'Enfant Plaza and Fort Totten), one platform or both, look, rows and your API
key. A two-level station with both levels and both platforms selected shows four
boards, one per platform track, exactly as the station has four signs. **F** toggles fullscreen. The
cursor and gear hide after three seconds of no mouse movement.

Settings are saved in the browser and mirrored in the URL, so a station can be
bookmarked directly (old links to the site root with `?station=` redirect here):

```
?station=A01                Metro Center, all four platforms stacked (two levels)
?station=B10&group=mix      Wheaton, both tracks in one list, like an island-platform sign
?station=A01&level=C01      Metro Center, lower level (Blue/Orange/Silver) only
?station=B10&group=1        Wheaton, platform 1 only, fills the screen
?station=C01&theme=led      Metro Center lower level, classic LED sign
?station=E05&rows=8         Georgia Ave-Petworth, 8 rows per board
?station=C03&live=off       Farragut West, predictions only (no GIS door cue)
```

## Live door cue

The official predictions refresh every 20 seconds, so a train can open its doors
well before the sign says `BRD`. WMATA's own train map runs on an undocumented
ArcGIS layer that updates every second or two and reports, for every train standing
at a platform, which track it is on and whether its doors are open (see
[GIS-FEED.md](GIS-FEED.md)). The board reads that layer every 4 seconds for the
selected station and promotes the matching row the way the real sign would:

- doors open at the platform → `BRD`
- pulling in with 1 minute or `ARR` showing → `ARR`
- stopped at the platform with `ARR` showing → `BRD`

Rows are only ever promoted, never invented or removed, and the cue can be turned
off in the settings panel. The layer has no CORS header, so it is read with JSONP;
if it disappears the board carries on with the predictions alone. Trains are tied
to the station by position (within 300 m) and by track letter, which keeps
Farragut North and Farragut West, 300 m apart on different tracks, separate.

## API key

By default the page uses the shared demo key that WMATA publishes on its developer
portal. It is shared with everyone and rate limited, so the board can occasionally
miss a refresh (the panel shows the error; the board keeps the last data). For a
reliable board, get a free key at [developer.wmata.com](https://developer.wmata.com/)
and paste it into the settings panel. It is stored only in your browser's
localStorage and sent only to `api.wmata.com`.

## Physical LED board

Every refresh also produces a frame for a hardware sign: the classic three-row dot
grid (117 x 38 dots, four-colour palette) plus the text rows. It can go out over a
WebSocket as JSON or over Web Serial as a small binary packet, or be read in-page
with `MetroBoard.onFrame(fn)`. See [HARDWARE.md](HARDWARE.md).

## What is and is not replicated

- Line bullet, car count (green for 8-car trains), destination and minutes come
  straight from the `GetPrediction` endpoint, including the `ARR` and `BRD` states.
- Trains are split by the API's `Group` field, which is the platform side. A real
  sign over an island platform lists both tracks in one list sorted by time, which
  is the `mix` mode; the stacked two-sign layout is a convenience for a monitor.
- The API spells the same terminal several ways (`Shady Grove`, `Shady Grv`,
  `SHADY GROVE`), so destinations are normalised to the spelling the signs use.
- `BRD` and `ARR` arrive within seconds when the live door cue is on, from WMATA's
  GIS feed; otherwise at the next 20 s prediction poll.
- The crowding icons on the newer LCD signs are not available from the public API,
  so they are omitted. The LED look never had them.
- The typeface on the real screens is Helvetica Bold, WMATA's standard signage
  face. The page asks for Helvetica Neue, then Helvetica, then Arial, so on Windows
  you get Arial Bold, which differs in small details (the leg of the R, the 1).

## Files

| File | Purpose |
| --- | --- |
| `index.html` | Hub page |
| `common.js`, `common.css` | Shared helpers and look for every page except the board |
| `stations.js` | Station list from the Rail Station Information API, paired platforms merged, with coordinates and lines per level |
| `data/tracks.json` | 1,299 track segments from the GIS track model (type, nodes, chain markers, simplified geometry) |
| `data/circuits.json`, `data/routes.json` | Official TrackCircuits graph and StandardRoutes, compacted |
| `data/platforms.json`, `data/entrances.json`, `data/busstops.json`, `data/stations-gis.json` | GIS reference layers |
| `board/` | The sign: `index.html`, `style.css`, `app.js`, `led.js`, `ledfont.js`, `hardware.js`, `gis.js` |
| `map/`, `diagram/`, `bus/`, `stats/`, `stations/` | One page each, self-contained apart from the shared files |

To regenerate `stations.js` after WMATA adds a station, fetch
`https://api.wmata.com/Rail.svc/json/jStations` and merge entries whose
`StationTogether1` points at each other.

Not affiliated with WMATA.
