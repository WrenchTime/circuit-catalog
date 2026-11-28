// Writes the published files. Every file is a pure function of the venues, with
// keys and lists sorted, so an unchanged month produces byte-identical output.

import { createHash } from "node:crypto";
import type { Venue } from "./venues.ts";

export const FORMAT_VERSION = 1;
/** Tile edge in whole degrees; see README, "Grid". */
export const TILE_DEG = 1;
/** A name shard is closed once it passes this size. */
export const NAME_SHARD_BYTES = 1_000_000;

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

const byId = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

export interface Files {
  [path: string]: string;
}

/** All published files except index.json's build date, which the caller decides. */
export function buildFiles(venues: Venue[]): { files: Files; index: Record<string, unknown> } {
  const files: Files = {};
  const tiles = new Map<string, Venue[]>();
  for (const v of venues) {
    const t = tileName(v.center[0] / 1e6, v.center[1] / 1e6);
    if (!tiles.has(t)) tiles.set(t, []);
    tiles.get(t)!.push(v);
  }

  const tileIndex: Record<string, { venues: number; hash: string; bytes: number }> = {};
  const countries: Record<string, string[]> = {};
  for (const [t, list] of [...tiles.entries()].sort()) {
    list.sort(byId);
    const text = linesJSON({ formatVersion: FORMAT_VERSION, tile: t }, "venues", list);
    files[`tiles/${t}.json`] = text;
    tileIndex[t] = { venues: list.length, hash: hash(text), bytes: Buffer.byteLength(text) };
    for (const c of new Set(list.map((v) => v.country))) (countries[c] ??= []).push(t);
  }
  for (const c of Object.keys(countries)) countries[c].sort();

  // Name index: named venues only, countries kept whole inside one shard.
  const named = venues.filter((v) => v.name).sort((a, b) => (a.country < b.country ? -1 : a.country > b.country ? 1 : byId(a, b)));
  const rows = named.map((v) => [v.id, v.name, v.kind, v.country, v.center[0], v.center[1]]);
  const shards: unknown[][][] = [];
  let current: unknown[][] = [];
  let size = 0;
  for (let i = 0; i < rows.length; i++) {
    const startsCountry = i === 0 || named[i].country !== named[i - 1].country;
    if (startsCountry && size > NAME_SHARD_BYTES) {
      shards.push(current);
      current = [];
      size = 0;
    }
    current.push(rows[i]);
    size += stable(rows[i]).length + 2;
  }
  if (current.length > 0 || shards.length === 0) shards.push(current);
  const nameIndex = shards.map((shard, i) => {
    const path = `names/${i}.json`;
    const text = linesJSON({ formatVersion: FORMAT_VERSION, fields: ["id", "name", "kind", "country", "lat", "lon"] }, "venues", shard);
    files[path] = text;
    const cs = [...new Set(shard.map((r) => r[3] as string))].sort();
    return { path, hash: hash(text), venues: shard.length, countries: cs };
  });

  const index = {
    formatVersion: FORMAT_VERSION,
    // The derived database's own notice beside OpenStreetMap's: whoever
    // redistributes the catalog keeps both, as the ODbL requires.
    attribution:
      "Circuit catalog © WrenchTime by MNCS Technologies. Contains data © OpenStreetMap contributors, available under the Open Database License 1.0.",
    license: "ODbL-1.0",
    licenseUrl: "https://www.openstreetmap.org/copyright",
    tileDegrees: TILE_DEG,
    venues: venues.length,
    tiles: tileIndex,
    countries,
    names: nameIndex,
  };
  return { files, index };
}

export function indexText(index: Record<string, unknown>, buildDate: string): string {
  return JSON.stringify(sortKeys({ ...index, buildDate }), null, 1) + "\n";
}
