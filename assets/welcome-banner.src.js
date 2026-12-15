// Painted "Welcome" banner renderer — animated.
// Reproduces the visual language of the reference image, in motion:
//   - impasto oil-paint field, strokes fanning out of a sulphur glow in the
//     lower-left corner, emerald -> lime -> yellow-green -> pastel yellow
//   - white stencil/chalk "Welcome" painted on with grain, held, then swept
//     off again; the field keeps slowly dragging underneath
// Fully procedural (value noise + bristle strokes), no external assets.
//
// usage: node paint.js <out.(png|gif)> [W H seed frames]
//         out.png  -> one still frame
//         out.gif  -> looping animation
const { createCanvas, GifEncoder } = require("@napi-rs/canvas");
const fs = require("fs");

const OUT = process.argv[2] || "welcome.gif";
const OUT_W = +(process.argv[3] || 960);
const OUT_H = +(process.argv[4] || 269);
const SEED = +(process.argv[5] || 7);
const FRAMES = +(process.argv[6] || 72);   // total frames in the loop
const FPS = +(process.argv[7] || 15);      // playback speed -> loop length
const SS = 1;                              // supersample (1 = speed for video)
const W = OUT_W * SS,
  H = OUT_H * SS;

// ------------------------------------------------------------------ rng / noise
function mulberry32(a) {
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
let rand = mulberry32(SEED * 7919 + 13);
// Every frame gets its own deterministic stream: the loop is reproducible and
// adjacent frames decorrelate instead of crawling.
function reseed(fi) {
  rand = mulberry32((SEED * 7919 + 13 + fi * 104729) | 0);
}
const rr = (a, b) => a + (b - a) * rand();
const gauss = () => {
  let u = 0,
    v = 0;
  while (!u) u = rand();
  while (!v) v = rand();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
};

const NG = 256;
const lat = new Float32Array(NG * NG);
for (let i = 0; i < lat.length; i++) lat[i] = rand();
const fade = (t) => t * t * (3 - 2 * t);
function noise(x, y) {
  const xi = Math.floor(x),
    yi = Math.floor(y);
  const xf = fade(x - xi),
    yf = fade(y - yi);
  const x0 = ((xi % NG) + NG) % NG,
    y0 = ((yi % NG) + NG) % NG;
  const x1 = (x0 + 1) % NG,
    y1 = (y0 + 1) % NG;
  const a = lat[y0 * NG + x0],
    b = lat[y0 * NG + x1],
    c = lat[y1 * NG + x0],
    d = lat[y1 * NG + x1];
  const top = a + (b - a) * xf;
  const bot = c + (d - c) * xf;
  return top + (bot - top) * yf;
}
function fbm(x, y, oct = 4) {
  let s = 0,
    amp = 0.5,
    f = 1,
    n = 0;
  for (let i = 0; i < oct; i++) {
    s += amp * noise(x * f, y * f);
    n += amp;
    amp *= 0.5;
    f *= 2.07;
  }
  return s / n;
}

// fbm that repeats exactly every `period` cells in x: the classic trick of
// blending the field with a copy shifted by one period, weighted so only the
// wrapped ends are mixed. Cheap and seamless.
function fbmPeriodic(x, y, period, oct = 4) {
  const w = Math.cos((x / period) * Math.PI);   // +1 at x=0, -1 at x=period
  const a = fbm(x, y, oct);
  const b = fbm(x - period, y, oct);
  // at x=0: use b (which is x=-period, identical to x=period) ; at x=period: use a
  const t = (w + 1) / 2;
  return a * (1 - t) + b * t;
}

// ------------------------------------------------------------------ palette
const mixc = (a, b, t) => ({ r: a.r + (b.r - a.r) * t, g: a.g + (b.g - a.g) * t, b: a.b + (b.b - a.b) * t });
const rgb = (c, k = 1) =>
  `rgb(${Math.min(255, Math.max(0, c.r * k)) | 0},${Math.min(255, Math.max(0, c.g * k)) | 0},${Math.min(255, Math.max(0, c.b * k)) | 0})`;

const EMERALD = { r: 34, g: 116, b: 64 };
const EMERALD_D = { r: 16, g: 88, b: 52 };
const GREEN2 = { r: 58, g: 146, b: 70 };
const LIME = { r: 104, g: 175, b: 76 };
const YGREEN = { r: 148, g: 194, b: 86 };
const PASTEL = { r: 232, g: 234, b: 124 };
const SULPHUR = { r: 240, g: 238, b: 150 };
const WHITE = { r: 243, g: 249, b: 230 };

let cv = createCanvas(W, H);
let ctx = cv.getContext("2d");

// ------------------------------------------------------------------ base field
// The paint never leaves flat colour showing: a soft, ray-structured wash of
// the palette is laid down first and every stroke rides on top of it.
// The reference's light: a sulphur bloom burning in from the lower-left, and
// a brighter band of green lying along the diagonal from it, while the upper
// right settles into deep emerald.
// The underpainting. Every term is periodic in u so the strip can be tiled
// horizontally with no visible step: `sink` uses a wrapped distance rather
// than raw u, and the glow/band use a wrapped coordinate too.
function fieldColor(u, v) {
  u = ((u % 1) + 1) % 1;
  // wrapped signed distance to a target column (in [-0.5, 0.5])
  const wd = (x, target) => {
    let d = x - target;
    d = d - Math.round(d);
    return d;
  };
  const cu = Math.cos(2 * Math.PI * u), su = Math.sin(2 * Math.PI * u);

  // glow anchored at the lower-left corner (u = 0)
  const du = wd(u, 0) * 0.9, dv = (v - 1) * 1.0;
  const glow = Math.exp(-(du * du + dv * dv) / (0.5 * 0.5));

  // rays radiating from that corner
  const ang = Math.atan2(v - 1, du + 1e-6);
  const rays = 0.5 + 0.5 * Math.sin(ang * 19 + 3.0 * fbmPeriodic(u * 7, v * 6, 7, 3));

  // diagonal band (wrapped, since it must not jump at u = 0/1)
  const db = wd(u + v, 0.86);
  const band = Math.exp(-Math.pow(db / 0.30, 2));

  const light = fbmPeriodic(u * 7 + 11, v * 8.5, 7, 4);
  let c = mixc(EMERALD_D, EMERALD, 0.2 + 0.75 * light);
  c = mixc(c, GREEN2, 0.25 * band);
  const lowBand = band * Math.pow(Math.min(1, v * 1.35), 1.4);
  c = mixc(c, LIME, Math.min(1, 0.72 * lowBand * (0.55 + 0.45 * rays) + 0.3 * light * band));
  c = mixc(c, YGREEN, Math.pow(glow, 1.5) * 0.85 * rays + 0.25 * band * band);
  c = mixc(c, SULPHUR, Math.pow(glow, 2.4) * 0.9);

  // deep emerald sink in the upper right — also periodic
  const sx = wd(u, 0.9) * 0.55 + (1 - v) * 0.45;
  const sink = Math.max(0, (sx - 0.42) / 0.58);
  c = mixc(c, EMERALD_D, 0.6 * sink * sink);
  return c;
}

const BASE = createCanvas(W * 2, H);
{
  const bctx = BASE.getContext("2d");
  const img = bctx.createImageData(W * 2, H);
  const d = img.data;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W * 2; x++) {
      const i = (y * W * 2 + x) * 4;
      const u = (x % W) / W,
        v = y / H;
      // 1) periodic base colour from the wrapped profile
      const c = fieldColor(u, v);
      // 2) paper grain: periodic in x so the strip wraps without a step
      const ax = W / (26 * SS);
      const k = 0.9 + 0.2 * fbmPeriodic(x / (26 * SS), v * H / (26 * SS), ax, 3);
      d[i] = c.r * k;
      d[i + 1] = c.g * k;
      d[i + 2] = c.b * k;
      d[i + 3] = 255;
    }
  }
  bctx.putImageData(img, 0, 0);
}

