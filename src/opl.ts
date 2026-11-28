// Reads osmium's OPL output (https://osmcode.org/opl-file-format/) and turns it
// into the element shape src/venues.ts consumes, plus the country boundaries.
// OPL is one object per line, so a large file can be streamed line by line.

import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import type { LatLon } from "./geo.ts";
import { START_FINISH_VALUES } from "./venues.ts";

export type Tags = Record<string, string>;
export interface Member {
  type: "node" | "way" | "relation";
  ref: number;
  role: string;
}

/** Everything read from one or more OPL files, keyed by id. */
export interface OsmData {
  /** Every node's location, tagged or not: ways and boundaries need them. */
  locations: Map<number, LatLon>;
  nodeTags: Map<number, Tags>;
  ways: Map<number, { nodes: number[]; tags: Tags }>;
  relations: Map<number, { members: Member[]; tags: Tags }>;
}

export const emptyData = (): OsmData => ({ locations: new Map(), nodeTags: new Map(), ways: new Map(), relations: new Map() });

/** OPL escapes space, newline, comma, `=`, `@`, `%` and non-printing characters as %<hex>%. */
export const unescape = (s: string) => s.replace(/%([0-9a-fA-F]{1,6})%/g, (_, h) => String.fromCodePoint(parseInt(h, 16)));

function parseTags(field: string): Tags {
  const tags: Tags = {};
  if (field === "") return tags;
  for (const pair of field.split(",")) {
    const eq = pair.indexOf("=");
    if (eq < 0) continue;
    tags[unescape(pair.slice(0, eq))] = unescape(pair.slice(eq + 1));
  }
  return tags;
}

const TYPES = { n: "node", w: "way", r: "relation" } as const;

/**
 * Adds one OPL line to `data`. Fields are separated by spaces and start with
 * a letter; all but the first may be missing or come in any order. A deleted
 * object (`dD`) or a node with an empty location is skipped.
 */
export function addLine(data: OsmData, line: string): void {
  if (line === "") return;
  const fields = line.split(" ");
  const kind = fields[0][0];
  const id = Number(fields[0].slice(1));
  const f: Record<string, string> = {};
  for (const field of fields.slice(1)) f[field[0]] = field.slice(1);
  if (f.d === "D") return;
  const tags = parseTags(f.T ?? "");
  if (kind === "n") {
    if (!f.x || !f.y) return;
    data.locations.set(id, [Number(f.y), Number(f.x)]);
    if (Object.keys(tags).length > 0) data.nodeTags.set(id, tags);
  } else if (kind === "w") {
    const nodes: number[] = [];
    for (const ref of (f.N ?? "").split(",")) {
      if (!ref) continue;
      // With locations_on_ways a ref reads n<id>x<lon>y<lat>; take them too.
      const m = /^n(-?\d+)(?:x([^y]*)y(.*))?$/.exec(ref);
      if (!m) continue;
      nodes.push(Number(m[1]));
      if (m[2] && m[3] && !data.locations.has(Number(m[1]))) data.locations.set(Number(m[1]), [Number(m[3]), Number(m[2])]);
    }
    data.ways.set(id, { nodes, tags });
  } else if (kind === "r") {
    const members: Member[] = [];
    for (const m of (f.M ?? "").split(",")) {
      if (!m) continue;
      const at = m.indexOf("@");
      const type = TYPES[m[0] as keyof typeof TYPES];
      if (!type || at < 0) continue;
      members.push({ type, ref: Number(m.slice(1, at)), role: unescape(m.slice(at + 1)) });
    }
    data.relations.set(id, { members, tags });
  }
}

export function parseOPL(text: string, data = emptyData()): OsmData {
  for (const line of text.split("\n")) addLine(data, line);
  return data;
}

/** Streams an OPL file into `data`; several files (overlapping extracts) merge by id. */
export async function readOPL(path: string, data = emptyData()): Promise<OsmData> {
  const lines = createInterface({ input: createReadStream(path), crlfDelay: Infinity });
  for await (const line of lines) addLine(data, line);
  return data;
}

// ---------------------------------------------------------------- selection

