// Geofabrik extracts and osmium. Downloads follow what the download server
// documents (https://download.geofabrik.de/technical.html): one file at a
// time, one connection, a User-Agent naming this repository, the published
// MD5 checked, and the file deleted as soon as it is filtered (a hosted runner
// has about 14 GB free).

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createWriteStream, rmSync, statSync } from "node:fs";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

export const BASE = "https://download.geofabrik.de/";
export const USER_AGENT = "circuit-catalog/2 (+https://github.com/WrenchTime/circuit-catalog; monthly, highway=raceway per country)";

/** One configured country (regions.json). */
export interface RegionEntry {
  code: string;
  name: string;
  /** Extract paths under BASE, e.g. "europe/italy/italy-latest.osm.pbf". */
  extracts: string[];
  enabled: boolean;
}

/**
 * osmium tags-filter expressions for the objects src/opl.ts selects. Each is
 * one tag and they are ORed, so some are wider than the selection (a leading
 * `*` is a substring match) and opl.ts narrows them. Referenced objects are
 * added by default: the nodes of matching ways, and the members of matching
 * relations with the nodes of their member ways (checked in osmium-tool's
 * command_tags_filter.cpp), which is what gives a boundary its geometry.
 */
export const FILTERS = [
  "w/highway=raceway",
  "n/raceway",
  "wr/sport=*motor",
  "wr/sport=*karting",
  "wr/sport=*motocross",
  "wr/sport=*speedway",
  "r/type=circuit",
  "r/route=raceway,circuit",
  "r/ISO3166-1",
  "r/ISO3166-1:alpha2",
];

function run(cmd: string, args: string[], log: (s: string) => void): Promise<void> {
  log(`  $ ${cmd} ${args.join(" ")}`);
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ["ignore", "inherit", "inherit"] });
    p.on("error", reject);
    p.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} exited with ${code}`))));
  });
}

async function get(url: string): Promise<Response> {
  const res = await fetch(url, { headers: { "User-Agent": USER_AGENT }, redirect: "follow" });
  if (!res.ok || !res.body) throw new Error(`GET ${url}: HTTP ${res.status}`);
  return res;
}

/** Downloads one extract to `dest` and checks it against Geofabrik's `.md5`. */
export async function download(path: string, dest: string, log: (s: string) => void): Promise<void> {
  const url = BASE + path;
  const expected = (await (await get(url + ".md5")).text()).trim().split(/\s+/)[0];
  for (let attempt = 1; ; attempt++) {
    const started = Date.now();
    try {
      const md5 = createHash("md5");
      const tap = new Transform({
        transform(chunk, _enc, done) {
          md5.update(chunk);
          done(null, chunk);
        },
      });
      await pipeline(Readable.fromWeb((await get(url)).body as any), tap, createWriteStream(dest));
      const actual = md5.digest("hex");
      if (actual !== expected) throw new Error(`MD5 ${actual}, Geofabrik published ${expected}`);
      log(`  ${path}: ${(statSync(dest).size / 1e6).toFixed(0)} MB in ${((Date.now() - started) / 1000).toFixed(0)}s, MD5 ok`);
      return;
    } catch (error) {
      rmSync(dest, { force: true });
      if (attempt === 3) throw error;
      log(`  ${path}: ${(error as Error).message}, retrying in ${attempt} min`);
      await new Promise((r) => setTimeout(r, attempt * 60_000));
    }
  }
}

/**
 * Downloads an extract, keeps only what the catalog needs, writes it as
 * `<out>.osm.pbf` (kept as a debugging artifact) and `<out>.opl` (what the
 * generator reads), and deletes the extract.
 */
export async function filterExtract(path: string, out: string, log: (s: string) => void): Promise<void> {
  const pbf = `${out}.extract.osm.pbf`;
  await download(path, pbf, log);
  try {
    await run("osmium", ["tags-filter", "--overwrite", "-o", `${out}.osm.pbf`, pbf, ...FILTERS], log);
  } finally {
    rmSync(pbf, { force: true });
  }
  await run("osmium", ["cat", "--overwrite", "-f", "opl,add_metadata=false", "-o", `${out}.opl`, `${out}.osm.pbf`], log);
}

/** File-safe name for an extract path: "europe/italy/italy-latest.osm.pbf" -> "europe-italy". */
export const extractName = (path: string) => path.replace(/\/[^/]+$/, "").replaceAll("/", "-");

// ---------------------------------------------------------------- configuration

/**
 * Small states no Geofabrik extract names in its `iso3166-1:alpha2` list.
 * San Marino and the Vatican lie inside the Italy extract (checked against
 * its polygon in index-v1.json on 2026-11-28).
 */
const SHARED: Record<string, string[]> = {
  SM: ["europe/italy/italy-latest.osm.pbf"],
  VA: ["europe/italy/italy-latest.osm.pbf"],
};

/**
 * Refreshes regions.json from Geofabrik's index-v1.json, whose features carry
 * `iso3166-1:alpha2` on "the smallest extract that mostly contains" each
 * country. An extract list already in the file is kept, so a country split by
 * hand into regional extracts stays split; `enabled` is always kept.
 */
export function mergeRegions(previous: RegionEntry[], index: any, names: Map<string, string>): RegionEntry[] {
  const fromIndex = new Map<string, string[]>();
  for (const f of index.features) {
    const pbf: string | undefined = f.properties.urls?.pbf;
    if (!pbf?.startsWith(BASE)) continue;
    for (const code of f.properties["iso3166-1:alpha2"] ?? []) {
      if (!fromIndex.has(code)) fromIndex.set(code, []);
      fromIndex.get(code)!.push(pbf.slice(BASE.length));
    }
  }
  const old = new Map(previous.map((r) => [r.code, r]));
  const codes = new Set([...old.keys(), ...fromIndex.keys(), ...Object.keys(SHARED), ...names.keys()]);
  return [...codes].sort().map((code) => {
    const prev = old.get(code);
    const extracts = prev?.extracts?.length ? prev.extracts : (fromIndex.get(code) ?? SHARED[code] ?? []);
    return { code, name: prev?.name ?? names.get(code) ?? code, extracts: [...extracts].sort(), enabled: prev?.enabled ?? false };
  });
}

/**
 * Jobs for the workflow matrix: countries that share an extract go in one
 * job, so a shared extract is downloaded once a run.
 */
export function plan(regions: RegionEntry[], codes: string[]): Array<{ group: string; countries: string }> {
  const chosen = codes.map((c) => {
    const r = regions.find((x) => x.code === c);
    if (!r) throw new Error(`unknown country ${c}`);
    if (r.extracts.length === 0) throw new Error(`${c} has no extract in regions.json`);
    return r;
  });
  const groups: RegionEntry[][] = [];
  for (const r of chosen) {
    const touching = groups.filter((g) => g.some((x) => x.extracts.some((e) => r.extracts.includes(e))));
    const merged = [r, ...touching.flat()];
    for (const g of touching) groups.splice(groups.indexOf(g), 1);
    groups.push(merged);
  }
  return groups
    .map((g) => g.map((r) => r.code).sort())
    .sort()
    .map((g) => ({ group: g.join("-"), countries: g.join(",") }));
}