// ------------------------------------------------------------------ brush engine
// A stroke is drawn stroke-first into a scratch alpha mask, batched per
// colour band, then stamped onto the field. Each stroke is a family of
// bristles: parallel lanes that wander, thin out at the ends, carry a
// per-lane dry-brush load, and leave fine specks of bare canvas behind.
// 2W wide: the paint is built for a two-width strip so it can be slid
const FW2 = { w: W * 2, h: H };
const SPECKS = createCanvas(W * 2, H);
const spx = SPECKS.getContext("2d");
const HILITE = createCanvas(W * 2, H);
const hlx = HILITE.getContext("2d");
// scratch buffers are reused for every stroke — allocating a W*H canvas per
// stroke would dominate the cost of a 64-frame render
const MASK = createCanvas(W * 2, H);
const MASKX = MASK.getContext("2d");
const BAND = createCanvas(W * 2, H);
const BANDX = BAND.getContext("2d");

function strokeMask(pts, width, opts) {
  const m = MASK;
  const g = MASKX;
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.globalCompositeOperation = "source-over";
  g.clearRect(0, 0, W * 2, H);
  const bristles = Math.max(5, Math.round(width / (4.5 * SS)));
  const ragged = opts.ragged ?? 0.5;
  const taper = opts.taper ?? 0.3;
  const wob = opts.wobble ?? 0.5;

  // resample the polyline with slight perpendicular wetness
  let total = 0;
  const segLen = [0];
  for (let i = 1; i < pts.length; i++) {
    const l = Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    total += l;
    segLen.push(total);
  }
  const samples = [];
  const STEP = 2.5 * SS;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1],
      b = pts[i];
    const seg = Math.hypot(b.x - a.x, b.y - a.y) || 1e-3;
    const n = Math.max(1, Math.round(seg / STEP));
    const nx = -(b.y - a.y) / seg,
      ny = (b.x - a.x) / seg;
    for (let k = 0; k < n; k++) {
      const t = k / n;
      const x = a.x + (b.x - a.x) * t,
        y = a.y + (b.y - a.y) * t;
      const wet = (noise((x + y) * 0.03, y * 0.02) - 0.5) * width * 0.10;
      samples.push({ x: x + nx * wet, y: y + ny * wet, u: (segLen[i - 1] + seg * t) / total, nx, ny, i });
    }
  }
  const last = pts[pts.length - 1];
  samples.push({ x: last.x, y: last.y, u: 1, nx: samples.at(-1).nx, ny: samples.at(-1).ny, i: pts.length - 1 });

  for (let b = 0; b < bristles; b++) {
    const t = (b + 0.5) / bristles;
    const lane = (t - 0.5) * width;
    const cell = width / bristles;
    const jit = 1 + 0.18 * gauss();
    const laneWander = rand() * 100;
    g.beginPath();
    let started = false;
    let prev = null;
    for (const s of samples) {
      const edge = Math.min(1, 2.1 * Math.min(s.u, 1 - s.u));
      const tipFade = 0.35 + 0.65 * Math.pow(edge, 0.6);
      const th = cell * (0.55 + 0.5 * rand() * 0 + 0.45) * tipFade * 0.5; // half thickness base
      const wander =
        (noise(s.u * 5 + laneWander, laneWander * 0.37) - 0.5) * width * 0.09 * wob +
        (noise(s.u * 17 + laneWander, laneWander) - 0.5) * width * 0.035;
      const off = lane * jit + wander;
      const x = s.x + s.nx * off,
        y = s.y + s.ny * off;
      // dry-brush load: long streaks of missing paint
      const load = noise(s.u * 9 + laneWander * 2, laneWander + 3);
      const keep = rand() < 1 - ragged * Math.pow(1 - load, 2);
      if (!keep || th < 0.25) {
        started = false;
        prev = null;
        continue;
      }
      const h = th * (0.5 + 0.7 * load);
      if (!started) {
        g.moveTo(x + s.nx * h, y + s.ny * h);
        g.lineTo(x - s.nx * h, y - s.ny * h);
        started = true;
      } else {
        const p = prev;
        g.lineTo(x + s.nx * h, y + s.ny * h);
        g.lineTo(x - s.nx * h, y - s.ny * h);
        g.lineTo(p.x - p.nx * p.h, p.y - p.ny * p.h);
        g.closePath();
      }
      prev = { x, y, nx: s.nx, ny: s.ny, h };
    }
    g.fillStyle = "#fff";
    g.fill();
  }
  return m;
}

