// Camera, calibration maths and dart detection.
import { CAL_PTS } from './board.js';

// ---------- linear algebra ----------
function solve(A, b) {
  const n = b.length;
  const M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    const d = M[c][c];
    if (Math.abs(d) < 1e-12) return null;
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c] / d;
      if (f) for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((r, i) => r[n] / r[i]);
}

// 3x3 homography (row-major, 9 numbers) mapping src points onto dst points.
export function homography(src, dst) {
  const A = [], b = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = src[i], [u, v] = dst[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
  }
  const h = solve(A, b);
  return h ? [...h, 1] : null;
}

export function apply(H, x, y) {
  const w = H[6] * x + H[7] * y + H[8];
  return [(H[0] * x + H[1] * y + H[2]) / w, (H[3] * x + H[4] * y + H[5]) / w];
}

export function inv3(m) {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
  const det = a * A + b * B + c * C;
  if (Math.abs(det) < 1e-12) return null;
  return [A, -(b * i - c * h), b * f - c * e, B, a * i - c * g, -(a * f - c * d), C, -(a * h - b * g), a * e - b * d].map(v => v / det);
}

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = a => Math.hypot(a[0], a[1], a[2]);
const scale = (a, k) => [a[0] * k, a[1] * k, a[2] * k];

// Rough camera pose from the board homography, so we know which way darts stick out
// of the board in the picture. Assumes square pixels and a centred principal point.
export function pose(H, vw, vh) {
  const cx = vw / 2, cy = vh / 2;
  const c1 = [H[0] - cx * H[6], H[3] - cy * H[6], H[6]];
  const c2 = [H[1] - cx * H[7], H[4] - cy * H[7], H[7]];
  const c3 = [H[2] - cx * H[8], H[5] - cy * H[8], H[8]];
  const D = Math.max(vw, vh);
  const ok = f2 => f2 > 0 && Math.sqrt(f2) > 0.3 * D && Math.sqrt(f2) < 4 * D;
  let f2 = -(c1[0] * c2[0] + c1[1] * c2[1]) / (c1[2] * c2[2]);
  if (!ok(f2)) f2 = (c2[0] ** 2 + c2[1] ** 2 - c1[0] ** 2 - c1[1] ** 2) / (c1[2] ** 2 - c2[2] ** 2);
  if (!ok(f2)) f2 = (0.85 * D) ** 2;
  const f = Math.sqrt(f2);
  const m = c => [c[0] / f, c[1] / f, c[2]];
  const m1 = m(c1), m2 = m(c2), m3 = m(c3);
  const l = 2 / (norm(m1) + norm(m2));
  let r1 = scale(m1, l), r2 = scale(m2, l), t = scale(m3, l);
  if (t[2] < 0) { r1 = scale(r1, -1); r2 = scale(r2, -1); t = scale(t, -1); }
  let r3 = cross(r1, r2);
  if (-dot(r3, t) < 0) r3 = scale(r3, -1); // point the board normal at the camera
  return {
    f,
    camZ: -dot(r3, t), // how far in front of the board the camera is, mm
    // homography from board (x, y) at height h mm in front of the board to video pixels
    planeH(h) {
      const c3 = [0, 1, 2].map(k => h * r3[k] + t[k]);
      const cols = [r1, r2, c3];
      return [0, 1, 2].flatMap(row => cols.map(c => row === 0 ? f * c[0] + cx * c[2] : row === 1 ? f * c[1] + cy * c[2] : c[2]));
    },
    project(X, Y, Z) {
      const p = [0, 1, 2].map(k => X * r1[k] + Y * r2[k] + Z * r3[k] + t[k]);
      return [f * p[0] / p[2] + cx, f * p[1] / p[2] + cy];
    }
  };
}

