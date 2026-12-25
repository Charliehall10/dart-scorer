// Automatic calibration: finds the dartboard in a camera frame and fits the
// four calibration points, then keeps them aligned if the camera wobbles.
//
// How: the red and green double and treble rings are found by colour, an ellipse
// fitted to the double ring gives a first guess, and that guess is refined by
// matching a model of the board (which beds are red, green, black or cream)
// against the picture.
import { SEGS, CAL_PTS } from './board.js';
import { homography, apply } from './vision.js';

const AW = 720; // width of the analysis image
let cv = null, cx = null;

// ---------- feature maps ----------
export function features(video) {
  const vw = video.videoWidth, vh = video.videoHeight;
  if (!vw || !vh) return null;
  const s = Math.min(1, AW / vw);
  const w = Math.round(vw * s), h = Math.round(vh * s);
  cv ||= document.createElement('canvas');
  if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; cx = null; }
  cx ||= cv.getContext('2d', { willReadFrequently: true });
  cx.drawImage(video, 0, 0, w, h);
  return maps(cx.getImageData(0, 0, w, h).data, w, h);
}

function blur(a, w, h) {
  const t = new Float32Array(a.length);
  for (let y = 0; y < h; y++) {
    const o = y * w;
    for (let x = 1; x < w - 1; x++) t[o + x] = (a[o + x - 1] + a[o + x] + a[o + x + 1]) / 3;
  }
  for (let y = 1; y < h - 1; y++) {
    const o = y * w;
    for (let x = 0; x < w; x++) a[o + x] = (t[o + x - w] + t[o + x] + t[o + x + w]) / 3;
  }
}

function pct(a, q) {
  const hist = new Uint32Array(256);
  for (let i = 0; i < a.length; i += 2) hist[Math.min(255, a[i] | 0)]++;
  let target = (a.length / 2) * q, c = 0;
  for (let v = 0; v < 256; v++) { c += hist[v]; if (c >= target) return v; }
  return 255;
}

function maps(px, w, h) {
  const n = w * h, red = new Float32Array(n), grn = new Float32Array(n), bri = new Float32Array(n);
  for (let i = 0, j = 0; i < n; i++, j += 4) {
    const r = px[j], g = px[j + 1], b = px[j + 2];
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), c = mx - mn;
    bri[i] = (r * 77 + g * 150 + b * 29) >> 8;
    if (c < 18) continue;
    let hue = mx === r ? ((g - b) / c) * 60 : mx === g ? ((b - r) / c + 2) * 60 : ((r - g) / c + 4) * 60;
    if (hue < 0) hue += 360;
    const dr = Math.min(hue, 360 - hue);
    if (dr < 35) red[i] = c * (1 - dr / 35);
    const dg = Math.abs(hue - 140);
    if (dg < 55) grn[i] = c * (1 - dg / 55);
  }
  blur(red, w, h); blur(grn, w, h); blur(bri, w, h);
  const pr = Math.max(1, pct(red, 0.995)), pg = Math.max(1, pct(grn, 0.995));
  const b0 = pct(bri, 0.05), b1 = Math.max(b0 + 1, pct(bri, 0.95));
  for (let i = 0; i < n; i++) {
    red[i] = Math.min(1.4, red[i] / pr);
    grn[i] = Math.min(1.4, grn[i] / pg);
    bri[i] = Math.min(1, Math.max(0, (bri[i] - b0) / (b1 - b0)));
  }
  return { w, h, red, grn, bri, colourful: pr > 14 && pg > 10 };
}

