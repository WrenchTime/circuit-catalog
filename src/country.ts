// Decides which country a venue belongs to: the one whose national boundary,
// taken from the OSM data itself, contains the venue's centre.

import { type LatLon, distanceM, pointInRing } from "./geo.ts";
import type { BoundarySource } from "./opl.ts";
import type { Venue } from "./venues.ts";

export interface Shape {
  code: string;
  adminLevel: number;
  rings: Array<{ points: LatLon[]; bbox: [number, number, number, number] }>;
  /** Gaps closed with a straight line, and the longest, in metres. */
  bridged: number;
  maxGapM: number;
}

const key = (p: LatLon) => `${p[0]},${p[1]}`;

/**
 * Joins boundary ways into closed rings by their shared end nodes. A
 * Geofabrik extract keeps multipolygons complete but not boundary relations
 * (osmium extract's smart strategy completes `type=multipolygon` only), so a
 * part of a country's outline that runs outside the extract, usually its
 * maritime line out at sea, can be missing. The chains left open are then
 * closed greedily, each end joined to the nearest open end, which replaces
 * the missing stretch with a straight line: right for a venue on land well
 * inside the country, approximate for one on a coast near such a gap.
 */
export function shapeOf(source: BoundarySource): Shape {
  const segs = source.segments.filter((s) => s.length >= 2);
  const used = new Uint8Array(segs.length);
  const byEnd = new Map<string, number[]>();
  segs.forEach((s, i) => {
    for (const p of [s[0], s[s.length - 1]]) {
      const k = key(p);
      if (!byEnd.has(k)) byEnd.set(k, []);
      byEnd.get(k)!.push(i);
    }
  });
  // Grows a chain at its tail with whichever unused way starts or ends there.
  const extend = (chain: LatLon[][]) => {
    for (;;) {
      const tail = chain.at(-1)!.at(-1)!;
      const next = (byEnd.get(key(tail)) ?? []).find((i) => !used[i]);
      if (next === undefined) return;
      used[next] = 1;
      const s = segs[next];
      chain.push(key(s[0]) === key(tail) ? s : s.slice().reverse());
    }
  };
  const closedRings: LatLon[][] = [];
  const open: LatLon[][] = [];
  for (let i = 0; i < segs.length; i++) {
    if (used[i]) continue;
    used[i] = 1;
    const tailward: LatLon[][] = [segs[i]];
    extend(tailward);
    const flat = tailward.flat();
    if (key(flat[0]) === key(flat.at(-1)!)) {
      closedRings.push(flat);
      continue;
    }
    const headward: LatLon[][] = [flat.slice().reverse()];
    extend(headward);
    open.push(headward.flat().reverse());
  }

  let bridged = 0;
  let maxGapM = 0;
  while (open.length > 0) {
    let ring = open.shift()!;
    for (;;) {
      const tail = ring.at(-1)!;
      let best = -1;
      let reverse = false;
      let bestD = distanceM(tail, ring[0]);
      open.forEach((c, i) => {
        const d0 = distanceM(tail, c[0]);
        const d1 = distanceM(tail, c.at(-1)!);
        if (d0 < bestD) [best, reverse, bestD] = [i, false, d0];
        if (d1 < bestD) [best, reverse, bestD] = [i, true, d1];
      });
      bridged++;
      maxGapM = Math.max(maxGapM, bestD);
      if (best < 0) break;
      const c = open.splice(best, 1)[0];
      ring = ring.concat(reverse ? c.slice().reverse() : c);
    }
    closedRings.push([...ring, ring[0]]);
  }

  const rings = closedRings
    .filter((r) => r.length >= 4)
    .map((points) => {
      let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
      for (const [la, lo] of points) {
        a = Math.min(a, la); b = Math.min(b, lo); c = Math.max(c, la); d = Math.max(d, lo);
      }
      return { points, bbox: [a, b, c, d] as [number, number, number, number] };
    });
  return { code: source.code, adminLevel: source.adminLevel, rings, bridged, maxGapM: Math.round(maxGapM) };
}

/**
 * Even-odd over every ring, outer and inner alike: a point inside an enclave
 * (San Marino in Italy) is inside two rings and so outside the country, a
 * point in an exclave (Campione d'Italia) inside one. It also survives a
 * mistagged role.
 */
export function contains(shape: Shape, p: LatLon): boolean {
  let inside = false;
  for (const r of shape.rings) {
    if (p[0] < r.bbox[0] || p[0] > r.bbox[2] || p[1] < r.bbox[1] || p[1] > r.bbox[3]) continue;
    if (pointInRing(p, r.points)) inside = !inside;
  }
  return inside;
}

/** Higher is preferred: a complete outline, then the higher admin_level, then the lower code. */
function rank(a: Shape, b: Shape): number {
  if ((a.bridged === 0) !== (b.bridged === 0)) return a.bridged === 0 ? 1 : -1;
  if (a.adminLevel !== b.adminLevel) return a.adminLevel - b.adminLevel;
  return a.code < b.code ? 1 : a.code > b.code ? -1 : 0;
}

/**
 * The country holding a point. Should two boundaries both claim it, a
 * complete outline beats one closed across a gap (whose straight line may cut
 * into a neighbour), then the more specific one wins: a territory with its own
 * code drawn inside its country without a hole has the higher admin_level.
 */
export function countryAt(shapes: Shape[], p: LatLon): string | undefined {
  let best: Shape | undefined;
  for (const s of shapes) if (contains(s, p) && (!best || rank(s, best) > 0)) best = s;
  return best?.code;
}

/**
 * The outlines worth asking. A neighbour's boundary is usually only partly in
 * an extract, and closing it across the gap would draw a straight line through
 * the job's own country, so other countries count only when complete; the
 * job's countries count anyway, as they have to be built.
 */
export function usableShapes(sources: BoundarySource[], codes: string[]): Shape[] {
  return sources
    .filter((s) => codes.includes(s.code) || s.missingWays === 0)
    .map(shapeOf)
    .filter((s) => codes.includes(s.code) || s.bridged === 0);
}

/** Venues by the country of their centre; `null` collects those in no boundary. */
export function assign(venues: Venue[], shapes: Shape[]): Map<string | null, Venue[]> {
  const out = new Map<string | null, Venue[]>();
  for (const v of venues) {
    const code = countryAt(shapes, [v.center[0] / 1e6, v.center[1] / 1e6]) ?? null;
    if (!out.has(code)) out.set(code, []);
    out.get(code)!.push({ ...v, country: code ?? v.country });
  }
  return out;
}
