import { drawBoard, scoreAt, label, val, miss, mk, bedCentre, bedKey, CAL_PTS, CAL_LABELS, R, SEGS, COLORS } from './board.js';
import { Detector, openCamera, listCameras, homography, apply } from './vision.js';
import { GAMES, derive, newGame, addDart, undo, replaceDart, finishTurn } from './games.js';
import { playerStats, gameSummary } from './stats.js';
import { autoAlign, track, turnPts, MIN_QUALITY } from './autocal.js';
import * as store from './store.js';

const data = store.load();
const S = data.settings;
const app = document.getElementById('app');
const tabs = document.getElementById('tabs');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const save = now => store.save(data, now);
const player = id => data.players.find(p => p.id === id);
const pname = (g, i) => player(g.players[i])?.name || g.names[i] || 'Player';
const pcolor = (g, i) => player(g.players[i])?.color || '#888';
const when = t => new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
const fmt = (v, d = 1) => v == null ? '–' : v.toFixed(d);

let view = 'home';
const ui = {
  type: data.current?.type || 'x01', opts: {}, sel: null,
  statsP: null, statsType: '', statsDays: 0, heat: 'density', flash: -1
};

// ---------------- feedback ----------------
let actx = null;
function beep(f = 880) {
  if (!S.sound) return;
  try {
    actx ||= new (window.AudioContext || window.webkitAudioContext)();
    const o = actx.createOscillator(), g = actx.createGain();
    o.frequency.value = f; g.gain.setValueAtTime(0.15, actx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, actx.currentTime + 0.12);
    o.connect(g).connect(actx.destination); o.start(); o.stop(actx.currentTime + 0.13);
  } catch { }
}
addEventListener('pointerdown', () => { try { actx ||= new (window.AudioContext || window.webkitAudioContext)(); actx.resume(); } catch { } }, { once: true });

function speak(t, queue) {
  if (!S.voice || !t || !('speechSynthesis' in window)) return;
  try {
    if (!queue) speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(t);
    u.lang = 'en-GB'; u.rate = 1.02;
    speechSynthesis.speak(u);
  } catch { }
}

let toastT = 0;
function toast(msg) {
  document.querySelector('.toast')?.remove();
  const t = document.createElement('div');
  t.className = 'toast'; t.textContent = msg;
  document.body.append(t);
  clearTimeout(toastT); toastT = setTimeout(() => t.remove(), 3200);
}

function sheet(html, onClick) {
  const bg = document.createElement('div');
  bg.className = 'sheet-bg';
  bg.innerHTML = `<div class="sheet" role="dialog" aria-modal="true">${html}</div>`;
  const close = () => bg.remove();
  bg.addEventListener('click', e => {
    if (e.target === bg) return close();
    const b = e.target.closest('[data-k]');
    if (b) onClick?.(b.dataset.k, b, close);
  });
  document.body.append(bg);
  return { el: bg.firstElementChild, close };
}

function confirmBox(msg, yes = 'Yes', danger = true) {
  return new Promise(res => {
    sheet(`<h3>${esc(msg)}</h3><div class="row"><button class="btn grow" data-k="no">Cancel</button><button class="btn grow ${danger ? 'go' : 'ok'}" data-k="yes">${esc(yes)}</button></div>`,
      (k, b, close) => { close(); res(k === 'yes'); });
  });
}

// ---------------- camera ----------------
const camEl = document.createElement('div');
camEl.id = 'cam';
camEl.innerHTML = '<video playsinline muted autoplay></video><canvas></canvas><div class="status" data-s=""><i></i><span>Camera off</span></div>';
const video = camEl.querySelector('video'), overlay = camEl.querySelector('canvas'), statusEl = camEl.querySelector('.status');
video.muted = true; video.playsInline = true;
const cam = { stream: null, vw: 0, vh: 0, det: new Detector(), raf: 0, last: 0, awaiting: false, emptyRef: null, drag: null, pts: null, wires: null, test: [], wl: null, want: false, lastTrack: 0, lastMove: 0, aligning: false };

function setStatus(s, text) { statusEl.dataset.s = s; statusEl.lastChild.textContent = text; }
const camLive = () => !!(cam.stream && cam.det.ready);
const calibOK = () => data.calib && cam.vw && Math.abs(data.calib.ar - cam.vw / cam.vh) < 0.05;

function defaultPts() {
  const r = 0.33 * Math.min(cam.vw, cam.vh);
  return [[0.5, 0.5 - r / cam.vh], [0.5 + r / cam.vw, 0.5], [0.5, 0.5 + r / cam.vh], [0.5 - r / cam.vw, 0.5]];
}

function buildWires(pts) {
  const H = homography(CAL_PTS, pts.map(p => [p[0] * cam.vw, p[1] * cam.vh]));
  if (!H) return null;
  const rings = [R.ib, R.ob, R.ti, R.to, R.di, R.do].map(r => Array.from({ length: 73 }, (_, i) => apply(H, r * Math.cos(i / 72 * 2 * Math.PI), r * Math.sin(i / 72 * 2 * Math.PI))));
  const spokes = SEGS.map((s, i) => { const a = (i * 18 - 99) * Math.PI / 180; return [apply(H, R.ob * Math.cos(a), R.ob * Math.sin(a)), apply(H, R.do * Math.cos(a), R.do * Math.sin(a))]; });
  const nums = SEGS.map((s, i) => { const a = (i * 18 - 90) * Math.PI / 180; return [s, apply(H, 192 * Math.cos(a), 192 * Math.sin(a))]; });
  return { H, rings, spokes, nums };
}

function configure() {
  cam.vw = video.videoWidth; cam.vh = video.videoHeight;
  cam.pts = calibOK() ? data.calib.pts.map(p => [...p]) : defaultPts();
  cam.wires = buildWires(cam.pts);
  if (calibOK()) {
    cam.det.sens = S.sens;
    cam.det.setup(cam.vw, cam.vh, data.calib.pts);
    cam.emptyRef = null;
  } else cam.det.ready = false;
  sizeCam();
}

function sizeCam() {
  if (!cam.vw) return;
  const ar = cam.vw / cam.vh;
  const land = innerWidth > innerHeight && innerWidth >= 700;
  const h = view === 'camera' ? (land ? 80 : 60) : (land ? 78 : 34);
  camEl.style.aspectRatio = `${cam.vw} / ${cam.vh}`;
  camEl.style.width = `min(100%, calc(${h}vh * ${ar.toFixed(4)}))`;
  camEl.style.marginInline = 'auto';
}

async function startCamera() {
  cam.want = true;
  if (cam.stream) return true;
  setStatus('', 'Starting camera…');
  try {
    cam.stream = await openCamera(S.cam);
  } catch (e) {
    cam.want = false;
    const msg = e.name === 'NotAllowedError' ? 'Camera access was refused. On iPhone: Settings › Apps › Safari › Camera › Allow, then try again.'
      : e.name === 'NotSupportedError' ? 'This browser has no camera access here. Open the app from your Home Screen or Safari.'
        : 'Could not open the camera (' + (e.message || e.name) + ')';
    toast(msg);
    render();
    return false;
  }
  video.srcObject = cam.stream;
  try { await video.play(); } catch { }
  for (let i = 0; i < 100 && !video.videoWidth; i++) await new Promise(r => setTimeout(r, 50));
  applyZoom();
  configure();
  clearInterval(cam.raf);
  cam.raf = setInterval(loop, 66); // a timer keeps going even when the window is partly covered
  wake();
  setStatus(cam.det.ready ? 'watch' : '', cam.det.ready ? 'Watching the board' : 'Finding the board…');
  render();
  if (!calibOK()) setTimeout(() => runAlign(true), 900); // let the exposure settle first
  return true;
}