// ---------- board model ----------
const P = (r, deg, c, w) => { const a = (deg - 90) * Math.PI / 180; return { x: r * Math.cos(a), y: r * Math.sin(a), c, w }; };
const COARSE = [], EDGES = [];
SEGS.forEach((s, i) => {
  const even = i % 2 === 0, col = even ? 'R' : 'G', bed = even ? 'D' : 'L';
  const nxtCol = even ? 'G' : 'R', nxtBed = even ? 'L' : 'D';
  const a0 = i * 18;
  for (const da of [-6, -3, 0, 3, 6]) for (const r of [164.5, 167.5, 101.5, 104.5]) COARSE.push(P(r, a0 + da, col, 1));
  for (const da of [-6, -2, 2, 6]) for (const r of [114, 128, 142, 154, 26, 44, 62, 82]) COARSE.push(P(r, a0 + da, bed, 0.6));
  for (const da of [-4, 4]) COARSE.push(P(177, a0 + da, 'D', 0.3));
  // ring edges, for precision
  for (const da of [-5, 0, 5]) {
    const a = a0 + da;
    EDGES.push(P(168.8, a, col, 1), P(171.6, a, 'D', 0.5), P(163.2, a, col, 1), P(160.6, a, bed, 0.6));
    EDGES.push(P(105.8, a, col, 1), P(108.4, a, bed, 0.6), P(100.2, a, col, 1), P(97.6, a, bed, 0.6));
  }
  // segment edges, for rotation
  for (const r of [166, 103, 135, 60]) {
    const d = 1.7 / r * 180 / Math.PI, b = a0 + 9;
    const isRing = r === 166 || r === 103;
    EDGES.push(P(r, b - d, isRing ? col : bed, isRing ? 1 : 0.6), P(r, b + d, isRing ? nxtCol : nxtBed, isRing ? 1 : 0.6));
  }
});
for (let k = 0; k < 12; k++) COARSE.push(P(11, k * 30, 'G', 1));
for (const r of [0, 3]) for (let k = 0; k < 4; k++) COARSE.push(P(r, k * 90, 'R', 1));
const FINE = COARSE.concat(EDGES);

function bil(m, w, u, v) {
  const x = u | 0, y = v | 0, fx = u - x, fy = v - y, i = y * w + x;
  return (m[i] * (1 - fx) + m[i + 1] * fx) * (1 - fy) + (m[i + w] * (1 - fx) + m[i + w + 1] * fx) * fy;
}

function scoreH(F, H, S) {
  let s = 0, wIn = 0;
  for (const p of S) {
    const ww = H[6] * p.x + H[7] * p.y + H[8];
    if (ww <= 0) continue;
    const u = (H[0] * p.x + H[1] * p.y + H[2]) / ww, v = (H[3] * p.x + H[4] * p.y + H[5]) / ww;
    if (!(u >= 1 && v >= 1 && u < F.w - 2 && v < F.h - 2)) continue;
    const r = bil(F.red, F.w, u, v), g = bil(F.grn, F.w, u, v);
    let val;
    if (p.c === 'R') val = r - g;
    else if (p.c === 'G') val = g - r;
    else {
      const b = bil(F.bri, F.w, u, v);
      val = (p.c === 'D' ? 0.6 * (0.5 - b) : 0.6 * (b - 0.5)) - 0.5 * (r + g);
    }
    s += p.w * Math.max(-1, Math.min(1, val));
    wIn += p.w;
  }
  return { s, q: wIn ? s / wIn : 0 };
}

const scorePts = (F, pts, S) => { const H = homography(CAL_PTS, pts); return H ? scoreH(F, H, S) : { s: -1e9, q: 0 }; };

// Pattern search over the four points (plus moves of the whole set).
function refine(F, pts, step, minStep, S) {
  let best = scorePts(F, pts, S);
  let guard = 0;
  while (step >= minStep && guard++ < 400) {
    const c = [0, 1].map(k => pts.reduce((a, p) => a + p[k], 0) / 4);
    const rad = Math.max(10, pts.reduce((a, p) => a + Math.hypot(p[0] - c[0], p[1] - c[1]), 0) / 4);
    const cand = [];
    for (let k = 0; k < 8; k++) for (const d of [1, -1]) { const q = pts.map(p => [...p]); q[k >> 1][k & 1] += d * step; cand.push(q); }
    for (const d of [1, -1]) {
      cand.push(pts.map(p => [p[0] + d * step, p[1]]), pts.map(p => [p[0], p[1] + d * step]));
      const z = 1 + d * step / rad;
      cand.push(pts.map(p => [c[0] + (p[0] - c[0]) * z, c[1] + (p[1] - c[1]) * z]));
      const a = d * step / rad, ca = Math.cos(a), sa = Math.sin(a);
      cand.push(pts.map(p => [c[0] + (p[0] - c[0]) * ca - (p[1] - c[1]) * sa, c[1] + (p[0] - c[0]) * sa + (p[1] - c[1]) * ca]));
    }
    let bq = null, bs = best;
    for (const q of cand) { const r = scorePts(F, q, S); if (r.s > bs.s + 1e-6) { bs = r; bq = q; } }
    if (bq) { pts = bq; best = bs; } else step /= 2;
  }
  return { pts, ...best };
}

