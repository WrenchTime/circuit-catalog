import { test } from "node:test";
import assert from "node:assert/strict";
import { type LatLon, assembleRings, distanceM, simplify } from "../src/geo.ts";
import { buildFiles, linesJSON, stable, tileName } from "../src/output.ts";
import { type Region, type RawWay, buildVenues, decodePoints, encodePoints, groupWays, parseRegion } from "../src/venues.ts";

// A metre is about 9e-6 degrees of latitude.
const M = 1 / 111_195;
const line = (lat: number, lon: number, n: number, stepM = 50): LatLon[] =>
  Array.from({ length: n }, (_, i) => [lat, lon + i * stepM * M / Math.cos((lat * Math.PI) / 180)] as LatLon);

function way(id: number, points: LatLon[], tags: Record<string, string> = {}, nodes?: number[]): RawWay {
  return { id, points, nodes: nodes ?? points.map((_, i) => id * 1000 + i), tags: { highway: "raceway", ...tags } };
}
const region = (ways: RawWay[], extra: Partial<Region> = {}): Region => ({ ways, areas: [], nodes: [], circuits: [], ...extra });

test("distance is metric", () => {
  assert.ok(Math.abs(distanceM([45, 9], [45 + 1000 * M, 9]) - 1000) < 1);
});

test("simplification drops collinear points and keeps the ends", () => {
  const pts = line(45, 9, 20, 10);
  const s = simplify(pts, 1);
  assert.deepEqual(s, [pts[0], pts[19]]);
  const bent: LatLon[] = [[45, 9], [45 + 50 * M, 9 + 0.0005], [45, 9 + 0.001]];
  assert.equal(simplify(bent, 1).length, 3);
});

test("rings are assembled from split outer ways", () => {
  const a: LatLon[] = [[0, 0], [0, 1], [1, 1]];
  const b: LatLon[] = [[0, 0], [1, 0], [1, 1]]; // reversed half
  const rings = assembleRings([a, b]);
  assert.equal(rings.length, 1);
  assert.equal(rings[0].length, 5);
});

test("ways sharing a node or lying close are one venue, far ones are not", () => {
  const w1 = way(10, line(45, 9, 10), {}, [1, 2, 3, 4, 5, 6, 7, 8, 9, 100]);
  const w2 = way(20, line(45 + 0.001, 9, 10), {}, [100, 21, 22, 23, 24, 25, 26, 27, 28, 29]); // shares node 100
  const w3 = way(30, line(45 + 120 * M, 9, 10)); // 120 m north of w1: close
  const w4 = way(40, line(45 + 500 * M, 9, 10)); // 500 m: a separate venue
  const { groups } = groupWays(region([w1, w2, w3, w4]));
  const sets = groups.map((g) => g.sort().join(",")).sort();
  assert.deepEqual(sets, ["0,1,2", "3"]);
});

test("venue id is the lowest way id and does not depend on input order", () => {
  const ways = [way(77, line(45, 9, 10), { name: "Pista" }), way(12, line(45 + 20 * M, 9, 10))];
  const a = buildVenues(region(ways), "IT");
  const b = buildVenues(region([...ways].reverse()), "IT");
  assert.equal(a[0].id, "w12");
  assert.equal(stable(a), stable(b));
});

test("unnamed fragments under the minimum are dropped, named ones kept", () => {
  const short = way(1, line(45, 9, 3)); // 100 m
  const named = way(2, line(46, 9, 3), { name: "Kartodromo" });
  const venues = buildVenues(region([short, named]), "IT");
  assert.deepEqual(venues.map((v) => v.id), ["w2"]);
  assert.equal(venues[0].kind, "karting"); // from the name hint
});

test("kind follows the sport tag weighted by length", () => {
  const venues = buildVenues(
    region([way(1, line(45, 9, 20), { sport: "motor" }), way(2, line(45 + 10 * M, 9, 3), { sport: "karting" })]),
    "IT",
  );
  assert.equal(venues[0].kind, "motor");
});

test("model tracks are not venues", () => {
  const parsed = parseRegion({
    elements: [{ type: "way", id: 5, nodes: [1, 2], geometry: [{ lat: 45, lon: 9 }, { lat: 45.01, lon: 9 }], tags: { highway: "raceway", sport: "rc_car" } }],
  });
  assert.equal(parsed.ways.length, 0);
});

test("point encoding round-trips through microdegrees", () => {
  const pts: LatLon[] = [[45.123456, 9.654321], [45.123499, 9.654]];
  const enc = encodePoints(pts);
  assert.deepEqual(enc, [45123456, 9654321, 43, -321]);
  assert.deepEqual(decodePoints(enc), [[45123456, 9654321], [45123499, 9654000]]);
});

test("tiles are named by their south-west corner", () => {
  assert.equal(tileName(45.6, 9.3), "45_9");
  assert.equal(tileName(-33.9, -60.1), "-34_-61");
  assert.equal(tileName(0, 0), "0_0");
  assert.equal(tileName(-0.1, -0.1), "-1_-1");
});

test("serialisation is deterministic and one venue per line", () => {
  assert.equal(stable({ b: 1, a: { d: 2, c: 3 } }), '{"a":{"c":3,"d":2},"b":1}');
  assert.equal(linesJSON({ v: 1 }, "x", [{ b: 2, a: 1 }, 3]), '{"v":1,"x":[\n{"a":1,"b":2},\n3\n]}\n');
  const venues = buildVenues(region([way(3, line(45, 9, 10), { name: "A" }), way(9, line(40, 15, 10), { name: "B" })]), "IT");
  const one = buildFiles(venues);
  const two = buildFiles([...venues].reverse());
  assert.deepEqual(one.files, two.files);
  assert.deepEqual(Object.keys(one.files).sort(), ["names/0.json", "tiles/40_15.json", "tiles/45_9.json"]);
  assert.deepEqual((one.index.countries as Record<string, string[]>).IT, ["40_15", "45_9"]);
});