function paintStroke(pts, width, color, opts = {}) {
  const mask = strokeMask(pts, width, opts);
  const band = BAND;
  const bg = BANDX;
  bg.setTransform(1, 0, 0, 1, 0, 0);
  bg.globalCompositeOperation = "source-over";
  bg.globalAlpha = 1;
  // colour built from a few random stops across the stroke's extent
  let x0 = 1e9,
    y0 = 1e9,
    x1 = -1e9,
    y1 = -1e9;
  for (const p of pts) {
    x0 = Math.min(x0, p.x);
    y0 = Math.min(y0, p.y);
    x1 = Math.max(x1, p.x);
    y1 = Math.max(y1, p.y);
  }
  const gx = bg.createLinearGradient(x0, y0, x1, y1);
  const stops = 7;
  for (let i = 0; i <= stops; i++) {
    // hue drift within the stroke + a lighter ridge near the middle
    let c = mixc(color, WHITE, 0.04 * rand());
    if (i > 1 && i < stops - 1) c = mixc(c, WHITE, 0.06 * rand());
    gx.addColorStop(i / stops, rgb(c, 0.92 + 0.16 * rand()));
  }
  bg.fillStyle = gx;
  bg.fillRect(0, 0, W * 2, H);
  bg.globalCompositeOperation = "destination-in";
  bg.drawImage(mask, 0, 0);
  bg.globalCompositeOperation = "source-over";

  ctx.globalAlpha = opts.alpha ?? 1;
  ctx.drawImage(band, 0, 0, band.width, band.height, 0, 0, band.width, band.height);
  ctx.globalAlpha = 1;

  // impasto specks + ridge highlight, deposited only where the mask is
  const k = opts.specks ?? 0.11;
  const region = {
    x: Math.max(0, Math.floor(x0)),
    y: Math.max(0, Math.floor(y0)),
    w: Math.min(W * 2 - Math.max(0, Math.floor(x0)), Math.ceil(x1 - x0 + 2)),
    h: Math.min(H - Math.max(0, Math.floor(y0)), Math.ceil(y1 - y0 + 2)),
  };
  const mdata = mask.getContext("2d").getImageData(region.x, region.y, Math.max(1, region.w), Math.max(1, region.h)).data;
  const nSpecks = (region.w * region.h * k) / (SS * SS * 26);
  for (let i = 0; i < nSpecks; i++) {
    const px = (rand() * region.w) | 0,
      py = (rand() * region.h) | 0;
    if (mdata[(py * region.w + px) * 4 + 3] < 140) continue;
    const x = region.x + px,
      y = region.y + py;
    const r = rr(0.5, 1.7) * SS;
    if (rand() < 0.75) {
      spx.fillStyle = `rgba(255,255,255,${rr(0.25, 0.8)})`;
    } else {
      spx.fillStyle = `rgba(20,40,20,${rr(0.15, 0.4)})`;
    }
    spx.beginPath();
    spx.arc(x, y, r, 0, 6.2832);
    spx.fill();
  }
  // long thin ridge strokes: a narrow brighter band along one lane
  if (rand() < (opts.ridges ?? 0.5)) {
    const t = rand();
    const lane = (t - 0.5) * width * 0.7;
    hlx.globalCompositeOperation = "source-over";
    hlx.strokeStyle = `rgba(255,255,255,${rr(0.05, 0.12)})`;
    hlx.lineWidth = rr(0.8, 2.4) * SS;
    hlx.lineCap = "round";
    hlx.beginPath();
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      const q = pts[Math.min(i + 1, pts.length - 1)];
      const dx = q.x - p.x,
        dy = q.y - p.y,
        dl = Math.hypot(dx, dy) || 1;
      const x = p.x + (-dy / dl) * lane,
        y = p.y + (dx / dl) * lane;
      i === 0 ? hlx.moveTo(x, y) : hlx.lineTo(x, y);
    }
    hlx.stroke();
  }
}

