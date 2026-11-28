// Format version 2: the osmium OPL reader, country assignment, the per-country
// folders, the central index and the job plan. Fixtures are written by hand.

import { test } from "node:test";
import assert from "node:assert/strict";
import { assign, contains, countryAt, shapeOf, usableShapes } from "../src/country.ts";
import { mergeRegions, plan } from "../src/geofabrik.ts";
import { boundarySources, parseOPL, toElements, unescape } from "../src/opl.ts";
import { countriesText, countryFiles, indexText } from "../src/output.ts";
import { type Venue, buildVenues, parseRegion } from "../src/venues.ts";
import type { LatLon } from "../src/geo.ts";

// A small circuit (ways 10 and 11 share node 4), a start/finish node, a named
// sport area around it, a model track, and a pit lane with an escaped name.
const CIRCUIT_OPL = `n1 T x9.0000000 y45.0000000
n2 T x9.0050000 y45.0000000
n3 T x9.0050000 y45.0030000
n4 Traceway=start-finish x9.0000000 y45.0030000
n5 T x8.9990000 y44.9990000
n6 T x9.0060000 y44.9990000
n7 T x9.0060000 y45.0040000
n8 T x8.9990000 y45.0040000
n9 T x9.1000000 y45.1000000
n10 T x9.1010000 y45.1000000
w10 Thighway=raceway,sport=motor,surface=asphalt,oneway=yes Nn1,n2,n3,n4
w11 Thighway=raceway,raceway=pitlane,name=Corsia%20%Box Nn4,n1
w12 Tleisure=sports_centre,sport=motor;karting,name=Autodromo%20%di%20%Prova Nn5,n6,n7,n8,n5
w13 Thighway=raceway,sport=rc_car Nn9,n10
w14 Tleisure=park,sport=motor Nn5,n6
r20 Ttype=circuit,name=Pista%2c%Uno Mw10@,w11@,n4@start`;

test("OPL lines are read with escapes, tags, refs and members", () => {
  assert.equal(unescape("a%20%b%2c%c%3d%d%40%%25%"), "a b,c=d@%");
  assert.equal(unescape("%1f600%"), "😀");
  const d = parseOPL(CIRCUIT_OPL);
  assert.equal(d.locations.size, 10);
  assert.deepEqual(d.locations.get(4), [45.003, 9]);
  assert.deepEqual(d.nodeTags.get(4), { raceway: "start-finish" });
  assert.deepEqual(d.ways.get(11)!.tags.name, "Corsia Box");
  assert.deepEqual(d.ways.get(10)!.nodes, [1, 2, 3, 4]);
  assert.deepEqual(d.relations.get(20)!.members, [
    { type: "way", ref: 10, role: "" },
    { type: "way", ref: 11, role: "" },
    { type: "node", ref: 4, role: "start" },
  ]);
  assert.equal(d.relations.get(20)!.tags.name, "Pista,Uno");
});

test("OPL with metadata, locations on ways, deleted objects and empty locations", () => {
  const d = parseOPL(
    [
      "n1 v3 dV c0 t2026-01-01T00:00:00Z i0 u T x1.5 y2.5",
      "n2 v1 dD c0 t i0 u T x y",
      "n3 v1 dV c0 t i0 u Tname=x x y",
      "w5 v1 dV c0 t i0 u Thighway=raceway Nn1x1.5y2.5,n7x3y4",
      "r6 v1 dV c0 t i0 u T M",
    ].join("\n"),
  );
  assert.deepEqual([...d.locations.keys()].sort(), [1, 7]);
  assert.deepEqual(d.locations.get(7), [4, 3]);
  assert.deepEqual(d.ways.get(5)!.nodes, [1, 7]);
  assert.deepEqual(d.relations.get(6)!.members, []);
});