// ---------- finding the rings ----------
function jacobi(A) {
  const n = A.length, V = A.map((r, i) => r.map((_, j) => (i === j ? 1 : 0))), a = A.map(r => [...r]);
  for (let sweep = 0; sweep < 60; sweep++) {
    let off = 0;
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) off += a[i][j] ** 2;
    if (off < 1e-18) break;
    for (let p = 0; p < n; p++) for (let q = p + 1; q < n; q++) {
      if (Math.abs(a[p][q]) < 1e-30) continue;
      const th = (a[q][q] - a[p][p]) / (2 * a[p][q]);
      const t = Math.sign(th || 1) / (Math.abs(th) + Math.sqrt(th * th + 1));
      const c = 1 / Math.sqrt(t * t + 1), s = t * c;
      for (let k = 0; k < n; k++) {
        const akp = a[k][p], akq = a[k][q];
        a[k][p] = c * akp - s * akq; a[k][q] = s * akp + c * akq;
      }
      for (let k = 0; k < n; k++) {
        const apk = a[p][k], aqk = a[q][k];
        a[p][k] = c * apk - s * aqk; a[q][k] = s * apk + c * aqk;
      }
      for (let k = 0; k < n; k++) {
        const vkp = V[k][p], vkq = V[k][q];
        V[k][p] = c * vkp - s * vkq; V[k][q] = s * vkp + c * vkq;
      }
    }
  }
  return { vals: a.map((r, i) => r[i]), vecs: V };
}

// Least-squares ellipse through points, trimming outliers. Returns {cx, cy, A, B, th} or null.
function fitEllipse(xs, ys) {
  let idx = xs.map((_, i) => i);
  let res = null;
  for (let round = 0; round < 3; round++) {
    const n = idx.length;
    if (n < 12) return res;
    let mx = 0, my = 0;
    for (const i of idx) { mx += xs[i]; my += ys[i]; }
    mx /= n; my /= n;
    let sc = 0;
    for (const i of idx) sc += (xs[i] - mx) ** 2 + (ys[i] - my) ** 2;
    sc = Math.sqrt(sc / n) || 1;
    const S = Array.from({ length: 6 }, () => Array(6).fill(0));
    const row = i => { const x = (xs[i] - mx) / sc, y = (ys[i] - my) / sc; return [x * x, x * y, y * y, x, y, 1]; };
    for (const i of idx) { const r = row(i); for (let a = 0; a < 6; a++) for (let b = a; b < 6; b++) S[a][b] += r[a] * r[b]; }
    for (let a = 0; a < 6; a++) for (let b = 0; b < a; b++) S[a][b] = S[b][a];
    const { vals, vecs } = jacobi(S);
    let k = 0; for (let i = 1; i < 6; i++) if (vals[i] < vals[k]) k = i;
    let [A, B, C, D, E, Fc] = vecs.map(r => r[k]);
    if (A + C < 0) [A, B, C, D, E, Fc] = [-A, -B, -C, -D, -E, -Fc];
    const det = 4 * A * C - B * B;
    if (det <= 0) return res;
    const x0 = (B * E - 2 * C * D) / det, y0 = (B * D - 2 * A * E) / det;
    const F0 = A * x0 * x0 + B * x0 * y0 + C * y0 * y0 + D * x0 + E * y0 + Fc;
    const tr = A + C, dd = Math.sqrt((A - C) ** 2 + B * B);
    const l1 = (tr + dd) / 2, l2 = (tr - dd) / 2;
    const a2 = -F0 / l2, b2 = -F0 / l1;
    if (!(a2 > 0 && b2 > 0)) return res;
    const th = 0.5 * Math.atan2(B, A - C) + Math.PI / 2; // direction of the long axis
    res = { cx: x0 * sc + mx, cy: y0 * sc + my, A: Math.sqrt(a2) * sc, B: Math.sqrt(b2) * sc, th };
    // trim the worst-fitting 15%
    const err = idx.map(i => { const r = row(i); return [Math.abs(r[0] * A + r[1] * B + r[2] * C + r[3] * D + r[4] * E + r[5] * Fc), i]; }).sort((p, q) => p[0] - q[0]);
    idx = err.slice(0, Math.floor(err.length * 0.85)).map(e => e[1]);
  }
  return res;
}