// ---------- camera ----------
export async function openCamera(deviceId) {
  if (/[?&]sim\b/.test(location.search)) {
    const m = await import('../dev/sim.js');
    return m.simStream();
  }
  if (!navigator.mediaDevices?.getUserMedia) throw Object.assign(new Error('No camera API'), { name: 'NotSupportedError' });
  const size = { width: { ideal: 1920 }, height: { ideal: 1080 } };
  const video = deviceId ? { deviceId: { exact: deviceId }, ...size } : { facingMode: { ideal: 'environment' }, ...size };
  try {
    return await navigator.mediaDevices.getUserMedia({ audio: false, video });
  } catch (e) {
    if (deviceId && e.name === 'OverconstrainedError') return openCamera('');
    throw e;
  }
}

export async function listCameras() {
  try {
    const all = await navigator.mediaDevices.enumerateDevices();
    return all.filter(d => d.kind === 'videoinput');
  } catch { return []; }
}

// ---------- detection ----------
const ROI_R = 228;      // mm around the bull that we watch
const HEIGHTS = [0, 40, 80, 120, 160]; // mm in front of the board: darts stick out this far
const MAXP = 560;       // longest side of the processing image, in pixels
const QUIET_FRAMES = 5; // still frames before we look for a new dart (or 2 frames over 330 ms)

export class Detector {
  constructor() {
    this.cv = document.createElement('canvas');
    this.cx = this.cv.getContext('2d', { willReadFrequently: true });
    this.sens = 0.5;
    this.ready = false;
    this.reset();
  }

  reset() {
    this.ref = null; this.prevG = null; this.state = 'idle'; this.quiet = 0; this.lastRef = 0;
    this.blob = null; this.diff = null; this.peak = 0; this.base = null;
  }

