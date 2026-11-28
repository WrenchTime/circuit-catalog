// Entry point. `build` fetches countries from Overpass and rewrites the
// published files; `countries` refreshes regions.json. See README.

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync, appendFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { COUNTRIES_QUERY, overpass, regionQuery } from "./overpass.ts";
import { buildFiles, indexText, sortKeys, stable } from "./output.ts";
import { type Venue, buildVenues, parseRegion } from "./venues.ts";

const ROOT = join(import.meta.dirname, "..");
const RAW = join(ROOT, ".cache", "raw");
const REGIONS = join(ROOT, "regions.json");

interface RegionInfo {
  code: string;
  name: string;
  adminLevel: number;
}

const log = (s: string) => console.log(s);
const readJSON = (p: string) => JSON.parse(readFileSync(p, "utf8"));

function writeIfChanged(path: string, text: string): boolean {
  const full = join(ROOT, path);
  if (existsSync(full) && readFileSync(full, "utf8") === text) return false;
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, text);
  return true;
}

/** Venues currently published, by country: what a failed or skipped region keeps. */
function publishedVenues(): Map<string, Venue[]> {
  const out = new Map<string, Venue[]>();
  const dir = join(ROOT, "tiles");
  if (!existsSync(dir)) return out;
  for (const f of readdirSync(dir).filter((f) => f.endsWith(".json"))) {
    for (const v of readJSON(join(dir, f)).venues as Venue[]) {
      if (!out.has(v.country)) out.set(v.country, []);
      out.get(v.country)!.push(v);
    }
  }
  return out;
}

async function countries(): Promise<void> {
  const json = await overpass(COUNTRIES_QUERY, log);
  const best = new Map<string, RegionInfo>();
  for (const e of json.elements) {
    const t = e.tags ?? {};
    const code = t["ISO3166-1"];
    const level = Number(t.admin_level ?? 99);
    const prev = best.get(code);
    if (!prev || level < prev.adminLevel) {
      best.set(code, { code, name: t["name:en"] ?? t.name ?? code, adminLevel: level });
    }
  }
  const list = [...best.values()].sort((a, b) => (a.code < b.code ? -1 : 1));
  writeFileSync(REGIONS, JSON.stringify(list.map(sortKeys), null, 1) + "\n");
  log(`regions.json: ${list.length} countries`);
}

async function build(args: { region?: string; resume: boolean; "no-fetch": boolean }): Promise<void> {
  const all: RegionInfo[] = readJSON(REGIONS);
  const wanted = args.region ? new Set(args.region.toUpperCase().split(",")) : undefined;
  const regions = all.filter((r) => !wanted || wanted.has(r.code));
  if (wanted) for (const c of wanted) if (!all.some((r) => r.code === c)) throw new Error(`unknown region ${c}`);
  mkdirSync(RAW, { recursive: true });

  // A fresh run forgets what an earlier run fetched; --resume keeps it.
  if (!args.resume && !args["no-fetch"]) for (const r of regions) rmSync(join(RAW, `${r.code}.json`), { force: true });

  const failed: string[] = [];
  let fetched = 0;
  for (const [i, r] of regions.entries()) {
    const file = join(RAW, `${r.code}.json`);
    if (existsSync(file) || args["no-fetch"]) continue;
    const started = Date.now();
    try {
      const json = await overpass(regionQuery(r.code), log);
      writeFileSync(file, JSON.stringify(json));
      fetched++;
      log(`[${i + 1}/${regions.length}] ${r.code} ${json.elements.length} elements, ${((Date.now() - started) / 1000).toFixed(0)}s`);
    } catch (error) {
      failed.push(r.code);
      log(`[${i + 1}/${regions.length}] ${r.code} FAILED, keeping its published venues: ${(error as Error).message}`);
    }
  }

  // Venues: freshly fetched countries replace their published ones.
  const byCountry = publishedVenues();
  const report: string[] = [];
  for (const r of regions) {
    const file = join(RAW, `${r.code}.json`);
    if (!existsSync(file)) continue;
    const venues = buildVenues(parseRegion(readJSON(file)), r.code);
    const before = byCountry.get(r.code)?.length ?? 0;
    // An empty answer for a country that had venues is more likely a missing
    // boundary area than every track deleted at once.
    if (venues.length === 0 && before > 0) {
      failed.push(r.code);
      log(`${r.code}: empty answer, keeping ${before} published venues`);
      continue;
    }
    byCountry.set(r.code, venues);
    if (venues.length !== before) report.push(`${r.code} ${before} -> ${venues.length}`);
  }

  // A venue on a border, or in a territory that also has its own code, can
  // come from two regions: the more specific boundary (higher admin_level) wins.
  const level = new Map(all.map((r) => [r.code, r.adminLevel]));
  const chosen = new Map<string, Venue>();
  for (const code of [...byCountry.keys()].sort()) {
    for (const v of byCountry.get(code)!) {
      const prev = chosen.get(v.id);
      if (!prev || (level.get(v.country) ?? 0) > (level.get(prev.country) ?? 0)) chosen.set(v.id, v);
    }
  }
  const venues = [...chosen.values()];

  const { files, index } = buildFiles(venues);
  // The build date moves only when something else in the catalog did.
  const indexPath = join(ROOT, "index.json");
  const old = existsSync(indexPath) ? readJSON(indexPath) : undefined;
  const { buildDate: oldDate, ...oldRest } = old ?? {};
  const unchanged = old && stable(oldRest) === stable(index);
  const buildDate = unchanged ? oldDate : new Date().toISOString().slice(0, 10);
  files["index.json"] = indexText(index, buildDate);

  let written = 0;
  for (const [path, text] of Object.entries(files)) if (writeIfChanged(path, text)) written++;
  for (const dir of ["tiles", "names"]) {
    const full = join(ROOT, dir);
    if (!existsSync(full)) continue;
    for (const f of readdirSync(full)) {
      if (!files[`${dir}/${f}`]) {
        rmSync(join(full, f));
        written++;
      }
    }
  }

  const tiles = Object.values(index.tiles as Record<string, { bytes: number }>);
  const largest = Math.max(0, ...tiles.map((t) => t.bytes));
  const summary = [
    `Regions: ${regions.length} selected, ${fetched} fetched, ${failed.length} failed${failed.length ? ` (${failed.join(", ")})` : ""}.`,
    `Venues: ${venues.length} in ${tiles.length} tiles, largest tile ${(largest / 1024).toFixed(1)} KB. Files changed: ${written}.`,
    ...(report.length ? [`Venue counts changed: ${report.join("; ")}.`] : []),
  ];
  summary.forEach((s) => log(s));
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary.join("\n\n") + "\n");
  // Only a run where every selected region failed is an error; partial
  // failures keep last month's files for those regions and still publish.
  if (regions.length > 0 && failed.length === regions.length && !args["no-fetch"]) process.exit(1);
}

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    region: { type: "string" },
    resume: { type: "boolean", default: false },
    "no-fetch": { type: "boolean", default: false },
  },
});
const command = positionals[0] ?? "build";
if (command === "countries") await countries();
else if (command === "build") await build(values);
else throw new Error(`unknown command ${command}`);