// Find the board automatically and save the fit.
function runAlign(quiet) {
  if (!cam.stream || cam.aligning) return false;
  cam.aligning = true;
  setStatus('move', 'Finding the board…');
  let r;
  try { r = autoAlign(video); } catch (e) { r = { ok: false, msg: 'Auto-align failed: ' + e.message }; }
  cam.aligning = false;
  if (!r.ok) {
    setStatus('', quiet && !data.calib ? 'Tap Auto-align, or drag the dots' : 'Board not found');
    if (!quiet || view === 'camera') toast(r.msg);
    return false;
  }
  applyCalib(r.pts);
  if (view === 'camera') render();
  setStatus('watch', 'Board found. Check the lines sit on the wires');
  if (!quiet) toast('Board lined up. If 20 isn’t at the top, tap Turn.');
  return true;
}

function applyCalib(pts) {
  data.calib = { pts: pts.map(p => [+p[0].toFixed(5), +p[1].toFixed(5)]), ar: cam.vw / cam.vh };
  save();
  configure();
}

// Small wobbles of the tripod: re-fit near the current points every few seconds.
function keepAligned(t) {
  if (!S.track || !calibOK() || cam.drag || cam.aligning || cam.det.state !== 'idle') return;
  if (t - cam.lastTrack < 4000 || t - cam.lastMove < 1500) return;
  cam.lastTrack = t;
  let r = null;
  try { r = track(video, data.calib.pts); } catch { return; }
  if (!r) return;
  if (r.quality < MIN_QUALITY) {
    // lost it (camera knocked?) - look for the board from scratch, unless someone is in the way
    if (r.before < MIN_QUALITY * 0.6) runAlign(true);
    return;
  }
  if (r.shift > 0.35 && r.quality >= r.before) {
    const awaiting = cam.awaiting;
    applyCalib(r.pts);
    cam.awaiting = awaiting;
    cam.emptyRef = null;
    if (view === 'camera') setStatus('watch', 'Followed the board');
  }
}

// When no darts should be in the board, the current picture can be the 'clear board' reference.
function boardShouldBeEmpty() {
  if (cam.awaiting) return false;
  const g = data.current;
  return !g || !derive(g).open;
}

function stopCamera() {
  cam.want = false;
  cam.stream?.getTracks().forEach(t => t.stop());
  cam.stream = null; video.srcObject = null;
  clearInterval(cam.raf); cam.raf = 0;
  cam.det.ready = false; cam.awaiting = false;
  cam.wl?.release?.().catch(() => { }); cam.wl = null;
  setStatus('', 'Camera off');
}

async function wake() { try { cam.wl = await navigator.wakeLock?.request('screen'); } catch { } }
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || !cam.want) return;
  const tr = cam.stream?.getVideoTracks()[0];
  if (!tr || tr.readyState === 'ended') { cam.stream = null; startCamera(); } else { video.play().catch(() => { }); wake(); }
});

function applyZoom() {
  const tr = cam.stream?.getVideoTracks()[0];
  const cap = tr?.getCapabilities?.();
  if (cap?.zoom && S.zoom) tr.applyConstraints({ advanced: [{ zoom: Math.min(cap.zoom.max, Math.max(cap.zoom.min, S.zoom)) }] }).catch(() => { });
}

function loop() {
  const t = performance.now();
  if (!video.videoWidth || document.hidden) return;
  if (video.videoWidth !== cam.vw || video.videoHeight !== cam.vh) configure();
  if (cam.det.ready && !cam.drag && (view === 'play' || view === 'camera')) {
    cam.det.base = cam.emptyRef;
    const e = cam.det.step(video, t);
    if (!cam.emptyRef && cam.det.ref && view === 'play' && boardShouldBeEmpty()) cam.emptyRef = cam.det.ref;
    if (e) {
      if (e.kind !== 'none') cam.lastMove = t;
      if (e.kind === 'big') cam.lastTrack = Math.min(cam.lastTrack, t - 2500); // the camera may have been knocked
      onCam(e);
    }
    keepAligned(t);
  }
  drawOverlay();
}

function onCam(e) {
  if (view === 'camera') {
    if (e.kind === 'motion') setStatus('move', 'Movement…');
    else if (e.kind === 'dart') {
      const d = scoreAt(e.x, e.y, true);
      cam.test.push(d); if (cam.test.length > 3) cam.test.shift();
      setStatus('hit', 'Saw ' + label(d)); beep();
      const el = document.getElementById('seen');
      if (el) el.textContent = cam.test.map(label).join(', ');
    } else if (e.kind === 'big') setStatus('watch', 'Big change ignored');
    else setStatus('watch', 'Watching');
    return;
  }
  const g = data.current;
  if (!g) return;
  if (cam.awaiting) {
    if (e.kind === 'motion') { setStatus('move', 'Pulling darts…'); return; }
    if (cam.det.isClear(cam.emptyRef)) nextTurn();
    else setStatus('hit', 'Pull your darts');
    return;
  }
  if (e.kind === 'motion') return setStatus('move', 'Dart incoming…');
  if (e.kind === 'dart') { if (!derive(g).over) throwDart(scoreAt(e.x, e.y, true), true); return; }
  if (e.kind === 'big') return setStatus('watch', 'Something moved in front of the board');
  if (e.kind === 'removed') return setStatus('watch', 'Dart pulled out');
  setStatus('watch', 'Watching the board');
}

function drawOverlay() {
  const w = overlay.clientWidth, h = overlay.clientHeight, dpr = devicePixelRatio || 1;
  if (!w || !h) return;
  if (overlay.width !== Math.round(w * dpr) || overlay.height !== Math.round(h * dpr)) { overlay.width = Math.round(w * dpr); overlay.height = Math.round(h * dpr); }
  const c = overlay.getContext('2d');
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  c.clearRect(0, 0, w, h);
  if (!cam.vw || !cam.wires) return;
  const kx = w / cam.vw, ky = h / cam.vh, P = ([x, y]) => [x * kx, y * ky];
  const W = cam.wires, editing = view === 'camera';
  if (!editing && !cam.det.ready) return;
  c.lineWidth = editing ? 1.5 : 1;
  c.strokeStyle = editing ? 'rgba(255,235,120,.9)' : 'rgba(255,235,120,.35)';
  const ringSet = editing ? W.rings : [W.rings[1], W.rings[5]];
  for (const ring of ringSet) { c.beginPath(); ring.forEach((p, i) => { const [x, y] = P(p); i ? c.lineTo(x, y) : c.moveTo(x, y); }); c.stroke(); }
  if (editing) {
    for (const [a, b] of W.spokes) { c.beginPath(); c.moveTo(...P(a)); c.lineTo(...P(b)); c.stroke(); }
    c.fillStyle = 'rgba(255,235,120,.95)'; c.font = '600 13px system-ui'; c.textAlign = 'center'; c.textBaseline = 'middle';
    for (const [s, p] of W.nums) c.fillText(s, ...P(p));
  }
  if (S.debug && cam.det.diff && cam.det.ready) drawDiff(c, kx, ky);
  // markers for darts in the board this turn
  const g = data.current;
  if (view === 'play' && g && cam.det.ready) {
    const D = derive(g);
    const L = D.open || (cam.awaiting ? D.log[D.log.length - 1] : null);
    if (L) L.darts.forEach((d, i) => {
      if (d.x == null) return;
      const [x, y] = P(apply(cam.det.H, d.x, d.y));
      c.fillStyle = '#e9b949'; c.strokeStyle = '#000'; c.lineWidth = 2;
      c.beginPath(); c.arc(x, y, 6, 0, 7); c.fill(); c.stroke();
      c.font = '700 15px "Barlow Condensed", system-ui'; c.textAlign = 'left'; c.textBaseline = 'middle';
      c.lineWidth = 3; c.strokeText(label(d), x + 9, y); c.fillText(label(d), x + 9, y);
    });
  }
  if (editing && cam.pts) {
    cam.pts.forEach((p, i) => {
      const x = p[0] * w, y = p[1] * h;
      c.lineWidth = 2; c.strokeStyle = '#000'; c.fillStyle = i === cam.drag?.i ? '#e0412f' : '#e9b949';
      c.beginPath(); c.arc(x, y, 9, 0, 7); c.fill(); c.stroke();
      c.font = '700 15px system-ui'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillStyle = '#000';
      c.fillText(CAL_LABELS[i], x, y - 20);
      c.fillStyle = '#fff'; c.fillText(CAL_LABELS[i], x - 1, y - 21);
    });
    if (cam.drag) loupe(c, w, h);
  }
}

