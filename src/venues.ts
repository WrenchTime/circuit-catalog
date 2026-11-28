// Turns OSM elements into venues. The input is the element shape of an
// Overpass JSON answer (ways carry `nodes` and `geometry`, relation members
// carry their way's `geometry`), which src/opl.ts rebuilds from osmium's
// output. Everything here is pure, so it can be tested without the network and
// gives the same output for the same input.

import {
  type LatLon,
  assembleRings,
  distanceM,
  lengthM,
  pointInRing,
  pointSegmentM,
  project,
  simplify,
  toE6,
} from "./geo.ts";

/** Start/finish values verified on taginfo (2026-11-28) and their meaning. */
export const START_FINISH_VALUES: Record<string, "start-finish" | "start" | "finish"> = {
  "start-finish": "start-finish",
  "start/finish": "start-finish",
  "start;finish": "start-finish",
  "start-finish;start": "start-finish",
  start: "start",
  startline: "start",
  finish: "finish",
};

/**
 * Ways closer than this are one venue. Measured on Italy: the pieces of one
 * facility (a proving ground's rings, a motocross track drawn in loose bits,
 * a kart track beside its circuit) sit 75 to 130 m apart, while separate
 * facilities were all further than 300 m.
 */
export const GROUP_DISTANCE_M = 150;
/** An unnamed venue shorter than this is a fragment, not a track. */
export const MIN_UNNAMED_LENGTH_M = 250;
/** Douglas-Peucker tolerance for stored ways. */
export const SIMPLIFY_TOLERANCE_M = 1.0;
/** A start/finish node off every way of a venue is still attached within this distance. */
export const START_FINISH_SNAP_M = 30;

export type Kind = "motor" | "karting" | "motocross" | "other";

export interface RawWay {
  id: number;
  nodes: number[];
  points: LatLon[];
  tags: Record<string, string>;
}
export interface RawArea {
  ref: string; // "w123" or "r123"
  name: string;
  sport: string;
  rings: LatLon[][];
  areaM2: number;
}
export interface RawNode {
  id: number;
  point: LatLon;
  type: "start-finish" | "start" | "finish";
}
export interface RawCircuit {
  id: number;
  name?: string;
  sport?: string;
  wayIds: number[];
  startNodeIds: number[];
}
export interface Region {
  ways: RawWay[];
  areas: RawArea[];
  nodes: RawNode[];
  circuits: RawCircuit[];
}

export interface VenueWay {
  id: number;
  name?: string;
  kind?: Kind;
  surface?: string;
  oneway?: true;
  area?: true;
  raceway?: string;
  /** Delta-encoded microdegrees: lat0, lon0, then dLat, dLon for every next point. */
  points: number[];
}
export interface Venue {
  id: string;
  name: string | null;
  kind: Kind;
  country: string;
  center: [number, number];
  bbox: [number, number, number, number];
  lengthM: number;
  ways: VenueWay[];
  startFinish: Array<{ id: number; type: RawNode["type"]; point: [number, number] }>;
  osm: { area: string | null; circuit: number | null };
}

// ---------------------------------------------------------------- parsing

const SPORT_KIND: Record<string, Kind> = {
  motor: "motor",
  karting: "karting",
  motocross: "motocross",
  speedway: "other",
  enduro: "motocross",
  supermoto: "motocross",
  autocross: "motor",
  rallycross: "motor",
  minibike: "karting",
};
/**
 * Radio-controlled model tracks and a few bicycle tracks are tagged
 * highway=raceway too (seen on taginfo and in the Italy run); nobody drives a
 * car or bike on them, so a way whose every sport is one of these is skipped.
 */
const NOT_DRIVEN = new Set(["rc_car", "model_aerodrome", "rc_racing", "model", "cycling", "mtb", "bmx", "running", "athletics"]);

export function kindOfSport(sport: string | undefined): Kind | undefined {
  if (!sport) return undefined;
  for (const s of sport.split(";")) {
    const k = SPORT_KIND[s.trim()];
    if (k) return k;
  }
  return undefined;
}

function isModelTrack(tags: Record<string, string>): boolean {
  if (!tags.sport) return false;
  return tags.sport.split(";").every((s) => NOT_DRIVEN.has(s.trim()));
}

function ringAreaM2(ring: LatLon[]): number {
  const o = ring[0];
  let sum = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    const [x1, y1] = project(ring[i], o);
    const [x2, y2] = project(ring[i + 1], o);
    sum += x1 * y2 - x2 * y1;
  }
  return Math.abs(sum) / 2;
}

const toPoints = (geometry: Array<{ lat: number; lon: number } | null>): LatLon[] =>
  geometry.filter((g): g is { lat: number; lon: number } => g != null).map((g) => [g.lat, g.lon]);