// Red/green regions: ring-shaped ones (double and treble rings) and small filled ones (the bull).
function regions(F) {
  const w = F.w >> 1, h = F.h >> 1, n = w * h;
  const m = new Uint8Array(n);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * 2) * F.w + x * 2;
    if (F.red[i] > 0.3 || F.grn[i] > 0.3) m[y * w + x] = 1;
  }
  const lab = new Int32Array(n), stack = new Int32Array(n), rings = [], blobs = [];
  let nl = 0;
  for (let i = 0; i < n; i++) {
    if (!m[i] || lab[i]) continue;
    nl++;
    let sp = 0, x0 = w, y0 = h, x1 = 0, y1 = 0, cnt = 0, sx = 0, sy = 0;
    stack[sp++] = i; lab[i] = nl;
    while (sp) {
      const k = stack[--sp], x = k % w, y = (k / w) | 0;
      cnt++; sx += x; sy += y;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
        const xx = x + dx, yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
        const q = yy * w + xx;
        if (m[q] && !lab[q]) { lab[q] = nl; stack[sp++] = q; }
      }
    }
    const bw = x1 - x0 + 1, bh = y1 - y0 + 1, fill = cnt / (bw * bh);
    const reg = { id: nl, cnt, x0, y0, x1, y1, size: bw * bh, cx: (sx / cnt) * 2 + 1, cy: (sy / cnt) * 2 + 1 };
    if (fill <= 0.55 && cnt >= n * 0.0015 && bw >= 10 && bh >= 6) rings.push(reg);
    else if (cnt >= 4 && fill > 0.35) blobs.push(reg);
  }
  rings.sort((a, b) => b.size - a.size);
  return { w, h, lab, rings: rings.slice(0, 3), blobs };
}

// Points on the outer edge of a ring region, by casting rays out from a point inside it.
function outerEdge(R, reg, ox, oy) {
  const { w, h, lab } = R, xs = [], ys = [];
  const hx = (ox - 1) / 2, hy = (oy - 1) / 2;
  const far = Math.hypot(reg.x1 - reg.x0, reg.y1 - reg.y0) + 4;
  for (let k = 0; k < 180; k++) {
    const a = k / 180 * Math.PI * 2, dx = Math.cos(a), dy = Math.sin(a);
    let last = -1, lx = 0, ly = 0, out = Infinity;
    for (let t = 0; t < far; t += 0.5) {
      const x = Math.round(hx + dx * t), y = Math.round(hy + dy * t);
      if (x < 0 || y < 0 || x >= w || y >= h) { out = t; break; }
      if (lab[y * w + x] === reg.id) { last = t; lx = x; ly = y; }
    }
    if (last < 0 || out - last < 4) continue; // missed the ring, or it carries on past the picture's edge
    if (lx <= 1 || ly <= 1 || lx >= w - 2 || ly >= h - 2) continue;
    xs.push(lx * 2 + 1 + dx); ys.push(ly * 2 + 1 + dy);
  }
  return { xs, ys };
}

function pixelsOf(R, reg) {
  const xs = [], ys = [];
  for (let y = reg.y0; y <= reg.y1; y++) for (let x = reg.x0; x <= reg.x1; x++) if (R.lab[y * R.w + x] === reg.id) { xs.push(x * 2 + 1); ys.push(y * 2 + 1); }
  return [xs, ys];
}