let diffCv = null;
function drawDiff(c, kx, ky) {
  const d = cam.det;
  diffCv ||= document.createElement('canvas');
  if (diffCv.width !== d.pw || diffCv.height !== d.ph) { diffCv.width = d.pw; diffCv.height = d.ph; }
  const dc = diffCv.getContext('2d'), img = dc.createImageData(d.pw, d.ph);
  for (let i = 0; i < d.diff.length; i++) if (d.diff[i]) { img.data[i * 4] = 255; img.data[i * 4 + 1] = 40; img.data[i * 4 + 3] = 200; }
  dc.putImageData(img, 0, 0);
  c.drawImage(diffCv, d.sx * kx, d.sy * ky, d.sw * kx, d.sh * ky);
  if (d.blob) {
    const [tx, ty] = d.toVideo(d.blob.px, d.blob.py), [mx, my] = d.toVideo(d.blob.mx, d.blob.my);
    c.strokeStyle = '#4af'; c.lineWidth = 2;
    c.beginPath(); c.moveTo(mx * kx, my * ky); c.lineTo(tx * kx, ty * ky); c.stroke();
    c.fillStyle = '#4af'; c.beginPath(); c.arc(tx * kx, ty * ky, 4, 0, 7); c.fill();
  }
}

function loupe(c, w, h) {
  const p = cam.pts[cam.drag.i], x = p[0] * w, y = p[1] * h;
  const rr = 58, Z = 3, ly = y > rr * 2 + 30 ? y - rr - 34 : y + rr + 34, lx = Math.min(w - rr - 4, Math.max(rr + 4, x));
  const vx = p[0] * cam.vw, vy = p[1] * cam.vh, half = rr / Z / (w / cam.vw);
  c.save();
  c.beginPath(); c.arc(lx, ly, rr, 0, 7); c.clip();
  c.fillStyle = '#000'; c.fillRect(lx - rr, ly - rr, rr * 2, rr * 2);
  try { c.drawImage(video, vx - half, vy - half, half * 2, half * 2, lx - rr, ly - rr, rr * 2, rr * 2); } catch { }
  c.strokeStyle = '#e0412f'; c.lineWidth = 1.5;
  c.beginPath(); c.moveTo(lx - rr, ly); c.lineTo(lx + rr, ly); c.moveTo(lx, ly - rr); c.lineTo(lx, ly + rr); c.stroke();
  c.restore();
  c.strokeStyle = '#fff'; c.lineWidth = 2; c.beginPath(); c.arc(lx, ly, rr, 0, 7); c.stroke();
}

const camXY = e => { const r = overlay.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top, r.width, r.height]; };
overlay.addEventListener('pointerdown', e => {
  if (view !== 'camera' || !cam.pts) return;
  const [x, y, w, h] = camXY(e);
  let best = -1, bd = 48;
  cam.pts.forEach((p, i) => { const d = Math.hypot(p[0] * w - x, p[1] * h - y); if (d < bd) { bd = d; best = i; } });
  if (best < 0) return;
  cam.drag = { i: best, x, y, p0: [...cam.pts[best]] };
  overlay.setPointerCapture(e.pointerId);
  e.preventDefault();
});
overlay.addEventListener('pointermove', e => {
  if (!cam.drag) return;
  const [x, y, w, h] = camXY(e), d = cam.drag;
  cam.pts[d.i] = [Math.min(1, Math.max(0, d.p0[0] + (x - d.x) / w)), Math.min(1, Math.max(0, d.p0[1] + (y - d.y) / h))];
  cam.wires = buildWires(cam.pts) || cam.wires;
  drawOverlay();
});
const endDrag = () => {
  if (!cam.drag) return;
  cam.drag = null;
  data.calib = { pts: cam.pts.map(p => [+p[0].toFixed(5), +p[1].toFixed(5)]), ar: cam.vw / cam.vh };
  save();
  configure();
  setStatus('watch', 'Saved. Throw a dart to test');
};
overlay.addEventListener('pointerup', endDrag);
overlay.addEventListener('pointercancel', endDrag);
addEventListener('resize', () => { sizeCam(); if (view === 'stats') drawStatsBoards(); });

// ---------------- game flow ----------------
function throwDart(d, auto) {
  const g = data.current;
  if (!g) return;
  const D = addDart(g, d);
  save();
  const L = D.log[D.log.length - 1];
  ui.flash = L.darts.length - 1;
  if (auto) { beep(); setStatus('hit', label(d)); }
  afterChange(D, L);
}

function afterChange(D, L) {
  if (D.over) {
    cam.awaiting = false;
    const r = L?.res?.[L.res.length - 1];
    speak(r?.note || (D.winner != null ? `Game shot, ${pname(data.current, D.winner)}` : 'Game over'));
    render(); showResult();
    return;
  }
  if (L && L.closed && !D.open) {
    callTurn(L);
    if (camLive()) { cam.awaiting = true; setStatus('hit', 'Pull your darts'); }
    else callNext(D, true);
  } else if (D.open) cam.awaiting = false;
  render();
}

function callTurn(L) {
  const g = data.current;
  if (g.type === 'x01' || g.type === 'free' || g.type === 'shanghai') speak(L.bust ? 'No score' : L.pts === 180 ? 'One hundred and eighty!' : String(L.pts));
  else if (g.type === 'cricket') { const m = L.res.reduce((a, r) => a + (r.marks || 0), 0); speak(m ? `${m} mark${m > 1 ? 's' : ''}` : 'No marks'); }
  else if (g.type === 'bobs') { const h = L.res.filter(r => r.hit).length; speak(h ? `${h} hit${h > 1 ? 's' : ''}` : 'Missed'); }
}

function nextTurn() {
  cam.awaiting = false;
  if (cam.det.ref) cam.emptyRef = cam.det.ref;
  if (data.current) {
    const D = derive(data.current);
    callNext(D);
    setStatus('watch', `${pname(data.current, D.cur)} to throw`);
  }
  render();
}

function callNext(D, queue) {
  const g = data.current;
  if (g.players.length < 2 && !D.E.say) return;
  const say = D.E.say?.(D.st, D.cur) || '';
  speak(g.players.length > 1 ? `${pname(g, D.cur)}${say ? ', ' + say : ''}` : say, queue);
}

function startGame(type, opts, ids, start = 0) {
  const names = ids.map(id => player(id)?.name || 'Player');
  data.current = newGame(type, opts, ids, names, start);
  save(true);
  cam.awaiting = false;
  if (cam.det.ref) cam.emptyRef = cam.det.ref;
  go('play');
  speak(`${names[start % names.length]} to throw first`);
}

function commitCurrent() {
  const g = data.current;
  if (!g) return;
  if (g.turns.length) data.games.push({ ...g, ended: g.ended || Date.now() });
  data.current = null;
  save(true);
}

function showResult() {
  const g = data.current;
  const D = derive(g);
  const sum = gameSummary(g);
  const title = D.winner != null ? `${pname(g, D.winner)} wins` : g.type === 'free' ? 'Session over' : 'It’s a draw';
  sheet(`<div class="result"><h1>${esc(title)}</h1>
    <p class="mute">${esc(GAMES[g.type].name)} · ${esc(GAMES[g.type].title(g.opts))}${D.note ? ' · ' + esc(D.note) : ''}</p>
    <ul>${sum.map(s => `<li><b>${esc(s.name)}</b><span class="grow mute">${esc(s.line)}</span>${s.win ? '<b style="color:var(--gold)">Winner</b>' : ''}</li>`).join('')}</ul>
    <div class="row"><button class="btn grow" data-k="undo">Undo last dart</button><button class="btn grow" data-k="home">Done</button></div>
    <button class="btn go wide" data-k="again">Rematch</button></div>`,
    (k, b, close) => {
      close();
      if (k === 'undo') { const D2 = undo(data.current); save(); afterChange(D2, D2.log[D2.log.length - 1]); return; }
      const old = data.current;
      commitCurrent();
      if (k === 'again') startGame(old.type, old.opts, old.players.filter(player), (old.start || 0) + 1);
      else go('home');
    });
}

