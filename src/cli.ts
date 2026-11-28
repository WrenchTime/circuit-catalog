// Entry point. See README, "Running locally".
//   build --countries IT[,SM]   download the extracts, filter them with osmium, write the country folders
//   build --from-cache ...      the same from the Overpass answers cached in .cache/raw (no osmium),
//                               with boundaries from .cache/raw/boundaries/ when present
//   index                       rewrite countries.json from the country folders
//   plan [--countries ...]      the workflow's job matrix as JSON
//   regions                     refresh regions.json from Geofabrik's index

import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { assign, usableShapes } from "./country.ts";
import { USER_AGENT, type RegionEntry, extractName, filterExtract, mergeRegions, plan } from "./geofabrik.ts";
import { type BoundarySource, boundarySources, emptyData, readOPL, toElements } from "./opl.ts";
import { type CountryEntry, countriesText, countryFiles, hash, indexText, sortKeys } from "./output.ts";
import { type Venue, buildVenues, parseRegion } from "./venues.ts";

const ROOT = join(import.meta.dirname, "..");
const CACHE = join(ROOT, ".cache");
const REGIONS = join(ROOT, "regions.json");
const COUNTRY_DIR = /^[A-Z]{2}$/;

const summary: string[] = [];
const log = (s: string) => console.log(s);
const note = (s: string) => {
  log(s);
  summary.push(s);
};
const readJSON = (p: string) => JSON.parse(readFileSync(p, "utf8"));
const readRegions = (): RegionEntry[] => readJSON(REGIONS);

function writeIfChanged(full: string, text: string): boolean {
  if (existsSync(full) && readFileSync(full, "utf8") === text) return false;
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, text);
  return true;
}

function selectedCodes(arg: string | undefined): string[] {
  const regions = readRegions();
  const codes = arg ? arg.toUpperCase().split(",").map((s) => s.trim()).filter(Boolean) : regions.filter((r) => r.enabled).map((r) => r.code);
  for (const c of codes) if (!regions.some((r) => r.code === c)) throw new Error(`unknown country ${c}`);
  return [...new Set(codes)].sort();
}

/**
 * Boundaries for the --from-cache check, from OSM API `relation/<id>/full.json`
 * files in .cache/raw/boundaries/ (the generator itself never asks the API).
 */
function cachedBoundaries(dir: string): BoundarySource[] {
  const data = emptyData();
  for (const f of readdirSync(dir).filter((f) => f.endsWith(".json")).sort()) {
    for (const e of readJSON(join(dir, f)).elements) {
      if (e.type === "node") data.locations.set(e.id, [e.lat, e.lon]);
      else if (e.type === "way") data.ways.set(e.id, { nodes: e.nodes, tags: e.tags ?? {} });
      else if (e.type === "relation") data.relations.set(e.id, { members: e.members, tags: e.tags ?? {} });
    }
  }
  return boundarySources(data);
}

