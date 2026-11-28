# Metro Board

A replica of the WMATA Metrorail platform arrival sign, driven by the live
[WMATA API](https://developer.wmata.com/). Pure static HTML, CSS and JavaScript,
so it runs straight from GitHub Pages with no backend.

Live: https://yanjz124.github.io/metro-board/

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
bookmarked directly:

```
?station=A01                Metro Center, all four platforms stacked (two levels)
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
- Trains are split by the API's `Group` field, which is the platform side.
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

| File          | Purpose                                                   |
| ------------- | --------------------------------------------------------- |
| `index.html`  | Page shell and settings panel                             |
| `style.css`   | Sign geometry and colours                                 |
| `app.js`      | Fetch, render, settings, keyboard, frame publishing       |
| `led.js`      | Dot-grid layout and canvas renderer for the LED look      |
| `ledfont.js`  | 5x7 dot-matrix font                                       |
| `hardware.js` | WebSocket / Web Serial / in-page frame output             |
| `gis.js`      | JSONP poller for WMATA's live GIS train layer (door-state cue) |
| `stations.js` | Station list from the Rail Station Information API, with paired platforms merged, plus coordinates |

To regenerate `stations.js` after WMATA adds a station, fetch
`https://api.wmata.com/Rail.svc/json/jStations` and merge entries whose
`StationTogether1` points at each other.

Not affiliated with WMATA.