// ---------------- keypad ----------------
function keypad(mode) {
  // mode: 'add' keeps adding darts; a number edits that dart of the current turn
  let mult = 1, tab = 'keys', tapped = null;
  const editing = typeof mode === 'number';
  const head = () => {
    const g = data.current, D = derive(g);
    if (editing) return `Change dart ${mode + 1}`;
    return `${esc(pname(g, D.cur))}: ${D.open ? D.open.darts.map(label).join(', ') : 'enter darts'}`;
  };
  const html = () => `<div class="hd"><h3 id="kph">${head()}</h3><button class="btn ghost" data-k="close">Close</button></div>
    <div class="tabs2"><button class="chip" data-k="tab:keys" aria-pressed="${tab === 'keys'}">Keypad</button><button class="chip" data-k="tab:board" aria-pressed="${tab === 'board'}">Tap the board</button></div>
    ${tab === 'keys' ? `<div class="mults">${['Single', 'Double', 'Treble'].map((n, i) => `<button class="${['s', 'd', 't'][i]}" data-k="m:${i + 1}" aria-pressed="${mult === i + 1}">${n}</button>`).join('')}</div>
    <div class="keys">${Array.from({ length: 20 }, (_, i) => `<button data-k="n:${i + 1}">${i + 1}</button>`).join('')}
    <button data-k="n:25">25</button><button data-k="bull">Bull</button><button class="wide2" data-k="miss" style="grid-column:span 3">Miss</button></div>`
      : `<canvas class="tapboard" id="tapb"></canvas><button class="btn ok wide" data-k="usetap" id="usetap" disabled>Tap where the dart landed</button>`}`;
  const s = sheet(html(), (k, b, close) => {
    if (k === 'close') return close();
    if (k.startsWith('tab:')) { tab = k.slice(4); s.el.innerHTML = html(); if (tab === 'board') initTap(); return; }
    if (k.startsWith('m:')) { mult = +k.slice(2); s.el.querySelectorAll('.mults button').forEach(x => x.setAttribute('aria-pressed', x.dataset.k === k)); return; }
    let d = null;
    if (k.startsWith('n:')) { const n = +k.slice(2); d = n === 25 ? { s: 25, m: 1 } : { s: n, m: mult }; }
    if (k === 'bull') d = { s: 25, m: 2 };
    if (k === 'miss') d = miss();
    if (k === 'usetap' && tapped) d = tapped;
    if (!d) return;
    mult = 1;
    if (editing) {
      close();
      const D = replaceDart(data.current, mode, d);
      save();
      ui.flash = mode;
      afterChange(D, D.log[D.log.length - 1]);
      return;
    }
    throwDart(d, false);
    const D = derive(data.current);
    if (D.over) return close();
    s.el.innerHTML = html();
    if (tab === 'board') initTap();
  });
  function initTap() {
    const cv = s.el.querySelector('#tapb');
    const draw = () => {
      const w = cv.clientWidth, dpr = devicePixelRatio || 1;
      cv.width = w * dpr; cv.height = w * dpr;
      const c = cv.getContext('2d'); c.setTransform(dpr, 0, 0, dpr, 0, 0);
      const sc = w / 2 / 228;
      drawBoard(c, w / 2, w / 2, sc);
      if (tapped?.x != null) {
        const x = w / 2 + tapped.x * sc, y = w / 2 + tapped.y * sc;
        c.fillStyle = '#e9b949'; c.strokeStyle = '#000'; c.lineWidth = 2;
        c.beginPath(); c.arc(x, y, 7, 0, 7); c.fill(); c.stroke();
      }
    };
    const at = e => {
      const r = cv.getBoundingClientRect(), sc = r.width / 2 / 228;
      const x = (e.clientX - r.left - r.width / 2) / sc, y = (e.clientY - r.top - r.width / 2 - 34) / sc; // aim above the finger
      tapped = scoreAt(x, y, false);
      const btn = s.el.querySelector('#usetap');
      btn.disabled = false; btn.textContent = `Use ${label(tapped)}`;
      draw();
    };
    cv.addEventListener('pointerdown', e => { cv.setPointerCapture(e.pointerId); at(e); });
    cv.addEventListener('pointermove', e => { if (e.buttons || e.pointerType === 'touch') at(e); });
    requestAnimationFrame(draw);
  }
}

// ---------------- views ----------------
const ICON = {
  home: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1.2" fill="currentColor"/></svg>',
  players: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.8-3.6 3.4-5.5 6.5-5.5s5.7 1.9 6.5 5.5"/><circle cx="17" cy="9" r="2.6"/><path d="M16.5 14.6c2.6.2 4.4 1.9 5 4.9"/></svg>',
  stats: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 20V11M10 20V5M16 20v-7M22 20H2"/></svg>',
  camera: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 8h4l2-3h6l2 3h4v11H3z"/><circle cx="12" cy="13" r="3.6"/></svg>'
};
tabs.innerHTML = [['home', 'Play'], ['players', 'Players'], ['stats', 'Stats'], ['camera', 'Camera']]
  .map(([v, n]) => `<button data-a="go" data-v="${v}">${ICON[v]}<span>${n}</span></button>`).join('');

function go(v) {
  if (view === 'camera' && v !== 'camera') cam.test = [];
  view = v;
  if (v !== 'play' && v !== 'camera' && cam.stream) stopCamera();
  render();
  scrollTo(0, 0);
  if (v === 'play' && data.current && S.useCam && data.calib && !cam.stream) startCamera();
}

function render() {
  document.body.classList.toggle('playing', view === 'play');
  tabs.querySelectorAll('button').forEach(b => b.setAttribute('aria-current', b.dataset.v === view || (view === 'setup' && b.dataset.v === 'home') ? 'page' : 'false'));
  const f = { home: vHome, setup: vSetup, play: vPlay, players: vPlayers, stats: vStats, camera: vCamera }[view] || vHome;
  app.innerHTML = f();
  const slot = app.querySelector('.cam-slot');
  if (slot && cam.stream) { slot.append(camEl); sizeCam(); video.play().catch(() => { }); }
  else if (camEl.isConnected && !slot) camEl.remove();
  if (view === 'home') drawHero();
  if (view === 'stats') drawStatsBoards();
  if (view === 'camera') fillCameras();
  if (view === 'play' && ui.flash >= 0) { app.querySelectorAll('.slot')[ui.flash]?.classList.add('flash'); ui.flash = -1; }
}

function vHome() {
  const g = data.current;
  const recent = data.games.slice(-4).reverse();
  return `<div class="hero">
    <canvas id="hero" aria-label="Dartboard"></canvas>
    <div class="stack">
      <h1>Dart Scorer</h1>
      <p class="lead">Stand your phone beside the board and it scores every dart from the camera. Tap any dart to fix it.</p>
      ${g ? `<button class="btn ok wide" data-a="resume">Carry on: ${esc(GAMES[g.type].name)}, ${esc(g.names.join(' v '))}</button>` : ''}
      <button class="btn go wide" data-a="go" data-v="setup">New game</button>
      <p class="small mute">${data.calib ? 'Camera is set up.' : 'Set up the camera once before your first game.'} <button class="chip" data-a="go" data-v="camera">${data.calib ? 'Adjust camera' : 'Set up camera'}</button></p>
    </div>
  </div>
  <div class="section"><h2>Recent games</h2>
    ${recent.length ? `<div class="hist">${recent.map(histRow).join('')}</div>` : '<p class="empty-note">No games yet. Your results, averages and heatmaps build up here as you play.</p>'}
  </div>`;
}

function histRow(g) {
  const D = derive(g);
  const w = D.winner != null ? pname(g, D.winner) : null;
  return `<div class="card"><div class="grow"><b>${esc(GAMES[g.type].name)} · ${esc(GAMES[g.type].title(g.opts))}</b><span class="small mute">${when(g.ended || g.created)} · ${esc(g.names.join(', '))}${w ? ' · ' + esc(w) + ' won' : ''}</span></div>${view === 'stats' ? `<button class="btn ghost" data-a="delgame" data-id="${esc(g.id)}">Delete</button>` : ''}</div>`;
}

