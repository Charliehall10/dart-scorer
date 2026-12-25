// Development only: a fake camera that films a 3D dartboard, so detection can be
// tested without a real board. Open the app with ?sim to use it.
import { drawBoard, CAL_PTS } from '../js/board.js';

export function simStream(opt = {}) {
  // ?sim = phone on a stand in front; ?sim=ring = webcam clipped to a ring light around the board
  const ring = /[?&]sim=ring/.test(location.search);
  const W = 1280, H = 720, f = ring ? 640 : 1050, cx = W / 2, cy = H / 2;
  const C = opt.cam || (ring ? [215, 250, 130] : [380, 260, 820]); // camera position in board mm (z towards the thrower)
  // camera looks at the bull
  const fw = norm(C.map(v => -v));
  const up = [0, -1, 0];
  const right = norm(cross(up, fw)), down = cross(right, fw);
  const Rm = [right, down, fw];
  const toCam = P => { const d = [P[0] - C[0], P[1] - C[1], P[2] - C[2]]; return Rm.map(r => r[0] * d[0] + r[1] * d[1] + r[2] * d[2]); };
  const proj = P => { const q = toCam(P); return [f * q[0] / q[2] + cx, f * q[1] / q[2] + cy, q[2]]; };

  // board texture: 2 px per mm
  const T = 1000, tex = document.createElement('canvas');
  tex.width = T; tex.height = T;
  const tc = tex.getContext('2d');
  tc.fillStyle = '#6d5b48'; tc.fillRect(0, 0, T, T); // wall
  drawBoard(tc, T / 2, T / 2, 2, { font: 'sans-serif' });
  const td = tc.getImageData(0, 0, T, T).data;

  const cv = document.createElement('canvas');
  cv.width = W; cv.height = H;
  const c = cv.getContext('2d');
  const base = c.createImageData(W, H);
  for (let v = 0; v < H; v++) for (let u = 0; u < W; u++) {
    const dc = [(u - cx) / f, (v - cy) / f, 1];
    const dw = [0, 1, 2].map(k => Rm[0][k] * dc[0] + Rm[1][k] * dc[1] + Rm[2][k] * dc[2]);
    const lam = -C[2] / dw[2];
    const X = C[0] + lam * dw[0], Y = C[1] + lam * dw[1];
    const tx = Math.round(X * 2 + T / 2), ty = Math.round(Y * 2 + T / 2);
    const o = (v * W + u) * 4;
    if (lam > 0 && tx >= 0 && ty >= 0 && tx < T && ty < T) {
      const i = (ty * T + tx) * 4;
      base.data[o] = td[i]; base.data[o + 1] = td[i + 1]; base.data[o + 2] = td[i + 2];
    } else { base.data[o] = 90; base.data[o + 1] = 80; base.data[o + 2] = 70; }
    base.data[o + 3] = 255;
  }

  const darts = [];
  let hand = 0;
  const off = [0, 0]; // tripod wobble: shift the whole picture
  const flightCols = ['#e0412f', '#2a7fd4', '#f2c230'];

  function drawDart(d) {
    // the dart leans up a little: flights higher than the tip
    const dir = norm([d.lean, -0.28 + d.tilt, 1]);
    const at = t => [d.x + dir[0] * t, d.y + dir[1] * t, dir[2] * t];
    const seg = (t0, t1, wmm, col) => {
      const a = proj(at(t0)), b = proj(at(t1));
      c.strokeStyle = col; c.lineCap = 'round';
      c.lineWidth = Math.max(1, wmm * f / ((a[2] + b[2]) / 2));
      c.beginPath(); c.moveTo(a[0], a[1]); c.lineTo(b[0], b[1]); c.stroke();
    };
    seg(0, 30, 2.4, '#d9d9de');
    seg(30, 75, 7, '#55565c');
    seg(75, 108, 4, '#121212');
    // flight: two fins seen at an angle
    const p0 = proj(at(108)), p1 = proj(at(150));
    const side = [dir[2], 0, -dir[0]];
    const q1 = proj([at(150)[0] + side[0] * 18, at(150)[1], at(150)[2] + side[2] * 18]);
    const q2 = proj([at(150)[0], at(150)[1] - 18, at(150)[2]]);
    c.fillStyle = d.col;
    c.beginPath(); c.moveTo(p0[0], p0[1]); c.lineTo(q1[0], q1[1]); c.lineTo(p1[0], p1[1]); c.closePath(); c.fill();
    c.beginPath(); c.moveTo(p0[0], p0[1]); c.lineTo(q2[0], q2[1]); c.lineTo(p1[0], p1[1]); c.closePath(); c.fill();
  }

  let frame = 0;
  function paint() {
    frame++;
    c.fillStyle = '#5a4b3c'; c.fillRect(0, 0, W, H);
    c.putImageData(base, off[0], off[1]);
    c.save(); c.translate(off[0], off[1]);
    const flick = Math.sin(frame / 7) * 0.015;
    if (flick > 0) { c.fillStyle = `rgba(255,255,255,${flick})`; c.fillRect(0, 0, W, H); }
    for (const d of darts) {
      if (d.wob > 0) { d.wob--; d.lean = d.lean0 + Math.sin(d.wob) * 0.04 * d.wob / 6; }
      drawDart(d);
    }
    c.restore();
    if (hand > 0) {
      hand--;
      const k = hand / 30;
      c.fillStyle = '#c99b7d';
      c.beginPath(); c.ellipse(W * (0.3 + 0.4 * k), H * 0.45, 170, 120, 0.4, 0, 7); c.fill();
      if (hand === 10) darts.length = 0;
    }
  }
  setInterval(paint, 33);
  paint();

  const calib = CAL_PTS.map(([x, y]) => { const p = proj([x, y, 0]); return [p[0] / W, p[1] / H]; });
  window.__sim = {
    calib,
    throw(x, y, o = {}) { const lean = o.lean ?? (Math.random() - 0.5) * 0.3; darts.push({ x, y, lean, lean0: lean, tilt: o.tilt ?? (Math.random() - 0.5) * 0.2, wob: 6, col: flightCols[darts.length % 3] }); },
    pull() { hand = 30; },
    clear() { darts.length = 0; },
    nudge(dx, dy) { off[0] += dx; off[1] += dy; },
    darts
  };
  return cv.captureStream(30);
}

function norm(a) { const l = Math.hypot(...a); return a.map(v => v / l); }
function cross(a, b) { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
