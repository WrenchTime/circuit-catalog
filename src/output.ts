// Writes the published files. Every file is a pure function of the venues, with
// keys and lists sorted, so an unchanged month produces byte-identical output.
// Layout (format version 2): one self-contained folder per country plus the
// central countries.json; see README, "Files".

import { createHash } from "node:crypto";
import type { Venue } from "./venues.ts";

export const FORMAT_VERSION = 2;
/** Tile edge in whole degrees; see README, "Grid". */
export const TILE_DEG = 1;

// The derived database's own notice beside OpenStreetMap's: whoever
// redistributes the catalog keeps both, as the ODbL requires.
export const ATTRIBUTION =
  "Circuit catalog © WrenchTime by MNCS Technologies. Contains data © OpenStreetMap contributors, available under the Open Database License 1.0.";
export const LICENSE = { license: "ODbL-1.0", licenseUrl: "https://www.openstreetmap.org/copyright" };
export const NAME_FIELDS = ["id", "name", "kind", "lat", "lon"];

/** Tile name from a coordinate: the south-west corner in whole degrees, "lat_lon". */
export function tileName(lat: number, lon: number): string {
  const a = Math.floor(lat / TILE_DEG) * TILE_DEG;
  const b = Math.floor(lon / TILE_DEG) * TILE_DEG;
  return `${a}_${b}`;
}

/** Same object with every key sorted, recursively. */
export function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(value).sort()) out[k] = sortKeys((value as Record<string, unknown>)[k]);
    return out;
  }
  return value;
}

export const stable = (v: unknown) => JSON.stringify(sortKeys(v));

/**
 * A JSON object whose list sits one element per line, so a git diff shows the
 * venues that changed instead of one rewritten line.
 */
export function linesJSON(head: Record<string, unknown>, key: string, items: unknown[]): string {
  const h = stable(head);
  const body = items.map(stable).join(",\n");
  const sep = h === "{}" ? "" : ",";
  return `${h.slice(0, -1)}${sep}"${key}":[\n${body}\n]}\n`;
}

export const hash = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 16);
const prettyJSON = (v: unknown) => JSON.stringify(sortKeys(v), null, 1) + "\n";

const byId = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

export interface Files {
  [path: string]: string;
}

/**
 * One country's folder: `<code>/tiles/*.json`, `<code>/names.json` and the
 * content of `<code>/index.json` without its build date, which the caller
 * decides by comparing with the published one.
 */
export function countryFiles(code: string, venues: Venue[]): { files: Files; index: Record<string, unknown> } {
  const files: Files = {};
  const tiles = new Map<string, Venue[]>();
  for (const v of venues) {
    const t = tileName(v.center[0] / 1e6, v.center[1] / 1e6);
    if (!tiles.has(t)) tiles.set(t, []);
    tiles.get(t)!.push(v);
  }

  const tileIndex: Record<string, { venues: number; hash: string; bytes: number }> = {};
  for (const [t, list] of [...tiles.entries()].sort()) {
    list.sort(byId);
    const text = linesJSON({ formatVersion: FORMAT_VERSION, tile: t }, "venues", list);
    files[`${code}/tiles/${t}.json`] = text;
    tileIndex[t] = { venues: list.length, hash: hash(text), bytes: Buffer.byteLength(text) };
  }

  const rows = venues
    .filter((v) => v.name)
    .sort(byId)
    .map((v) => [v.id, v.name, v.kind, v.center[0], v.center[1]]);
  const names = linesJSON({ formatVersion: FORMAT_VERSION, fields: NAME_FIELDS }, "venues", rows);
  files[`${code}/names.json`] = names;

  const index = {
    formatVersion: FORMAT_VERSION,
    country: code,
    attribution: ATTRIBUTION,
    ...LICENSE,
    tileDegrees: TILE_DEG,
    venues: venues.length,
    bbox: venuesBBox(venues),
    tiles: tileIndex,
    names: { hash: hash(names), bytes: Buffer.byteLength(names), venues: rows.length },
  };
  return { files, index };
}

/**
 * The text of a country's index.json. Its build date moves only when some
 * other content changed: `previous` is the published text, if any.
 */
export function indexText(index: Record<string, unknown>, previous: string | undefined, today: string): string {
  if (previous) {
    try {
      const { buildDate, ...rest } = JSON.parse(previous);
      if (stable(rest) === stable(index)) return prettyJSON({ ...index, buildDate });
    } catch {
      // A broken published file is simply replaced.
    }
  }
  return prettyJSON({ ...index, buildDate: today });
}

/** The bounding box of a country's venues, microdegrees, or null when it has none. */
export function venuesBBox(venues: Venue[]): [number, number, number, number] | null {
  if (venues.length === 0) return null;
  const b: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const v of venues) {
    b[0] = Math.min(b[0], v.bbox[0]);
    b[1] = Math.min(b[1], v.bbox[1]);
    b[2] = Math.max(b[2], v.bbox[2]);
    b[3] = Math.max(b[3], v.bbox[3]);
  }
  return b;
}

export interface CountryEntry {
  code: string;
  bbox: [number, number, number, number] | null;
  venues: number;
  buildDate: string;
  hash: string;
}

/** countries.json: no date of its own, so it changes only when a country did. */
export function countriesText(entries: CountryEntry[]): string {
  return prettyJSON({
    formatVersion: FORMAT_VERSION,
    attribution: ATTRIBUTION,
    ...LICENSE,
    tileDegrees: TILE_DEG,
    countries: [...entries].sort((a, b) => (a.code < b.code ? -1 : 1)),
  });
}