test("osmium output becomes the same venues as the Overpass shape", () => {
  const elements = toElements(parseOPL(CIRCUIT_OPL));
  // Unselected objects (the park, plain nodes) are not elements.
  assert.deepEqual(elements.map((e) => `${e.type[0]}${e.id}`), ["n4", "w10", "w11", "w12", "w13", "r20"]);
  const region = parseRegion({ elements });
  assert.equal(region.ways.length, 2); // the model track is skipped
  assert.equal(region.areas.length, 1);
  const [v] = buildVenues(region, "IT");
  assert.equal(v.id, "w10");
  assert.equal(v.name, "Autodromo di Prova");
  assert.equal(v.osm.area, "w12");
  assert.equal(v.osm.circuit, 20);
  assert.equal(v.kind, "motor");
  assert.deepEqual(v.startFinish.map((s) => s.id), [4]);
  assert.equal(v.ways.find((w) => w.id === 11)!.raceway, "pitlane");
});

// ---------------------------------------------------------------- boundaries

/** A square ring, counter-clockwise, as a list of points. */
const square = (lat: number, lon: number, size: number): LatLon[] => [
  [lat, lon], [lat, lon + size], [lat + size, lon + size], [lat + size, lon], [lat, lon],
];

// Country AA: a 10 degree square drawn in two ways, with an enclave hole
// (BB, its own boundary) and an exclave square far away.
const BORDER_OPL = (() => {
  const lines: string[] = [];
  let id = 1;
  const way = (wid: number, pts: LatLon[]) => {
    const refs = pts.map(([la, lo]) => {
      lines.push(`n${id} T x${lo} y${la}`);
      return `n${id++}`;
    });
    lines.push(`w${wid} T N${refs.join(",")}`);
  };
  // The outer square split in two halves whose shared corners are separate
  // node ids with the same coordinates, as the join is by position.
  way(1, [[0, 0], [0, 10], [10, 10]]);
  way(2, [[10, 10], [10, 0], [0, 0]].reverse() as LatLon[]);
  way(3, square(4, 4, 1)); // BB, an enclave
  way(4, square(20, 20, 1)); // AA exclave
  lines.push("r100 Tboundary=administrative,admin_level=2,ISO3166-1=AA,type=boundary Mw1@outer,w2@outer,w3@inner,w4@outer,w99@outer");
  lines.push("r101 Tboundary=administrative,admin_level=2,ISO3166-1:alpha2=BB,type=boundary Mw3@outer");
  lines.push("r102 Tboundary=administrative,admin_level=4,ISO3166-1=AA Mw4@outer"); // a lower level loses
  lines.push("r103 Tboundary=maritime,ISO3166-1=CC Mw4@outer"); // not administrative
  return lines.join("\n");
})();

test("national boundaries come from the data, enclaves and exclaves included", () => {
  const sources = boundarySources(parseOPL(BORDER_OPL));
  assert.deepEqual(sources.map((s) => [s.code, s.relation, s.adminLevel, s.missingWays]), [["AA", 100, 2, 1], ["BB", 101, 2, 0]]);
  const [aa, bb] = sources.map(shapeOf);
  assert.equal(aa.rings.length, 3);
  assert.equal(aa.bridged, 0);
  assert.ok(contains(aa, [2, 2]));
  assert.ok(!contains(aa, [4.5, 4.5])); // in the enclave
  assert.ok(contains(bb, [4.5, 4.5]));
  assert.ok(contains(aa, [20.5, 20.5])); // the exclave
  assert.ok(!contains(aa, [15, 15]));
  assert.equal(countryAt([aa, bb], [4.5, 4.5]), "BB");
  assert.equal(countryAt([aa, bb], [30, 30]), undefined);
});

