# Driving a physical LED board

Whenever the sign's content changes (new predictions every 20 s, or the live door
cue promoting a row to `ARR` or `BRD`, checked every 4 s), the page builds the same
dot grid that the on-screen LED look draws and publishes it as a **frame**.
Identical content is not re-sent. A frame is the classic sign: a red
`LN CAR DEST MIN` header and three amber rows, 19 character cells wide on a 5x7 font.

Grid size with the default margins: **117 x 38 dots** (w x h): 19 cells of 6 dots
less the trailing gap, plus a 2-dot margin each side; 4 text rows of 9 dots less the
trailing gap, plus margins. Each dot is one of
four palette values: `0 off`, `1 red`, `2 amber`, `3 green`.

The text rows are included too, so a controller with its own font can ignore the
pixels and render `lines` itself.

## Ways to receive frames

### 1. In the page

```js
const off = MetroBoard.onFrame(frame => console.log(frame.lines));  // called at once with the latest frame
// off() unsubscribes
```

### 2. WebSocket (JSON)

Settings → Hardware LED board → *WebSocket*, enter `ws://<board-ip>:<port>`.
The page connects, sends the latest frame immediately and then one per refresh,
and reconnects every 10 s if the socket drops.

```json
{
  "v": 1,
  "w": 117, "h": 38,
  "palette": ["off", "red", "amber", "green"],
  "pixels": "<base64 of w*h bytes, one palette index per dot, row-major>",
  "lines": [
    { "ln": "RD", "car": "8", "dest": "Glenmont", "min": "3" },
    { "ln": "RD", "car": "6", "dest": "Shady Gr", "min": "BRD" }
  ],
  "station": "Wheaton",
  "platform": "1",
  "code": "B10",
  "ts": 1764360000000
}
```

`platform` is `1`, `2` or `mix` (both tracks in one list, as on an island-platform
sign) and `code` is the station code of the level shown (`A01` for Metro Center's
Red Line level, `C01` for its lower level). A frame always describes one platform:
platform 1, or the platform selected in settings, of the first level shown. With
both platforms stacked, a board with no trains is not drawn on screen, but the frame
stays on its platform (then `lines` is empty and only the header is lit) rather than
switching to the other platform's trains.

An ESP32 running a WebSocket server (for example `WebSocketsServer` from the
arduinoWebSockets library) can decode `pixels` with any base64 routine and copy it
straight to a HUB75 panel, a chain of MAX7219 modules, or a WS2812 matrix.

### 3. Web Serial (binary)

Settings → Hardware LED board → *Web Serial*, press Apply, pick the port. Needs
Chrome or Edge, and the page must be on `https://` or `localhost`. The GitHub
Pages URL qualifies. Frames go out at 115200 baud:

| bytes        | meaning                                |
| ------------ | -------------------------------------- |
| `4D 42`      | magic `MB`                             |
| `01`         | frame version                          |
| `w` (u16 LE) | width in dots                          |
| `h` (u16 LE) | height in dots                         |
| `w*h` bytes  | palette index per dot, row-major       |
| `0A`         | terminator                             |

Arduino sketch outline:

```cpp
// read until "MB", then version, w, h, then w*h bytes into a buffer
// then map each byte to a color and push to the panel
```

## Hardware notes

- A 128 x 32 HUB75 panel (or two 64 x 32 side by side) fits the 117 x 38 grid if
  you drop the 2-dot margin on each side and the blank gap row under the header, or
  simply use 128 x 64 and leave the rest dark.
- The original signs were three-color (red/green, with amber as both on). The
  palette maps directly: red = R, green = G, amber = R+G.
- If you would rather drive the board from the text rows, each row is
  `ln` (2 chars), `car` (1), `dest` (up to 8), `min` (up to 3, right-aligned), which
  is exactly the 19-column layout in `board/led.js`.
- Frames arrive only when the content changes: at most once per 20 s from the API
  refresh plus one whenever the live door cue promotes a row (checked every 4 s).
  Nothing is sent otherwise, so the board should hold the last frame. A new
  WebSocket connection receives the latest frame immediately.