/** Splits the elements into the pieces grouping needs. */
export function parseRegion(json: { elements: any[] }): Region {
  const ways = new Map<number, RawWay>();
  const areas = new Map<string, RawArea>();
  const nodes = new Map<number, RawNode>();
  const circuits = new Map<number, RawCircuit>();

  for (const e of json.elements) {
    const tags: Record<string, string> = e.tags ?? {};
    if (e.type === "way" && tags.highway === "raceway" && e.nodes && e.geometry) {
      if (!isModelTrack(tags) && e.geometry.length >= 2) {
        ways.set(e.id, { id: e.id, nodes: e.nodes, points: toPoints(e.geometry), tags });
      }
    }
    if (e.type === "node" && START_FINISH_VALUES[tags.raceway]) {
      nodes.set(e.id, { id: e.id, point: [e.lat, e.lon], type: START_FINISH_VALUES[tags.raceway] });
    }
    if (e.type === "relation" && (tags.type === "circuit" || tags.route === "raceway" || tags.route === "circuit")) {
      const members: any[] = e.members ?? [];
      circuits.set(e.id, {
        id: e.id,
        name: tags.name,
        sport: tags.sport,
        wayIds: members.filter((m) => m.type === "way").map((m) => m.ref),
        startNodeIds: members.filter((m) => m.type === "node" && m.role === "start").map((m) => m.ref),
      });
      continue;
    }
    const isArea = tags.name && tags.sport && (tags.leisure || tags.landuse);
    if (!isArea) continue;
    let rings: LatLon[][] = [];
    if (e.type === "way" && e.geometry) {
      const pts = toPoints(e.geometry);
      if (pts.length >= 4 && pts[0][0] === pts.at(-1)![0] && pts[0][1] === pts.at(-1)![1]) rings = [pts];
    } else if (e.type === "relation" && e.members) {
      const outers = e.members
        .filter((m: any) => m.type === "way" && (m.role === "outer" || m.role === "") && m.geometry)
        .map((m: any) => toPoints(m.geometry));
      rings = assembleRings(outers);
    }
    if (rings.length === 0) continue;
    const ref = (e.type === "way" ? "w" : "r") + e.id;
    areas.set(ref, { ref, name: tags.name, sport: tags.sport, rings, areaM2: rings.reduce((s, r) => s + ringAreaM2(r), 0) });
  }
  const byKey = <T>(m: Map<any, T>) => [...m.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)).map((e) => e[1]);
  return { ways: byKey(ways), areas: byKey(areas), nodes: byKey(nodes), circuits: byKey(circuits) };
}

// ---------------------------------------------------------------- grouping

class UnionFind {
  parent: number[];
  constructor(n: number) {
    this.parent = Array.from({ length: n }, (_, i) => i);
  }
  find(i: number): number {
    while (this.parent[i] !== i) i = this.parent[i] = this.parent[this.parent[i]];
    return i;
  }
  union(a: number, b: number): void {
    const ra = this.find(a);
    const rb = this.find(b);
    // The smaller index wins, so the result does not depend on call order.
    if (ra !== rb) this.parent[Math.max(ra, rb)] = Math.min(ra, rb);
  }
}

/** The smallest named sport area that holds most of a way's points, if any. */
function enclosingArea(way: RawWay, areas: RawArea[]): RawArea | undefined {
  let best: RawArea | undefined;
  for (const a of areas) {
    const inside = way.points.filter((p) => a.rings.some((r) => pointInRing(p, r))).length;
    if (inside * 2 > way.points.length && (!best || a.areaM2 < best.areaM2)) best = a;
  }
  return best;
}

/**
 * Groups raceway ways into facilities. Two ways are one venue when they share
 * a node, come within GROUP_DISTANCE_M of each other, sit in the same named
 * sport area, or belong to the same circuit relation.
 */
