// Game rules. A game record is just the darts thrown; derive() replays them through
// the rules, so undo and corrections are always consistent.
import { val, label } from './board.js';

const CR = [20, 19, 18, 17, 16, 15, 25];
const ATC = [...Array.from({ length: 20 }, (_, i) => i + 1), 25];

// ---------- checkouts ----------
const ALL = [];
for (let s = 1; s <= 20; s++) for (const m of [1, 2, 3]) ALL.push({ s, m });
ALL.push({ s: 25, m: 1 }, { s: 25, m: 2 });
const DBL_PREF = [20, 16, 18, 12, 10, 8, 14, 6, 4, 2, 11, 13, 9, 15, 17, 19, 7, 5, 3, 1];
const setupCost = d => d.m === 3 ? (d.s >= 15 ? (20 - d.s) * 0.6 : 5 + (20 - d.s) * 0.1)
  : d.m === 1 ? (d.s === 25 ? 7 : 2 + (20 - d.s) * 0.04) : (d.s === 25 ? 7 : 6);
const finishCost = (d, out) => {
  if (out === 'single') return d.m === 3 ? 0 : d.m === 1 ? 0.5 : 1;
  if (d.m === 2) { if (d.s === 25) return 5; const i = DBL_PREF.indexOf(d.s); return i < 6 ? i * 0.5 : 3 + (i - 6); }
  return out === 'master' && d.m === 3 ? 4 : Infinity;
};
const coCache = new Map();
export function checkout(left, darts, out = 'double') {
  if (left < 1 || left > 180 || darts < 1) return null;
  const key = left + ',' + darts + ',' + out;
  if (coCache.has(key)) return coCache.get(key);
  let res = null;
  for (let k = 1; k <= darts && !res; k++) {
    let bestC = Infinity;
    const go = (rem, path, cost) => {
      if (path.length === k - 1) {
        for (const d of ALL) {
          if (val(d) !== rem) continue;
          const c = cost + finishCost(d, out);
          if (c < bestC) { bestC = c; res = [...path, d]; }
        }
        return;
      }
      for (const d of ALL) if (val(d) < rem) go(rem - val(d), [...path, d], cost + setupCost(d));
    };
    go(left, [], 0);
  }
  const r = res && [...res.slice(0, -1).sort((a, b) => val(b) - val(a)), res[res.length - 1]].map(label).join(' ');
  coCache.set(key, r);
  return r;
}

const argmax = a => { let b = -Infinity, w = []; a.forEach((v, i) => { if (v > b) { b = v; w = [i]; } else if (v === b) w.push(i); }); return w.length === 1 ? w[0] : null; };
const mark = n => ['', '/', 'X', 'O'][Math.min(3, n)];

