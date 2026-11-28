// Small planar geometry over WGS84 coordinates. Venues span a few kilometres at
// most, so an equirectangular projection around a local origin is accurate to
// well under a metre there, which is all grouping and simplification need.

export type LatLon = [number, number];

const EARTH_RADIUS_M = 6371008.8;
const DEG = Math.PI / 180;

/** Metres east and north of `origin`. */
export function project(p: LatLon, origin: LatLon): [number, number] {
  const x = (p[1] - origin[1]) * DEG * EARTH_RADIUS_M * Math.cos(origin[0] * DEG);
  const y = (p[0] - origin[0]) * DEG * EARTH_RADIUS_M;
  return [x, y];
}

export function distanceM(a: LatLon, b: LatLon): number {
  const [x, y] = project(b, a);
  return Math.hypot(x, y);
}

export function lengthM(points: LatLon[]): number {
  let total = 0;
  for (let i = 1; i < points.length; i++) total += distanceM(points[i - 1], points[i]);
  return total;
}

/** Distance in metres from `p` to the segment `a`-`b`. */
export function pointSegmentM(p: LatLon, a: LatLon, b: LatLon): number {
  const [px, py] = project(p, a);
  const [bx, by] = project(b, a);
  const len2 = bx * bx + by * by;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, (px * bx + py * by) / len2));
  return Math.hypot(px - t * bx, py - t * by);
}

/**
 * Douglas-Peucker on metres. Iterative so a long way cannot overflow the stack.
 * The endpoints are always kept, so shared nodes at way ends stay shared.
 */
export function simplify(points: LatLon[], toleranceM: number): LatLon[] {
  if (points.length <= 2) return points.slice();
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;
  const stack: Array<[number, number]> = [[0, points.length - 1]];
  while (stack.length > 0) {
    const [first, last] = stack.pop()!;
    let maxDist = 0;
    let index = -1;
    for (let i = first + 1; i < last; i++) {
      const d = pointSegmentM(points[i], points[first], points[last]);
      if (d > maxDist) {
        maxDist = d;
        index = i;
      }
    }
    if (index !== -1 && maxDist > toleranceM) {
      keep[index] = 1;
      stack.push([first, index], [index, last]);
    }
  }
  return points.filter((_, i) => keep[i] === 1);
}

/** Ray casting; `ring` is closed or open, either works. */
export function pointInRing(p: LatLon, ring: LatLon[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [yi, xi] = ring[i];
    const [yj, xj] = ring[j];
    if (yi > p[0] !== yj > p[0] && p[1] < ((xj - xi) * (p[0] - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

/**
 * Joins the outer member ways of a multipolygon into closed rings by matching
 * endpoints. OSM splits long outlines into several ways, so a single member is
 * rarely a ring on its own. Unclosable leftovers are dropped.
 */
export function assembleRings(segments: LatLon[][]): LatLon[][] {
  const same = (a: LatLon, b: LatLon) => a[0] === b[0] && a[1] === b[1];
  const pool = segments.filter((s) => s.length >= 2).map((s) => s.slice());
  const rings: LatLon[][] = [];
  while (pool.length > 0) {
    let ring = pool.shift()!;
    let grown = true;
    while (!same(ring[0], ring[ring.length - 1]) && grown) {
      grown = false;
      for (let i = 0; i < pool.length; i++) {
        const s = pool[i];
        const end = ring[ring.length - 1];
        if (same(s[0], end)) ring = ring.concat(s.slice(1));
        else if (same(s[s.length - 1], end)) ring = ring.concat(s.slice(0, -1).reverse());
        else continue;
        pool.splice(i, 1);
        grown = true;
        break;
      }
    }
    if (ring.length >= 4 && same(ring[0], ring[ring.length - 1])) rings.push(ring);
  }
  return rings;
}

/** Microdegrees, the integer unit every coordinate in the catalog uses. */
export function toE6(v: number): number {
  return Math.round(v * 1e6);
}