async function build(args: { countries?: string; "from-cache": boolean; out?: string }): Promise<void> {
  const codes = selectedCodes(args.countries);
  const regions = readRegions();
  const out = args.out ? resolve(args.out) : ROOT;
  const today = new Date().toISOString().slice(0, 10);
  note(`Countries: ${codes.join(", ")}${args["from-cache"] ? " (from the Overpass cache)" : ""}.`);

  // 1. Elements and boundaries.
  let elements: any[] = [];
  let sources: BoundarySource[] = [];
  /** Without boundaries the cache path trusts the country each answer was asked for. */
  let fallback: Map<string, any[]> | undefined;
  if (args["from-cache"]) {
    const seen = new Set<string>();
    fallback = new Map();
    for (const code of codes) {
      const file = join(CACHE, "raw", `${code}.json`);
      if (!existsSync(file)) throw new Error(`no cached answer for ${code} in .cache/raw`);
      const els = readJSON(file).elements;
      fallback.set(code, els);
      for (const e of els) {
        const k = `${e.type}${e.id}`;
        if (!seen.has(k)) seen.add(k), elements.push(e);
      }
    }
    const bdir = join(CACHE, "raw", "boundaries");
    if (existsSync(bdir)) {
      sources = cachedBoundaries(bdir);
      fallback = undefined;
    } else note("No .cache/raw/boundaries/: each venue keeps the country its cached answer was asked for.");
  } else {
    const extracts = [...new Set(codes.flatMap((c) => regions.find((r) => r.code === c)!.extracts))].sort();
    const osmDir = join(CACHE, "osm");
    mkdirSync(osmDir, { recursive: true });
    const data = emptyData();
    for (const path of extracts) {
      const base = join(osmDir, extractName(path));
      log(`Extract ${path}`);
      await filterExtract(path, base, log);
      await readOPL(`${base}.opl`, data); // overlapping extracts merge by id
    }
    note(`OSM objects after filtering: ${data.locations.size} node locations, ${data.nodeTags.size} tagged nodes, ${data.ways.size} ways, ${data.relations.size} relations.`);
    elements = toElements(data);
    sources = boundarySources(data);
  }

  // 2. Venues, grouped across everything the extracts hold.
  const region = parseRegion({ elements });
  note(`Selected: ${region.ways.length} raceway ways, ${region.nodes.length} start/finish nodes, ${region.areas.length} named sport areas, ${region.circuits.length} circuit relations.`);
  let byCountry: Map<string | null, Venue[]>;
  if (fallback) {
    byCountry = new Map(codes.map((c) => [c, buildVenues(parseRegion({ elements: fallback!.get(c)! }), c)]));
  } else {
    const shapes = usableShapes(sources, codes);
    for (const src of sources) {
      const s = shapes.find((x) => x.code === src.code);
      const how = s ? `${s.rings.length} rings, ${s.bridged} gaps bridged${s.bridged ? ` (longest ${(s.maxGapM / 1000).toFixed(1)} km)` : ""}` : "partial, not used";
      log(`Boundary ${src.code}: relation ${src.relation}, admin_level ${src.adminLevel}, ${src.segments.length} ways (${src.missingWays} missing), ${how}.`);
    }
    const venues = buildVenues(region, "");
    byCountry = assign(venues, shapes);
    const parts = [...byCountry.entries()].map(([c, v]) => `${c ?? "none"} ${v.length}`).sort();
    note(`Venues: ${venues.length} built; by boundary: ${parts.join(", ")}.`);
    const none = byCountry.get(null) ?? [];
    // Mostly the neighbours' strip the extract includes, whose boundaries are partial.
    const shown = none.slice(0, 30).map((v) => `${v.id} (${v.center[0] / 1e6}, ${v.center[1] / 1e6})`);
    if (none.length) log(`  in no usable boundary: ${shown.join(", ")}${none.length > 30 ? `, and ${none.length - 30} more` : ""}`);
    for (const c of codes) if (!shapes.some((s) => s.code === c && s.rings.length > 0)) byCountry.delete(c), note(`${c}: no boundary in the data.`);
  }

  // 3. One folder per country; a failed country keeps its published folder.
  const failed: string[] = [];
  for (const code of codes) {
    const venues = byCountry.get(code);
    const publishedPath = join(ROOT, code, "index.json");
    const previous = existsSync(publishedPath) ? readFileSync(publishedPath, "utf8") : undefined;
    const before = previous ? (JSON.parse(previous).venues as number) : 0;
    // No boundary, or an empty answer for a country that had venues: more
    // likely broken data than every track deleted at once.
    if (!venues || (venues.length === 0 && before > 0)) {
      failed.push(code);
      note(`${code}: FAILED (${venues ? "no venues" : "no boundary"}), keeping the published folder (${before} venues).`);
      continue;
    }
    const { files, index } = countryFiles(code, venues);
    files[`${code}/index.json`] = indexText(index, previous, today);
    let changed = 0;
    for (const [path, text] of Object.entries(files)) if (writeIfChanged(join(out, path), text)) changed++;
    const tilesDir = join(out, code, "tiles");
    for (const f of existsSync(tilesDir) ? readdirSync(tilesDir) : []) {
      if (!files[`${code}/tiles/${f}`]) rmSync(join(tilesDir, f)), changed++;
    }
    const tiles = Object.values(index.tiles as Record<string, { bytes: number }>);
    const largest = Math.max(0, ...tiles.map((t) => t.bytes));
    note(`${code}: ${before} -> ${venues.length} venues in ${tiles.length} tiles, largest ${(largest / 1024).toFixed(1)} KB, ${changed} files changed.`);
  }
  if (out === ROOT) writeIndex();
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary.join("\n\n") + "\n");
  if (failed.length) process.exit(1);
}

/** countries.json from every country folder present. */
function writeIndex(): void {
  const entries: CountryEntry[] = [];
  for (const code of readdirSync(ROOT).filter((d) => COUNTRY_DIR.test(d)).sort()) {
    const path = join(ROOT, code, "index.json");
    if (!existsSync(path)) continue;
    const text = readFileSync(path, "utf8");
    const index = JSON.parse(text);
    entries.push({ code, bbox: index.bbox, venues: index.venues, buildDate: index.buildDate, hash: hash(text) });
  }
  const changed = writeIfChanged(join(ROOT, "countries.json"), countriesText(entries));
  log(`countries.json: ${entries.length} countries${changed ? "" : ", unchanged"}.`);
}

async function regionsCommand(): Promise<void> {
  const res = await fetch("https://download.geofabrik.de/index-v1-nogeom.json", { headers: { "User-Agent": USER_AGENT } });
  if (!res.ok) throw new Error(`Geofabrik index: HTTP ${res.status}`);
  const previous: any[] = existsSync(REGIONS) ? readJSON(REGIONS) : [];
  const names = new Map<string, string>(previous.map((r) => [r.code, r.name]));
  const list = mergeRegions(previous, await res.json(), names);
  writeFileSync(REGIONS, JSON.stringify(list.map(sortKeys), null, 1) + "\n");
  log(`regions.json: ${list.length} countries, ${list.filter((r) => r.extracts.length).length} with an extract, ${list.filter((r) => r.enabled).length} enabled`);
}

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    countries: { type: "string" },
    "from-cache": { type: "boolean", default: false },
    out: { type: "string" },
  },
});
const command = positionals[0] ?? "build";
if (command === "build") await build(values);
else if (command === "index") writeIndex();
else if (command === "plan") console.log(JSON.stringify({ include: plan(readRegions(), selectedCodes(values.countries)) }));
else if (command === "regions") await regionsCommand();
else throw new Error(`unknown command ${command}`);