// a slightly curved polyline heading off at `ang`, `len` long
function sweep(x, y, ang, len, curl, nseg = 7) {
  const pts = [{ x, y }];
  let a = ang;
  const step = len / nseg;
  for (let i = 0; i < nseg; i++) {
    a += curl * (1 / nseg) + gauss() * 0.035;
    x += Math.cos(a) * step;
    y += Math.sin(a) * step;
    pts.push({ x, y });
  }
  return pts;
}

// ------------------------------------------------------------------ the field
// Strokes may run anywhere, but their DENSITY follows a flow: dense along the
// diagonal band that runs from the sulphur corner through the centre, sparse
// in the calm upper-right. That is what keeps the surface from reading as
// uniform fur.
const CX = -W * 0.08,
  CY = H * 1.05;
// positions are sampled in source space; the whole field then slides with a
// travelling offset inside [0,W), so nothing ever runs out of paint
const mkPos = () => ({ x: rr(0, STRIP), y: rr(-H * 0.18, H * 1.18) });
// wide, soft bloom anchored at the lower-left corner
const glowAt = (u, v) => Math.exp(-Math.pow(Math.hypot(u * 0.62, (v - 1) * 1.05) / 0.62, 2));
const bandAt = (u, v) => Math.exp(-Math.pow((u + v - 0.9) / 0.34, 2));

// Rejection-sample a position weighted by the band / glow.
function flowPos() {
  for (let k = 0; k < 200; k++) {
    const p = mkPos();
    const u = p.x / W,
      v = p.y / H;
    const w = 0.25 + 0.75 * (0.55 + 0.6 * rand());
    if (rand() < w) return p;
  }
  return mkPos();
}

// Flow angle at a point: roughly along the reference's diagonal sweeps.
const flowAngle = (x, y) => {
  const u = x / W,
    v = y / H;
  return -0.42 + 0.5 * (fbm(u * 2.2, v * 2.2) - 0.5) + Math.atan2(y - CY, x - CX) * 0.28;
};

const K = 2; // draw the field twice, W apart, so it wraps without a seam

// Draws the field translated by srcShift; the visible frame is cut from
// 0..W during compositing.
const STRIP = W * 2; // the paint is built on a two-width strip
function renderField(...shifts) {
for (const SH of shifts) {
const wrapP = (p) => ({ x: p.x + SH, y: p.y });
// glow/band are anchored to the frame, not the drift: evaluate unshifted
// Soft horizontal lightness that repeats every tile (so the strip wraps) and
// never keys off a single edge — the frame-anchored LIGHT layer does the rest.
const GLOW = (x, y) => {
  const u = ((x - SH) % W + W) % W / W;
  const b = 0.5 - 0.5 * Math.cos(2 * Math.PI * u);   // 0 at u=0, back to 0 at u=1
  return glowAt(u, y / H) * 0.6 + b * 0.4;
};
const A = (x, y) => flowAngle(x - SH, y);
// pass 1: deep shadow sweeps
for (let i = 0; i < 220; i++) {
  const p = wrapP(flowPos());
  const ang = A(p.x, p.y) + gauss() * 0.3;
  const c = mixc(EMERALD_D, EMERALD, rand() * 0.7);
  paintStroke(sweep(p.x, p.y, ang, rr(W * 0.06, W * 0.2), gauss() * 0.06), rr(16, 54) * SS, c, {
    alpha: rr(0.3, 0.7),
    ragged: 0.5,
    specks: 0.06,
    ridges: 0.35,
  });
}
// pass 2: mid greens — the body of the field
for (let i = 0; i < 340; i++) {
  const p = wrapP(flowPos());
  const u = (p.x % W) / W,
    v = p.y / H;
  const gl = GLOW(p.x, p.y);
  let c = mixc(GREEN2, EMERALD, rand());
  c = mixc(c, LIME, gl * 0.35 * rand());
  paintStroke(sweep(p.x, p.y, A(p.x, p.y) + gauss() * 0.28, rr(W * 0.05, W * 0.17), gauss() * 0.06), rr(9, 34) * SS, c, {
    alpha: rr(0.3, 0.7),
    ragged: 0.45,
    specks: 0.09,
  });
}
// pass 3: lime lifts along the band
for (let i = 0; i < 300; i++) {
  const p = wrapP(flowPos());
  const u = (p.x % W) / W,
    v = p.y / H;
  const gl = GLOW(p.x, p.y),
    bd = bandAt(u, v);
  let c = mixc(LIME, YGREEN, rand());
  c = mixc(c, PASTEL, gl * 0.45 * rand());
  paintStroke(sweep(p.x, p.y, A(p.x, p.y) + gauss() * 0.22, rr(W * 0.04, W * 0.14), gauss() * 0.05), rr(5, 22) * SS, c, {
    alpha: rr(0.25, 0.7) * (0.5 + 0.5 * Math.max(gl, bd)),
    ragged: 0.42,
    specks: 0.12,
    ridges: 0.55,
  });
}
// pass 4: the sulphur burn at the lower-left corner
for (let i = 0; i < 110; i++) {
  const a = rr(-Math.PI * 0.75, Math.PI * 0.2);
  const rad = Math.abs(gauss()) * W * 0.17;
  const p = { x: W * 0.02 + Math.cos(a) * rad * 0.42, y: H * 0.94 + Math.sin(a) * rad };
  const c = mixc(PASTEL, SULPHUR, rand());
  paintStroke(sweep(p.x, p.y, A(p.x, p.y) + gauss() * 0.16, rr(W * 0.03, W * 0.11), gauss() * 0.04), rr(4, 13) * SS, c, {
    alpha: rr(0.25, 0.6),
    ragged: 0.38,
    specks: 0.13,
    ridges: 0.7,
  });
}
// pass 5: deep emerald settling into the calm upper-right
for (let i = 0; i < 110; i++) {
  const p = { x: rr(STRIP * 0.35, STRIP * 1.1), y: rr(-H * 0.15, H * 0.55) };
  const c = mixc(EMERALD_D, EMERALD, rand());
  paintStroke(sweep(p.x, p.y, A(p.x, p.y) + gauss() * 0.3, rr(W * 0.06, W * 0.18), gauss() * 0.05), rr(14, 44) * SS, c, {
    alpha: rr(0.25, 0.55),
    ragged: 0.45,
    specks: 0.05,
  });
}

// pass 6: long, near-horizontal streaks — the broad drag marks that give the
// reference its energy. Thin, bright, and they lie flat across the frame.
for (let i = 0; i < 200; i++) {
  const p = wrapP(flowPos());
  const u = (p.x % W) / W,
    v = p.y / H;
  const gl = GLOW(p.x, p.y);
  // strengths fade out toward the top so the upper band stays calm emerald
  const calm = 1 - Math.max(0, Math.min(1, (v - 0.35) / 0.6));
  const ang = A(p.x, p.y) + gauss() * 0.22;
  let c = mixc(GREEN2, LIME, rand() * (0.4 + 0.6 * gl));
  if (rand() < 0.35) c = mixc(c, YGREEN, 0.4 * rand());
  if (gl > 0.3 && rand() < 0.55) c = mixc(c, PASTEL, 0.25 * rand());
  const wdt = rr(1.6, 7) * SS;
  const len = rr(W * 0.08, W * 0.42);
  paintStroke(sweep(p.x, p.y, ang, len, gauss() * 0.02), wdt, c, {
    alpha: rr(0.18, 0.6) * (0.55 + 0.45 * calm),
    ragged: 0.6,
    specks: 0.2,
    ridges: 0.5,
    wobble: 0.25,
  });
}

// pass 7: fine dry-brush filaments — hairline streaks, the "scritch" detail
for (let i = 0; i < 360; i++) {
  const p = wrapP(flowPos());
  const u = (p.x % W) / W,
    v = p.y / H;
  const gl = GLOW(p.x, p.y);
  const ang = A(p.x, p.y) + gauss() * 0.18;
  let c = mixc(LIME, PASTEL, rand() * (0.3 + 0.7 * gl));
  if (rand() < 0.4) c = mixc(c, SULPHUR, 0.4 * rand());
  paintStroke(sweep(p.x, p.y, ang, rr(W * 0.03, W * 0.2), gauss() * 0.02, 5), rr(0.8, 2.4) * SS, c, {
    alpha: rr(0.25, 0.75),
    ragged: 0.7,
    specks: 0.25,
    ridges: 0.2,
    wobble: 0.2,
  });
}
}
}

