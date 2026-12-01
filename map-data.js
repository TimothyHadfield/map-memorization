// Country outlines: reads data/world.bin and data/detail/<n>.bin (made by tools/build-map.mjs).
// Plain functions, no Leaflet, so tests/map.test.mjs can run them in node.
const MapData = (() => {
    const GRID = 1e4;

    function reader(buffer) {
        const b = new Uint8Array(buffer);
        let i = 0, x = 0, y = 0;
        const u = () => { let n = 0, m = 1, c; do { c = b[i++]; n += (c & 127) * m; m *= 128; } while (c > 127); return n; };
        const s = () => { const n = u(); return n % 2 ? -(n + 1) / 2 : n / 2; };
        const line = () => {
            const out = new Array(u());
            for (let k = 0; k < out.length; k++) { x += s(); y += s(); out[k] = [x / GRID, y / GRID]; }
            return out;
        };
        return { u, s, line };
    }

    // Same shape as the source GeoJSON, so Leaflet and the quiz read it unchanged
    function decodeWorld(buffer) {
        const r = reader(buffer);
        const arcs = Array.from({ length: r.u() }, () => r.line());
        const features = Array.from({ length: r.u() }, (_, index) => {
            const bytes = Uint8Array.from({ length: r.u() }, () => r.u());
            const [name, iso, multi] = JSON.parse(new TextDecoder().decode(bytes));
            const polys = Array.from({ length: r.u() }, () => Array.from({ length: r.u() }, () => {
                const ring = [];
                for (let n = r.u(), k = 0; k < n; k++) {
                    const id = r.s();
                    const arc = id < 0 ? arcs[~id].slice().reverse() : arcs[id];
                    for (let p = k ? 1 : 0; p < arc.length; p++) ring.push(arc[p]);
                }
                return ring;
            }));
            return makeFeature(index, name, iso, multi, polys);
        });
        return { type: 'FeatureCollection', features };
    }

    function decodeDetail(buffer, feature) {
        const r = reader(buffer);
        return polygons(feature).map(rings => rings.map(() => r.line()));
    }

    function makeFeature(index, name, iso, multi, polys) {
        return {
            type: 'Feature', index,
            properties: { name, 'ISO3166-1-Alpha-3': iso },
            geometry: { type: multi ? 'MultiPolygon' : 'Polygon', coordinates: multi ? polys : polys[0] },
            body: measure(polys)
        };
    }

    const polygons = (f) => f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates;

    // Box of each polygon, the centre of the biggest one, and the box of the main land (far-off
    // pieces such as French Guiana or the Azores would zoom a quiz out to half the world).
    function measure(polys) {
        const boxes = polys.map(([ring]) => {
            let w = Infinity, e = -Infinity, s = Infinity, n = -Infinity, area = 0;
            ring.forEach(([x, y], i) => {
                if (x < w) w = x; if (x > e) e = x; if (y < s) s = y; if (y > n) n = y;
                const [px, py] = ring[(i || ring.length) - 1];
                area += px * y - x * py;
            });
            return { w, e, s, n, area: Math.abs(area) / 2 * Math.cos((s + n) * Math.PI / 360) };
        });
        const big = boxes.reduce((a, b) => b.area > a.area ? b : a);
        const main = { w: big.w, e: big.e, s: big.s, n: big.n };
        boxes.forEach(b => {
            const gap = Math.max(b.w - big.e, big.w - b.e, b.s - big.n, big.s - b.n);
            if (gap > 5 && b.area < big.area * 0.2) return;
            main.w = Math.min(main.w, b.w); main.e = Math.max(main.e, b.e);
            main.s = Math.min(main.s, b.s); main.n = Math.max(main.n, b.n);
        });
        return { boxes, main, center: [(big.s + big.n) / 2, (big.w + big.e) / 2] };
    }

    // Pacific view: everything west of 30 W moves to the right edge, so Oceania is in one piece
    const shiftPoly = (rings) => {
        let w = Infinity, e = -Infinity;
        rings[0].forEach(([x]) => { if (x < w) w = x; if (x > e) e = x; });
        return (w + e) / 2 < -30 ? rings.map(r => r.map(([x, y]) => [x + 360, y])) : rings;
    };
    function shiftFeature(f) {
        const multi = f.geometry.type === 'MultiPolygon';
        return makeFeature(f.index, f.properties.name, f.properties['ISO3166-1-Alpha-3'], multi, polygons(f).map(shiftPoly));
    }

    function boundsOf(features) {
        return features.reduce((a, { body: { main: m } }) => a ? {
            w: Math.min(a.w, m.w), e: Math.max(a.e, m.e), s: Math.min(a.s, m.s), n: Math.max(a.n, m.n)
        } : { ...m }, null);
    }

    return { decodeWorld, decodeDetail, polygons, shiftPoly, shiftFeature, boundsOf };
})();