function drawHero() {
  const cv = document.getElementById('hero');
  if (!cv) return;
  const w = cv.clientWidth, dpr = devicePixelRatio || 1;
  cv.width = w * dpr; cv.height = w * dpr;
  const c = cv.getContext('2d'); c.setTransform(dpr, 0, 0, dpr, 0, 0);
  const sc = w / 2 / 228;
  drawBoard(c, w / 2, w / 2, sc);
  const hits = [[-4, -103, 'T20'], [9, -100, 'T20'], [-14, -125, '20']];
  for (const [x, y, t] of hits) {
    const X = w / 2 + x * sc, Y = w / 2 + y * sc;
    c.fillStyle = '#e9b949'; c.strokeStyle = '#000'; c.lineWidth = 2;
    c.beginPath(); c.arc(X, Y, 5, 0, 7); c.fill(); c.stroke();
  }
}

function vSetup() {
  const E = GAMES[ui.type];
  ui.sel ||= (data.games.at(-1)?.players.filter(player) || data.players.slice(0, 1).map(p => p.id));
  ui.sel = ui.sel.filter(player);
  const others = data.players.filter(p => !ui.sel.includes(p.id));
  return `<div class="bar"><button class="btn ghost" data-a="go" data-v="home">‹ Back</button><h2>New game</h2></div>
  <div class="stack">
    <div class="games">${Object.entries(GAMES).map(([id, G]) => `<button class="game" data-a="type" data-id="${id}" aria-pressed="${id === ui.type}"><b>${esc(G.name)}</b><span>${esc(G.blurb)}</span></button>`).join('')}</div>
    ${E.options.map(op => `<div class="opt"><span>${esc(op.label)}</span><div class="seg">${op.values.map((v, i) => `<button class="chip" data-a="opt" data-id="${op.id}" data-val="${esc(v)}" aria-pressed="${String(ui.opts[op.id] ?? op.def) === String(v)}">${esc(op.labels?.[i] ?? v)}</button>`).join('')}</div></div>`).join('')}
    <div class="opt"><span>Players, in throwing order</span>
      ${ui.sel.length ? `<ol class="order">${ui.sel.map((id, i) => `<li><span class="dot" style="background:${esc(player(id).color)}"></span><b class="grow">${esc(player(id).name)}</b>${i ? `<button class="btn ghost" data-a="up" data-id="${id}" aria-label="Move up">Up</button>` : ''}<button class="btn ghost" data-a="unsel" data-id="${id}">Remove</button></li>`).join('')}</ol>` : '<p class="mute small">Pick at least one player.</p>'}
      ${others.length ? `<div class="seg">${others.map(p => `<button class="chip" data-a="sel" data-id="${p.id}"><span class="dot" style="background:${esc(p.color)}"></span>${esc(p.name)}</button>`).join('')}</div>` : ''}
      <form class="row" data-f="quickadd"><input type="text" id="qname" placeholder="New player name" maxlength="24" autocomplete="off" class="grow" style="flex:1"><button class="btn">Add</button></form>
    </div>
    <label class="sw"><span>Score with the camera<br><span class="small mute">${data.calib ? 'Off means you tap in every dart yourself.' : 'Set up the camera first in the Camera tab.'}</span></span><input type="checkbox" id="usecam" data-a="usecam" ${S.useCam ? 'checked' : ''}></label>
    <button class="btn go wide" data-a="start" ${ui.sel.length ? '' : 'disabled'}>Start ${esc(E.name)}</button>
  </div>`;
}

function vPlay() {
  const g = data.current;
  if (!g) { view = 'home'; return vHome(); }
  const D = derive(g), E = D.E;
  const showCam = S.useCam;
  const last = D.log[D.log.length - 1];
  const L = D.open || (cam.awaiting && last ? last : null);
  const tp = L ? L.p : D.cur;
  const thrown = L ? L.darts.length : 0;
  const tot = L ? (L.bust ? 'Bust' : L.pts) : 0;
  const hint = D.over ? '' : L && L.bust ? 'Bust' : cam.awaiting ? 'Pull your darts, then tap Next' : (E.hint?.(D.st, tp, D.rnd, thrown) || '');
  const roundTxt = `Round ${Math.max(1, D.rnd)}`;
  let camPart = '';
  if (showCam) {
    if (cam.stream) camPart = `<div class="cam-slot"></div>`;
    else camPart = `<div class="cam-off"><p>${data.calib ? 'Camera is off.' : 'Start the camera and it will find the board by itself.'}</p><button class="btn ok" data-a="camon">Start camera</button></div>`;
  }
  const lastLine = !L && last ? `<p class="small mute">Last turn: ${esc(pname(g, last.p))} ${last.darts.map(label).join(', ')}${g.type === 'x01' || g.type === 'free' ? ' = ' + (last.bust ? 'bust' : last.pts) : ''}</p>` : '';
  const nextLabel = cam.awaiting ? 'Next' : L ? 'End turn' : 'Skip';
  return `<div class="bar"><button class="btn ghost" data-a="go" data-v="home">‹ Home</button><h2>${esc(E.name)} <span class="mute small">${esc(E.title(g.opts))} · ${roundTxt}</span></h2>
    ${showCam ? `<button class="btn ghost" data-a="${cam.stream ? 'camoff' : 'camon'}">${cam.stream ? 'Cam off' : 'Cam on'}</button>` : ''}<button class="btn ghost" data-a="menu">More</button></div>
  <div class="play ${showCam ? 'withcam' : ''}">
    ${showCam ? `<div class="camcol">${camPart}</div>` : ''}
    ${g.type === 'cricket' ? cricketTable(g, D, tp) : `<div class="board-players">${g.players.map((id, i) => `<div class="pl ${i === tp && !D.over ? 'now' : ''} ${D.st.out?.[i] ? 'out' : ''}">
        <span class="nm"><span class="dot" style="background:${esc(pcolor(g, i))}"></span>${esc(pname(g, i))}</span>
        <span class="big">${esc(E.main(D.st, i))}</span>
        <span class="sub">${esc(subLine(g, D, i))}</span></div>`).join('')}</div>`}
    <div class="turn">
      <div class="who"><b>${esc(pname(g, tp))}</b><span class="mute small">${L ? (cam.awaiting ? 'last turn' : 'throwing') : 'to throw'}</span><span class="tot">${esc(tot)}</span></div>
      <div class="slots">${[0, 1, 2].map(i => { const d = L?.darts[i]; return `<button class="slot ${d ? '' : 'empty'} ${d?.a ? 'auto' : ''}" data-a="slot" data-i="${i}" aria-label="Dart ${i + 1}">${d ? esc(label(d)) : '–'}</button>`; }).join('')}</div>
      <div class="hint ${L?.bust ? 'bust' : ''}">${esc(hint)}</div>
      ${lastLine}
    </div>
    <div class="acts">
      <button class="btn" data-a="undo" ${g.turns.length ? '' : 'disabled'}>Undo</button>
      <button class="btn" data-a="miss" ${cam.awaiting ? 'disabled' : ''}>Miss</button>
      <button class="btn" data-a="keypad" ${cam.awaiting ? 'disabled' : ''}>Enter</button>
      <button class="btn ${cam.awaiting ? 'ok next-pulse' : ''}" data-a="next">${nextLabel}</button>
    </div>
  </div>`;
}

function subLine(g, D, i) {
  const s = D.E.sub?.(D.st, i);
  if (s) return s;
  if (g.type === 'x01') {
    let pts = 0, n = 0;
    for (const L of D.log) if (L.p === i) { n += L.darts.length; pts += L.bust ? 0 : L.pts; }
    return n ? `${(pts / n * 3).toFixed(1)} avg · ${n} darts` : 'avg –';
  }
  return '';
}