test("a boundary cut by the extract is closed across the gap", () => {
  // Three sides of a square; the fourth (at sea, outside the extract) is missing.
  const shape = shapeOf({ code: "AA", adminLevel: 2, relation: 1, missingWays: 1, segments: [[[0, 0], [0, 1]], [[1, 1], [1, 0]], [[0, 1], [1, 1]]] });
  assert.equal(shape.rings.length, 1);
  assert.equal(shape.bridged, 1);
  assert.ok(shape.maxGapM > 110_000 && shape.maxGapM < 112_000);
  assert.ok(contains(shape, [0.5, 0.5]));
  // Two open pieces are joined end to end before the ring is closed.
  const two = shapeOf({ code: "AA", adminLevel: 2, relation: 1, missingWays: 2, segments: [[[0, 0], [0, 1], [1, 1]], [[1, 0.9], [1, 0], [0.1, 0]]] });
  assert.equal(two.rings.length, 1);
  assert.equal(two.bridged, 2);
  assert.ok(contains(two, [0.5, 0.5]));
});

test("a neighbour's partial boundary never claims the job's venues", () => {
  // FF is only partly in the extract: closed across its gap, the straight
  // line from (10,2) back to (0,2) would cut a strip off AA.
  const aa = { code: "AA", adminLevel: 2, relation: 1, missingWays: 0, segments: [square(0, 0, 10)] };
  const ff = { code: "FF", adminLevel: 2, relation: 2, missingWays: 3, segments: [[[0, 2], [5, -5], [10, 2]] as LatLon[]] };
  assert.ok(contains(shapeOf(ff), [5, 1]));
  assert.deepEqual(usableShapes([aa, ff], ["AA"]).map((s) => s.code), ["AA"]);
  // Built together, the complete outline wins over the bridged one.
  const both = usableShapes([aa, ff], ["AA", "FF"]);
  assert.equal(both.length, 2);
  assert.equal(countryAt(both, [5, 1]), "AA");
});

const venue = (id: string, lat: number, lon: number, name: string | null = "V"): Venue => ({
  id, name, kind: "motor", country: "", center: [lat * 1e6, lon * 1e6], bbox: [lat * 1e6 - 10, lon * 1e6 - 10, lat * 1e6 + 10, lon * 1e6 + 10],
  lengthM: 1000, ways: [], startFinish: [], osm: { area: null, circuit: null },
});

test("one venue, one country: by the boundary holding its centre", () => {
  const shapes = boundarySources(parseOPL(BORDER_OPL)).map(shapeOf);
  const out = assign([venue("w1", 2, 2), venue("w2", 4.5, 4.5), venue("w3", 50, 50), venue("w4", 20.5, 20.5)], shapes);
  assert.deepEqual(out.get("AA")!.map((v) => [v.id, v.country]), [["w1", "AA"], ["w4", "AA"]]);
  assert.deepEqual(out.get("BB")!.map((v) => v.id), ["w2"]);
  assert.deepEqual(out.get(null)!.map((v) => v.id), ["w3"]);
});

// ---------------------------------------------------------------- output

test("a country folder is deterministic and its build date moves only on change", () => {
  const venues = [venue("w9", 45.5, 9.5), venue("w3", 45.2, 9.1, null), venue("w5", 40.1, 15.2)].map((v) => ({ ...v, country: "IT" }));
  const one = countryFiles("IT", venues);
  const two = countryFiles("IT", [...venues].reverse());
  assert.deepEqual(one.files, two.files);
  assert.deepEqual(Object.keys(one.files).sort(), ["IT/names.json", "IT/tiles/40_15.json", "IT/tiles/45_9.json"]);
  assert.equal(one.files["IT/names.json"], '{"fields":["id","name","kind","lat","lon"],"formatVersion":2,"venues":[\n["w5","V","motor",40100000,15200000],\n["w9","V","motor",45500000,9500000]\n]}\n');
  const idx = one.index as any;
  assert.equal(idx.formatVersion, 2);
  assert.equal(idx.venues, 3);
  assert.deepEqual(idx.bbox, [40099990, 9099990, 45500010, 15200010]);
  assert.equal(idx.tiles["45_9"].venues, 2);
  assert.equal(idx.names.venues, 2);
  assert.match(idx.attribution, /^Circuit catalog © WrenchTime by MNCS Technologies\. Contains data © OpenStreetMap contributors/);

  const first = indexText(one.index, undefined, "2026-11-28");
  assert.equal(JSON.parse(first).buildDate, "2026-11-28");
  assert.equal(indexText(two.index, first, "2026-12-03"), first); // byte-identical
  const changed = countryFiles("IT", venues.slice(1));
  assert.equal(JSON.parse(indexText(changed.index, first, "2026-12-03")).buildDate, "2026-12-03");
});