/**
 * The same objects the Overpass query of format version 1 asked for. osmium's
 * tags-filter can only OR single-tag expressions, so the filter on the runner
 * is wider (src/geofabrik.ts) and these predicates make it exact.
 */
const SPORT = /(^|;)(motor|karting|motocross|speedway)(;|$)/;
const LEISURE = /^(sports_centre|stadium|track)$/;
export const isRaceway = (t: Tags) => t.highway === "raceway";
export const isStartFinish = (t: Tags) => START_FINISH_VALUES[t.raceway] !== undefined;
export const isVenueArea = (t: Tags) => !!t.name && SPORT.test(t.sport ?? "") && (LEISURE.test(t.leisure ?? "") || !!t.landuse);
export const isCircuit = (t: Tags) => t.type === "circuit" || t.route === "raceway" || t.route === "circuit";

/** Overpass-shaped elements for every object venues.ts reads, in id order. */
export function toElements(data: OsmData): any[] {
  const out: any[] = [];
  const point = (id: number) => {
    const p = data.locations.get(id);
    return p ? { lat: p[0], lon: p[1] } : null;
  };
  const geometry = (wayId: number) => data.ways.get(wayId)?.nodes.map(point);
  const sorted = <T>(m: Map<number, T>) => [...m.entries()].sort((a, b) => a[0] - b[0]);

  for (const [id, tags] of sorted(data.nodeTags)) {
    if (!isStartFinish(tags)) continue;
    const p = data.locations.get(id)!;
    out.push({ type: "node", id, lat: p[0], lon: p[1], tags });
  }
  for (const [id, w] of sorted(data.ways)) {
    if (isRaceway(w.tags) || isVenueArea(w.tags)) out.push({ type: "way", id, nodes: w.nodes, geometry: geometry(id), tags: w.tags });
  }
  for (const [id, r] of sorted(data.relations)) {
    if (!isCircuit(r.tags) && !isVenueArea(r.tags)) continue;
    const members = r.members.map((m) => (m.type === "way" && data.ways.has(m.ref) ? { ...m, geometry: geometry(m.ref) } : { ...m }));
    out.push({ type: "relation", id, members, tags: r.tags });
  }
  return out;
}

// ---------------------------------------------------------------- boundaries

/** A national boundary as raw pieces: its member ways' point lists. */
export interface BoundarySource {
  code: string;
  adminLevel: number;
  relation: number;
  segments: LatLon[][];
  /** Member ways the relation lists but the data lacks (cut off by the extract). */
  missingWays: number;
}

/** The ISO 3166-1 alpha-2 code of an administrative boundary, if it has one. */
export function isoCode(tags: Tags): string | undefined {
  if (tags.boundary !== "administrative") return undefined;
  const code = tags["ISO3166-1"] ?? tags["ISO3166-1:alpha2"];
  return code && /^[A-Z]{2}$/.test(code) ? code : undefined;
}

/**
 * One boundary per code: the relation with the lowest admin_level (2 for a
 * country; some territories only have 3 or 4), then the lowest id.
 */
export function boundarySources(data: OsmData): BoundarySource[] {
  const best = new Map<string, BoundarySource>();
  for (const [id, r] of [...data.relations.entries()].sort((a, b) => a[0] - b[0])) {
    const code = isoCode(r.tags);
    if (!code) continue;
    const adminLevel = Number(r.tags.admin_level ?? 99);
    const prev = best.get(code);
    if (prev && prev.adminLevel <= adminLevel) continue;
    const segments: LatLon[][] = [];
    let missingWays = 0;
    for (const m of r.members) {
      if (m.type !== "way") continue;
      const w = data.ways.get(m.ref);
      const pts = w?.nodes.map((n) => data.locations.get(n)).filter((p): p is LatLon => p !== undefined);
      if (!w || !pts || pts.length < 2 || pts.length !== w.nodes.length) missingWays++;
      else segments.push(pts);
    }
    best.set(code, { code, adminLevel, relation: id, segments, missingWays });
  }
  return [...best.values()].sort((a, b) => (a.code < b.code ? -1 : 1));
}
