// Everything is kept on the phone in localStorage.
const KEY = 'dartscorer.v1';
const PALETTE = ['#e0412f', '#2f9e5b', '#e9b949', '#4a90d9', '#c45ab3', '#ef7d32', '#44b5b0', '#d8d2c4'];

const fresh = () => ({
  v: 1,
  players: [],
  games: [],
  current: null,
  settings: { voice: true, sound: true, sens: 0.5, debug: false, cam: '', zoom: 1, useCam: true, track: true },
  calib: null
});

export function load() {
  let d = null;
  try { d = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch { d = null; }
  const f = fresh();
  if (!d || typeof d !== 'object') return f;
  return { ...f, ...d, settings: { ...f.settings, ...(d.settings || {}) } };
}

let timer = 0;
export function save(d, now) {
  clearTimeout(timer);
  const w = () => { try { localStorage.setItem(KEY, JSON.stringify(d)); } catch (e) { console.warn('save failed', e); } };
  if (now) w(); else timer = setTimeout(w, 150);
}

export function addPlayer(d, name) {
  const id = 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
  const color = PALETTE[d.players.length % PALETTE.length];
  d.players.push({ id, name: name.trim().slice(0, 24), color, created: Date.now() });
  return id;
}

export function importData(d, text) {
  const x = JSON.parse(text);
  if (!x || !Array.isArray(x.players) || !Array.isArray(x.games)) throw new Error('Not a Dart Scorer backup');
  const ids = new Set(d.players.map(p => p.id));
  for (const p of x.players) if (p && p.id && !ids.has(p.id)) { d.players.push({ id: String(p.id), name: String(p.name || 'Player').slice(0, 24), color: String(p.color || '#ccc') }); ids.add(p.id); }
  const gids = new Set(d.games.map(g => g.id));
  let added = 0;
  for (const g of x.games) if (g && g.id && !gids.has(g.id) && Array.isArray(g.turns)) { d.games.push(g); added++; }
  d.games.sort((a, b) => (a.created || 0) - (b.created || 0));
  return added;
}

export const persist = () => navigator.storage?.persist?.().catch(() => {});