function cricketTable(g, D, tp) {
  const T = [20, 19, 18, 17, 16, 15, 25];
  const sym = n => ['', '/', '✕', 'Ⓧ'][Math.min(3, n)];
  return `<div class="card" style="padding:8px"><table class="cricket"><thead><tr><th></th>${g.players.map((id, i) => `<th class="${i === tp ? 'now' : ''}">${esc(pname(g, i))}</th>`).join('')}</tr></thead><tbody>
    ${T.map(t => `<tr><td class="t">${t === 25 ? 'Bull' : t}</td>${g.players.map((id, i) => `<td class="m ${D.st.marks[i][t] >= 3 ? 'c' : ''}">${sym(D.st.marks[i][t])}</td>`).join('')}</tr>`).join('')}
    <tr class="pts"><td class="t">Pts</td>${g.players.map((id, i) => `<td>${D.st.pts[i]}</td>`).join('')}</tr></tbody></table></div>`;
}

function vPlayers() {
  return `<div class="bar"><h2>Players</h2></div>
  <form class="row" data-f="addplayer"><input type="text" id="pname" placeholder="Player name" maxlength="24" autocomplete="off" style="flex:1"><button class="btn ok">Add player</button></form>
  <div class="plist section">${data.players.length ? data.players.map(p => {
    const n = data.games.filter(g => g.players.includes(p.id)).length;
    return `<div class="card"><span class="dot" style="background:${esc(p.color)};width:18px;height:18px"></span><div class="grow"><b>${esc(p.name)}</b><span class="small mute">${n} game${n === 1 ? '' : 's'}</span></div>
      <button class="btn ghost" data-a="pstats" data-id="${p.id}">Stats</button><button class="btn ghost" data-a="rename" data-id="${p.id}">Rename</button><button class="btn ghost" data-a="delplayer" data-id="${p.id}">Delete</button></div>`;
  }).join('') : '<p class="empty-note">Add everyone who plays. Each player gets their own averages, records and heatmap.</p>'}</div>`;
}

function vStats() {
  if (!data.players.length) return `<div class="bar"><h2>Stats</h2></div><p class="empty-note">Add a player and finish a game to see stats here.</p>`;
  if (!player(ui.statsP)) ui.statsP = data.players[0].id;
  const st = playerStats(data.games, ui.statsP, { type: ui.statsType, days: ui.statsDays });
  ui.st = st;
  const tile = (v, l, lead) => `<div class="tile"><b class="${lead ? 'lead' : ''}">${esc(v)}</b><span>${esc(l)}</span></div>`;
  const tr = st.trend.slice(-20), tmax = Math.max(60, ...tr.map(t => t.avg));
  const total = Object.values(st.beds).reduce((a, b) => a + b, 0);
  const top = Object.entries(st.beds).sort((a, b) => b[1] - a[1]).slice(0, 8);
  const games = data.games.filter(g => g.players.includes(ui.statsP)).slice(-15).reverse();
  return `<div class="bar"><h2>Stats</h2></div>
  <div class="scroller">${data.players.map(p => `<button class="chip" data-a="statsp" data-id="${p.id}" aria-pressed="${p.id === ui.statsP}"><span class="dot" style="background:${esc(p.color)}"></span>${esc(p.name)}</button>`).join('')}</div>
  <div class="row" style="margin-top:10px">
    <select id="stype" data-a="stype" style="flex:1" aria-label="Game type"><option value="">All games</option>${Object.entries(GAMES).map(([id, G]) => `<option value="${id}" ${ui.statsType === id ? 'selected' : ''}>${esc(G.name)}</option>`).join('')}</select>
    <select id="sdays" data-a="sdays" style="flex:1" aria-label="Period"><option value="0">All time</option>${[[7, 'Last 7 days'], [30, 'Last 30 days'], [365, 'Last year']].map(([d, n]) => `<option value="${d}" ${+ui.statsDays === d ? 'selected' : ''}>${n}</option>`).join('')}</select>
  </div>
  <div class="section">
    <div class="tiles">
      <div class="tile big"><div><b class="lead">${fmt(st.avg)}</b><span> 3-dart average (X01)</span></div><div><b>${fmt(st.f9)}</b><span> first 9</span></div></div>
      ${tile(st.co == null ? '–' : st.co.toFixed(0) + '%', `Checkout (${st.coHit}/${st.coAtt} at a double)`)}
      ${tile(st.high || '–', 'Highest score')}
      ${tile(st.hiCo || '–', 'Highest checkout')}
      ${tile(st.bestLeg || '–', 'Best leg, darts')}
      ${tile(st.t180, '180s', st.t180)}
      ${tile(st.t140, '140+')}
      ${tile(st.t100, '100+')}
      ${tile(fmt(st.mpr, 2), 'Cricket marks per round')}
      ${tile(`${st.won}/${st.played}`, 'Games won')}
      ${tile(st.darts, 'Darts thrown')}
    </div>
  </div>
  <div class="section"><h2>Average by game</h2>
    ${tr.length ? `<div class="card"><div class="trend">${tr.map(t => `<div style="height:${(t.avg / tmax * 100).toFixed(1)}%" title="${when(t.t)}"><span>${t.avg.toFixed(0)}</span></div>`).join('')}</div><p class="small mute" style="margin-top:6px">Last ${tr.length} X01 games, newest on the right.</p></div>` : '<p class="empty-note">Play some X01 to see your average over time.</p>'}
  </div>
  <div class="section"><h2>Heatmap</h2>
    <div class="row"><button class="chip" data-a="heat" data-v="density" aria-pressed="${ui.heat === 'density'}">Where darts land</button><button class="chip" data-a="heat" data-v="beds" aria-pressed="${ui.heat === 'beds'}">Hits by bed</button></div>
    <div class="heat">
      <canvas id="heatmap" aria-label="Heatmap of darts on the board"></canvas>
      <div class="stack">
        <p class="small mute">${ui.heat === 'density' ? `${st.pts.length} darts with an exact spot (from the camera or tapped on the board).` : `${total} darts, including ones typed on the keypad.`}</p>
        ${top.length ? `<div class="bars">${top.map(([k, n]) => `<div class="b"><b>${esc(k === 'Miss' ? 'Miss' : k.replace(/^S/, ''))}</b><i style="width:${(n / top[0][1] * 100).toFixed(1)}%"></i><span>${(n / total * 100).toFixed(0)}%</span></div>`).join('')}</div>` : ''}
      </div>
    </div>
  </div>
  <div class="section"><h2>Game history</h2>${games.length ? `<div class="hist">${games.map(histRow).join('')}</div>` : '<p class="empty-note">No finished games yet.</p>'}</div>
  <div class="section"><h2>Backup</h2><p class="small mute">Your data lives on this phone. Save a backup now and then, or to move it to a new phone.</p>
    <div class="row"><button class="btn" data-a="export">Save backup</button><button class="btn" data-a="import">Restore backup</button><input type="file" id="impfile" accept="application/json,.json" hidden></div></div>`;
}

