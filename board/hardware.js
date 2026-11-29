/* Hardware output for a physical LED board.
   Every data refresh produces a "frame": the same dot grid the on-screen LED theme
   draws, plus the text rows, so a controller can either copy pixels or render the
   text with its own font. Frames are published to:

     MetroBoard.onFrame(fn)        in-page subscribers (fn(frame))
     WebSocket                      JSON frame per refresh (settings: hw=ws, hwUrl=ws://host:port)
     Web Serial                     binary frame per refresh (settings: hw=serial, pick the port in the panel)

   Frame (JSON):
     { v: 1, w: cols, h: rows, palette: ["off","red","amber","green"],
       pixels: "base64 of w*h bytes, one palette index per dot, row-major",
       lines: [{ ln, car, dest, min }, ...], station, platform, code, ts }
   A frame goes out whenever the sign's content changes (new predictions every 20 s,
   or the door cue promoting a row); identical content is not re-sent.

   Binary (Web Serial), little endian:
     "MB" 0x01  w(u16) h(u16)  then w*h bytes of palette indexes, row-major,
     then 0x0A. Nothing else is sent, so an Arduino/ESP32 can parse it with a few lines.
   See HARDWARE.md for the wiring side. */

const Hardware = (function () {
  "use strict";

  const PALETTE = ["off", "red", "amber", "green"];
  const subscribers = new Set();
  let ws = null, wsUrl = null;
  let serialPort = null, serialWriter = null;
  let mode = "none";
  let lastFrame = null;
  let statusCb = () => {};

  function onFrame(fn) { subscribers.add(fn); if (lastFrame) fn(lastFrame); return () => subscribers.delete(fn); }
  function onStatus(fn) { statusCb = fn; }

  function packPixels(grid) {
    const h = grid.length, w = grid[0].length;
    const bytes = new Uint8Array(w * h);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const idx = PALETTE.indexOf(grid[y][x] || "off");
        bytes[y * w + x] = idx < 0 ? 0 : idx;
      }
    return { w, h, bytes };
  }

  function toBase64(bytes) {
    let s = "";
    for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    return btoa(s);
  }

  /* grid: array of rows of palette names (from LED.layout); lines: text rows.
     Returns the frame, or null when it is identical to the last one (not re-sent). */
  let lastSig = "";
  function publish(grid, lines, meta, force) {
    const { w, h, bytes } = packPixels(grid);
    const pixels = toBase64(bytes);
    const sig = w + "x" + h + ":" + pixels + ":" + JSON.stringify(lines) + ":" + meta.station + "/" + meta.platform + "/" + meta.code;
    if (!force && sig === lastSig) return null;
    lastSig = sig;
    const frame = {
      v: 1, w, h, palette: PALETTE,
      pixels,
      lines, station: meta.station, platform: meta.platform, code: meta.code, ts: Date.now(),
    };
    lastFrame = frame;
    for (const fn of subscribers) { try { fn(frame); } catch (e) { console.error(e); } }
    if (mode === "ws" && ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(frame));
    if (mode === "serial" && serialWriter) {
      const head = new Uint8Array([0x4d, 0x42, 0x01, w & 255, w >> 8, h & 255, h >> 8]);
      const out = new Uint8Array(head.length + bytes.length + 1);
      out.set(head, 0); out.set(bytes, head.length); out[out.length - 1] = 0x0a;
      serialWriter.write(out).catch((e) => statusCb("serial write failed: " + e.message));
    }
    return frame;
  }

  // ---------- sinks ----------
  function disconnect() {
    // Detach the handlers first: a deliberate close must not report "retrying".
    if (ws) { ws.onopen = ws.onclose = ws.onerror = null; try { ws.close(); } catch (_) {} ws = null; }
    if (serialWriter) { try { serialWriter.releaseLock(); } catch (_) {} serialWriter = null; }
    if (serialPort) { serialPort.close().catch(() => {}); serialPort = null; }
    mode = "none";
    statusCb("hardware: off");
  }

  function connectWs(url) {
    disconnect();
    if (!/^wss?:\/\//.test(url)) { statusCb("hardware: WebSocket URL must start with ws:// or wss://"); return; }
    mode = "ws"; wsUrl = url;
    statusCb("hardware: connecting to " + url + "…");   // disconnect() above said "off"
    try { ws = new WebSocket(url); } catch (e) { mode = "none"; statusCb("hardware: " + e.message); return; }
    ws.onopen = () => { statusCb("hardware: WebSocket connected"); if (lastFrame) ws.send(JSON.stringify(lastFrame)); };
    ws.onclose = () => { statusCb("hardware: WebSocket closed, retrying in 10 s"); if (mode === "ws") setTimeout(() => { if (mode === "ws" && wsUrl === url) connectWs(url); }, 10000); };
    ws.onerror = () => statusCb("hardware: WebSocket error");
  }

  async function connectSerial(baud) {
    disconnect();
    if (!navigator.serial) { statusCb("hardware: Web Serial needs Chrome or Edge"); return; }
    try {
      serialPort = await navigator.serial.requestPort();
      await serialPort.open({ baudRate: baud || 115200 });
      serialWriter = serialPort.writable.getWriter();
      mode = "serial";
      statusCb("hardware: serial port open");
      if (lastFrame && lastGrid) publish(lastGrid, lastFrame.lines, lastFrame, true);
    } catch (e) {
      statusCb("hardware: " + e.message);
      serialPort = null;
    }
  }

  let lastGrid = null;
  function remember(grid) { lastGrid = grid; }

  return { PALETTE, onFrame, onStatus, publish, remember, connectWs, connectSerial, disconnect, get mode() { return mode; }, get lastFrame() { return lastFrame; } };
})();
