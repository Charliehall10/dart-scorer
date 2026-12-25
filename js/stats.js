// Player statistics built from finished game records.
import { derive } from './games.js';
import { val, bedKey } from './board.js';

export function playerStats(games, pid, filter = {}) {
  const S = {
    played: 0, won: 0, darts: 0,
    x01Pts: 0, x01Darts: 0, f9Pts: 0, f9Darts: 0,
    t100: 0, t140: 0, t180: 0, high: 0,
    coAtt: 0, coHit: 0, hiCo: 0, bestLeg: 0,
    crMarks: 0, crDarts: 0,
    beds: {}, pts: [], trend: [], types: {}
  };
  const since = filter.days ? Date.now() - filter.days * 864e5 : 0;
  for (const g of games) {
    if (filter.type && g.type !== filter.type) continue;
    if ((g.ended || g.created) < since) continue;
    const p = g.players.indexOf(pid);
    if (p < 0) continue;
    const D = derive(g);
    S.played++;
    const ty = S.types[g.type] ||= { played: 0, won: 0 };
    ty.played++;
    if (D.winner === p) { S.won++; ty.won++; }
    let gPts = 0, gDarts = 0, turnNo = 0;
    for (const L of D.log) {
      if (L.p !== p) continue;
      turnNo++;
      L.darts.forEach((d, i) => {
        S.darts++;
        const k = bedKey(d);
        S.beds[k] = (S.beds[k] || 0) + 1;
        if (d.x != null) S.pts.push([d.x, d.y]);
        const r = L.res[i] || {};
        if (g.type === 'x01' && r.before != null && g.opts.out !== 'single') {
          const b = r.before;
          if (b === 50 || (b <= 40 && b % 2 === 0)) { S.coAtt++; if (r.win) S.coHit++; }
        }
        if (g.type === 'cricket') S.crMarks += r.marks || 0;
      });
      if (g.type === 'cricket') S.crDarts += L.darts.length;
      if (g.type === 'x01') {
        const pts = L.bust ? 0 : L.darts.reduce((a, d, i) => a + (L.res[i]?.pts || 0), 0);
        gPts += pts; gDarts += L.darts.length;
        if (turnNo <= 3) { S.f9Pts += pts; S.f9Darts += L.darts.length; }
        if (pts >= 180) S.t180++; else if (pts >= 140) S.t140++; else if (pts >= 100) S.t100++;
        S.high = Math.max(S.high, pts);
        if (D.winner === p && L.res.some(r => r.win)) {
          const start = L.res[0]?.before ?? 0;
          S.hiCo = Math.max(S.hiCo, start);
        }
      }
    }
    if (g.type === 'x01') {
      S.x01Pts += gPts; S.x01Darts += gDarts;
      if (D.winner === p && (!S.bestLeg || gDarts < S.bestLeg)) S.bestLeg = gDarts;
      if (gDarts) S.trend.push({ t: g.ended || g.created, avg: gPts / gDarts * 3, label: g.opts.start });
    }
  }
  S.avg = S.x01Darts ? S.x01Pts / S.x01Darts * 3 : null;
  S.f9 = S.f9Darts ? S.f9Pts / S.f9Darts * 3 : null;
  S.co = S.coAtt ? S.coHit / S.coAtt * 100 : null;
  S.mpr = S.crDarts ? S.crMarks / S.crDarts * 3 : null;
  return S;
}

// Per-game numbers for the result screen.
export function gameSummary(g) {
  const D = derive(g);
  return g.players.map((id, p) => {
    let darts = 0, pts = 0, marks = 0, hits = 0;
    for (const L of D.log) {
      if (L.p !== p) continue;
      darts += L.darts.length;
      if (!L.bust) pts += L.darts.reduce((a, d, i) => a + (L.res[i]?.pts ?? val(d)), 0);
      for (const r of L.res) { marks += r.marks || 0; if (r.hit) hits++; }
    }
    const avg = darts ? pts / darts * 3 : 0;
    const parts = [`${darts} darts`];
    if (g.type === 'x01' || g.type === 'free') parts.unshift(`${avg.toFixed(1)} avg`);
    if (g.type === 'cricket') parts.unshift(`${(darts ? marks / darts * 3 : 0).toFixed(2)} MPR`);
    if (g.type === 'atc' || g.type === 'bobs') parts.unshift(`${hits} hits (${darts ? Math.round(hits / darts * 100) : 0}%)`);
    return { name: g.names[p], line: parts.join(' · '), win: D.winner === p };
  });
}
