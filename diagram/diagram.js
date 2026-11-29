/* Track diagram: a control-room style schematic of Metrorail built from the official
   StandardRoutes (ordered track circuits per line and track) and TrackCircuits (the
   neighbor graph), lit by TrainPositions every 10 s, with door state joined from
   WMATA's GIS train layer every 4 s. Everything is drawn once as SVG; on each poll
   only the circuits whose occupancy changed and the train markers are touched. */

(function () {
  "use strict";

  const LINE_ORDER = ["RD", "OR", "SV", "BL", "YL", "GR"];
  const LEFT = 110;          // left margin for the line label
  const POS_MS = 10000, GIS_MS = 4000, INC_MS = 60000;

  const $ = (id) => document.getElementById(id);
  const svgNS = "http://www.w3.org/2000/svg";
  const params = new URLSearchParams(location.search);

  let cellW = 5;                      // px per circuit on track 1
  let view = /^(RD|OR|SV|BL|YL|GR)$/.test(params.get("line")) ? params.get("line") : "all";
  // ?station=B01 (from the stations page): show its line(s), center it, flash it.
  const focusStation = Metro.station(params.get("station") || "");
  if (focusStation && !params.has("line")) view = focusStation.l.length === 1 ? focusStation.l[0] : "all";

  // ---------- data model ----------
  let C = new Map();                  // circuit id -> [id, track, left[], right[]]
  let onRoute = new Map();            // circuit id -> [{line, track, i}]
  let lines = {};                     // line -> { t1, t2, idx1, idx2, stations, switches }
  let compOf = new Map();             // off-route circuit id -> component {size, kind, exits}
  let positions = [];                 // last TrainPositions
  let gisById = new Map();            // GIS trains by ITT
  let selected = null;                // {type:"circuit", id} | {type:"train", id}
  let rects = new Map();              // circuit id -> [rect elements]
  let occupied = new Map();           // circuit id -> fill color currently applied
  let lastSig = "";                   // signature of the last marker render (skip no-op redraws)
  let trainLayer, staticLayer, svg;
  let posTimer = null, posDelay = POS_MS, lastPosOk = null, posErr = "", posInflight = false, posRerun = false;

  function buildModel(routes, circuits) {
    for (const c of circuits) C.set(c[0], c);
    for (const r of routes) r.c.forEach(([seq, id, st], i) => {
      if (!onRoute.has(id)) onRoute.set(id, []);
      onRoute.get(id).push({ line: r.line, track: r.track, i, station: st });
    });
    // Off-route components: chains of circuits reachable without touching a route.
    const nb = (id) => { const c = C.get(id); return c ? c[2].concat(c[3]) : []; };
    const seen = new Set();
    for (const c of circuits) {
      const id = c[0];
      if (onRoute.has(id) || seen.has(id)) continue;
      const comp = []; const stack = [id]; seen.add(id);
      while (stack.length) {
        const x = stack.pop(); comp.push(x);
        for (const n of nb(x)) if (!onRoute.has(n) && !seen.has(n) && C.has(n)) { seen.add(n); stack.push(n); }
      }
      const exits = new Set();
      for (const x of comp) for (const n of nb(x)) if (onRoute.has(n)) exits.add(n);
      const info = { size: comp.length, exits: [...exits], ids: comp, kind: comp.length >= 8 ? "yard" : "pocket" };
      for (const x of comp) compOf.set(x, info);
    }
    for (const line of LINE_ORDER) {
      const t1 = routes.find((r) => r.line === line && r.track === 1).c;
      const t2 = routes.find((r) => r.line === line && r.track === 2).c;
      const idx1 = new Map(t1.map((x, i) => [x[1], i]));
      const idx2 = new Map(t2.map((x, i) => [x[1], i]));
      const st1 = new Map(t1.filter((x) => x[2]).map((x) => [x[2], idx1.get(x[1])]));
      const stations = t2.filter((x) => x[2] && st1.has(x[2])).map((x) => ({ code: x[2], i1: st1.get(x[2]), i2: idx2.get(x[1]) }));
      lines[line] = { line, t1, t2, idx1, idx2, stations, switches: [] };
      // Refine yard/pocket: a component exiting within 12 circuits of a route end is a yard lead.
      for (const [id, info] of compOf) for (const e of info.exits) for (const o of onRoute.get(e)) {
        const len = o.track === 1 ? t1.length : t2.length;
        if (o.line === line && (o.i < 12 || o.i > len - 13)) info.kind = "yard";
      }
    }
    // Switch stubs: a neighbor that is not the previous/next circuit of this route.
    for (const line of LINE_ORDER) {
      const L = lines[line];
      for (const track of [1, 2]) {
        const route = track === 1 ? L.t1 : L.t2;
        route.forEach(([seq, id], i) => {
          const c = C.get(id); if (!c) return;
          const prev = i > 0 ? route[i - 1][1] : null, next = i < route.length - 1 ? route[i + 1][1] : null;
          for (const side of ["L", "R"]) for (const n of (side === "L" ? c[2] : c[3])) {
            if (n === prev || n === next) continue;
            let kind = "sw", label = "", target = n;
            if (!C.has(n)) kind = "sw";                                  // switch circuit not published
            else if (onRoute.has(n)) {
              const o = onRoute.get(n);
              if (o.some((x) => x.line === line && x.track !== track)) kind = "cross";
              else if (o.every((x) => x.line !== line)) { kind = "junc"; label = [...new Set(o.map((x) => x.line))].join("/"); }
              else continue;                                             // same route, a gap in the sequence
            } else {
              const info = compOf.get(n);
              kind = info ? info.kind : "sw"; label = kind;
            }
            L.switches.push({ track, i, side, kind, label, target, id });
          }
        });
      }
    }
  }

  // ---------- layout ----------
  function layoutLine(L) {
    // Track 1: equal cells. Track 2: anchored to track 1 at every station, linear between.
    const x1 = L.t1.map((_, i) => LEFT + i * cellW);
    const anchors = L.stations.map((s) => [s.i2, x1[s.i1]]);
    const x2 = new Array(L.t2.length);
    if (!anchors.length) { for (let j = 0; j < x2.length; j++) x2[j] = LEFT + j * cellW; }
    else {
      const [a0, xa0] = anchors[0];
      for (let j = 0; j <= a0; j++) x2[j] = xa0 - (a0 - j) * cellW;
      for (let k = 1; k < anchors.length; k++) {
        const [ja, xa] = anchors[k - 1], [jb, xb] = anchors[k];
        for (let j = ja; j <= jb; j++) x2[j] = jb === ja ? xa : xa + (xb - xa) * (j - ja) / (jb - ja);
      }
      const [an, xan] = anchors[anchors.length - 1];
      for (let j = an; j < x2.length; j++) x2[j] = xan + (j - an) * cellW;
      // Track 2 can have more circuits before the first station than track 1; keep it
      // clear of the line label on the left by shifting both tracks together.
      const shift = LEFT - Math.min(x1[0], x2[0]);
      if (shift > 0) { for (let i = 0; i < x1.length; i++) x1[i] += shift; for (let j = 0; j < x2.length; j++) x2[j] += shift; }
    }
    // Pair track-1 and track-2 switch stubs that sit at the same x into crossovers.
    const stubs = L.switches.filter((s) => s.kind === "sw");
    for (const s of stubs) s.pair = null;
    for (const a of stubs) {
      if (a.track !== 1 || a.pair) continue;
      const xa = x1[a.i];
      let best = null, bd = 3 * cellW + 0.1;
      for (const b of stubs) {
        if (b.track !== 2 || b.pair) continue;
        const d = Math.abs(x2[b.i] - xa);
        if (d < bd) { bd = d; best = b; }
      }
      if (best) { a.pair = best; best.pair = a; }
    }
    return { x1, x2 };
  }

  // ---------- drawing ----------
  function el(name, attrs, parent) {
    const e = document.createElementNS(svgNS, name);
    for (const k in attrs) e.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(e);
    return e;
  }
  function text(x, y, str, cls, parent, extra) {
    const t = el("text", Object.assign({ x, y, class: cls }, extra || {}), parent);
    t.textContent = str;
    return t;
  }
  function shortName(code) {
    const n = Metro.stationName(code) || code;
    return n.replace(/-.*$/, "").replace(/\s*\(.*\)$/, "").replace(/\//g, " ").slice(0, 16);
  }

  // Geometry per mode. Single-line mode uses the vertical room: taller blocks, the two
  // tracks far enough apart for the station labels to sit between them, markers outside.
  let G = null;
  function geom() {
    return view === "all"
      ? { th: 8, gap: 26, font: 10, mh: 14, rowH: 165, top: 48, between: false }
      : { th: 14, gap: 118, font: 13, mh: 20, rowH: 240, top: 44, between: true };
  }
  // Smallest cell width at which station labels stay readable: with alternate labels
  // staggered, labels two stations apart must be ~0.9 of the font height apart
  // (labels are rotated 45 degrees, so x distance counts 0.707), never under 3 px/circuit.
  function legibleMin() {
    const g = geom();
    const shown = view === "all" ? LINE_ORDER : [view];
    // Generous floors: every label readable without stagger on a 1920 px window
    // (longest line, Silver, then scrolls a little); single-line mode gets more room.
    let need = view === "all" ? 5.5 : 7.5;
    for (const l of shown) {
      const idx = lines[l].stations.map((s) => s.i1);
      for (let i = 0; i + 2 < idx.length; i++) need = Math.max(need, 0.9 * g.font / 0.707 / (idx[i + 2] - idx[i]));
    }
    return need;
  }
  function fitWidth() {
    const shown = view === "all" ? LINE_ORDER : [view];
    const maxN = Math.max(...shown.map((l) => lines[l].t1.length));
    return Math.max(1.2, ($("scroller").clientWidth - LEFT - 50) / maxN);
  }

  function draw() {
    svg = $("svg");
    svg.innerHTML = "";
    rects = new Map();
    occupied = new Map();
    lastSig = "";
    G = geom();
    staticLayer = el("g", { id: "static" }, svg);
    trainLayer = el("g", { id: "trains" }, svg);
    const shown = view === "all" ? LINE_ORDER : [view];
    const labelH = G.font * 0.9;                       // perpendicular room a label needs
    const minSep = labelH / 0.707;                     // x distance giving that room at 45 degrees
    // When zoomed below the legible minimum, show every k-th label instead of mush.
    let step = 1;
    if (cellW < legibleMin()) {
      let minGap = Infinity;
      for (const l of shown) { const idx = lines[l].stations.map((s) => s.i1); for (let i = 0; i + 1 < idx.length; i++) minGap = Math.min(minGap, idx[i + 1] - idx[i]); }
      step = Math.min(4, Math.max(1, Math.ceil(minSep / (minGap * cellW) / 2)));
    }
    let width = 0, y = 0;
    for (const line of shown) {
      const L = lines[line];
      const { x1, x2 } = layoutLine(L);
      L.x1 = x1; L.x2 = x2;
      const y1 = y + G.top, y2 = y1 + G.gap;
      L.y1 = y1; L.y2 = y2;
      const g = el("g", { class: "line", "data-line": line }, staticLayer);
      const col = Metro.LINES[line].color;
      const dark = line === "YL" || line === "SV";
      el("rect", { x: 8, y: y1 - 4, width: 90, height: 34, rx: 6, fill: col }, g);
      text(16, y1 + 11, Metro.LINES[line].name + " Line", "line-lbl", g, { fill: dark ? "#000" : "#fff" });
      text(16, y1 + 24, L.t1.length + " / " + L.t2.length + " circuits", "line-sub", g, { fill: dark ? "#222" : "#dde" });
      el("line", { x1: x1[0], y1: y1 + G.th / 2, x2: x1[x1.length - 1] + cellW, y2: y1 + G.th / 2, class: "rail" }, g);
      el("line", { x1: x2[0], y1: y2 + G.th / 2, x2: x2[x2.length - 1] + cellW, y2: y2 + G.th / 2, class: "rail" }, g);
      const blocks = el("g", { class: "blocks" }, g);
      const addRect = (id, x, w, yy, track, i) => {
        const r = el("rect", { x, y: yy, width: Math.max(w - 0.6, 0.8), height: G.th, class: "trk", "data-c": id, "data-line": line, "data-track": track, "data-i": i }, blocks);
        if (!rects.has(id)) rects.set(id, []);
        rects.get(id).push(r);
      };
      L.t1.forEach(([seq, id], i) => addRect(id, x1[i], cellW, y1, 1, i));
      L.t2.forEach(([seq, id], j) => addRect(id, x2[j], (j < x2.length - 1 ? x2[j + 1] - x2[j] : cellW), y2, 2, j));
      text(LEFT - 14, y1 + G.th - 1, "1", "line-sub", g, { "text-anchor": "end" });
      text(LEFT - 14, y2 + G.th - 1, "2", "line-sub", g, { "text-anchor": "end" });
      // switches
      for (const s of L.switches) {
        const xs = s.track === 1 ? x1 : x2;
        const x0 = xs[s.i] + (s.side === "R" ? (s.track === 1 ? cellW : (xs[s.i + 1] || xs[s.i] + cellW) - xs[s.i]) : 0);
        if (s.kind === "sw" && s.pair) {
          if (s.track !== 1) continue;
          const xb = x2[s.pair.i] + (s.pair.side === "R" ? cellW : 0);
          const ln = el("line", { x1: x0, y1: y1 + G.th, x2: xb, y2: y2, class: "sw" }, g);
          el("title", {}, ln).textContent = "crossover between track 1 (circuit " + s.id + ") and track 2 (circuit " + s.pair.id + ")";
          continue;
        }
        const up = s.track === 1;
        const dir = s.side === "R" ? 1 : -1;
        const yA = up ? y1 : y2 + G.th, yB = up ? y1 - 9 : y2 + G.th + 9;
        const ln = el("line", { x1: x0, y1: yA, x2: x0 + dir * 7, y2: yB, class: "sw " + (s.kind === "junc" ? "junc" : s.kind === "yard" || s.kind === "pocket" ? "yard" : "") }, g);
        el("title", {}, ln).textContent = (s.kind === "sw" ? "switch (circuit " + s.target + " not in the published graph)" : s.kind === "junc" ? "junction with " + s.label + " line, circuit " + s.target : s.kind + " track via circuit " + s.target) + " at circuit " + s.id;
        if (s.kind === "yard" || s.kind === "pocket" || s.kind === "junc")
          text(x0 + dir * 9, up ? yB - 2 : yB + 8, s.label, "sw-lbl", g, { "text-anchor": dir > 0 ? "start" : "end", fill: s.kind === "junc" ? "#ff7ab8" : "#ffd100" });
      }
      // stations: ticks with a wide invisible hit area (hover shows the name even when
      // the label is hidden), labels staggered where neighbors are too close.
      let prevX = -Infinity, stagger = 0;
      L.stations.forEach((s, k) => {
        const x = x1[s.i1] + cellW / 2;
        el("line", { x1: x, y1: y1 - 3, x2: x, y2: y2 + G.th + 3, class: "stn", "data-stn-tick": s.code }, g);
        el("rect", { x: x - 4, y: y1 - 3, width: 8, height: y2 + G.th + 6 - y1, fill: "transparent", "data-stn": s.code }, g);
        if (k % step !== 0) return;
        const st = Metro.station(s.code);
        const major = st && st.l.length > 1;
        stagger = (x - prevX < minSep) ? 1 - stagger : 0;
        prevX = x;
        let lx, ly, rot;
        if (G.between) { lx = x + 4; ly = y2 - 8 - stagger * 14; rot = -60; }
        else { lx = x + 3; ly = y2 + G.th + 18 + stagger * 14; rot = 45; }
        const t = text(lx, ly, shortName(s.code), "stn-lbl" + (major ? " major" : ""), g, { "data-stn": s.code });
        t.setAttribute("transform", "rotate(" + rot + " " + lx + " " + ly + ")");
        t.style.fontSize = G.font + "px";
      });
      width = Math.max(width, x1[x1.length - 1] + cellW, x2[x2.length - 1] + cellW);
      y += G.rowH;
    }
    svg.setAttribute("width", width + 40);
    svg.setAttribute("height", y + 20);
    svg.setAttribute("viewBox", "0 0 " + (width + 40) + " " + (y + 20));
    $("scroller").classList.toggle("wide", width + 40 > $("scroller").clientWidth);
    if (selected && selected.type === "circuit") for (const r of rects.get(selected.id) || []) r.classList.add("sel");
    renderTrains();
  }

  // ---------- trains ----------
  function destShort(t) {
    const code = t.DestinationStationCode || (gisById.get(t.TrainId) || {}).dest;
    if (!code) return t.ServiceType === "NoPassengers" ? "No Psngr" : "?";
    return shortName(code).slice(0, 10);
  }
  function trainLine(t) {
    if (t.LineCode && Metro.LINES[t.LineCode]) return t.LineCode;
    const g = gisById.get(t.TrainId);
    return g && g.line ? g.line : null;
  }
  function trainColor(t) {
    const l = trainLine(t);
    return l ? Metro.LINES[l].color : "#ff3b1f";
  }

  function renderTrains() {
    // Only touch what changed: a 4 s GIS poll with the same door states is a no-op,
    // and a positions poll re-fills only the circuits whose occupancy changed instead
    // of resetting all ~4,500 rects.
    const sig = positions.map((t) => t.TrainId + ":" + t.CircuitId + ":" + t.DirectionNum + ":" + t.CarCount + ":" + t.ServiceType + ":" + trainLine(t) + ":" + destShort(t) + ":" + (((gisById.get(t.TrainId) || {}).at || {}).doors || "")).join("|") +
      "#" + (selected ? selected.type + selected.id : "");
    if (sig === lastSig) return;
    lastSig = sig;
    const next = new Map();
    const off = [];
    for (const t of positions) {
      if (!onRoute.has(t.CircuitId)) { off.push(t); continue; }
      if (!next.has(t.CircuitId)) next.set(t.CircuitId, trainColor(t));
    }
    for (const [id] of occupied) if (!next.has(id)) for (const r of rects.get(id) || []) { r.classList.remove("occ"); r.style.fill = ""; }
    for (const [id, col] of next) if (occupied.get(id) !== col) for (const r of rects.get(id) || []) { r.classList.add("occ"); r.style.fill = col; }
    occupied = next;

    trainLayer.innerHTML = "";
    const lanes = new Map();            // "line:track" -> right edge of the last marker per level
    for (const t of positions) {
      const occ = onRoute.get(t.CircuitId);
      if (!occ) continue;
      const g = gisById.get(t.TrainId);
      const cars = t.CarCount || (g && g.cars) || "";
      // one marker per line row that contains the circuit (only rows currently drawn)
      const rows = new Set(occ.map((o) => o.line + ":" + o.track + ":" + o.i));
      for (const key of rows) {
        const [line, track, iStr] = key.split(":");
        const L = lines[line];
        if (!L.x1 || (view !== "all" && view !== line)) continue;
        const i = +iStr;
        const x = track === "1" ? L.x1[i] : L.x2[i];
        const up = track === "1";
        const label = cars + (t.DirectionNum === 1 ? " ▶ " : " ◀ ") + destShort(t);
        const fs = G.mh * 0.72;
        const w = Math.max(34, label.length * fs * 0.62 + 8);
        // Bunched trains: stack markers on up to three levels instead of overlapping.
        const laneKey = line + ":" + track;
        const lane = lanes.get(laneKey) || [];
        const left = x - w / 2 + cellW / 2, right = left + w;
        let level = 0;
        while (level < 2 && lane[level] != null && left < lane[level]) level++;
        lane[level] = right; lanes.set(laneKey, lane);
        const yy = up ? L.y1 - G.mh - 4 - level * (G.mh + 2) : L.y2 + G.th + 4 + level * (G.mh + 2);
        const gg = el("g", { class: "train" + (trainLine(t) === "YL" || trainLine(t) === "SV" ? " dark" : "") + (selected && selected.type === "train" && selected.id === t.TrainId ? " sel" : ""), "data-train": t.TrainId }, trainLayer);
        el("rect", { x: left, y: yy, width: w, height: G.mh, fill: trainColor(t) }, gg);
        const tx = text(x + cellW / 2, yy + G.mh * 0.74, label, "", gg, { "text-anchor": "middle" });
        tx.style.fontSize = fs + "px";
        if (g && g.at && g.at.doors) el("circle", { cx: left - 4, cy: yy + G.mh / 2, r: 3, fill: "#2ee57a" }, gg);
        if (t.ServiceType !== "Normal") el("circle", { cx: right + 4, cy: yy + G.mh / 2, r: 3, fill: "#ff3b1f" }, gg);
      }
    }
    renderOff(off);
    if (selected) showDetail();
  }

  // Nearest route circuit to an off-route one, by graph distance.
  function nearestRoute(id, maxDepth = 15) {
    const seen = new Set([id]); let frontier = [id];
    for (let d = 1; d <= maxDepth && frontier.length; d++) {
      const next = [];
      for (const x of frontier) {
        const c = C.get(x); if (!c) continue;
        for (const n of c[2].concat(c[3])) {
          if (seen.has(n)) continue; seen.add(n);
          if (onRoute.has(n)) return { id: n, depth: d, on: onRoute.get(n) };
          next.push(n);
        }
      }
      frontier = next;
    }
    return null;
  }
  function nearStationText(on) {
    // the closest station circuit along the first route that contains it
    const o = on[0]; const L = lines[o.line];
    const route = o.track === 1 ? L.t1 : L.t2;
    let best = null, bd = 1e9;
    route.forEach(([s, id, st], i) => { if (st && Math.abs(i - o.i) < bd) { bd = Math.abs(i - o.i); best = st; } });
    return best ? Metro.stationName(best) + " (" + o.line + " track " + o.track + ", " + bd + " circuits away)" : o.line + " track " + o.track;
  }
  function renderOff(off) {
    const box = $("offlist");
    if (!off.length) { box.textContent = "none"; box.className = "muted"; return; }
    box.className = "";
    box.innerHTML = off.map((t) => {
      const near = nearestRoute(t.CircuitId);
      return '<div class="train" data-train="' + Metro.esc(t.TrainId) + '">' +
        "<b>" + Metro.esc(t.TrainId) + "</b> · " + (t.CarCount || "?") + " cars · " + Metro.esc(t.ServiceType) +
        (t.LineCode ? " · " + Metro.lineBadge(t.LineCode) : "") + "<br><span class=\"muted\">circuit " + t.CircuitId + (near ? " → " + Metro.esc(nearStationText(near.on)) : " (unconnected)") + "</span></div>";
    }).join("");
  }
  $("offlist").addEventListener("click", (e) => {
    const d = e.target.closest ? e.target.closest(".train") : null;
    if (!d) return;
    clearSelection();
    selected = { type: "train", id: d.dataset.train };
    renderTrains();
  });
  // Drop the current selection and its circuit highlight (the markers are re-rendered by the caller).
  function clearSelection() {
    selected = null;
    svg.querySelectorAll(".trk.sel").forEach((x) => x.classList.remove("sel"));
    $("detailBody").className = "muted"; $("detailBody").textContent = "Click a circuit or a train.";
  }

  // ---------- details ----------
  function circuitRow(id) {
    const on = onRoute.get(id);
    return id + (on ? " (" + on.map((o) => o.line + o.track + (o.station ? " " + Metro.stationName(o.station) : "")).join(", ") + ")" : C.has(id) ? " (off route)" : " (not published)");
  }
  function showDetail() {
    const body = $("detailBody");
    body.className = "";
    if (selected.type === "circuit") {
      const id = selected.id, c = C.get(id), on = onRoute.get(id) || [];
      const trains = positions.filter((t) => t.CircuitId === id);
      body.innerHTML = "<table>" +
        "<tr><td>Circuit</td><td><b>" + id + "</b> track " + (c ? c[1] : "?") + "</td></tr>" +
        "<tr><td>Routes</td><td>" + (on.length ? on.map((o) => o.line + " track " + o.track + " #" + o.i + (o.station ? " · " + Metro.esc(Metro.stationName(o.station)) : "")).join("<br>") : "none") + "</td></tr>" +
        "<tr><td>Left</td><td>" + (c && c[2].length ? c[2].map(circuitRow).join("<br>") : "—") + "</td></tr>" +
        "<tr><td>Right</td><td>" + (c && c[3].length ? c[3].map(circuitRow).join("<br>") : "—") + "</td></tr>" +
        "<tr><td>Trains</td><td>" + (trains.length ? trains.map((t) => t.TrainId + " · " + t.CarCount + " cars · " + (t.LineCode || "--") + " → " + Metro.esc(Metro.stationName(t.DestinationStationCode) || "?")).join("<br>") : "none") + "</td></tr>" +
        "</table>";
    } else {
      const t = positions.find((x) => x.TrainId === selected.id);
      if (!t) { body.innerHTML = "<span class=\"muted\">Train " + Metro.esc(selected.id) + " is no longer reported.</span>"; return; }
      const g = gisById.get(t.TrainId);
      const on = onRoute.get(t.CircuitId);
      body.innerHTML = "<table>" +
        "<tr><td>Train</td><td><b>" + Metro.esc(t.TrainId) + "</b>" + (t.TrainNumber && t.TrainNumber !== "000" ? " · run " + Metro.esc(t.TrainNumber) : "") + "</td></tr>" +
        "<tr><td>Line</td><td>" + (trainLine(t) ? Metro.lineBadge(trainLine(t)) : "unknown") + " · " + Metro.esc(t.ServiceType) + "</td></tr>" +
        "<tr><td>Cars</td><td>" + (t.CarCount || (g && g.cars) || "?") + "</td></tr>" +
        "<tr><td>Destination</td><td>" + Metro.esc(Metro.stationName(t.DestinationStationCode) || (g && g.destName) || "?") + "</td></tr>" +
        "<tr><td>Direction</td><td>" + t.DirectionNum + (t.DirectionNum === 1 ? " (toward the right end)" : " (toward the left end)") + "</td></tr>" +
        "<tr><td>Circuit</td><td>" + t.CircuitId + (on ? "<br>" + on.map((o) => o.line + " track " + o.track + " #" + o.i).join("<br>") : " (off route)") + "</td></tr>" +
        "<tr><td>At location</td><td>" + t.SecondsAtLocation + " s</td></tr>" +
        (g ? "<tr><td>GIS</td><td>" + (g.at ? Metro.esc(g.at.station) + (g.at.track ? " track " + g.at.track : "") + (g.at.doors ? " · doors open " + g.at.doors : g.at.motion ? " · moving" : " · in station limits") : "between stations") +
          "<br>track " + Metro.esc(g.track) + " · heading " + Math.round(g.heading || 0) + "° · " + Metro.esc(g.time) + "</td></tr>" : "<tr><td>GIS</td><td class=\"muted\">not in feed</td></tr>") +
        "</table>";
    }
  }

  // ---------- interaction ----------
  function toggleFullscreen() {
    if (document.fullscreenElement) document.exitFullscreen();
    else document.documentElement.requestFullscreen().catch(() => {});
  }

  function hook() {
    const tip = $("tip");
    svg.addEventListener("mousemove", (e) => {
      const r = e.target.closest ? e.target.closest("[data-c], [data-train], [data-stn]") : null;
      if (!r) { tip.hidden = true; return; }
      let html = "";
      if (r.dataset.train) {
        const t = positions.find((x) => x.TrainId === r.dataset.train);
        if (t) { const g = gisById.get(t.TrainId); html = "<b>Train " + Metro.esc(t.TrainId) + "</b> · " + t.CarCount + " cars · " + (trainLine(t) || "--") + " → " + Metro.esc(Metro.stationName(t.DestinationStationCode) || "?") + "<br>circuit " + t.CircuitId + " · " + t.SecondsAtLocation + " s here" + (g && g.at ? "<br>" + Metro.esc(g.at.station) + (g.at.doors ? ", doors open " + g.at.doors : g.at.motion ? ", moving" : ", in station limits") : ""); }
      } else if (r.dataset.c) {
        const id = +r.dataset.c; const on = onRoute.get(id) || [];
        const st = on.find((o) => o.station);
        html = "<b>Circuit " + id + "</b> · track " + r.dataset.track + " · #" + r.dataset.i + (st ? "<br>" + Metro.esc(Metro.stationName(st.station)) + " platform" : "") + (on.length > 1 ? "<br>shared: " + [...new Set(on.map((o) => o.line))].join("/") : "");
        const tr = positions.filter((t) => t.CircuitId === id);
        if (tr.length) html += "<br>train " + tr.map((t) => t.TrainId).join(", ");
      } else if (r.dataset.stn) {
        const s = Metro.station(r.dataset.stn);
        html = "<b>" + Metro.esc(s ? s.n : r.dataset.stn) + "</b> · " + r.dataset.stn + (s ? " · " + s.l.join("/") : "");
      }
      if (!html) { tip.hidden = true; return; }
      tip.innerHTML = html; tip.hidden = false;
      const tw = tip.offsetWidth || 320, th = tip.offsetHeight || 60;
      tip.style.left = Math.max(4, Math.min(e.clientX + 14, window.innerWidth - tw - 8)) + "px";
      tip.style.top = Math.max(4, (e.clientY + 14 + th > window.innerHeight ? e.clientY - th - 10 : e.clientY + 14)) + "px";
    });
    svg.addEventListener("mouseleave", () => { tip.hidden = true; });
    svg.addEventListener("click", (e) => {
      if (suppressClick) { suppressClick = false; return; }
      const r = e.target.closest ? e.target.closest("[data-c], [data-train]") : null;
      clearSelection();
      if (!r) { renderTrains(); return; }
      if (r.dataset.train) selected = { type: "train", id: r.dataset.train };
      else { selected = { type: "circuit", id: +r.dataset.c }; for (const x of rects.get(+r.dataset.c) || []) x.classList.add("sel"); }
      renderTrains();
    });
    $("lineSel").addEventListener("change", (e) => { view = e.target.value; const q = new URLSearchParams(location.search); if (view === "all") q.delete("line"); else q.set("line", view); history.replaceState(null, "", "?" + q.toString()); initialZoom(); });
    $("zin").addEventListener("click", () => zoom(1.25));
    $("zout").addEventListener("click", () => zoom(0.8));
    $("zfit").addEventListener("click", fit);
    $("zfull").addEventListener("click", toggleFullscreen);
    if (!document.documentElement.requestFullscreen) $("zfull").hidden = true;   // iOS Safari has no page full screen
    // Only the scroller's width matters to the fit; a height-only resize (a phone's URL bar
    // showing or hiding, the stacked panel growing) must not rebuild the whole SVG.
    let fitW = $("scroller").clientWidth;
    window.addEventListener("resize", () => {
      const w = $("scroller").clientWidth;
      if (w === fitW) return;
      fitW = w;
      if (fitted === "fit") fit(); else if (fitted === "initial") initialZoom();
    });
    // Wheel: ctrl (or a pinch, which browsers report as ctrl+wheel) zooms about the pointer.
    // A plain vertical wheel scrolls sideways only when the diagram fits vertically and is
    // wider than the view (single-line mode); when it is taller (all lines) the browser
    // keeps vertical scrolling and shift+wheel scrolls sideways natively. Trackpad
    // horizontal deltas are left to the browser.
    const sc = $("scroller");
    sc.addEventListener("wheel", (e) => {
      if (e.ctrlKey) { e.preventDefault(); zoom(e.deltaY < 0 ? 1.25 : 0.8, e.clientX - sc.getBoundingClientRect().left); return; }
      if (e.deltaX || e.shiftKey || sc.scrollWidth <= sc.clientWidth || sc.scrollHeight > sc.clientHeight) return;
      e.preventDefault();
      sc.scrollLeft += e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * sc.clientWidth : e.deltaY;
    }, { passive: false });
    let drag = null;
    sc.addEventListener("mousedown", (e) => { if (e.button !== 0) return; drag = { x: e.clientX, y: e.clientY, sl: sc.scrollLeft, st: sc.scrollTop, moved: false }; });
    window.addEventListener("mousemove", (e) => {
      if (!drag) return;
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if (Math.abs(dx) + Math.abs(dy) > 3) { drag.moved = true; sc.classList.add("dragging"); }
      if (drag.moved) { sc.scrollLeft = drag.sl - dx; sc.scrollTop = drag.st - dy; }
    });
    window.addEventListener("mouseup", () => {
      // The click that follows a drag fires synchronously after mouseup, so the flag can be
      // dropped on the next tick: a drag ending outside the svg must not swallow the next real click.
      if (drag && drag.moved) { suppressClick = true; setTimeout(() => { suppressClick = false; }, 0); }
      drag = null; sc.classList.remove("dragging");
    });
    document.addEventListener("keydown", (e) => {
      if (e.target.tagName === "INPUT" || e.target.tagName === "SELECT" || e.target.tagName === "TEXTAREA") return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;   // leave ctrl+F (find) and friends alone
      if (e.key === "Escape" && selected) { clearSelection(); renderTrains(); }
      if (e.key === "f" || e.key === "F") { e.preventDefault(); toggleFullscreen(); }
    });
  }
  let fitted = "initial", suppressClick = false;
  // Zoom keeping the diagram point under anchorX (px from the scroller's left edge; default its
  // middle) where it is, so zooming in does not run off to the left end of the lines.
  function zoom(f, anchorX) {
    const sc = $("scroller");
    if (anchorX == null) anchorX = sc.clientWidth / 2;
    const before = cellW, i = (sc.scrollLeft + anchorX - LEFT) / before;   // circuits from the margin to the anchor
    fitted = false; cellW = Math.min(16, Math.max(1.2, cellW * f)); draw();
    sc.scrollLeft = Math.max(0, i * cellW + LEFT - anchorX);
  }
  // "fit": the whole line in the window, however dense. Initial view: fit, but never
  // below the legible minimum (labels readable; scroll sideways instead).
  function fit() { cellW = fitWidth(); fitted = "fit"; draw(); }
  function initialZoom() { cellW = Math.max(fitWidth(), legibleMin()); fitted = "initial"; draw(); }

  // Scroll a station into the middle of the view and flash its tick and label.
  function focusOn(code) {
    const st = Metro.station(code); if (!st) return;
    const shown = view === "all" ? LINE_ORDER : [view];
    const line = shown.find((l) => lines[l].stations.some((s) => st.c.includes(s.code)));
    if (!line) return;
    const L = lines[line];
    const s = L.stations.find((q) => st.c.includes(q.code));
    const x = L.x1[s.i1] + cellW / 2;
    const sc = $("scroller");
    sc.scrollLeft = Math.max(0, x - sc.clientWidth / 2);
    sc.scrollTop = Math.max(0, L.y1 - 60 - Math.max(0, (sc.clientHeight - G.rowH) / 2));
    const els = [];
    for (const c of st.c) els.push(...svg.querySelectorAll('[data-stn-tick="' + c + '"], text[data-stn="' + c + '"]'));
    for (const e of els) e.classList.add("hi");
    setTimeout(() => { for (const e of els) e.classList.remove("hi"); }, 5000);
  }

  // ---------- feeds ----------
  async function pollPositions() {
    clearTimeout(posTimer);
    if (posInflight) { posRerun = true; return; }      // a visibility change or key change while fetching: go again right after
    if (document.hidden) { posTimer = setTimeout(pollPositions, POS_MS); return; }
    posInflight = true;
    try {
      const d = await Metro.api("TrainPositions/TrainPositions?contentType=json");
      positions = d.TrainPositions || [];
      lastPosOk = new Date(); posErr = ""; posDelay = POS_MS;
      renderTrains();
    } catch (e) {
      // The shared demo key answers 429 under load; back off, but not so far that the
      // diagram goes stale for a minute. Whatever was drawn stays on screen.
      posErr = e.message; posDelay = Math.min(30000, posDelay * 2);
    }
    posInflight = false;
    updateStatus();
    posTimer = setTimeout(pollPositions, posRerun ? 0 : posDelay);
    posRerun = false;
  }
  let gisErr = "";
  async function pollGis() {
    try {
      const list = await Metro.gisTrains();
      gisById = new Map(list.map((t) => [t.id, t]));
      gisErr = "";
      if (selected && selected.type === "train") showDetail();
      // door-state dots live on the markers; redraw cheaply
      renderTrains();
    } catch (e) { gisErr = e.message; }
    updateStatus();
  }
  let incOk = 0;
  async function pollIncidents() {
    const box = $("incidents");
    try {
      const d = await Metro.api("Incidents.svc/json/Incidents");
      const inc = d.Incidents || [];
      incOk = Date.now();
      if (!inc.length) { box.hidden = true; return; }
      box.innerHTML = inc.map((i) => '<div class="inc">' + (i.LinesAffected || "").split(";").filter(Boolean).map((l) => Metro.lineBadge(l.trim())).join(" ") + " <b>" + Metro.esc(i.IncidentType) + "</b>" + Metro.esc(i.Description) + "</div>").join("");
      box.hidden = false;
    } catch (_) {
      // keep the banner through a throttled poll, but not for ever
      if (Date.now() - incOk > 15 * 60000) box.hidden = true;
    }
  }
  function updateStatus() {
    const n = positions.length, onMain = positions.filter((t) => onRoute.has(t.CircuitId)).length;
    let s = n + " trains (" + onMain + " on the main line)" + (lastPosOk ? " · " + Metro.fmtTime(lastPosOk) : "");
    if (posErr) s += " · positions: " + posErr + " (retry " + Math.round(posDelay / 1000) + " s)";
    if (gisErr) s += " · GIS: " + gisErr;
    Metro.status(s, !!(posErr || gisErr));
  }

  // ---------- start ----------
  async function init() {
    Metro.topbar("Track diagram",
      '<label>Show <select id="lineSel"><option value="all">All lines</option>' + LINE_ORDER.map((l) => '<option value="' + l + '">' + Metro.LINES[l].name + "</option>").join("") + "</select></label>" +
      '<button id="zout" title="zoom out">&minus;</button><button id="zin" title="zoom in">+</button><button id="zfit" title="fit to width">fit</button><button id="zfull" title="full screen (F)"><svg class="ico" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 3H5a2 2 0 0 0-2 2v3M16 3h3a2 2 0 0 1 2 2v3M8 21H5a2 2 0 0 1-2-2v-3M16 21h3a2 2 0 0 0 2-2v-3"/></svg></button>');
    $("lineSel").value = view;
    Metro.status("loading track data…");
    const [routes, circuits] = await Promise.all([Metro.data("routes"), Metro.data("circuits")]);
    buildModel(routes, circuits);
    svg = $("svg");
    hook();
    initialZoom();
    if (focusStation) focusOn(focusStation.c[0]);
    pollPositions();
    Metro.poll(pollGis, GIS_MS);
    Metro.poll(pollIncidents, INC_MS);
    document.addEventListener("visibilitychange", () => { if (!document.hidden) pollPositions(); });
    document.addEventListener("metro:key", () => { posDelay = POS_MS; pollPositions(); });
  }

  window.Diagram = { get lines() { return lines; }, get positions() { return positions; }, get gis() { return gisById; }, onRoute, C, nearestRoute, draw, fit, initialZoom, legibleMin, fitWidth, focusOn, get cellW() { return cellW; },
    setPositions(list) { positions = list; renderTrains(); }, get rects() { return rects; } };
  init().catch((e) => Metro.status("failed to load: " + e.message, true));
})();
