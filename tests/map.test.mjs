// Proves the light map files answer like the source map.
//   node tests/map.test.mjs path/to/countries.geojson
// Every feature, in order: same name, code, polygon and ring counts; no ring collapsed; the same
// place answers at sample points; and no outline point strays far from the source outline.
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const root = new URL('../', import.meta.url);
const MapData = vm.runInThisContext(readFileSync(new URL('map-data.js', root), 'utf8') + ';MapData');
const src = JSON.parse(readFileSync(process.argv[2])).features;
const buf = (p) => { const b = readFileSync(new URL('data/' + p, root)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.length); };
const world = MapData.decodeWorld(buf('world.bin')).features;
const fails = [];
const check = (ok, msg) => { if (!ok) fails.push(msg); };

const polysOf = (g) => g.type === 'Polygon' ? [g.coordinates] : g.coordinates;
const box = (r) => r.reduce((b, [x, y]) => [Math.min(b[0], x), Math.min(b[1], y), Math.max(b[2], x), Math.max(b[3], y)], [1e9, 1e9, -1e9, -1e9]);
const area = (r) => { let a = 0; r.forEach(([x, y], i) => { const [u, v] = r[(i || r.length) - 1]; a += (u - r[0][0]) * (y - r[0][1]) - (x - r[0][0]) * (v - r[0][1]); }); return Math.abs(a) / 2; };
const inRing = (r, x, y) => { let c = false; for (let i = 0, j = r.length - 1; i < r.length; j = i++) if ((r[i][1] > y) !== (r[j][1] > y) && x < (r[j][0] - r[i][0]) * (y - r[i][1]) / (r[j][1] - r[i][1]) + r[i][0]) c = !c; return c; };
const merc = (y) => Math.log(Math.tan(Math.PI / 4 + Math.max(-85, Math.min(85, y)) * Math.PI / 360)) * 180 / Math.PI;
const index = (list) => list.map(polys => polys.map(rs => ({ rs, b: box(rs[0]) })));
const at = (idx, x, y) => { const o = []; idx.forEach((ps, i) => { if (ps.some(({ rs, b }) => x >= b[0] && x <= b[2] && y >= b[1] && y <= b[3] && rs.every((r, n) => inRing(r, x, y) === !n))) o.push(i); }); return o.join(); };
// distance in Mercator degrees from a point to a ring
function dist(x, y, r) {
  const Y = merc(y); let best = 1e9;
  for (let i = 1; i < r.length; i++) {
    const ax = r[i - 1][0], ay = merc(r[i - 1][1]) - Y, dx = r[i][0] - ax, dy = merc(r[i][1]) - Y - ay, l = dx * dx + dy * dy;
    let t = l ? ((x - ax) * dx - ay * dy) / l : 0; t = t < 0 ? 0 : t > 1 ? 1 : t;
    best = Math.min(best, (ax + t * dx - x) ** 2 + (ay + t * dy) ** 2);
  }
  return Math.sqrt(best);
}

check(world.length === src.length, `feature count ${world.length} vs ${src.length}`);
const detail = world.map((f, i) => MapData.decodeDetail(buf(`detail/${i}.bin`), f));
const srcPolys = src.map(f => polysOf(f.geometry));
let rings = 0, worst = { world: 0, detail: 0 }, areaWorst = { world: 0, detail: 0 };
src.forEach((f, i) => {
  const g = world[i], p = f.properties;
  check(g.properties.name === p.name && g.properties['ISO3166-1-Alpha-3'] === p['ISO3166-1-Alpha-3'], `name/code ${p.name}`);
  check(g.geometry.type === f.geometry.type, `type ${p.name}`);
  for (const [kind, polys] of [['world', MapData.polygons(g)], ['detail', detail[i]]]) {
    check(polys.map(x => x.length).join() === srcPolys[i].map(x => x.length).join(), `${kind} ring counts ${p.name}`);
    srcPolys[i].forEach((rs, a) => rs.forEach((r, b) => {
      rings++;
      const q = polys[a][b], bx = box(r), bq = box(q);
      check(q.length >= 4 && area(q) > 0, `${kind} ring collapsed ${p.name} ${a}/${b}`);
      const d = Math.max(...bx.map((v, n) => Math.abs(v - bq[n])));
      const limit = kind === 'world' ? 0.05 : 0.0012;
      check(d <= limit, `${kind} box moved ${d.toFixed(4)} ${p.name} ${a}/${b}`);
      areaWorst[kind] = Math.max(areaWorst[kind], Math.abs(area(q) - area(r)) / area(r));
      // farthest source point from the new outline (sampled on long rings)
      const step = Math.max(1, Math.floor(r.length / 60));
      for (let n = 0; n < r.length; n += step) worst[kind] = Math.max(worst[kind], Math.abs(r[n][1]) > 85 ? 0 : dist(r[n][0], r[n][1], q));
    }));
  }
});
const px = { world: worst.world * 11.38, detail: worst.detail * 728.2 };
check(px.world < 0.6, `world error ${px.world.toFixed(2)} px at zoom 4`);
check(px.detail < 0.6, `detail error ${px.detail.toFixed(2)} px at zoom 10`);