function drawStatsBoards() {
  const cv = document.getElementById('heatmap');
  if (!cv || !ui.st) return;
  const w = cv.clientWidth, dpr = devicePixelRatio || 1;
  if (!w) return;
  cv.width = w * dpr; cv.height = w * dpr;
  const c = cv.getContext('2d'); c.setTransform(dpr, 0, 0, dpr, 0, 0);
  const sc = w / 2 / 228, cx = w / 2;
  drawBoard(c, cx, cx, sc, { alpha: ui.heat === 'density' ? 0.5 : 0.35 });
  if (ui.heat === 'density') {
    const pts = ui.st.pts;
    if (!pts.length) return;
    const N = 160, cell = 456 / N, sig = 7, rad = Math.ceil(sig * 2.5 / cell);
    const grid = new Float32Array(N * N);
    for (const [x, y] of pts) {
      const gx = (x + 228) / cell, gy = (y + 228) / cell;
      for (let j = Math.max(0, Math.floor(gy - rad)); j <= Math.min(N - 1, gy + rad); j++)
        for (let i = Math.max(0, Math.floor(gx - rad)); i <= Math.min(N - 1, gx + rad); i++) {
          const dx = (i + 0.5 - gx) * cell, dy = (j + 0.5 - gy) * cell;
          grid[j * N + i] += Math.exp(-(dx * dx + dy * dy) / (2 * sig * sig));
        }
    }
    let mx = 0; for (const v of grid) mx = Math.max(mx, v);
    const off = document.createElement('canvas'); off.width = N; off.height = N;
    const oc = off.getContext('2d'), img = oc.createImageData(N, N);
    const ramp = [[0, [47, 158, 91]], [0.45, [233, 185, 73]], [0.8, [224, 65, 47]], [1, [255, 245, 230]]];
    for (let k = 0; k < grid.length; k++) {
      const v = Math.sqrt(grid[k] / mx); // square root so the spread shows, not just the hottest spot
      if (v < 0.12) continue;
      let a = ramp[0], b = ramp[ramp.length - 1];
      for (let r = 0; r < ramp.length - 1; r++) if (v >= ramp[r][0] && v <= ramp[r + 1][0]) { a = ramp[r]; b = ramp[r + 1]; break; }
      const t = (v - a[0]) / (b[0] - a[0] || 1);
      for (let ch = 0; ch < 3; ch++) img.data[k * 4 + ch] = a[1][ch] + (b[1][ch] - a[1][ch]) * t;
      img.data[k * 4 + 3] = Math.min(235, 60 + v * 220);
    }
    oc.putImageData(img, 0, 0);
    c.imageSmoothingEnabled = true;
    c.drawImage(off, 0, 0, w, w);
  } else {
    const beds = ui.st.beds;
    const mx = Math.max(1, ...Object.entries(beds).filter(([k]) => k !== 'Miss').map(([, v]) => v));
    const rings = [[R.ob, R.ti, 'S'], [R.ti, R.to, 'T'], [R.to, R.di, 'S'], [R.di, R.do, 'D']];
    SEGS.forEach((s, i) => {
      const a0 = (i * 18 - 99) * Math.PI / 180, a1 = (i * 18 - 81) * Math.PI / 180;
      for (const [r0, r1, p] of rings) {
        const n = beds[p + s] || 0;
        if (!n) continue;
        c.beginPath(); c.arc(cx, cx, r1 * sc, a0, a1); c.arc(cx, cx, r0 * sc, a1, a0, true); c.closePath();
        c.fillStyle = `rgba(233,185,73,${(0.15 + 0.8 * n / mx).toFixed(3)})`; c.fill();
      }
    });
    for (const [k, r] of [['25', R.ob], ['Bull', R.ib]]) {
      const n = beds[k] || 0; if (!n) continue;
      c.beginPath(); c.arc(cx, cx, r * sc, 0, 7);
      c.fillStyle = `rgba(233,185,73,${(0.15 + 0.8 * n / mx).toFixed(3)})`; c.fill();
    }
  }
}

function vCamera() {
  const tr = cam.stream?.getVideoTracks()[0];
  const zc = tr?.getCapabilities?.().zoom;
  return `<div class="bar"><h2>Camera setup</h2>${cam.stream ? '<button class="btn ghost" data-a="camoff">Stop camera</button>' : ''}</div>
  <div class="camwrap">
    ${cam.stream ? '<div class="cam-slot"></div>' : `<div class="cam-off"><p>Start the camera, then line the yellow guide up with your board.</p><button class="btn ok" data-a="camon">Start camera</button></div>`}
    ${cam.stream ? `<div class="row"><button class="btn go grow" data-a="autoalign">Auto-align</button><button class="btn" data-a="turn" ${data.calib ? '' : 'disabled'}>Turn</button></div>
      <p class="small mute">Auto-align finds the board for you. If the yellow lines are on the board but 20 isn’t where it should be, tap Turn. To fine-tune by hand, drag the four dots onto the outer edge of the double ring at 20, 6, 3 and 11.</p>
      <label class="sw"><span>Keep aligned automatically<br><span class="small mute">Follows the board if the phone or tripod moves a little.</span></span><input type="checkbox" id="track" data-a="track" ${S.track ? 'checked' : ''}></label>
      <div class="card stack">
        <p>Test: throw a dart. Last seen: <b id="seen">${esc(cam.test.map(label).join(', ') || 'nothing yet')}</b></p>
        <label class="sw"><span>Sensitivity<br><span class="small mute">Raise it if darts are missed, lower it if it sees darts that aren’t there.</span></span></label>
        <input type="range" id="sens" min="0" max="1" step="0.05" value="${S.sens}" data-a="sens">
        ${zc ? `<label class="sw"><span>Zoom</span></label><input type="range" id="zoom" min="${zc.min}" max="${Math.min(zc.max, 6)}" step="${zc.step || 0.1}" value="${S.zoom || 1}" data-a="zoom">` : ''}
        <label class="sw"><span>Show what the camera sees changing</span><input type="checkbox" id="dbg" data-a="debug" ${S.debug ? 'checked' : ''}></label>
        <div class="row"><select id="camsel" data-a="camsel" style="flex:1" aria-label="Which camera or webcam"><option value="">Default camera</option></select><button class="btn" data-a="resetpts">Reset dots</button></div>
      </div>` : ''}
    <div class="card stack"><h3>Getting good results</h3><ol class="tips">
      <li><b>Webcam on a ring light (best):</b> clip it to the ring at about 4 or 5 o’clock and tilt it so the whole board fills the picture. On a PC, open this page in Chrome or Edge and pick the webcam from the list above.</li>
      <li><b>Phone:</b> put it on a stand to one side of the board, about 60 to 100 cm away, so the camera sees the darts side-on rather than straight at them.</li>
      <li><b>Keep the phone still.</b> If it moves, line the dots up again.</li>
      <li><b>Light the board evenly.</b> A ring light or a lamp from the front stops shadows being read as darts.</li>
      <li>Fill as much of the picture with the board as you can. The zoom slider helps if your phone offers it.</li>
      <li>Wait until the dart stops wobbling. Each dart is scored when the picture settles, so throw at a normal pace.</li>
      <li>After your three darts, pull them out. When the board is clear it moves on to the next player by itself, or tap Next.</li>
      <li>If it gets one wrong, tap that dart to fix it. Bounce-outs: tap Miss.</li>
      <li>On a keyboard: <b>M</b> miss, <b>U</b> or Backspace undo, <b>Enter</b> next, <b>K</b> keypad. On the keypad, type a number, with <b>D</b> or <b>T</b> first for doubles and trebles.</li>
    </ol></div>
    <div class="card stack"><h3>Sound</h3>
      <label class="sw"><span>Caller reads out scores</span><input type="checkbox" id="voice" data-a="voice" ${S.voice ? 'checked' : ''}></label>
      <label class="sw"><span>Beep when a dart is seen</span><input type="checkbox" id="sound" data-a="sound" ${S.sound ? 'checked' : ''}></label>
    </div>
  </div>`;
}

async function fillCameras() {
  const sel = document.getElementById('camsel');
  if (!sel) return;
  const list = await listCameras();
  sel.innerHTML = '<option value="">Default camera</option>' + list.map((d, i) => `<option value="${esc(d.deviceId)}" ${S.cam === d.deviceId ? 'selected' : ''}>${esc(d.label || 'Camera ' + (i + 1))}</option>`).join('');
}

