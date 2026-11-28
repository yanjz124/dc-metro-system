# Metro Board

A replica of the WMATA Metrorail platform arrival sign, driven by the live
[WMATA API](https://developer.wmata.com/). Pure static HTML, CSS and JavaScript,
so it runs straight from GitHub Pages with no backend.

```
LN  CAR  DESTINATION        MIN
GR   8   Greenbelt            5
GR   6   Greenbelt           13
```

## Use it

Open the page, press **S** (or click the gear in the top-right corner) and pick a
station. The choice is saved in the browser and in the URL, so you can bookmark a
station directly:

```
?station=A01            Metro Center, both platforms
?station=B10&group=1    Wheaton, platform 1 only
?station=E05&rows=8     Columbia Heights, 8 rows per board
```

Press **F** for fullscreen. Stations with two platforms, such as Metro Center or
L'Enfant Plaza, show both platform boards stacked.

## API key

By default the page uses the shared demo key that WMATA publishes on its developer
portal. That key is shared with everyone and is rate limited, so the board can
occasionally stall for a refresh cycle. For a reliable board, get a free key at
[developer.wmata.com](https://developer.wmata.com/) and paste it into the settings
panel. It is stored only in your browser's localStorage and sent only to
`api.wmata.com`.

## What is and is not replicated

- Line bullet, car count (green for 8-car trains), destination and minutes come
  straight from the `GetPrediction` endpoint, including the `ARR` and `BRD` states.
- Trains are split by the API's `Group` field, which is the platform side.
- The crowding icons on the newer signs are not available from the public API, so
  they are omitted.

## Files

| File          | Purpose                                                   |
| ------------- | --------------------------------------------------------- |
| `index.html`  | Page shell and settings panel                             |
| `style.css`   | Sign styling, WMATA line colours, responsive font sizing  |
| `app.js`      | Fetch, render, settings and keyboard handling             |
| `stations.js` | Station list from the Rail Station Information API, with paired platforms merged |

To regenerate `stations.js` after WMATA adds a station, fetch
`https://api.wmata.com/Rail.svc/json/jStations` and merge entries whose
`StationTogether1` points at each other.

Not affiliated with WMATA.
