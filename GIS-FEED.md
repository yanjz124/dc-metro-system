# WMATA's undocumented GIS server

Probed 28 Nov 2026. This is the ArcGIS server behind WMATA's own live train map.
It is not part of the developer API, needs no key, and could change or disappear
at any time. Base URL:

```
https://gisservices.wmata.com/gisservices/rest/services/Public/
```

39 public services. The interesting ones:

| Service | What it is | Live? |
| --- | --- | --- |
| `TRAIN_LOC_WMS_PUB/MapServer/0` | Every revenue train: position, line, cars, destination, track, door state | yes, ~every second |
| `BUS_LOC_WMS/MapServer/0` | Every bus: position, speed, heading, route, trip, current and next stop | yes |
| `Track_Base_WMS/MapServer/1` | 1,299 track segments with chain markers, switches, direction, service lines | static |
| `Radio_Map_WMS_PRO/MapServer/3` | 123 platform polygons | static |
| `Metrorail_Stations/FeatureServer/0` | 98 stations with codes, coordinates, above/below ground | static |
| `MBSI_MAP_WMS/MapServer/0` | 276 station entrances with access type and lines served | static |
| `WMATA_BS_RS_WMS/MapServer/3` | 499 bus bays at rail stations | static |
| `RAIL_RIDERSHIP/MapServer/0,1` | Per-station entries and exits (values were null when probed) | unclear |
| `HexLayer`, `Walksheds_SmartTOD`, `HalfMileBuffer` | Development and walkshed polygons around stations | static |

## Train locations

```
TRAIN_LOC_WMS_PUB/MapServer/0/query?where=1%3D1&outFields=*&outSR=4326&f=json
```

89 trains when probed (88 revenue, 1 non-revenue). Fields:

| Field | Example | Notes |
| --- | --- | --- |
| `ITT` | `336` | Train id, stable across pulls, same as the official TrainPositions `TrainId` |
| `DATE_TIME` | `11/28/2026 3:29:33 PM` | Eastern, string |
| `CARNO` | `8` | 6, 8, occasionally 4 |
| `TRACKLINE` | `Red` | Red, Orange, Yellow, Green, Blue, Silver, Non-revenue |
| `TRACKNAME` | `B2` | Track code: line letter + track number |
| `DEST_STATION` / `DESTSTATIONCODE` | `GLENMONT` / `B11` | Null / `D99` for no-passenger moves |
| `DIRECTION` | `156.0` | Compass heading in degrees |
| `TRIP_DIRECTION` | `1` or `2` | Same sense as the official API's DirectionNum |
| `DESCRIPTION` | `Farragut West- Track 1;  Doors open right` | See below |
| geometry | `x: -77.01762, y: 38.97499` | With `outSR=4326` you get lon/lat; default is Web Mercator |

`DESCRIPTION` is the prize. It is null between stations, and at a station it
reads `<station>- Track N;` followed by one of:

- nothing: the train is within the station's limits. Measured over 8 pulls, 51 of
  243 such trains moved 25-190 m within one poll, so this is approaching, berthed
  with doors closed, or departing. Do not read it as "stopped".
- `motion;` (arriving or departing; not always set)
- `Doors open left` / `Doors open right` / `Doors open bothsides`
- `Doors operating manually; Doors open left`

So the feed tells you a train is at a specific platform with its doors open,
which the official API never does. Each train's `DATE_TIME` advances every 2-5 s
whether it is moving or standing, so speed can be derived from consecutive fixes.
Four pulls 15 s apart showed a train at Farragut West going from `motion` to
`Doors open right` between pulls. Station names in `DESCRIPTION` are the GIS
spellings (`Fort Totten Upper`, `Georgia Avenue`, `Franconia-Springfield`), so
split on the `- Track` separator, not the first dash.

Queries that work:

```
# one line
...query?where=TRACKLINE%3D%27Red%27&outFields=ITT,DEST_STATION,DESCRIPTION&f=json

# trains within 800 m of Wheaton
...query?geometry=-77.0529,39.0384&geometryType=esriGeometryPoint&inSR=4326
        &distance=800&units=esriSRUnit_Meter&outFields=*&f=json

# GeoJSON
...query?where=1%3D1&outFields=*&f=geojson
```

Pagination (`resultRecordCount`) is not supported on this layer; ask for the
whole set, it is small.

## Using it from a static page

The server sends **no CORS header**, so `fetch()` from github.io is blocked. But
it honors `callback=`, so JSONP works:

```html
<script src="https://gisservices.wmata.com/.../0/query?where=1%3D1&outFields=*&outSR=4326&f=json&callback=onTrains"></script>
```

The board does exactly this (`gis.js`): every 4 s it asks for trains within 300 m
of the selected station, keeps those whose `TRACKNAME` is a main track (`B2`, not a
crossover code) whose letter matches one of the station's codes, and promotes the
matching prediction row to `BRD` when the doors are open, or to `ARR` when the
train is within the station's limits in any state and the row shows 1 min. Matching
is by destination code when both sides carry one, otherwise by destination name
(`DEST_STATION` against the prediction's `Destination`, both normalized), because
the prediction API's `DestinationCode` is null about half the time. A train with
open doors claims its row before an approaching train of the same line and
destination. After three failures it backs off to one try a minute, so a dead
server costs nothing; the poll also pauses while the tab is hidden.
A Cloudflare Worker would still be the cleaner option for caching or to hide the
dependency.

## What the site uses it for

- `/board/` (`board/gis.js`): door-state cue, trains within 300 m of the station.
- `/map/`: the whole train layer every 3 s on the simplified track model in `data/tracks.json`.
- `/diagram/`: joins the layer to the official TrainPositions on `ITT` = `TrainId` for door state.
- `/stats/`: the whole layer every 4 s, turned into station-limits entry/exit,
  stop (doors open or no movement between fixes), and door open/close events.
- `/bus/`: the bus layer within 1.2 km of a station every 10 s.
- `/stations/`: platforms, entrances and station-area bus stops, exported once into `data/`.

## Bus locations

```
BUS_LOC_WMS/MapServer/0/query?where=1%3D1&outFields=*&outSR=4326&f=json
```

539 buses when probed. Per bus: `VEHICLENUMBER`, `ROUTENAME` (new letter codes
such as `D80`, `P30`), `ROUTEVARNAME`, `DIRECTIONDESCRIPTION`, `SPEED`,
`HDGDEG`, `TRIPID`, `TRIPSTARTTM`/`TRIPENDTM`, `CURRENTSTOPID`, `NEXTSTOPID`,
`LOCATIONUPDATEDTS` (epoch ms). `maxRecordCount` is 1000, so one call gets the
whole fleet. This layer is far less reliable than the train layer: later the same
day every query to it, even `returnCountOnly`, hung and timed out after 80 s while
the train layer answered in 0.1 s. Treat it as best-effort. The `LATITUDE`/`LONGITUDE` attributes are rounded to integers; use
the geometry instead.

## Track model

`Track_Base_WMS/MapServer/1` is the full track network: each segment has
`TRACK_CODE` (`E1`), `TRACK_TYPE` (main track, pocket, yard), `FROM_CHM`/`TO_CHM`
chain markers, `FROM_NODE`/`TO_NODE` (station code + switch id), `DIRECTION`,
`SERVICE_LINES` and `RUSH_HOUR`. Together with the train layer's `TRACKNAME`
this is enough to snap trains to track and work out order and spacing, which
the official Track Circuits API only does by circuit id without coordinates.

## Dead ends

- `https://gis.wmata.com/metrotrain/index.html` (the link on DC Metro Monitor's
  about page) returns HTTP 500. The map it hosted used the layer above.
- `TRAIN_LOC_WMS_PUB_VW` is the same train layer with fields in a different order.
- `BUS_LOC_WMS_SPECIAL` was empty.