// ------------------------------------------------------------------ the word
// Heavy condensed caps, white, printed with grain: the mask is eroded by
// noise so the surface reads as chalk/paint printed on canvas, not a solid
// vector glyph, and the background's tooth shows through inside the letters.
//
// Two masks are pre-built: a square-ended one for the brush sweep that paints
// the letters on (left to right) and a ragged/nibbled one for the sweep that
// scrubs them off (right to left). Each frame composites the part of the word
// that has been painted and not yet removed, with a soft edge at the tip.
const word = "Welcome";
const FONT_FAMILY = '"Impact", "Haettenschweiler", "Arial Narrow Bold", "Avenir Next", sans-serif';
const mctx = cv.getContext("2d");
const targetW = W * 0.68;
const targetH = H * 0.5;
mctx.font = `900 10px ${FONT_FAMILY}`;
const unitW = mctx.measureText(word).width;
const fsize = Math.min((targetW / unitW) * 10, (targetH / 0.73) * 10);
const FONT = `900 ${fsize}px ${FONT_FAMILY}`;

const tw = (() => {
  mctx.font = FONT;
  return mctx.measureText(word).width;
})();
const wordX = W * 0.175;
const wordY = H * 0.47 + fsize * 0.36;
const BOX = {
  x0: Math.max(0, (wordX - 6) | 0),
  y0: Math.max(0, (wordY - fsize * 1.02) | 0),
};
BOX.w = Math.min(W - BOX.x0, (tw + 12) | 0);
BOX.h = Math.min(H - BOX.y0, (fsize * 1.02 + 10) | 0);

function buildLetterMask(kind) {
  const c = createCanvas(W, H);
  const g = c.getContext("2d");
  g.font = FONT;
  g.textBaseline = "alphabetic";
  g.fillStyle = "#fff";
  g.save();
  g.translate(wordX, wordY);
  g.rotate(-0.008);
  g.fillText(word, 0, 0);
  g.restore();

  const img = g.getImageData(BOX.x0, BOX.y0, BOX.w, BOX.h);
  const d = img.data;
  for (let y = 0; y < BOX.h; y++) {
    for (let x = 0; x < BOX.w; x++) {
      const i = (y * BOX.w + x) * 4;
      if (!d[i + 3]) continue;
      const gx = (BOX.x0 + x) / SS,
        gy = (BOX.y0 + y) / SS;
      // ink is nearly solid; erosion is fine, sparse, and clumps in patches
      const clump = fbm(gx / 22, gy / 22, 3);
      const tooth = fbm(gx / 1.6, gy / 1.6, 2);
      const n = 0.5 * clump + 0.3 * tooth + 0.2 * rand();
      let keep = n > 0.335;
      if (kind === "erase") {
        // scrubbing leaves torn, streaky edges rather than clean text
        const drag = fbm(gx / 3.5 + 11, gy / 26, 3);
        keep = keep && drag > 0.44;
      }
      d[i + 3] = keep ? 255 : 0;
    }
  }
  g.putImageData(img, BOX.x0, BOX.y0);
  return c;
}

