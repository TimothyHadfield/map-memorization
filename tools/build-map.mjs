// Turns the big source outlines into the small files the site downloads:
//   node tools/build-map.mjs path/to/countries.geojson
// Source: https://raw.githubusercontent.com/datasets/geo-countries/master/data/countries.geojson
// Writes data/world.bin (every country, good up to zoom 4) and data/detail/<n>.bin (one sharp
// outline per country, for zoom 5-10). Borders are cut into shared arcs first, so two neighbours
// always get the same line. Every ring is kept: no island is ever dropped.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';

const GRID = 1e4;                 // coordinates are stored in 1/10000 degree
const TOL_WORLD = 0.4 / 11.4;     // 0.4 px at zoom 4 (11.4 px per degree)
const TOL_DETAIL = 0.4 / 728;     // 0.4 px at zoom 10
const out = new URL('../data/', import.meta.url);
const src = JSON.parse(readFileSync(process.argv[2]));
const K = (p) => p[0] + ',' + p[1];
const merc = (p) => [p[0], Math.log(Math.tan(Math.PI / 4 + Math.max(-85, Math.min(85, p[1])) * Math.PI / 360)) * 180 / Math.PI];

// Rings without the repeated last point
const rings = [];
const feats = src.features.map((f) => {
  const polys = f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates;
  return { name: f.properties.name, iso: f.properties['ISO3166-1-Alpha-3'], multi: f.geometry.type === 'MultiPolygon',
    polys: polys.map((rs) => rs.map((r) => { const pts = r.slice(0, -1); rings.push({ pts }); return rings.length - 1; })) };
});

// A point is a junction when different rings continue from it in different ways
const seen = new Map(), junction = new Set();
for (const { pts } of rings) {
  for (let i = 0; i < pts.length; i++) {
    const a = K(pts[(i + pts.length - 1) % pts.length]), b = K(pts[(i + 1) % pts.length]), k = K(pts[i]);
    const nb = a < b ? a + '|' + b : b + '|' + a;
    if (!seen.has(k)) seen.set(k, nb); else if (seen.get(k) !== nb) junction.add(k);
  }
}

const arcs = [], byKey = new Map();
function arcId(pts, ringTol) {
  const fwd = pts.map(K).join(';'), rev = pts.map(K).reverse().join(';');
  const flip = rev < fwd, key = flip ? rev : fwd;
  let id = byKey.get(key);
  if (id === undefined) { id = arcs.length; byKey.set(key, id); arcs.push({ pts: flip ? pts.slice().reverse() : pts, cap: ringTol }); }
  arcs[id].cap = Math.min(arcs[id].cap, ringTol);
  return flip ? ~id : id;
}
for (const r of rings) {
  let { pts } = r;
  const m = pts.map(merc), xs = m.map((p) => p[0]), ys = m.map((p) => p[1]);
  const w = xs.reduce((a, b) => Math.max(a, b)) - xs.reduce((a, b) => Math.min(a, b));
  const h = ys.reduce((a, b) => Math.max(a, b)) - ys.reduce((a, b) => Math.min(a, b));
  const cap = Math.min(w, h) / 60;            // small islands keep their shape
  let start = pts.findIndex((p) => junction.has(K(p)));
  const closed = start < 0;
  if (closed) { start = 0; for (let i = 1; i < pts.length; i++) if (K(pts[i]) < K(pts[start])) start = i; }
  pts = pts.slice(start).concat(pts.slice(0, start + 1));
  r.arcs = [];
  if (closed) { r.arcs.push(arcId(pts, cap)); continue; }
  for (let i = 0, j = 1; j < pts.length; j++) if (junction.has(K(pts[j]))) { r.arcs.push(arcId(pts.slice(i, j + 1), cap)); i = j; }
}