export function groupWays(region: Region, distanceM_ = GROUP_DISTANCE_M): {
  groups: number[][];
  areaOf: Array<RawArea | undefined>;
} {
  const { ways } = region;
  const uf = new UnionFind(ways.length);
  const index = new Map<number, number>();
  ways.forEach((w, i) => index.set(w.id, i));

  // Shared nodes.
  const nodeOwner = new Map<number, number>();
  ways.forEach((w, i) => {
    for (const n of w.nodes) {
      const other = nodeOwner.get(n);
      if (other === undefined) nodeOwner.set(n, i);
      else uf.union(other, i);
    }
  });

  // Proximity: segments bucketed on a grid of about distanceM_, then every
  // node is checked against the segments of nearby buckets.
  const cellDeg = distanceM_ / 111_000;
  const key = (lat: number, lon: number) => `${Math.floor(lat / cellDeg)},${Math.floor(lon / (cellDeg / Math.max(0.2, Math.cos((lat * Math.PI) / 180))))}`;
  const buckets = new Map<string, Array<[number, number]>>();
  ways.forEach((w, wi) => {
    for (let s = 0; s < w.points.length - 1; s++) {
      const a = w.points[s];
      const b = w.points[s + 1];
      // Sample the segment so a long straight still lands in every cell it crosses.
      const steps = Math.max(1, Math.ceil(distanceM(a, b) / (distanceM_ / 2)));
      const seen = new Set<string>();
      for (let t = 0; t <= steps; t++) {
        const k = key(a[0] + ((b[0] - a[0]) * t) / steps, a[1] + ((b[1] - a[1]) * t) / steps);
        if (seen.has(k)) continue;
        seen.add(k);
        if (!buckets.has(k)) buckets.set(k, []);
        buckets.get(k)!.push([wi, s]);
      }
    }
  });
  ways.forEach((w, wi) => {
    for (const p of w.points) {
      const [ci, cj] = key(p[0], p[1]).split(",").map(Number);
      for (let di = -1; di <= 1; di++) {
        for (let dj = -1; dj <= 1; dj++) {
          for (const [oi, s] of buckets.get(`${ci + di},${cj + dj}`) ?? []) {
            if (oi === wi || uf.find(oi) === uf.find(wi)) continue;
            const o = ways[oi].points;
            if (pointSegmentM(p, o[s], o[s + 1]) <= distanceM_) uf.union(wi, oi);
          }
        }
      }
    }
  });

  // Circuit relations.
  for (const c of region.circuits) {
    const members = c.wayIds.map((id) => index.get(id)).filter((i): i is number => i !== undefined);
    for (let i = 1; i < members.length; i++) uf.union(members[0], members[i]);
  }

  // Named areas.
  const areaOf = ways.map((w) => enclosingArea(w, region.areas));
  const firstInArea = new Map<string, number>();
  areaOf.forEach((a, i) => {
    if (!a) return;
    const first = firstInArea.get(a.ref);
    if (first === undefined) firstInArea.set(a.ref, i);
    else uf.union(first, i);
  });

  const groups = new Map<number, number[]>();
  ways.forEach((_, i) => {
    const r = uf.find(i);
    if (!groups.has(r)) groups.set(r, []);
    groups.get(r)!.push(i);
  });
  return { groups: [...groups.values()], areaOf };
}

// ---------------------------------------------------------------- venues

/** Kind from the venue's name when no `sport` tag says it; matched on whole words. */
const NAME_HINTS: Array<[RegExp, Kind]> = [
  [/\b(kart|karting|go-?kart|kartodromo|kartbahn|kartdromo|cart|minimoto|minimotodromo)\b/i, "karting"],
  [/\b(motocross|moto-?cross|mx|enduro|supercross|crossodromo|crosspiste|motocrossstrecke)\b/i, "motocross"],
  [/\b(autodromo|circuit|circuito|raceway|speedway|motorsport|rennstrecke|ring|racetrack|race track|autódromo)\b/i, "motor"],
];
/** Model car tracks whose ways carry no sport tag, recognised by name (seen in the Italy run). */
const MODEL_NAME = /(automodel|modellism|modelcar|model car|\brc\b|\br\/c\b|minicar)/i;
/** A way named like this is a pit lane or paddock road even without a raceway tag (Pergusa's "Corsia Box"). */
const PIT_WORDS = /\b(box|boxes|pit|pits|pitlane|paddock|boxengasse|boxenstrasse|stand|service)\b/i;
const UNPAVED = new Set(["dirt", "ground", "unpaved", "gravel", "sand", "grass", "earth", "mud", "compacted", "fine_gravel"]);

export function encodePoints(points: LatLon[]): number[] {
  const out: number[] = [];
  let lat = 0;
  let lon = 0;
  for (const [la, lo] of points) {
    const a = toE6(la);
    const b = toE6(lo);
    out.push(a - lat, b - lon);
    lat = a;
    lon = b;
  }
  return out;
}

export function decodePoints(encoded: number[]): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  let lat = 0;
  let lon = 0;
  for (let i = 0; i + 1 < encoded.length; i += 2) {
    lat += encoded[i];
    lon += encoded[i + 1];
    out.push([lat, lon]);
  }
  return out;
}