// Give a mask a soft leading edge at column `tip`: only the already-painted
// side survives, and the sweep edge fades in over `feather` px so it reads as
// wet paint rather than a ruler-straight cut.
function brushClipped(mask, tip, dir) {
  const c = createCanvas(W, H);
  const g = c.getContext("2d");
  const feather = Math.max(8, W * 0.03);
  // Region kept, in x:
  const cutX = tip;                       // where the brush head is
  const backX = tip - dir * feather;      // the wet edge trails behind it

  g.drawImage(mask, 0, 0);
  g.globalCompositeOperation = "destination-in";

  // 1) solid remnant: everything strictly behind the sweep
  g.fillStyle = "#000";
  g.beginPath();
  if (dir > 0) g.rect(0, 0, Math.max(0, Math.min(cutX, backX)), H);
  else g.rect(Math.max(cutX, backX), 0, W, H);
  g.fill();

  // 2) wet band: fades out toward the brush head
  const grad = g.createLinearGradient(Math.min(cutX, backX), 0, Math.max(cutX, backX), 0);
  if (dir > 0) {
    grad.addColorStop(0, "rgba(0,0,0,1)");
    grad.addColorStop(1, "rgba(0,0,0,0)");
  } else {
    grad.addColorStop(0, "rgba(0,0,0,0)");
    grad.addColorStop(1, "rgba(0,0,0,1)");
  }
  g.save();
  g.beginPath();
  g.rect(Math.min(cutX, backX), 0, Math.abs(cutX - backX), H);
  g.clip();
  g.fillStyle = grad;
  g.fillRect(Math.min(cutX, backX), 0, Math.abs(cutX - backX), H);
  g.restore();
  return c;
}

const MASK_ON = buildLetterMask("paint");
const MASK_OFF = buildLetterMask("erase");
// the word is laid down as a slightly warm white, with a chalk halo
const WORD_PAINT = createCanvas(W, H);
{
  const g = WORD_PAINT.getContext("2d");
  g.drawImage(MASK_ON, 0, 0);
  g.globalCompositeOperation = "source-in";
  g.fillStyle = rgb(WHITE);
  g.fillRect(0, 0, W, H);
}
const WORD_HALO = createCanvas(W, H);
{
  const g = WORD_HALO.getContext("2d");
  g.globalAlpha = 0.55;
  g.drawImage(MASK_ON, -2 * SS, 2.5 * SS);
  g.globalAlpha = 1;
  g.globalCompositeOperation = "destination-in";
  g.drawImage(MASK_ON, -4.5 * SS, 4.5 * SS);
}

const WORD_L = wordX;
const WORD_R = wordX + tw;

// Hard-edged brush head + its soft dry-brush trail, reused every frame.
function drawBrushHead(x, y, dir, strength) {
  if (strength <= 0.01) return;
  const len = W * 0.11;
  const th = fsize * 0.42 * strength;
  const g = ctx;
  g.save();
  g.translate(x, y);
  g.scale(dir, 1);
  // trail first: tapers back from the head
  const lg = g.createLinearGradient(0, 0, -len, 0);
  lg.addColorStop(0, `rgba(255,255,255,${0.42 * strength})`);
  lg.addColorStop(0.45, `rgba(255,255,255,${0.16 * strength})`);
  lg.addColorStop(1, "rgba(255,255,255,0)");
  g.fillStyle = lg;
  g.beginPath();
  g.moveTo(0, -th * 0.5);
  g.quadraticCurveTo(-len * 0.5, -th * 0.34, -len, -th * 0.04);
  g.lineTo(-len, th * 0.04);
  g.quadraticCurveTo(-len * 0.5, th * 0.34, 0, th * 0.5);
  g.closePath();
  g.fill();
  // dry-brush streaks inside the trail
  g.strokeStyle = `rgba(255,255,255,${0.30 * strength})`;
  g.lineWidth = Math.max(1, th * 0.06);
  for (let i = 0; i < 9; i++) {
    const o = (i / 8 - 0.5) * th * 0.9;
    const l2 = len * rr(0.35, 1);
    g.globalAlpha = rr(0.4, 1);
    g.beginPath();
    g.moveTo(-th * 0.2, o * rr(0.3, 1));
    g.lineTo(-l2, o);
    g.stroke();
  }
  g.globalAlpha = 1;
  // head: bright core, ragged tip
  const hg = g.createRadialGradient(0, 0, 0, 0, 0, th * 0.62);
  hg.addColorStop(0, `rgba(255,255,255,${0.95 * strength})`);
  hg.addColorStop(0.6, `rgba(250,250,240,${0.7 * strength})`);
  hg.addColorStop(1, "rgba(250,250,240,0)");
  g.fillStyle = hg;
  g.beginPath();
  g.ellipse(0, 0, th * 0.34, th * 0.62, 0, 0, 6.2832);
  g.fill();
  g.restore();
}