// Exact first guess under perspective: the bull's image c and the ring's image ellipse e
// (a circle of r mm) give four points a quarter-turn apart, via conjugate lines through c.
function perspectiveGuess(e, r, c, phi) {
  const ca = Math.cos(e.th), sa = Math.sin(e.th);
  // ellipse as a conic: d' Q d = 1, d = p - centre
  const q11 = ca * ca / e.A ** 2 + sa * sa / e.B ** 2, q22 = sa * sa / e.A ** 2 + ca * ca / e.B ** 2;
  const q12 = ca * sa * (1 / e.A ** 2 - 1 / e.B ** 2);
  const Qv = (v, u) => v[0] * (q11 * u[0] + q12 * u[1]) + v[1] * (q12 * u[0] + q22 * u[1]);
  const wv = [c[0] - e.cx, c[1] - e.cy];
  if (Qv(wv, wv) >= 1) return null; // bull outside the ring
  const hit = v => {
    const A = Qv(v, v), B = 2 * Qv(v, wv), C = Qv(wv, wv) - 1, D = B * B - 4 * A * C;
    if (D <= 0 || A <= 0) return null;
    const t1 = (-B - Math.sqrt(D)) / (2 * A), t2 = (-B + Math.sqrt(D)) / (2 * A);
    return [[c[0] + v[0] * t2, c[1] + v[1] * t2], [c[0] + v[0] * t1, c[1] + v[1] * t1]];
  };
  // conic matrix (homogeneous) for the pole of a line
  const ce = [e.cx, e.cy];
  const M = [[q11, q12, -(q11 * ce[0] + q12 * ce[1])], [q12, q22, -(q12 * ce[0] + q22 * ce[1])], [0, 0, 0]];
  M[2][0] = M[0][2]; M[2][1] = M[1][2];
  M[2][2] = q11 * ce[0] ** 2 + 2 * q12 * ce[0] * ce[1] + q22 * ce[1] ** 2 - 1;
  const v1 = [ca, sa];
  const ch = [c[0], c[1], 1], c2 = [c[0] + v1[0], c[1] + v1[1], 1];
  const l1 = [ch[1] * c2[2] - ch[2] * c2[1], ch[2] * c2[0] - ch[0] * c2[2], ch[0] * c2[1] - ch[1] * c2[0]];
  const pole = solve3(M, l1);
  if (!pole) return null;
  const l2 = [ch[1] * pole[2] - ch[2] * pole[1], ch[2] * pole[0] - ch[0] * pole[2], ch[0] * pole[1] - ch[1] * pole[0]];
  let v2 = [l2[1], -l2[0]];
  const n2 = Math.hypot(v2[0], v2[1]);
  if (!n2) return null;
  v2 = [v2[0] / n2, v2[1] / n2];
  const a = hit(v1), b = hit(v2);
  if (!a || !b) return null;
  let [p1, p3] = a, [p2, p4] = b;
  // keep the board's handedness: a quarter turn from p1 should reach p2
  if ((p1[0] - c[0]) * (p2[1] - c[1]) - (p1[1] - c[1]) * (p2[0] - c[0]) < 0) [p2, p4] = [p4, p2];
  const f = phi * Math.PI / 180;
  const B4 = [0, 1, 2, 3].map(k => [r * Math.cos(f + k * Math.PI / 2), r * Math.sin(f + k * Math.PI / 2)]);
  const H = homography(B4, [p1, p2, p3, p4]);
  return H ? CAL_PTS.map(([x, y]) => apply(H, x, y)) : null;
}

function solve3(M, b) {
  const [a, bb, c] = M[0], [d, e, f] = M[1], [g, h, i] = M[2];
  const det = a * (e * i - f * h) - bb * (d * i - f * g) + c * (d * h - e * g);
  if (Math.abs(det) < 1e-18) return null;
  const inv = [[e * i - f * h, c * h - bb * i, bb * f - c * e], [f * g - d * i, a * i - c * g, c * d - a * f], [d * h - e * g, bb * g - a * h, a * e - bb * d]];
  return inv.map(r => (r[0] * b[0] + r[1] * b[1] + r[2] * b[2]) / det);
}

// Board point (mm) -> picture, for a first guess from an ellipse at radius r mm, turned by phi degrees.
function guessPts(e, r, phi) {
  const ca = Math.cos(e.th), sa = Math.sin(e.th), cp = Math.cos(phi * Math.PI / 180), sp = Math.sin(phi * Math.PI / 180);
  return CAL_PTS.map(([x, y]) => {
    const bx = (x * cp - y * sp) / r, by = (x * sp + y * cp) / r;
    const ex = bx * e.A, ey = by * e.B;
    return [e.cx + ex * ca - ey * sa, e.cy + ex * sa + ey * ca];
  });
}

// Of the ten fits that look identical (the colours repeat every two segments), pick the one
// with 20 nearest the top of the picture. turn shifts that choice by two segments at a time.
function upright(pts, turn = 0) {
  const H = homography(CAL_PTS, pts);
  if (!H) return pts;
  let best = null, bu = -Infinity;
  const cands = [];
  for (let k = 0; k < 10; k++) {
    const a = k * 36 * Math.PI / 180, ca = Math.cos(a), sa = Math.sin(a);
    const q = CAL_PTS.map(([x, y]) => apply(H, x * ca - y * sa, x * sa + y * ca));
    const c = apply(H, 0, 0), top = q[0];
    const up = -(top[1] - c[1]) / (Math.hypot(top[0] - c[0], top[1] - c[1]) || 1);
    cands.push(q);
    if (up > bu) { bu = up; best = k; }
  }
  return cands[(best + turn + 100) % 10];
}

export const MIN_QUALITY = 0.22;