function majority<T extends string>(weights: Map<T, number>): T | undefined {
  let best: T | undefined;
  let bestW = -1;
  for (const [k, w] of [...weights.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    if (w > bestW) {
      best = k;
      bestW = w;
    }
  }
  return best;
}

export function buildVenues(region: Region, country: string): Venue[] {
  const { groups, areaOf } = groupWays(region);
  const venues: Venue[] = [];

  for (const group of groups) {
    const ways = group.map((i) => region.ways[i]).sort((a, b) => a.id - b.id);
    const lengths = ways.map((w) => lengthM(w.points));
    const total = lengths.reduce((s, l) => s + l, 0);

    // The area holding most of the venue's length names it.
    const areaWeight = new Map<string, number>();
    group.forEach((i) => {
      const a = areaOf[i];
      if (a) areaWeight.set(a.ref, (areaWeight.get(a.ref) ?? 0) + lengthM(region.ways[i].points));
    });
    const areaRef = majority(areaWeight);
    const area = region.areas.find((a) => a.ref === areaRef);

    const memberIds = new Set(ways.map((w) => w.id));
    const circuit = region.circuits
      .filter((c) => c.wayIds.some((id) => memberIds.has(id)))
      .sort((a, b) => a.id - b.id)[0];

    // Way names are often a corner or the pit lane, so a name that reads like
    // a facility ("Autodromo ...", "... Karting") beats a longer plain one,
    // and ways tagged as pit lanes or service roads never name the venue.
    const wayNames = new Map<string, number>();
    const facilityNames = new Map<string, number>();
    ways.forEach((w, i) => {
      const n = w.tags.name;
      if (!n || w.tags.raceway || PIT_WORDS.test(n)) return;
      wayNames.set(n, (wayNames.get(n) ?? 0) + lengths[i]);
      if (NAME_HINTS.some(([re]) => re.test(n))) facilityNames.set(n, (facilityNames.get(n) ?? 0) + lengths[i]);
    });
    const name = area?.name ?? circuit?.name ?? majority(facilityNames) ?? majority(wayNames) ?? null;
    if (!name && total < MIN_UNNAMED_LENGTH_M) continue;
    if (name && MODEL_NAME.test(name)) continue;

    const kindWeight = new Map<Kind, number>();
    ways.forEach((w, i) => {
      const k = kindOfSport(w.tags.sport);
      if (k) kindWeight.set(k, (kindWeight.get(k) ?? 0) + lengths[i]);
    });
    let kind = majority(kindWeight) ?? kindOfSport(area?.sport) ?? kindOfSport(circuit?.sport);
    if (!kind && name) kind = NAME_HINTS.find(([re]) => re.test(name))?.[1];
    if (!kind) {
      const unpaved = ways.reduce((s, w, i) => s + (UNPAVED.has(w.tags.surface ?? "") ? lengths[i] : 0), 0);
      kind = unpaved * 2 > total ? "motocross" : "other";
    }

    let minLat = Infinity, minLon = Infinity, maxLat = -Infinity, maxLon = -Infinity;
    for (const w of ways) {
      for (const [la, lo] of w.points) {
        minLat = Math.min(minLat, la); maxLat = Math.max(maxLat, la);
        minLon = Math.min(minLon, lo); maxLon = Math.max(maxLon, lo);
      }
    }

    // Start/finish: a node on one of the venue's ways, a circuit's start
    // member, or a tagged node a few metres off the drawn line.
    const nodeIds = new Set(ways.flatMap((w) => w.nodes));
    const startIds = new Set(region.circuits.filter((c) => c === circuit).flatMap((c) => c.startNodeIds));
    const startFinish = region.nodes
      .filter((n) => nodeIds.has(n.id) || startIds.has(n.id) || ways.some((w) => w.points.some((p, k) => k > 0 && pointSegmentM(n.point, w.points[k - 1], p) <= START_FINISH_SNAP_M)))
      .map((n) => ({ id: n.id, type: n.type, point: [toE6(n.point[0]), toE6(n.point[1])] as [number, number] }));

    venues.push({
      id: "w" + ways[0].id,
      name,
      kind,
      country,
      center: [toE6((minLat + maxLat) / 2), toE6((minLon + maxLon) / 2)],
      bbox: [toE6(minLat), toE6(minLon), toE6(maxLat), toE6(maxLon)],
      lengthM: Math.round(total),
      ways: ways.map((w) => {
        const pts = simplify(w.points, SIMPLIFY_TOLERANCE_M);
        const closed = w.nodes.length > 2 && w.nodes[0] === w.nodes.at(-1);
        const vw: VenueWay = { id: w.id, points: encodePoints(pts) };
        if (w.tags.name) vw.name = w.tags.name;
        const k = kindOfSport(w.tags.sport);
        if (k) vw.kind = k;
        if (w.tags.surface) vw.surface = w.tags.surface;
        if (w.tags.oneway === "yes") vw.oneway = true;
        if (closed && w.tags.area === "yes") vw.area = true;
        if (w.tags.raceway) vw.raceway = w.tags.raceway;
        return vw;
      }),
      startFinish,
      osm: { area: area?.ref ?? null, circuit: circuit?.id ?? null },
    });
  }
  return venues.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}
