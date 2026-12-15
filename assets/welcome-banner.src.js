// Painted "Welcome" banner renderer.
// Reproduces the visual language of the reference image:
//   - impasto oil-paint field, strokes fanning out of a sulphur glow in the
//     lower-left corner, emerald -> lime -> yellow-green -> pastel yellow
//   - white stencil/chalk "Welcome" printed with a grainy, eroded texture
// No external assets, fully procedural (value noise + bristle strokes).
//
// usage: node paint.js <out.png> [W H seed]   (needs @napi-rs/canvas)
const { createCanvas } = require("@napi-rs/canvas");
const fs = require("fs");

const OUT_W = +(process.argv[3] || 1500);
const OUT_H = +(process.argv[4] || 420);
const SEED = +(process.argv[5] || 7);
const SS = 2; // supersample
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
const rand = mulberry32(SEED * 7919 + 13);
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

const cv = createCanvas(W, H);
const ctx = cv.getContext("2d");

// ------------------------------------------------------------------ base field
// The paint never leaves flat colour showing: a soft, ray-structured wash of
// the palette is laid down first and every stroke rides on top of it.
// The reference's light: a sulphur bloom burning in from the lower-left, and
// a brighter band of green lying along the diagonal from it, while the upper
// right settles into deep emerald.
function fieldColor(u, v) {
  const glow = Math.exp(-Math.pow(Math.hypot(u * 0.92, (v - 1) * 1.06) / 0.52, 2));
  // diagonal band: distance from the line y = -x (bottom-left -> top-right)
  const band = Math.exp(-Math.pow((u + v - 0.86) / 0.30, 2));
  const rays = 0.5 + 0.5 * Math.sin(Math.atan2(v - 1, u) * 21 + 3.4 * fbm(u * 2.6, v * 2.6));
  const light = fbm(u * 3.3, v * 3.9, 4);
  let c = mixc(EMERALD_D, EMERALD, 0.35 + 0.65 * light);
  c = mixc(c, GREEN2, 0.25 * band);
  const lowBand = band * Math.pow(Math.min(1, v * 1.35), 1.4);
  c = mixc(c, LIME, Math.min(1, 0.72 * lowBand * (0.55 + 0.45 * rays) + 0.3 * light * band));
  c = mixc(c, YGREEN, Math.pow(glow, 1.5) * 0.85 * rays + 0.25 * band * band);
  c = mixc(c, SULPHUR, Math.pow(glow, 2.4) * 0.9);
  // deep emerald sink in the upper right
  const sink = Math.max(0, (u * 0.55 + (1 - v) * 0.45 - 0.42) / 0.58);
  c = mixc(c, EMERALD_D, 0.6 * sink * sink);
  return c;
}
{
  const img = ctx.createImageData(W, H);
  const d = img.data;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      const u = x / W,
        v = y / H;
      const c = fieldColor(u, v);
      const k = 0.9 + 0.2 * fbm((u * W) / (7 * SS), (v * H) / (7 * SS), 3);
      d[i] = c.r * k;
      d[i + 1] = c.g * k;
      d[i + 2] = c.b * k;
      d[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
}

// ------------------------------------------------------------------ brush engine
// A stroke is drawn stroke-first into a scratch alpha mask, batched per
// colour band, then stamped onto the field. Each stroke is a family of
// bristles: parallel lanes that wander, thin out at the ends, carry a
// per-lane dry-brush load, and leave fine specks of bare canvas behind.
const SPECKS = createCanvas(W, H);
const spx = SPECKS.getContext("2d");
const HILITE = createCanvas(W, H);
const hlx = HILITE.getContext("2d");

function strokeMask(pts, width, opts) {
  const m = createCanvas(W, H);
  const g = m.getContext("2d");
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
  const band = createCanvas(W, H);
  const bg = band.getContext("2d");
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
  bg.fillRect(0, 0, W, H);
  bg.globalCompositeOperation = "destination-in";
  bg.drawImage(mask, 0, 0);
  bg.globalCompositeOperation = "source-over";

  ctx.globalAlpha = opts.alpha ?? 1;
  ctx.drawImage(band, 0, 0);
  ctx.globalAlpha = 1;

  // impasto specks + ridge highlight, deposited only where the mask is
  const k = opts.specks ?? 0.11;
  const region = { x: Math.max(0, x0 | 0), y: Math.max(0, y0 | 0), w: Math.min(W, x1 - x0 + 1) | 0, h: Math.min(H, y1 - y0 + 1) | 0 };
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
const mkPos = () => ({ x: rr(-W * 0.12, W * 1.12), y: rr(-H * 0.18, H * 1.18) });
const glowAt = (u, v) => Math.exp(-Math.pow(Math.hypot(u * 0.92, (v - 1) * 1.06) / 0.55, 2));
const bandAt = (u, v) => Math.exp(-Math.pow((u + v - 0.9) / 0.34, 2));

// Rejection-sample a position weighted by the band / glow.
function flowPos() {
  for (let k = 0; k < 200; k++) {
    const p = mkPos();
    const u = p.x / W,
      v = p.y / H;
    const w = 0.22 + 0.78 * Math.max(bandAt(u, v), glowAt(u, v)) * (0.55 + 0.6 * rand());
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

// pass 1: deep shadow sweeps
for (let i = 0; i < 220; i++) {
  const p = flowPos();
  const ang = flowAngle(p.x, p.y) + gauss() * 0.3;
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
  const p = flowPos();
  const u = p.x / W,
    v = p.y / H;
  const gl = glowAt(u, v);
  let c = mixc(GREEN2, EMERALD, rand());
  c = mixc(c, LIME, gl * 0.35 * rand());
  paintStroke(sweep(p.x, p.y, flowAngle(p.x, p.y) + gauss() * 0.28, rr(W * 0.05, W * 0.17), gauss() * 0.06), rr(9, 34) * SS, c, {
    alpha: rr(0.3, 0.7),
    ragged: 0.45,
    specks: 0.09,
  });
}
// pass 3: lime lifts along the band
for (let i = 0; i < 300; i++) {
  const p = flowPos();
  const u = p.x / W,
    v = p.y / H;
  const gl = glowAt(u, v),
    bd = bandAt(u, v);
  let c = mixc(LIME, YGREEN, rand());
  c = mixc(c, PASTEL, gl * 0.45 * rand());
  paintStroke(sweep(p.x, p.y, flowAngle(p.x, p.y) + gauss() * 0.22, rr(W * 0.04, W * 0.14), gauss() * 0.05), rr(5, 22) * SS, c, {
    alpha: rr(0.25, 0.7) * (0.5 + 0.5 * Math.max(gl, bd)),
    ragged: 0.42,
    specks: 0.12,
    ridges: 0.55,
  });
}
// pass 4: the sulphur burn at the lower-left corner
for (let i = 0; i < 170; i++) {
  const a = rr(-Math.PI * 0.7, Math.PI * 0.12);
  const rad = Math.abs(gauss()) * W * 0.17;
  const p = { x: W * 0.02 + Math.cos(a) * rad * 0.42, y: H * 0.94 + Math.sin(a) * rad };
  const c = mixc(PASTEL, SULPHUR, rand());
  paintStroke(sweep(p.x, p.y, flowAngle(p.x, p.y) + gauss() * 0.16, rr(W * 0.03, W * 0.11), gauss() * 0.04), rr(3, 15) * SS, c, {
    alpha: rr(0.4, 0.9),
    ragged: 0.38,
    specks: 0.13,
    ridges: 0.7,
  });
}
// pass 5: deep emerald settling into the calm upper-right
for (let i = 0; i < 110; i++) {
  const p = { x: rr(W * 0.35, W * 1.1), y: rr(-H * 0.15, H * 0.55) };
  const c = mixc(EMERALD_D, EMERALD, rand());
  paintStroke(sweep(p.x, p.y, flowAngle(p.x, p.y) + gauss() * 0.3, rr(W * 0.06, W * 0.18), gauss() * 0.05), rr(14, 44) * SS, c, {
    alpha: rr(0.25, 0.55),
    ragged: 0.45,
    specks: 0.05,
  });
}

// pass 6: long, near-horizontal streaks — the broad drag marks that give the
// reference its energy. Thin, bright, and they lie flat across the frame.
for (let i = 0; i < 200; i++) {
  const p = flowPos();
  const u = p.x / W,
    v = p.y / H;
  const gl = glowAt(u, v);
  // strengths fade out toward the top so the upper band stays calm emerald
  const calm = 1 - Math.max(0, Math.min(1, (v - 0.35) / 0.6));
  const ang = flowAngle(p.x, p.y) + gauss() * 0.22;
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
  const p = flowPos();
  const u = p.x / W,
    v = p.y / H;
  const gl = glowAt(u, v);
  const ang = flowAngle(p.x, p.y) + gauss() * 0.18;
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

ctx.drawImage(HILITE, 0, 0);
ctx.drawImage(SPECKS, 0, 0);

const cvUnder = createCanvas(W, H);
cvUnder.getContext("2d").drawImage(cv, 0, 0);

// ------------------------------------------------------------------ the word
// Heavy condensed caps, white, printed with grain: the mask is eroded by
// noise so the surface reads as chalk/paint printed on canvas, not a solid
// vector glyph, and the background's tooth shows through inside the letters.
const word = "Welcome";
const FONT = '900 10px "Impact", "Haettenschweiler", "Arial Narrow Bold", "Avenir Next", sans-serif';
const mctx = cv.getContext("2d");
// fit: Start x and width taken from the reference proportions
const targetW = W * 0.68;
const targetH = H * 0.5;
mctx.font = FONT;
const unitW = mctx.measureText(word).width;
const fsize = Math.min((targetW / unitW) * 10, (targetH / 0.73) * 10);
mctx.font = `900 ${fsize}px "Impact", "Haettenschweiler", "Arial Narrow Bold", "Avenir Next", sans-serif`;

const textMask = createCanvas(W, H);
const tcx = textMask.getContext("2d");
tcx.font = mctx.font;
tcx.textBaseline = "alphabetic";
tcx.fillStyle = "#fff";
const tw = tcx.measureText(word).width;
const wordX = W * 0.175;
const wordY = H * 0.47 + fsize * 0.36;
tcx.save();
tcx.translate(wordX, wordY);
tcx.rotate(-0.008);
tcx.fillText(word, 0, 0);
tcx.restore();
{
  // Erode the glyphs with grain: every pixel keeps or loses paint by noise,
  // so the letters read as chalk/paint on canvas rather than vector shapes.
  const x0 = Math.max(0, (wordX - 6) | 0),
    y0 = Math.max(0, (wordY - fsize * 1.02) | 0);
  const bw = Math.min(W - x0, (tw + 12) | 0),
    bh = Math.min(H - y0, (fsize * 1.02 + 10) | 0);
  const img = tcx.getImageData(x0, y0, bw, bh);
  const d = img.data;
  for (let y = 0; y < bh; y++) {
    for (let x = 0; x < bw; x++) {
      const a = d[(y * bw + x) * 4 + 3];
      if (!a) continue;
      const gx = (x0 + x) / SS,
        gy = (y0 + y) / SS;
      const gxS = (x0 + x) / SS,
        gyS = (y0 + y) / SS;
      // ink is nearly solid; erosion is fine, sparse, and clumps in patches
      const clump = fbm(gxS / 22, gyS / 22, 3);
      const tooth = fbm(gxS / 1.6, gyS / 1.6, 2);
      const n = 0.5 * clump + 0.3 * tooth + 0.2 * rand();
      const keep = n > 0.335;
      d[(y * bw + x) * 4 + 3] = keep ? 255 : 0;
    }
  }
  tcx.putImageData(img, x0, y0);
}
// Soft chalk halo: a shifted, dimmer copy of the word, so the edges bleed
// into the paint the way a stamped/painted letter does.
{
  const halo = createCanvas(W, H);
  const hc = halo.getContext("2d");
  hc.globalAlpha = 0.55;
  hc.drawImage(textMask, -2 * SS, 2.5 * SS);
  hc.globalAlpha = 1;
  hc.globalCompositeOperation = "destination-in";
  hc.drawImage(textMask, -4.5 * SS, 4.5 * SS);
  tcx.globalAlpha = 0.7;
  tcx.drawImage(halo, 0, 0);
  tcx.globalAlpha = 1;
}

// Lay the word down as opaque paint: a solid white pass first, then a
// slightly warmer pass on the core so it doesn't read as flat #fff.
{
  const tint = createCanvas(W, H);
  const tc = tint.getContext("2d");
  tc.drawImage(textMask, 0, 0);
  tc.globalCompositeOperation = "source-in";
  tc.fillStyle = rgb(WHITE);
  tc.fillRect(0, 0, W, H);
  tc.globalCompositeOperation = "source-over";

  ctx.drawImage(tint, 0, 0);
  // core: shrink the mask a touch and repaint for a chalky body
  const core = createCanvas(W, H);
  const cc = core.getContext("2d");
  cc.drawImage(textMask, 0, 0);
  cc.globalCompositeOperation = "destination-out";
  cc.drawImage(textMask, 1.6 * SS, -1.6 * SS);
  cc.globalCompositeOperation = "source-in";
  cc.fillStyle = "rgb(252,252,248)";
  cc.fillRect(0, 0, W, H);
  ctx.globalAlpha = 0.6;
  ctx.drawImage(core, 0, 0);
  ctx.globalAlpha = 1;

  // Paint film: let a touch of the underlying brushwork read through the
  // letters (the reference's word is a thick but not fully opaque layer).
  const film = createCanvas(W, H);
  const fc = film.getContext("2d");
  fc.drawImage(cvUnder, 0, 0);
  fc.globalCompositeOperation = "destination-in";
  fc.drawImage(textMask, 0, 0);
  ctx.save();
  ctx.globalCompositeOperation = "multiply";
  ctx.globalAlpha = 0.14;
  ctx.drawImage(film, 0, 0);
  ctx.restore();
}

// ------------------------------------------------------------------ grade
// canvas tooth over everything + a touch of warm light in the glow corner
{
  const img = ctx.getImageData(0, 0, W, H);
  const d = img.data;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      const u = x / W,
        v = y / H;
      const tooth = (fbm(x / (1.3 * SS), y / (1.3 * SS), 2) - 0.5) * 30;
      const weave = (Math.sin(x * 0.9 + noise(x / 40, y / 40) * 6) * 0.5 + 0.5) * 5 - 2.5;
      const n = tooth + weave + (rand() - 0.5) * 7;
      // warm air near the glow
      const gl = glowAt(u, v);
      d[i] = Math.min(255, d[i] + n + gl * 5);
      d[i + 1] = Math.min(255, d[i + 1] + n + gl * 3);
      d[i + 2] = Math.min(255, d[i + 2] + n * 0.85 - gl * 3);
    }
  }
  ctx.putImageData(img, 0, 0);
}

// ------------------------------------------------------------------ downscale
const out = createCanvas(OUT_W, OUT_H);
const oc = out.getContext("2d");
oc.imageSmoothingEnabled = true;
oc.imageSmoothingQuality = "high";
oc.drawImage(cv, 0, 0, OUT_W, OUT_H);
fs.writeFileSync(process.argv[2] || "welcome.png", out.toBuffer("image/png"));
console.log("wrote", process.argv[2]);