// ---------------- events ----------------
const A = {
  go: el => go(el.dataset.v),
  resume: () => go('play'),
  type: el => { ui.type = el.dataset.id; ui.opts = {}; render(); },
  opt: el => { const op = GAMES[ui.type].options.find(o => o.id === el.dataset.id); const v = op.values.find(x => String(x) === el.dataset.val); ui.opts[op.id] = v; render(); },
  sel: el => { ui.sel.push(el.dataset.id); render(); },
  unsel: el => { ui.sel = ui.sel.filter(i => i !== el.dataset.id); render(); },
  up: el => { const i = ui.sel.indexOf(el.dataset.id); if (i > 0) [ui.sel[i - 1], ui.sel[i]] = [ui.sel[i], ui.sel[i - 1]]; render(); },
  usecam: el => { S.useCam = el.checked; save(); },
  start: async () => {
    if (data.current?.turns.length && !(await confirmBox('Replace the game in progress?', 'Start new game'))) return;
    if (data.current?.turns.length) commitCurrent();
    startGame(ui.type, ui.opts, [...ui.sel]);
  },
  camon: async () => { await startCamera(); },
  camoff: () => { stopCamera(); render(); },
  undo: () => { const D = undo(data.current); save(); if (D.open || !cam.awaiting) cam.awaiting = false; afterChange(D, null); },
  miss: () => throwDart(miss(), false),
  keypad: () => keypad('add'),
  next: () => {
    if (cam.awaiting) return nextTurn();
    const D0 = derive(data.current);
    if (D0.over) return showResult();
    const D = finishTurn(data.current);
    save();
    const L = D.log[D.log.length - 1];
    if (D.over) return afterChange(D, L);
    callTurn(L);
    if (camLive()) { cam.awaiting = true; setStatus('hit', 'Pull your darts'); }
    else callNext(D, true);
    render();
  },
  slot: el => {
    const g = data.current, D = derive(g), i = +el.dataset.i;
    const L = D.open || (cam.awaiting ? D.log[D.log.length - 1] : null);
    if (L && L.darts[i]) return keypad(i);
    if (!cam.awaiting && i === (L ? L.darts.length : 0)) keypad('add');
  },
  menu: () => {
    const g = data.current;
    sheet(`<h3>${esc(GAMES[g.type].name)}</h3>
      ${g.type === 'free' ? '<button class="btn ok wide" data-k="end">End session and save</button>' : '<button class="btn wide" data-k="end">End game now and save it</button>'}
      <button class="btn wide" data-k="cam">Camera setup</button>
      <button class="btn wide" data-k="discard">Discard this game</button>
      <button class="btn ghost wide" data-k="x">Cancel</button>`, async (k, b, close) => {
      close();
      if (k === 'end') { g.ended = Date.now(); save(); const D = derive(g); if (D.over) { render(); showResult(); } }
      if (k === 'cam') go('camera');
      if (k === 'discard' && await confirmBox('Discard this game? It won’t count in stats.', 'Discard')) { data.current = null; save(true); go('home'); }
    });
  },
  pstats: el => { ui.statsP = el.dataset.id; go('stats'); },
  rename: el => {
    const p = player(el.dataset.id);
    const s = sheet(`<h3>Rename player</h3><input type="text" id="rn" value="${esc(p.name)}" maxlength="24"><div class="row"><button class="btn grow" data-k="x">Cancel</button><button class="btn ok grow" data-k="ok">Save</button></div>`, (k, b, close) => {
      if (k === 'ok') { const v = s.el.querySelector('#rn').value.trim(); if (v) { p.name = v.slice(0, 24); save(); } }
      close(); render();
    });
    s.el.querySelector('#rn').focus();
  },
  delplayer: async el => {
    const p = player(el.dataset.id);
    if (!(await confirmBox(`Delete ${p.name}? Their past games stay in the history.`, 'Delete'))) return;
    data.players = data.players.filter(x => x !== p);
    ui.sel = ui.sel?.filter(i => i !== p.id) || null;
    save(); render();
  },
  statsp: el => { ui.statsP = el.dataset.id; render(); },
  heat: el => { ui.heat = el.dataset.v; render(); },
  delgame: async el => {
    if (!(await confirmBox('Delete this game from the history and stats?', 'Delete'))) return;
    data.games = data.games.filter(g => g.id !== el.dataset.id); save(); render();
  },
  export: async () => {
    const text = JSON.stringify(data);
    const name = `dart-scorer-backup-${new Date().toLocaleDateString('en-CA')}.json`;
    try {
      const file = new File([text], name, { type: 'application/json' });
      if (navigator.canShare?.({ files: [file] })) { await navigator.share({ files: [file], title: 'Dart Scorer backup' }); return; }
    } catch (e) { if (e.name === 'AbortError') return; }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
    a.download = name; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  },
  import: () => document.getElementById('impfile')?.click(),
  autoalign: () => runAlign(false),
  turn: () => { if (data.calib) { applyCalib(turnPts(data.calib.pts, 1, cam.vw, cam.vh)); setStatus('watch', 'Turned. Is 20 at the top now?'); } },
  resetpts: () => { cam.pts = defaultPts(); cam.wires = buildWires(cam.pts); data.calib = null; cam.det.ready = false; save(); setStatus('', 'Drag the dots onto the board'); }
};

app.addEventListener('click', e => {
  const el = e.target.closest('[data-a]');
  if (!el || el.tagName === 'SELECT' || el.type === 'checkbox' || el.type === 'range') return;
  A[el.dataset.a]?.(el, e);
});
tabs.addEventListener('click', e => { const el = e.target.closest('[data-a]'); if (el) A.go(el); });
app.addEventListener('change', async e => {
  const el = e.target;
  const a = el.dataset.a;
  if (a === 'usecam') A.usecam(el);
  if (a === 'debug') { S.debug = el.checked; save(); }
  if (a === 'track') { S.track = el.checked; save(); }
  if (a === 'voice') { S.voice = el.checked; save(); if (S.voice) speak('One hundred and eighty!'); }
  if (a === 'sound') { S.sound = el.checked; save(); beep(); }
  if (a === 'stype') { ui.statsType = el.value; render(); }
  if (a === 'sdays') { ui.statsDays = +el.value; render(); }
  if (a === 'camsel') { S.cam = el.value; save(); stopCamera(); await startCamera(); }
  if (el.id === 'impfile' && el.files[0]) {
    try { const n = store.importData(data, await el.files[0].text()); save(true); toast(`Restored ${n} game${n === 1 ? '' : 's'}`); render(); }
    catch (err) { toast('That file isn’t a Dart Scorer backup'); }
  }
});
app.addEventListener('input', e => {
  const el = e.target;
  if (el.dataset.a === 'sens') { S.sens = +el.value; cam.det.sens = S.sens; save(); }
  if (el.dataset.a === 'zoom') { S.zoom = +el.value; applyZoom(); save(); }
});
app.addEventListener('submit', e => {
  e.preventDefault();
  const f = e.target.dataset.f;
  const inp = e.target.querySelector('input');
  const name = inp.value.trim();
  if (!name) return;
  const id = store.addPlayer(data, name);
  if (f === 'quickadd') (ui.sel ||= []).push(id);
  save(); render();
  if (f === 'addplayer') app.querySelector('#pname')?.focus();
});

// keyboard, for PCs
let kbuf = '', kmult = 1, ktimer = 0;
addEventListener('keydown', e => {
  if (e.metaKey || e.ctrlKey || e.altKey || /INPUT|SELECT|TEXTAREA/.test(document.activeElement?.tagName)) return;
  if (document.querySelector('.sheet-bg')) {
    if (e.key === 'Escape') document.querySelector('.sheet-bg').remove();
    return;
  }
  if (view !== 'play' || !data.current) return;
  const k = e.key.toLowerCase();
  const enterTyped = () => {
    clearTimeout(ktimer);
    const n = +kbuf; kbuf = '';
    const m = kmult; kmult = 1;
    if (n >= 1 && n <= 20) throwDart({ s: n, m }, false);
    else if (n === 25) throwDart({ s: 25, m: m >= 2 ? 2 : 1 }, false);
    else if (n === 50) throwDart({ s: 25, m: 2 }, false);
    else if (n === 0) throwDart(miss(), false);
  };
  if (/^[0-9]$/.test(k) && !cam.awaiting) {
    kbuf += k; clearTimeout(ktimer);
    if (kbuf.length >= 2 || +kbuf >= 3) return enterTyped();
    ktimer = setTimeout(enterTyped, 700); // 0, 1 or 2: wait for a second digit
    return;
  }
  if (k === 'd') { kmult = 2; return; }
  if (k === 't') { kmult = 3; return; }
  if (k === 'm') A.miss();
  else if (k === 'u' || k === 'backspace') A.undo();
  else if (k === 'enter' || k === ' ') { if (kbuf) enterTyped(); else A.next(); }
  else if (k === 'k') A.keypad();
  else return;
  e.preventDefault();
});

// ---------------- boot ----------------
store.persist();
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => { });
if (/[?&]sim\b/.test(location.search)) window.__app = { data, cam, go, startCamera, configure, save, A, derive };
go(data.current ? 'play' : 'home');