  // pts: four [x, y] calibration points, normalised 0..1 across the video.
  setup(vw, vh, pts) {
    this.ready = false;
    if (!vw || !vh || !pts) return false;
    const H = homography(CAL_PTS, pts.map(p => [p[0] * vw, p[1] * vh]));
    const Hi = H && inv3(H);
    if (!Hi) return false;
    Object.assign(this, { vw, vh, H, Hi, pose: pose(H, vw, vh) });
    // Watch the board and the space in front of it, where the barrels and flights are.
    // (a camera clipped to a ring light sits close to the board, so stay well in front of it)
    const planes = HEIGHTS.filter(h => h < this.pose.camZ * 0.7 || !h)
      .map(h => (h ? this.pose.planeH(h) : H)).map(P => ({ P, Pi: inv3(P) })).filter(p => p.Pi);
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const { P } of planes) for (let i = 0; i < 72; i++) {
      const a = i / 72 * Math.PI * 2;
      const w = P[6] * ROI_R * Math.cos(a) + P[7] * ROI_R * Math.sin(a) + P[8];
      if (w <= 0) continue;
      const [u, v] = apply(P, ROI_R * Math.cos(a), ROI_R * Math.sin(a));
      x0 = Math.min(x0, u); y0 = Math.min(y0, v); x1 = Math.max(x1, u); y1 = Math.max(y1, v);
    }
    x0 = Math.max(0, Math.floor(x0)); y0 = Math.max(0, Math.floor(y0));
    x1 = Math.min(vw, Math.ceil(x1)); y1 = Math.min(vh, Math.ceil(y1));
    if (!(x1 - x0 >= 16 && y1 - y0 >= 16)) return false;
    const s = Math.min(1, MAXP / Math.max(x1 - x0, y1 - y0));
    Object.assign(this, { sx: x0, sy: y0, sw: x1 - x0, sh: y1 - y0, s });
    const pw = this.pw = Math.max(8, Math.round(this.sw * s));
    const ph = this.ph = Math.max(8, Math.round(this.sh * s));
    this.cv.width = pw; this.cv.height = ph;
    const mask = this.mask = new Uint8Array(pw * ph);
    let n = 0;
    for (let y = 0; y < ph; y++) for (let x = 0; x < pw; x++) {
      const u = this.sx + (x + 0.5) / s, v = this.sy + (y + 0.5) / s;
      for (const { Pi } of planes) {
        if (Pi[6] * u + Pi[7] * v + Pi[8] <= 0) continue;
        const [bx, by] = apply(Pi, u, v);
        if (Math.hypot(bx, by) < ROI_R) { mask[y * pw + x] = 1; n++; break; }
      }
    }
    this.maskN = n;
    this.reset();
    this.ready = n > 200;
    return this.ready;
  }

  toBoard(px, py) { return apply(this.Hi, this.sx + px / this.s, this.sy + py / this.s); }
  toVideo(px, py) { return [this.sx + px / this.s, this.sy + py / this.s]; }

  grab(video) {
    this.cx.drawImage(video, this.sx, this.sy, this.sw, this.sh, 0, 0, this.pw, this.ph);
    return this.cx.getImageData(0, 0, this.pw, this.ph).data;
  }

  gray(px) {
    const n = this.pw * this.ph, g = new Uint8Array(n);
    for (let i = 0, j = 0; i < n; i++, j += 4) g[i] = (px[j] * 77 + px[j + 1] * 150 + px[j + 2] * 29) >> 8;
    return g;
  }

  // Feed one frame. Returns null or an event:
  // {kind:'motion'} | {kind:'dart', x, y} | {kind:'big'} | {kind:'none'}
  step(video, now) {
    if (!this.ready) return null;
    const cur = this.grab(video);
    const g = this.gray(cur);
    if (!this.ref) { this.ref = cur; this.prevG = g; this.lastRef = now; return null; }
    const pg = this.prevG, mask = this.mask, MT = 20;
    let mv = 0;
    for (let i = 0; i < g.length; i++) if (mask[i] && Math.abs(g[i] - pg[i]) > MT) mv++;
    this.prevG = g;
    const startN = Math.max(20, this.maskN * 0.0003), quietN = Math.max(8, this.maskN * 0.00015);
    if (this.state === 'idle') {
      if (mv > startN) { this.state = 'moving'; this.quiet = 0; this.quietT = 0; this.frames = 0; this.peak = mv; return { kind: 'motion' }; }
      if (now - this.lastRef > 1200) {
        this.lastRef = now;
        const e = this.evaluate(cur, this.ref);
        this.ref = cur;
        return e.kind === 'none' ? null : e;
      }
      return null;
    }
    this.peak = Math.max(this.peak, mv);
    this.frames++;
    if (mv < quietN) {
      if (!this.quiet++) this.quietT = now;
      // settled: a few still frames, and still for a third of a second
      if (this.quiet >= QUIET_FRAMES || (this.quiet >= 2 && now - this.quietT >= 330)) {
        this.state = 'idle'; this.lastRef = now;
        // a hand or a person moved through the picture: not a dart
        const handy = this.peak > this.maskN * 0.05 || this.frames > 60;
        const e = handy ? { kind: 'big' } : this.evaluate(cur, this.ref);
        this.ref = cur;
        return e;
      }
    } else this.quiet = 0;
    return null;
  }

  // Changed pixels between two frames, with the camera's exposure drift taken out.
  offsets(cur, ref) {
    const mask = this.mask, n = this.pw * this.ph;
    const off = [0, 0, 0];
    let c = 0;
    for (let i = 0; i < n; i += 3) {
      if (!mask[i]) continue;
      const j = i * 4;
      off[0] += cur[j] - ref[j]; off[1] += cur[j + 1] - ref[j + 1]; off[2] += cur[j + 2] - ref[j + 2]; c++;
    }
    if (c) { off[0] /= c; off[1] /= c; off[2] /= c; }
    return off;
  }

  changes(cur, ref) {
    const mask = this.mask, n = this.pw * this.ph;
    const off = this.offsets(cur, ref);
    const T = Math.round(58 - this.sens * 40);
    const bin = new Uint8Array(n);
    let count = 0;
    for (let i = 0, j = 0; i < n; i++, j += 4) {
      if (!mask[i]) continue;
      const d = Math.max(Math.abs(cur[j] - ref[j] - off[0]), Math.abs(cur[j + 1] - ref[j + 1] - off[1]), Math.abs(cur[j + 2] - ref[j + 2] - off[2]));
      if (d > T) { bin[i] = 1; count++; }
    }
    return { bin, count };
  }

  // Is the board back to how it looked in an earlier frame (no dart-sized change left)?
  isClear(base) {
    if (!this.ready || !this.ref || !base || base.length !== this.ref.length) return false;
    const { bin, count } = this.changes(this.ref, base);
    const minA = Math.max(18, this.maskN * 0.00022);
    if (count < minA) return true;
    if (count > this.maskN * 0.02) return false;
    return this.components(bin).bestA < minA;
  }

  // Connected groups of changed pixels (small gaps bridged).
  components(bin) {
    const w = this.pw, h = this.ph, n = w * h;
    const dil = new Uint8Array(n);
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      if (bin[i]) { dil[i] = dil[i - 1] = dil[i + 1] = dil[i - w] = dil[i + w] = dil[i - w - 1] = dil[i - w + 1] = dil[i + w - 1] = dil[i + w + 1] = 1; }
    }
    const lab = new Int32Array(n), stack = new Int32Array(n);
    const cA = [0], cX = [0], cY = [0];
    let nl = 0, best = 0, bestA = 0;
    for (let i = 0; i < n; i++) {
      if (!dil[i] || lab[i]) continue;
      nl++;
      let sp = 0, a = 0, sx = 0, sy = 0;
      stack[sp++] = i; lab[i] = nl;
      while (sp) {
        const k = stack[--sp];
        const x = k % w, y = (k / w) | 0;
        if (bin[k]) { a++; sx += x; sy += y; }
        for (let dy = -1; dy <= 1; dy++) {
          const yy = y + dy;
          if (yy < 0 || yy >= h) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const xx = x + dx;
            if (xx < 0 || xx >= w) continue;
            const q = yy * w + xx;
            if (dil[q] && !lab[q]) { lab[q] = nl; stack[sp++] = q; }
          }
        }
      }
      cA.push(a); cX.push(a ? sx / a + 0.5 : 0); cY.push(a ? sy / a + 0.5 : 0);
      if (a > bestA) { bestA = a; best = nl; }
    }
    return { lab, cA, cX, cY, nl, best, bestA };
  }

  evaluate(cur, ref) {
    const { bin, count } = this.changes(cur, ref);
    const w = this.pw, h = this.ph, n = w * h;
    this.diff = bin;
    if (count > this.maskN * 0.06) { this.blob = null; return { kind: 'big', frac: count / this.maskN }; }
    const minA = Math.max(18, this.maskN * 0.00022);
    if (count < minA) { this.blob = null; return { kind: 'none' }; }
    const { lab, cA, cX, cY, nl, best, bestA } = this.components(bin);
    if (bestA < minA) { this.blob = null; return { kind: 'none' }; }
    // A dark shaft over a black bed can split a dart into pieces (point, barrel, flight).
    // Join the pieces that lie along the line a dart sticks out at this spot.
    const keep = new Uint8Array(nl + 1);
    keep[best] = 1;
    const fl = this.flightAt(cX[best], cY[best]);
    if (fl.mag > 5) {
      for (let k = 1; k <= nl; k++) {
        if (k === best || cA[k] < 3) continue;
        const dx = cX[k] - cX[best], dy = cY[k] - cY[best];
        const along = (dx * fl.ux + dy * fl.uy) / fl.mag, perp = Math.abs(dx * fl.uy - dy * fl.ux);
        if (along > -2.4 && along < 1.3 && perp < 6 + 0.45 * Math.abs(along) * fl.mag) keep[k] = 1;
      }
    }
    let area = 0;
    const xs = [], ys = [];
    for (let i = 0; i < n; i++) if (bin[i] && keep[lab[i]]) { xs.push(i % w + 0.5); ys.push(((i / w) | 0) + 0.5); area++; }
    // A dart that was pulled out leaves the board looking like it did before the turn.
    if (this.base && this.base.length === cur.length) {
      const T = Math.round(58 - this.sens * 40);
      const off = this.offsets(cur, this.base);
      let same = 0;
      for (let k = 0; k < xs.length; k++) {
        const j = (((ys[k] | 0) * w) + (xs[k] | 0)) * 4;
        const d = Math.max(Math.abs(cur[j] - this.base[j] - off[0]), Math.abs(cur[j + 1] - this.base[j + 1] - off[1]), Math.abs(cur[j + 2] - this.base[j + 2] - off[2]));
        if (d <= T) same++;
      }
      if (same > xs.length * 0.6) { this.blob = null; return { kind: 'removed' }; }
    }
    const t = this.findTip(xs, ys);
    const [bx, by] = this.toBoard(t.px, t.py);
    this.blob = t;
    return { kind: 'dart', x: bx, y: by, area, how: t.how };
  }

  // Which way, and how far, a dart sticking straight out 80 mm appears in the picture here.
  flightAt(px, py) {
    const [bx, by] = this.toBoard(px, py);
    const p0 = this.pose.project(bx, by, 0), p1 = this.pose.project(bx, by, 80);
    const fx = (p1[0] - p0[0]) * this.s, fy = (p1[1] - p0[1]) * this.s;
    const mag = Math.hypot(fx, fy) || 1e-9;
    return { ux: fx / mag, uy: fy / mag, mag, fx, fy };
  }

  // Find where the dart enters the board: the end of the blob away from the flights.
  findTip(xs, ys) {
    const n = xs.length;
    let mx = 0, my = 0;
    for (let i = 0; i < n; i++) { mx += xs[i]; my += ys[i]; }
    mx /= n; my /= n;
    let sxx = 0, syy = 0, sxy = 0;
    for (let i = 0; i < n; i++) { const dx = xs[i] - mx, dy = ys[i] - my; sxx += dx * dx; syy += dy * dy; sxy += dx * dy; }
    const th = 0.5 * Math.atan2(2 * sxy, sxx - syy);
    const vx = Math.cos(th), vy = Math.sin(th), qx = -vy, qy = vx;
    const T = new Float32Array(n), S = new Float32Array(n);
    for (let i = 0; i < n; i++) { const dx = xs[i] - mx, dy = ys[i] - my; T[i] = dx * vx + dy * vy; S[i] = dx * qx + dy * qy; }
    const sorted = Float32Array.from(T).sort();
    const tmin = sorted[Math.floor(n * 0.01)], tmax = sorted[Math.min(n - 1, Math.ceil(n * 0.99) - 1)];
    const L = Math.max(1, tmax - tmin);
    const spread = (lo, hi) => {
      let c = 0, s = 0, s2 = 0;
      for (let i = 0; i < n; i++) if (T[i] >= lo && T[i] <= hi) { c++; s += S[i]; s2 += S[i] * S[i]; }
      return c ? Math.sqrt(Math.max(0, s2 / c - (s / c) ** 2)) : 0;
    };
    const wMin = spread(tmin, tmin + 0.25 * L), wMax = spread(tmax - 0.25 * L, tmax);
    // which way do flights point in the picture at this spot?
    let atMin = wMin < wMax, how = 'width';
    const { fx, fy, mag } = this.flightAt(mx, my);
    if (mag > 5) {
      const c = (vx * fx + vy * fy) / mag;
      if (Math.abs(c) > 0.45) { atMin = c > 0; how = 'angle'; }
    }
    // Round blob seen face-on: the tip sits behind the flight, offset against the flight direction.
    if (L < 2.2 * Math.max(wMin, wMax, 1) && mag > 2) {
      let ex = 0, ey = 0, best = -Infinity;
      for (let i = 0; i < n; i++) { const p = -(xs[i] * fx + ys[i] * fy) / mag; if (p > best) { best = p; ex = xs[i]; ey = ys[i]; } }
      return { px: (ex + mx) / 2, py: (ey + my) / 2, mx, my, vx, vy, L, how: 'round' };
    }
    const tipT = atMin ? tmin : tmax;
    const band = Math.max(1.5, 0.06 * L);
    let c = 0, s = 0;
    for (let i = 0; i < n; i++) if (Math.abs(T[i] - tipT) <= band) { c++; s += S[i]; }
    const sm = c ? s / c : 0;
    return { px: mx + vx * tipT + qx * sm, py: my + vy * tipT + qy * sm, mx, my, vx, vy, L, how };
  }
}