// Same place answers: points inside every polygon, 40 more per feature, and just beside borders
let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const S = index(srcPolys), W = index(world.map(g => MapData.polygons(g))), D = index(detail);
const tally = { world: [0, 0], detail: [0, 0] }; let inside = 0;
srcPolys.forEach((polys, i) => {
  const pts = [];
  polys.forEach((rs) => { // the visual middle of each polygon, islands included
    const b = box(rs[0]);
    for (let n = 0, got = 0; n < 400 && got < 1; n++) { const x = b[0] + rnd() * (b[2] - b[0]), y = b[1] + rnd() * (b[3] - b[1]);
      if (rs.every((r, k) => inRing(r, x, y) === !k)) { pts.push([x, y]); got++; } }
  });
  const big = polys.reduce((a, b) => area(b[0]) > area(a[0]) ? b : a), b = box(big[0]);
  for (let n = 0, got = 0; n < 4000 && got < 40; n++) { const x = b[0] + rnd() * (b[2] - b[0]), y = b[1] + rnd() * (b[3] - b[1]);
    if (inRing(big[0], x, y)) { pts.push([x, y]); got++; } }
  for (const [x, y] of pts) {
    if (Math.abs(y) > 85) continue;   // past the edge of a web map, never drawn
    inside++;
    const want = at(S, x, y);
    for (const [kind, idx, tol] of [['world', W, TOL(0.6, 11.38)], ['detail', D, TOL(0.6, 728.2)]]) {
      tally[kind][1]++;
      if (at(idx, x, y) === want) continue;
      // allowed only within a fraction of a pixel of a real border
      const near = S.some(ps => ps.some(({ rs, b: q }) => x > q[0] - 1 && x < q[2] + 1 && y > q[1] - 1 && y < q[3] + 1 && rs.some(r => dist(x, y, r) <= tol)));
      tally[kind][0]++;
      check(near, `${kind} different place at ${x.toFixed(4)},${y.toFixed(4)} (${src[i].properties.name})`);
    }
  }
});
function TOL(p, perDeg) { return p / perDeg; }

console.log(`${src.length} features, ${rings / 2} rings, ${inside} sample points`);
console.log('largest outline error: zoom 4 view', px.world.toFixed(2), 'px; zoom 10 view', px.detail.toFixed(2), 'px');
console.log('points answering differently (all must be sub-pixel from a border): world', tally.world.join('/'), 'detail', tally.detail.join('/'));
console.log('largest single-ring area change', areaWorst);

// Every quiz country has exactly one outline
vm.runInThisContext(readFileSync(new URL('data/countries-data.js', root), 'utf8') + ';globalThis.CD=COUNTRY_DATA');
const codes = new Set(world.map(f => f.properties['ISO3166-1-Alpha-3']));
for (const [iso, c] of Object.entries(CD.countries)) check(codes.has(iso) || world.some(f => f.properties.name === c.name), `no outline for ${iso}`);
for (const [cat, list] of Object.entries(CD.categories)) for (const iso of list) check(CD.countries[iso], `unknown ${iso} in ${cat}`);
// Markers: on or next to the country itself (Kiribati's circle used to sit in Africa)
for (const f of world) { const [y, x] = f.body.center; check(f.body.boxes.some(q => x >= q.w && x <= q.e && y >= q.s && y <= q.n), `marker of ${f.properties.name}`); }

if (fails.length) { console.log(`FAIL ${fails.length}`); fails.slice(0, 15).forEach(f => console.log(' ', f)); process.exit(1); }
console.log('PASS');
