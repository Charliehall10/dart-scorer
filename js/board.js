// Dartboard geometry, scoring and drawing. Board coordinates are millimetres,
// origin at the bull, x to the right, y downwards (20 is at the top).

export const SEGS = [20, 1, 18, 4, 13, 6, 10, 15, 2, 17, 3, 19, 7, 16, 8, 11, 14, 9, 12, 5];
export const R = { ib: 6.35, ob: 15.9, ti: 99, to: 107, di: 162, do: 170 };

// Calibration points: outer edge of the double ring, in the middle of 20, 6, 3 and 11.
export const CAL_PTS = [[0, -R.do], [R.do, 0], [0, R.do], [-R.do, 0]];
export const CAL_LABELS = ['20', '6', '3', '11'];

export const COLORS = { dark: '#161616', light: '#eadcb6', red: '#d1342a', green: '#178a4a', wire: '#b9b9b9' };

export function mk(s, m, x, y, auto) {
  const d = { s, m };
  if (x != null && isFinite(x)) { d.x = Math.round(x * 10) / 10; d.y = Math.round(y * 10) / 10; }
  if (auto) d.a = 1;
  return d;
}

export function scoreAt(x, y, auto) {
  const r = Math.hypot(x, y);
  if (r <= R.ib) return mk(25, 2, x, y, auto);
  if (r <= R.ob) return mk(25, 1, x, y, auto);
  if (r > R.do) return mk(0, 0, x, y, auto);
  const a = Math.atan2(x, -y) * 180 / Math.PI;
  const i = Math.floor((((a + 9) % 360) + 360) % 360 / 18);
  const m = r >= R.di ? 2 : (r >= R.ti && r <= R.to) ? 3 : 1;
  return mk(SEGS[i], m, x, y, auto);
}

export const val = d => (d ? d.s * d.m : 0);
export const miss = () => ({ s: 0, m: 0 });

export function label(d) {
  if (!d) return '';
  if (!d.m || !d.s) return 'Miss';
  if (d.s === 25) return d.m === 2 ? 'Bull' : '25';
  return (d.m === 3 ? 'T' : d.m === 2 ? 'D' : '') + d.s;
}

// Name for a bed (S20 inner and outer singles are one bed).
export const bedKey = d => (!d || !d.m ? 'Miss' : d.s === 25 ? (d.m === 2 ? 'Bull' : '25') : (d.m === 3 ? 'T' : d.m === 2 ? 'D' : 'S') + d.s);

// Typical spot for a bed, used to draw a marker for darts entered on the keypad.
export function bedCentre(s, m) {
  if (s === 25) return m === 2 ? [0, 0] : [0, -11];
  const i = SEGS.indexOf(s);
  if (i < 0) return null;
  const r = m === 3 ? 103 : m === 2 ? 166 : 135;
  const a = (i * 18 - 90) * Math.PI / 180;
  return [r * Math.cos(a), r * Math.sin(a)];
}

const rad = deg => deg * Math.PI / 180;

function wedge(ctx, cx, cy, r0, r1, a0, a1) {
  ctx.beginPath();
  ctx.arc(cx, cy, r1, a0, a1);
  ctx.arc(cx, cy, r0, a1, a0, true);
  ctx.closePath();
}

// Draws the board centred at (cx, cy) at sc pixels per millimetre.
// opts.alpha fades it; opts.hi(s, m) => true highlights beds; opts.font sets the number font.
export function drawBoard(ctx, cx, cy, sc, opts = {}) {
  const hi = opts.hi;
  ctx.save();
  ctx.globalAlpha = opts.alpha ?? 1;
  ctx.fillStyle = '#0b0b0b';
  ctx.beginPath(); ctx.arc(cx, cy, 225 * sc, 0, Math.PI * 2); ctx.fill();
  const rings = [[R.ob, R.ti, 1], [R.ti, R.to, 3], [R.to, R.di, 1], [R.di, R.do, 2]];
  SEGS.forEach((s, i) => {
    const a0 = rad(i * 18 - 99), a1 = rad(i * 18 - 81);
    const even = i % 2 === 0;
    for (const [r0, r1, m] of rings) {
      wedge(ctx, cx, cy, r0 * sc, r1 * sc, a0, a1);
      ctx.fillStyle = m === 1 ? (even ? COLORS.dark : COLORS.light) : (even ? COLORS.red : COLORS.green);
      ctx.fill();
      if (hi && hi(s, m)) { ctx.fillStyle = 'rgba(255,214,64,.62)'; ctx.fill(); }
    }
  });
  ctx.fillStyle = COLORS.green;
  ctx.beginPath(); ctx.arc(cx, cy, R.ob * sc, 0, Math.PI * 2); ctx.fill();
  if (hi && hi(25, 1)) { ctx.fillStyle = 'rgba(255,214,64,.62)'; ctx.fill(); }
  ctx.fillStyle = COLORS.red;
  ctx.beginPath(); ctx.arc(cx, cy, R.ib * sc, 0, Math.PI * 2); ctx.fill();
  if (hi && hi(25, 2)) { ctx.fillStyle = 'rgba(255,214,64,.62)'; ctx.fill(); }
  // wires
  ctx.strokeStyle = 'rgba(200,200,200,.55)';
  ctx.lineWidth = Math.max(0.6, 0.9 * sc);
  for (const r of [R.ob, R.ti, R.to, R.di, R.do]) { ctx.beginPath(); ctx.arc(cx, cy, r * sc, 0, Math.PI * 2); ctx.stroke(); }
  SEGS.forEach((s, i) => {
    const a = rad(i * 18 - 99);
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * R.ob * sc, cy + Math.sin(a) * R.ob * sc);
    ctx.lineTo(cx + Math.cos(a) * R.do * sc, cy + Math.sin(a) * R.do * sc);
    ctx.stroke();
  });
  // numbers
  ctx.fillStyle = '#f4f1e8';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `600 ${Math.round(24 * sc)}px ${opts.font || '"Barlow Condensed", system-ui, sans-serif'}`;
  SEGS.forEach((s, i) => {
    const a = rad(i * 18 - 90);
    ctx.fillText(String(s), cx + Math.cos(a) * 197 * sc, cy + Math.sin(a) * 197 * sc);
  });
  ctx.restore();
}
