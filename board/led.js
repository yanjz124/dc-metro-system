/* Canvas renderer for the classic WMATA LED sign, and the dot-grid layout that the
   hardware output reuses.
   Layout (in character cells, 19 wide):
     col 0-1  LN       col 4    CAR (digit under the A of CAR)
     col 7-14 DEST     col 16-18 MIN, right aligned
   Header is red, rows are amber, as on the original three-row signs. */

const LED = (function () {
  "use strict";

  const CELL_W = 6;      // 5 dots + 1 gap
  const CELL_H = 9;      // 7 dots + 2 gap
  const COLS = 19;
  const MIN_COL = 16;
  const MARGIN = 2;      // dots of margin around the text block

  const COLORS = {
    red:   { lit: "#ff3b1f", glow: "rgba(255, 59, 31, 0.55)" },
    amber: { lit: "#ffb400", glow: "rgba(255, 180, 0, 0.55)" },
    green: { lit: "#3cff5a", glow: "rgba(60, 255, 90, 0.55)" },
    off:   { lit: "#1c1410", glow: null },
  };

  function gridSize(rowCount) {
    return {
      w: COLS * CELL_W - 1 + MARGIN * 2,
      h: (rowCount + 1) * CELL_H - 2 + MARGIN * 2,
    };
  }

  function putText(grid, row, col, text, color) {
    const f = LEDFONT;
    for (let i = 0; i < text.length; i++) {
      const g = f.glyphs[text[i]] || f.glyphs["?"];
      const x0 = MARGIN + (col + i) * CELL_W;
      const y0 = MARGIN + row * CELL_H;
      for (let y = 0; y < f.height; y++)
        for (let x = 0; x < f.width; x++)
          if (g[y][x]) grid[y0 + y][x0 + x] = color;
    }
  }

  function padLeft(s, n) { s = String(s); return s.length >= n ? s.slice(-n) : " ".repeat(n - s.length) + s; }

  /* lines: array of { ln, car, dest, min } already abbreviated to fit.
     Returns { grid, w, h } where grid[y][x] is "red" | "amber" | "green" | null. */
  function layout(lines, rowCount) {
    const { w, h } = gridSize(rowCount);
    const grid = Array.from({ length: h }, () => new Array(w).fill(null));
    putText(grid, 0, 0, "LN CAR DEST", "red");
    putText(grid, 0, MIN_COL, "MIN", "red");
    for (let r = 0; r < rowCount; r++) {
      const l = lines[r];
      if (!l) continue;
      putText(grid, r + 1, 0, (l.ln || "  ").slice(0, 2), "amber");
      putText(grid, r + 1, 4, (l.car || "-").slice(0, 1), "amber");
      putText(grid, r + 1, 7, (l.dest || "").slice(0, 8), "amber");
      putText(grid, r + 1, MIN_COL, padLeft(l.min == null ? "" : l.min, 3), "amber");
    }
    return { grid, w, h };
  }

  /* Draw a grid into a canvas as large as fits in cssW x cssH, dots kept square. */
  function draw(canvas, grid, w, h, cssW, cssH) {
    const dpr = window.devicePixelRatio || 1;
    const pitch = Math.max(2, Math.floor(Math.min(cssW / w, cssH / h) * dpr)) / dpr; // CSS px per dot
    const drawW = Math.round(pitch * w), drawH = Math.round(pitch * h);

    canvas.style.width = drawW + "px";
    canvas.style.height = drawH + "px";
    canvas.width = Math.round(drawW * dpr);
    canvas.height = Math.round(drawH * dpr);

    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, drawW, drawH);

    const r = pitch * 0.40;
    const glowR = pitch * 0.9;
    ctx.fillStyle = COLORS.off.lit;
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++)
        if (!grid[y][x]) dot(ctx, x, y, pitch, r * 0.85);
    if (pitch >= 4) {
      for (let y = 0; y < h; y++)
        for (let x = 0; x < w; x++) {
          const c = grid[y][x];
          if (!c) continue;
          const cx = (x + 0.5) * pitch, cy = (y + 0.5) * pitch;
          const grad = ctx.createRadialGradient(cx, cy, r * 0.6, cx, cy, glowR);
          grad.addColorStop(0, COLORS[c].glow);
          grad.addColorStop(1, "rgba(0,0,0,0)");
          ctx.fillStyle = grad;
          ctx.fillRect(cx - glowR, cy - glowR, glowR * 2, glowR * 2);
        }
    }
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const c = grid[y][x];
        if (!c) continue;
        ctx.fillStyle = COLORS[c].lit;
        dot(ctx, x, y, pitch, r);
      }
    return { w: drawW, h: drawH };
  }

  function dot(ctx, x, y, pitch, r) {
    ctx.beginPath();
    ctx.arc((x + 0.5) * pitch, (y + 0.5) * pitch, r, 0, Math.PI * 2);
    ctx.fill();
  }

  return { layout, draw, gridSize, COLS };
})();