function douglas(pts, tol) {
  if (pts.length <= 4) return pts;
  const m = pts.map(merc), keep = new Uint8Array(pts.length), t2 = tol * tol;
  const closed = K(pts[0]) === K(pts[pts.length - 1]);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [];
  if (closed) {
    // A loop needs three anchors or it could collapse to a line
    let far = 0, d = -1;
    for (let i = 1; i < m.length - 1; i++) { const q = (m[i][0] - m[0][0]) ** 2 + (m[i][1] - m[0][1]) ** 2; if (q > d) { d = q; far = i; } }
    let off = -1, od = -1;
    for (let i = 1; i < m.length - 1; i++) { const q = Math.abs((m[far][0] - m[0][0]) * (m[i][1] - m[0][1]) - (m[far][1] - m[0][1]) * (m[i][0] - m[0][0])); if (q > od) { od = q; off = i; } }
    keep[far] = keep[off] = 1;
    const c = [0, Math.min(far, off), Math.max(far, off), m.length - 1];
    for (let i = 0; i < 3; i++) stack.push([c[i], c[i + 1]]);
  } else stack.push([0, pts.length - 1]);
  while (stack.length) {
    const [a, b] = stack.pop();
    let best = 0, at = -1;
    const [ax, ay] = m[a], dx = m[b][0] - ax, dy = m[b][1] - ay, len = dx * dx + dy * dy;
    for (let i = a + 1; i < b; i++) {
      let t = len ? ((m[i][0] - ax) * dx + (m[i][1] - ay) * dy) / len : 0;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const q = (m[i][0] - ax - t * dx) ** 2 + (m[i][1] - ay - t * dy) ** 2;
      if (q > best) { best = q; at = i; }
    }
    if (best > t2) { keep[at] = 1; stack.push([a, at], [at, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}
const quant = (pts) => {
  const q = pts.map((p) => [Math.round(p[0] * GRID), Math.round(p[1] * GRID)]);
  return q.filter((p, i) => i === 0 || i === q.length - 1 || p[0] !== q[i - 1][0] || p[1] !== q[i - 1][1]);
};
const writer = () => {
  const b = [];
  const u = (n) => { while (n > 127) { b.push((n & 127) | 128); n = Math.floor(n / 128); } b.push(n); };
  const s = (n) => u(n < 0 ? -n * 2 - 1 : n * 2);
  let x = 0, y = 0;
  return { u, s, line: (pts) => { u(pts.length); for (const [px, py] of pts) { s(px - x); s(py - y); x = px; y = py; } }, done: () => Buffer.from(b) };
};

const world = arcs.map((a) => quant(douglas(a.pts, Math.min(TOL_WORLD, a.cap * 2))));
const detail = arcs.map((a) => quant(douglas(a.pts, Math.min(TOL_DETAIL, a.cap))));
const joinRing = (set, ids) => {
  const o = [];
  ids.forEach((id, n) => { const a = id < 0 ? set[~id].slice().reverse() : set[id]; o.push(...(n ? a.slice(1) : a)); });
  return o;
};

const w = writer();
w.u(world.length);
world.forEach(w.line);
w.u(feats.length);
for (const f of feats) {
  const label = Buffer.from(JSON.stringify([f.name, f.iso, f.multi ? 1 : 0]));
  w.u(label.length); for (const c of label) w.u(c);          // utf-8 bytes
  w.u(f.polys.length);
  for (const p of f.polys) { w.u(p.length); for (const r of p) { w.u(rings[r].arcs.length); rings[r].arcs.forEach(w.s); } }
}
mkdirSync(out, { recursive: true });
mkdirSync(new URL('detail/', out), { recursive: true });
writeFileSync(new URL('world.bin', out), w.done());
let total = 0; const sizes = [];
feats.forEach((f, i) => {
  const d = writer();
  for (const p of f.polys) for (const r of p) d.line(joinRing(detail, rings[r].arcs));
  const buf = d.done(); total += buf.length; sizes.push([buf.length, f.name]);
  writeFileSync(new URL(`detail/${i}.bin`, out), buf);
});
console.log('arcs', arcs.length, 'rings', rings.length, 'world points', world.reduce((a, l) => a + l.length, 0), 'bytes', w.done().length);
console.log('detail points', detail.reduce((a, l) => a + l.length, 0), 'bytes', total, sizes.sort((a, b) => b[0] - a[0]).slice(0, 6));