export const GAMES = {
  x01: {
    name: 'X01',
    blurb: 'Count down from 501. Finish exactly on a double.',
    options: [
      { id: 'start', label: 'Start score', values: [301, 501, 701], def: 501 },
      { id: 'out', label: 'Finish', values: ['double', 'single', 'master'], labels: ['Double out', 'Straight out', 'Master out'], def: 'double' },
      { id: 'in', label: 'Begin', values: ['straight', 'double'], labels: ['Straight in', 'Double in'], def: 'straight' }
    ],
    title: o => `${o.start}${o.out === 'double' ? '' : o.out === 'single' ? ' straight out' : ' master out'}${o.in === 'double' ? ', double in' : ''}`,
    init: (o, n) => ({ left: Array(n).fill(+o.start), opened: Array(n).fill(o.in !== 'double'), o }),
    turnStart(st, p) { st.snap = [st.left[p], st.opened[p]]; },
    dart(st, p, d) {
      const before = st.left[p];
      if (!st.opened[p]) { if (d.m !== 2) return { pts: 0, before }; st.opened[p] = true; }
      const v = val(d), after = before - v, out = st.o.out;
      const finOK = out === 'single' || d.m === 2 || (out === 'master' && d.m === 3);
      if (after < 0 || (after === 0 && !finOK) || (after === 1 && out !== 'single')) {
        [st.left[p], st.opened[p]] = st.snap;
        return { bust: true, before, pts: 0 };
      }
      st.left[p] = after;
      return after === 0 ? { win: true, before, pts: v } : { before, pts: v };
    },
    main: (st, p) => String(st.left[p]),
    hint(st, p, rnd, thrown) {
      if (!st.opened[p]) return 'Hit a double to start';
      const co = checkout(st.left[p], 3 - thrown, st.o.out);
      return co ? co : st.left[p] <= 170 && st.o.out === 'double' ? 'No checkout' : '';
    },
    say: (st, p) => st.left[p] <= 170 && st.opened[p] ? `you require ${st.left[p]}` : ''
  },

  cricket: {
    name: 'Cricket',
    blurb: 'Close 15 to 20 and the bull. Score on numbers your opponents haven’t closed.',
    options: [{ id: 'mode', label: 'Scoring', values: ['standard', 'cutthroat'], labels: ['Standard', 'Cut-throat'], def: 'standard' }],
    title: o => o.mode === 'cutthroat' ? 'Cut-throat' : 'Standard',
    init: (o, n) => ({ marks: Array.from({ length: n }, () => Object.fromEntries(CR.map(t => [t, 0]))), pts: Array(n).fill(0), o, n }),
    dart(st, p, d) {
      const t = d.s;
      if (!CR.includes(t) || !d.m) return { marks: 0 };
      let marks = 0, scored = 0;
      const others = [...Array(st.n).keys()].filter(q => q !== p);
      for (let k = 0; k < d.m; k++) {
        if (st.marks[p][t] < 3) { st.marks[p][t]++; marks++; continue; }
        const open = others.filter(q => st.marks[q][t] < 3);
        if (!open.length) continue;
        marks++; scored += t;
        if (st.o.mode === 'cutthroat') open.forEach(q => { st.pts[q] += t; }); else st.pts[p] += t;
      }
      const closed = CR.every(x => st.marks[p][x] >= 3);
      const op = others.map(q => st.pts[q]);
      const win = closed && (st.o.mode === 'cutthroat' ? st.pts[p] <= Math.min(...op, Infinity) : st.pts[p] >= Math.max(...op, -Infinity));
      return { marks, scored, win };
    },
    main: (st, p) => String(st.pts[p]),
    sub: (st, p) => CR.map(t => `${t === 25 ? 'B' : t}${mark(st.marks[p][t]) || '·'}`).join(' '),
    hint(st, p) {
      const open = CR.filter(t => st.marks[p][t] < 3);
      return open.length ? 'Open: ' + open.map(t => t === 25 ? 'Bull' : t).join(', ') : 'All closed: score to win';
    },
    hi: (st, p) => (s, m) => CR.includes(s) && (st.marks[p][s] < 3 || [...Array(st.n).keys()].some(q => q !== p && st.marks[q][s] < 3))
  },

  atc: {
    name: 'Around the Clock',
    blurb: 'Hit 1 to 20 in order, then the bull. First round the board wins.',
    options: [{ id: 'skip', label: 'Doubles and trebles', values: ['count', 'skip'], labels: ['Count as one', 'Jump ahead'], def: 'count' }],
    title: o => o.skip === 'skip' ? 'Doubles and trebles jump ahead' : '1 to 20, then bull',
    init: (o, n) => ({ idx: Array(n).fill(0), o }),
    dart(st, p, d) {
      const tgt = ATC[st.idx[p]];
      if (d.s !== tgt || !d.m) return { hit: false };
      if (tgt === 25) { st.idx[p] = 21; return { hit: true, win: true }; }
      st.idx[p] = Math.min(20, st.idx[p] + (st.o.skip === 'skip' ? d.m : 1));
      return { hit: true };
    },
    main: (st, p) => ATC[st.idx[p]] === 25 ? 'Bull' : String(ATC[st.idx[p]] ?? '✓'),
    sub: (st, p) => `${st.idx[p]} of 21 done`,
    hint: (st, p) => 'Aim for ' + (ATC[st.idx[p]] === 25 ? 'the bull' : ATC[st.idx[p]]),
    hi: (st, p) => s => s === ATC[st.idx[p]]
  },

  shanghai: {
    name: 'Shanghai',
    blurb: 'Round 1 aim at 1, round 2 at 2, and so on. Single, double and treble of the number in one turn wins outright.',
    options: [{ id: 'rounds', label: 'Rounds', values: [7, 10, 20], def: 7 }],
    title: o => `${o.rounds} rounds`,
    init: (o, n) => ({ pts: Array(n).fill(0), o }),
    turnStart(st) { st.got = new Set(); },
    dart(st, p, d, rnd) {
      if (d.s !== rnd || !d.m) return { pts: 0 };
      st.pts[p] += rnd * d.m; st.got.add(d.m);
      return st.got.size === 3 ? { pts: rnd * d.m, win: true, note: 'Shanghai!' } : { pts: rnd * d.m };
    },
    done: (st, c) => c.turnsOf.every(t => t >= +st.o.rounds),
    winner: st => argmax(st.pts),
    main: (st, p) => String(st.pts[p]),
    hint: (st, p, rnd) => rnd > +st.o.rounds ? '' : `Round ${rnd}: aim for ${rnd}`,
    hi: (st, p, rnd) => s => s === rnd
  },

  bobs: {
    name: 'Bob’s 27',
    blurb: 'Doubles practice. Start on 27, go D1 to D20 then bull. Hits add, a blank round takes the double away.',
    options: [],
    title: () => 'D1 to bull',
    init: (o, n) => ({ pts: Array(n).fill(27), out: Array(n).fill(false), o }),
    turnStart(st) { st.hits = 0; },
    dart(st, p, d, rnd) {
      const t = rnd <= 20 ? rnd : 25;
      if (d.s === t && d.m === 2) { const v = val(d); st.pts[p] += v; st.hits++; return { hit: true, pts: v }; }
      return { hit: false };
    },
    turnEnd(st, p, rnd) {
      if (!st.hits) { st.pts[p] -= rnd <= 20 ? 2 * rnd : 50; if (st.pts[p] <= 0) st.out[p] = true; }
    },
    next(st, p, c) {
      for (let k = 1; k <= c.n; k++) { const q = (p + k) % c.n; if (!st.out[q] && c.turnsOf[q] < 21) return q; }
      return p;
    },
    done: (st, c) => c.turnsOf.every((t, q) => st.out[q] || t >= 21),
    winner: st => argmax(st.pts),
    main: (st, p) => String(st.pts[p]),
    sub: (st, p) => st.out[p] ? 'Out' : '',
    hint: (st, p, rnd) => rnd > 21 ? '' : `Aim for ${rnd <= 20 ? 'D' + rnd : 'the bull'}`,
    hi: (st, p, rnd) => (s, m) => m === 2 && s === (rnd <= 20 ? rnd : 25)
  },

  free: {
    name: 'Free Throw',
    blurb: 'Practice with no target. Every dart goes into your stats and heatmap.',
    options: [],
    title: () => 'Practice',
    init: (o, n) => ({ pts: Array(n).fill(0), darts: Array(n).fill(0), o }),
    dart(st, p, d) { st.pts[p] += val(d); st.darts[p]++; return { pts: val(d) }; },
    main: (st, p) => st.darts[p] ? (st.pts[p] / st.darts[p] * 3).toFixed(1) : '0.0',
    sub: (st, p) => `average · ${st.darts[p]} darts`,
    hint: () => '',
    winner: () => null
  }
};