// ------------------------------------------------------------------ the paint field
// Painted once, 2W wide, so the flow can displace it without ever running out
// of paint or revealing an edge.
const FW = createCanvas(W * 2, H);
{
  const savedCV = cv,
    savedCTX = ctx;
  cv = FW;
  ctx = FW.getContext("2d");
  // BASE is already the full 2W strip
  ctx.drawImage(BASE, 0, 0);
  SPECKS.getContext("2d").clearRect(0, 0, W * 2, H);
  HILITE.getContext("2d").clearRect(0, 0, W * 2, H);
  renderField(0);
  ctx.drawImage(HILITE, 0, 0);
  ctx.drawImage(SPECKS, 0, 0);
  cv = savedCV;
  ctx = savedCTX;
}

// Static light: saturated emerald in the upper right, lime-to-sulphur burning
// in from the lower left, laid over the flowing paint so the glow stays put.
const LIGHT = createCanvas(W, H);
{
  const lc = LIGHT.getContext("2d");
  const img = lc.createImageData(W, H);
  const d = img.data;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      const u = x / W, v = y / H;
      const g = glowAt(u, v);
      // the bright green band lies across the bottom third
      const bb = Math.exp(-Math.pow((u * 0.55 + (v - 0.95) * 1.7) / 0.55, 2)) * (v > 0.35 ? 1 : 0.35);
      // deep emerald up in the right corner
      const sink = Math.max(0, (u * 0.5 + (1 - v) * 0.5 - 0.55) / 0.45);
      let c = mixc(mixc(EMERALD_D, GREEN2, 0.6 + 0.4 * bb), mixc(LIME, YGREEN, Math.pow(g, 1.2)), Math.min(1, g * 1.2));
      c = mixc(c, mixc(YGREEN, SULPHUR, 0.75), Math.pow(g, 3.2));
      c = mixc(c, EMERALD_D, 0.5 * sink * sink);
      d[i] = c.r; d[i + 1] = c.g; d[i + 2] = c.b;
      d[i + 3] = 255 * (0.28 + 0.42 * bb + 0.45 * g);
    }
  }
  lc.putImageData(img, 0, 0);
}

// One frame of the flowing field. All displacement terms are periodic in t,
// so frame FRAMES is frame 0: the loop closes without a jump.
const FLOW = createCanvas(W, H);
const FLOWX = FLOW.getContext("2d");
let GRADE = null,
  GRADE_WARM = null;
const OUT_FIELD = createCanvas(W, H);
const OUT_FIELD_X = OUT_FIELD.getContext("2d");

function fieldFrame(t) {
  const ang = 2 * Math.PI * t;
  // The field drifts sideways as one painted surface, with a slow breathing
  // scale so it is never a rigid pan. Both terms are 2*pi-periodic in t, so
  // the last frame hands over to the first without a jump.
  const g = FLOWX;
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.globalCompositeOperation = "source-over";
  g.clearRect(0, 0, W * 2, H);
  g.imageSmoothingEnabled = true;
  g.imageSmoothingQuality = "high";

  // one full width of travel per loop, plus a little sway
  const dx = t * W + Math.sin(ang) * W * 0.012;
  const dy = Math.sin(ang) * H * 0.02;
  // breathing: +/- 2% so the paint subtly swells
  const sc = 1 + Math.sin(ang) * 0.02;

  // The strip is W wide in "tile" space; scroll of p rewraps at W and is
  // cut from the 2W buffer, so the frame is always full.
  const scroll = Math.round(t * W) % W;      // whole pixels: no sampling seam
  const shake = Math.round(Math.sin(ang) * H * 0.012);
  // Draw one continuous 2W-wide slice out of FW and let it extend past both
  // edges: no tile boundaries can land inside the frame.
  g.save();
  g.translate(-scroll, shake);
  g.drawImage(FW, 0, 0);
  g.restore();

  OUT_FIELD_X.setTransform(1, 0, 0, 1, 0, 0);
  OUT_FIELD_X.globalCompositeOperation = "source-over";
  OUT_FIELD_X.clearRect(0, 0, W, H);
  OUT_FIELD_X.drawImage(FLOW, 0, 0);
  OUT_FIELD_X.save();
  OUT_FIELD_X.globalCompositeOperation = "soft-light";
  OUT_FIELD_X.drawImage(LIGHT, 0, 0);
  OUT_FIELD_X.restore();
  return OUT_FIELD;
}

// ------------------------------------------------------------------ per-frame composition
const CV_UNDER = createCanvas(W, H);

// Timing, in loop fractions. One loop:
//   0.00 – 0.30  paint the word on (a wipe left -> right)
//   0.30 – 0.78  hold, the field keeps moving underneath
//   0.78 – 0.96  scrub it off (right -> left)
//   0.96 – 1.00  bare field, settling back to the start
const T_ON_END = 0.3,
  T_OFF_START = 0.78,
  T_OFF_END = 0.96;
const smooth = (t) => {
  t = Math.max(0, Math.min(1, t));
  return t * t * (3 - 2 * t);
};