test("countries.json lists every country sorted, with no date of its own", () => {
  const text = countriesText([
    { code: "SM", bbox: [1, 2, 3, 4], venues: 1, buildDate: "2026-11-28", hash: "b" },
    { code: "IT", bbox: null, venues: 0, buildDate: "2026-11-28", hash: "a" },
  ]);
  const j = JSON.parse(text);
  assert.deepEqual(j.countries.map((c: any) => c.code), ["IT", "SM"]);
  assert.equal(j.formatVersion, 2);
  assert.equal(j.license, "ODbL-1.0");
  assert.equal(j.buildDate, undefined);
});

// ---------------------------------------------------------------- configuration

const REGIONS = [
  { code: "IT", name: "Italy", extracts: ["europe/italy/italy-latest.osm.pbf"], enabled: true },
  { code: "SM", name: "San Marino", extracts: ["europe/italy/italy-latest.osm.pbf"], enabled: false },
  { code: "QA", name: "Qatar", extracts: ["asia/gcc-states/gcc-states-latest.osm.pbf"], enabled: false },
  { code: "AE", name: "UAE", extracts: ["asia/gcc-states/gcc-states-latest.osm.pbf"], enabled: false },
  { code: "US", name: "USA", extracts: ["north-america/us/a.osm.pbf", "north-america/us/b.osm.pbf"], enabled: false },
  { code: "XK", name: "Kosovo", extracts: [], enabled: false },
];

test("countries sharing an extract run in one job", () => {
  assert.deepEqual(plan(REGIONS, ["IT", "SM", "AE", "QA", "US"]), [
    { group: "AE-QA", countries: "AE,QA" },
    { group: "IT-SM", countries: "IT,SM" },
    { group: "US", countries: "US" },
  ]);
  assert.throws(() => plan(REGIONS, ["XK"]), /no extract/);
});

test("regions.json takes Geofabrik's codes and keeps hand-made choices", () => {
  const index = {
    features: [
      { properties: { id: "italy", "iso3166-1:alpha2": ["IT"], urls: { pbf: "https://download.geofabrik.de/europe/italy/italy-latest.osm.pbf" } } },
      { properties: { id: "gcc", "iso3166-1:alpha2": ["QA", "AE"], urls: { pbf: "https://download.geofabrik.de/asia/gcc-states/gcc-states-latest.osm.pbf" } } },
      { properties: { id: "us", "iso3166-1:alpha2": ["US"], urls: { pbf: "https://download.geofabrik.de/north-america/us-latest.osm.pbf" } } },
      { properties: { id: "europe", urls: { pbf: "https://download.geofabrik.de/europe-latest.osm.pbf" } } },
    ],
  };
  const out = mergeRegions(REGIONS.filter((r) => r.code !== "SM"), index, new Map([["VA", "Vatican City"]]));
  const by = new Map(out.map((r) => [r.code, r]));
  assert.deepEqual(by.get("IT"), REGIONS[0]);
  assert.deepEqual(by.get("SM")!.extracts, ["europe/italy/italy-latest.osm.pbf"]); // shared, by hand
  assert.deepEqual(by.get("VA"), { code: "VA", name: "Vatican City", extracts: ["europe/italy/italy-latest.osm.pbf"], enabled: false });
  assert.deepEqual(by.get("US")!.extracts, REGIONS[4].extracts); // split by hand, kept
  assert.equal(by.get("QA")!.extracts[0], "asia/gcc-states/gcc-states-latest.osm.pbf");
});