// Replays a game record into its current state.
export function derive(g) {
  const E = GAMES[g.type], n = g.players.length;
  const st = E.init(g.opts, n);
  const turnsOf = Array(n).fill(0);
  const ctx = { n, turnsOf };
  const log = [];
  let over = false, winner = null, cur = (g.start || 0) % n, note = '';
  for (const t of g.turns) {
    const p = t.p;
    turnsOf[p]++;
    const rnd = turnsOf[p];
    E.turnStart?.(st, p, rnd);
    const L = { p, rnd, darts: [], res: [], pts: 0, bust: false, closed: false };
    for (const d of t.d) {
      const r = E.dart(st, p, d, rnd) || {};
      L.darts.push(d); L.res.push(r);
      L.pts += r.pts || 0;
      if (r.note) note = r.note;
      if (r.bust) L.bust = true;
      if (r.win) { over = true; winner = p; }
      if (r.bust || r.win) { L.closed = true; break; }
    }
    if (t.d.length >= 3) L.closed = true;
    if (L.bust) L.pts = 0;
    if (L.closed) {
      E.turnEnd?.(st, p, rnd);
      if (!over && E.done?.(st, ctx)) { over = true; winner = E.winner ? E.winner(st) : null; }
      cur = E.next ? E.next(st, p, ctx) : (p + 1) % n;
    } else cur = p;
    log.push(L);
  }
  if (g.ended && !over) { over = true; winner = E.winner ? E.winner(st) : null; }
  const open = log.length && !log[log.length - 1].closed ? log[log.length - 1] : null;
  return {
    E, st, log, over, winner, note, n, turnsOf,
    cur, open,
    rnd: open ? open.rnd : turnsOf[cur] + 1,
    thrown: open ? open.darts.length : 0
  };
}

export function newGame(type, opts, players, names, start = 0) {
  const E = GAMES[type];
  const o = {};
  for (const op of E.options) o[op.id] = opts?.[op.id] ?? op.def;
  return { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), type, opts: o, players, names, start, turns: [], created: Date.now() };
}

// Adds a dart. Returns the derived state after it.
export function addDart(g, d) {
  let D = derive(g);
  if (D.over) return D;
  if (!D.open) g.turns.push({ p: D.cur, d: [] });
  g.turns[g.turns.length - 1].d.push(d);
  return derive(g);
}

export function undo(g) {
  while (g.turns.length) {
    const t = g.turns[g.turns.length - 1];
    if (t.d.length) { t.d.pop(); if (!t.d.length) g.turns.pop(); break; }
    g.turns.pop();
  }
  delete g.ended;
  return derive(g);
}

// Replace dart i of the current turn; later darts that no longer count are dropped.
export function replaceDart(g, i, d) {
  const t = g.turns[g.turns.length - 1];
  if (!t || !t.d[i]) return derive(g);
  t.d[i] = d;
  const D = derive(g);
  const L = D.log[D.log.length - 1];
  if (L.darts.length < t.d.length) t.d.length = L.darts.length;
  return derive(g);
}

// Ends the current turn early, filling the missing darts as misses.
export function finishTurn(g) {
  let D = derive(g);
  if (D.over) return D;
  if (!D.open) g.turns.push({ p: D.cur, d: [] });
  const t = g.turns[g.turns.length - 1];
  while (t.d.length < 3) {
    t.d.push({ s: 0, m: 0 });
    D = derive(g);
    if (!D.open || D.over) break;
  }
  return derive(g);
}