function renderFrame(fi) {
  const t = (fi % FRAMES) / FRAMES;
  reseed(fi);

  // ---- field
  // The paint is one seamless, pre-painted canvas. Each frame samples it
  // through a smooth flow that returns to its start at t = 1, so neighbouring
  // frames hold the SAME strokes, displaced — never a fresh random field.
  cv = createCanvas(W, H);
  ctx = cv.getContext("2d");
  ctx.drawImage(fieldFrame(t), 0, 0);

  // ---- the word
  let appear = 0,
    disappear = 0;
  if (t < T_ON_END) appear = smooth(t / T_ON_END);
  else if (t < T_OFF_START) appear = 1;
  else if (t < T_OFF_END) disappear = smooth((t - T_OFF_START) / (T_OFF_END - T_OFF_START));
  else disappear = 1;
  const painted = appear > 0 && disappear < 1;

  if (painted) {
    const tipOn = WORD_L + (WORD_R + W * 0.03 - WORD_L) * appear;
    // scrub starts just past the right edge and travels to just past the left
    const tipOff = WORD_R + W * 0.04 - (WORD_R - WORD_L + W * 0.1) * disappear;
    const shown = brushClipped(MASK_ON, tipOn, +1);
    if (disappear > 0) {
      const gone = brushClipped(MASK_OFF, tipOff, -1);
      const sg = shown.getContext("2d");
      sg.globalCompositeOperation = "destination-out";
      sg.drawImage(gone, 0, 0);
    }
    // halo + body, tinted
    const lay = createCanvas(W, H);
    const lg = lay.getContext("2d");
    lg.globalAlpha = 0.7;
    lg.drawImage(WORD_HALO, 0, 0);
    lg.globalAlpha = 1;
    lg.drawImage(WORD_PAINT, 0, 0);
    // keep only what `shown` allows
    const lg2 = lay.getContext("2d");
    lg2.globalCompositeOperation = "destination-in";
    lg2.drawImage(shown, 0, 0);
    ctx.drawImage(lay, 0, 0);

    // film: a touch of the brushwork shows through the letters
    const film = createCanvas(W, H);
    const fc = film.getContext("2d");
    fc.drawImage(CV_UNDER, 0, 0);
    fc.globalCompositeOperation = "destination-in";
    fc.drawImage(shown, 0, 0);
    ctx.save();
    ctx.globalCompositeOperation = "multiply";
    ctx.globalAlpha = 0.14;
    ctx.drawImage(film, 0, 0);
    ctx.restore();

    // the brush itself
    if (t < T_ON_END) {
      const y = WORD_L + (WORD_R - WORD_L) * appear;
      drawBrushHead(tipOn, wordY - fsize * 0.34 + Math.sin(appear * 7) * fsize * 0.05, +1, Math.min(1, appear * 2.2) * Math.min(1, (1 - appear) * 20 + 1));
    }
    if (disappear > 0 && disappear < 1) {
      drawBrushHead(tipOff, wordY - fsize * 0.30 + Math.sin(disappear * 9) * fsize * 0.06, -1, Math.min(1, disappear * 2.5) * Math.min(1, (1 - disappear) * 20 + 1));
    }
  }

  // ---- grade
  // Static paper tooth: computed once, applied as an overlay so consecutive
  // frames differ only where the paint actually moved.
  if (!GRADE) {
    GRADE = createCanvas(W, H);
    const gc = GRADE.getContext("2d");
    const img = gc.createImageData(W, H);
    const d = img.data;
    const gr = (x, y) => {
      const tooth = (fbm(x / (1.3 * SS), y / (1.3 * SS), 2) - 0.5) * 30;
      const weave = (Math.sin(x * 0.9 + noise(x / 40, y / 40) * 6) * 0.5 + 0.5) * 5 - 2.5;
      return tooth + weave;
    };
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const i = (y * W + x) * 4;
        const n = gr(x, y);
        d[i] = d[i + 1] = d[i + 2] = 128 + n;
        d[i + 3] = 255;
      }
    }
    gc.putImageData(img, 0, 0);
  }
  ctx.save();
  ctx.globalCompositeOperation = "overlay";
  ctx.globalAlpha = 0.55;
  ctx.drawImage(GRADE, 0, 0);
  ctx.restore();
  // warm air near the glow, also static
  if (!GRADE_WARM) {
    GRADE_WARM = createCanvas(W, H);
    const gc = GRADE_WARM.getContext("2d");
    const img = gc.createImageData(W, H);
    const d = img.data;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const i = (y * W + x) * 4;
        const u = x / W, v = y / H;
        const gl = glowAt(u, v);
        d[i] = 255;
        d[i + 1] = 255;
        d[i + 2] = 255;
        d[i + 3] = Math.round(255 * gl * 0.28);
      }
    }
    gc.putImageData(img, 0, 0);
  }
  ctx.save();
  ctx.globalCompositeOperation = "overlay";
  ctx.drawImage(GRADE_WARM, 0, 0);
  ctx.restore();
  return cv;
}

// ------------------------------------------------------------------ output
const out = createCanvas(OUT_W, OUT_H);
const oc = out.getContext("2d");
oc.imageSmoothingEnabled = true;
oc.imageSmoothingQuality = "high";

if (OUT.endsWith(".gif")) {
  const delay = Math.round(1000 / FPS);
  const gif = new GifEncoder(OUT_W, OUT_H, { repeat: 0, quality: 10 });
  for (let f = 0; f < FRAMES; f++) {
    const frame = renderFrame(f);
    oc.clearRect(0, 0, OUT_W, OUT_H);
    oc.drawImage(frame, 0, 0, OUT_W, OUT_H);
    const px = oc.getImageData(0, 0, OUT_W, OUT_H);
    gif.addFrame(new Uint8Array(px.data.buffer, px.data.byteOffset, px.data.byteLength), OUT_W, OUT_H, { delay });
    if (f % 8 === 0) console.log("frame", f, "/", FRAMES);
  }
  fs.writeFileSync(OUT, gif.finish());
  console.log("wrote", OUT, fs.statSync(OUT).size, "bytes");
} else {
  const fi = +(process.argv[8] || 0);
  const frame = renderFrame(fi);
  oc.drawImage(frame, 0, 0, OUT_W, OUT_H);
  fs.writeFileSync(OUT, out.toBuffer("image/png"));
  console.log("wrote", OUT);
}