// Find the board from scratch. Returns {ok, pts (0..1), quality, msg}.
export function autoAlign(video, dbg) {
  const F = features(video);
  if (dbg) dbg.F = F;
  if (!F) return { ok: false, msg: 'The camera isn’t ready yet' };
  if (!F.colourful) return { ok: false, msg: 'Can’t see the red and green rings. Check the board is in view and lit.' };
  const R = regions(F);
  const found = R.rings;
  if (dbg) dbg.rings = found.map(r => ({ n: r.cnt, size: r.size })), dbg.blobs = R.blobs.length;
  if (!found.length) return { ok: false, msg: 'Couldn’t find the board’s rings. Make sure the whole board is in the picture.' };
  const hyps = [];
  for (const rg of found) {
    // the bull: a small filled red/green blob inside the ring, nearest its middle
    const mid = [(rg.x0 + rg.x1) + 1, (rg.y0 + rg.y1) + 1];
    let bull = null, bd = Infinity;
    for (const b of R.blobs) {
      if (b.cx < rg.x0 * 2 || b.cx > rg.x1 * 2 + 2 || b.cy < rg.y0 * 2 || b.cy > rg.y1 * 2 + 2) continue;
      if (b.size > rg.size * 0.05) continue;
      const d = Math.hypot(b.cx - mid[0], b.cy - mid[1]);
      if (d < bd) { bd = d; bull = [b.cx, b.cy]; }
    }
    const o = bull || mid;
    const edge = outerEdge(R, rg, o[0], o[1]);
    const e = edge.xs.length >= 20 ? fitEllipse(edge.xs, edge.ys) : fitEllipse(...pixelsOf(R, rg));
    if (!e || e.A > F.w * 2 || e.B < 4) continue;
    if (dbg) (dbg.fits ||= []).push({ bull, e, edgePts: edge.xs.length });
    for (const r of [170, 107]) {
      let bp = null, bs = -Infinity;
      for (let phi = 0; phi < 36; phi += 2) {
        const pts = (bull && perspectiveGuess(e, r, bull, phi)) || guessPts(e, r, phi);
        const sc = scorePts(F, pts, COARSE).s;
        if (sc > bs) { bs = sc; bp = pts; }
      }
      if (bp) hyps.push({ pts: bp, s: bs, e });
    }
  }
  if (!hyps.length) return { ok: false, msg: 'Couldn’t find the board’s rings. Make sure the whole board is in the picture.' };
  hyps.sort((a, b) => b.s - a.s);
  if (dbg) dbg.hyps = hyps.map(h => ({ s: +h.s.toFixed(1), e: h.e, pts: h.pts }));
  let best = null;
  for (const h of hyps.slice(0, 2)) {
    const size = Math.max(h.e.A, 20);
    let r = refine(F, h.pts, size * 0.06, 0.5, COARSE);
    r = refine(F, r.pts, 1, 0.08, FINE);
    if (dbg) (dbg.refined ||= []).push({ s: +r.s.toFixed(1), q: +r.q.toFixed(3), pts: r.pts });
    if (!best || r.s > best.s) best = r;
  }
  const pts = upright(best.pts);
  const q = scorePts(F, pts, FINE).q;
  if (q < MIN_QUALITY) return { ok: false, quality: q, msg: 'Couldn’t line up the board well enough. Try more light, or place the dots by hand.' };
  return { ok: true, quality: q, pts: pts.map(([u, v]) => [u / F.w, v / F.h]) };
}

// Re-fit near the current points, to follow a camera that has moved a little.
// Returns {pts (0..1), shift (pixels in the analysis image), quality, before}.
export function track(video, ptsN) {
  const F = features(video);
  if (!F || !F.colourful) return null;
  const start = ptsN.map(([u, v]) => [u * F.w, v * F.h]);
  const before = scorePts(F, start, FINE);
  const r = refine(F, start, 3, 0.08, FINE);
  const shift = r.pts.reduce((a, p, i) => a + Math.hypot(p[0] - start[i][0], p[1] - start[i][1]), 0) / 4;
  return { pts: r.pts.map(([u, v]) => [u / F.w, v / F.h]), shift, quality: r.q, before: before.q };
}

// Turn the fit by two segments (when 20 isn't where the app guessed).
export function turnPts(ptsN, dir, vw, vh) {
  const pts = ptsN.map(([u, v]) => [u * vw, v * vh]);
  const H = homography(CAL_PTS, pts);
  if (!H) return ptsN;
  const a = dir * 36 * Math.PI / 180, ca = Math.cos(a), sa = Math.sin(a);
  return CAL_PTS.map(([x, y]) => apply(H, x * ca - y * sa, x * sa + y * ca)).map(([u, v]) => [u / vw, v / vh]);
}
