// Talks to the public Overpass API the way its operators ask
// (https://dev.overpass-api.de/overpass-doc/en/preface/commons.html):
// one request at a time, a descriptive User-Agent, a wait for a free slot
// before each request, and an increasing back-off on 429 (rate limit) and
// 502/504 (server too busy to admit the request). When several instances are
// configured, a failed attempt moves to the next one.

export const USER_AGENT =
  "circuit-catalog/1 (+https://github.com/WrenchTime/circuit-catalog; monthly batch of highway=raceway per country)";

/** Comma-separated interpreter URLs; the main public instance comes first. */
const ENDPOINTS = (process.env.OVERPASS_URL ?? "https://overpass-api.de/api/interpreter,https://overpass.private.coffee/api/interpreter")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

/** Pause after every request, on top of whatever the server asks for. */
export const PAUSE_MS = Number(process.env.OVERPASS_PAUSE_MS ?? 10_000);
const MAX_ATTEMPTS = 8;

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

const SPORTS = "motor|karting|motocross|speedway";

/**
 * Everything one country needs, in one request: the raceway ways with their
 * node ids and geometry, the start/finish nodes, the named sport areas that
 * can name a venue, and circuit relations.
 */
export function regionQuery(iso: string): string {
  const sf = Object.keys(START_FINISH_VALUES).join("|");
  return `[out:json][timeout:600];
area["ISO3166-1"="${iso}"][boundary=administrative]->.a;
way[highway=raceway](area.a);
out body geom qt;
node[raceway~"^(${sf})$"](area.a);
out body qt;
(
  way[leisure~"^(sports_centre|stadium|track)$"][sport~"(^|;)(${SPORTS})(;|$)"][name](area.a);
  relation[leisure~"^(sports_centre|stadium|track)$"][sport~"(^|;)(${SPORTS})(;|$)"][name](area.a);
  way[landuse][sport~"(^|;)(${SPORTS})(;|$)"][name](area.a);
  relation[landuse][sport~"(^|;)(${SPORTS})(;|$)"][name](area.a);
);
out tags geom qt;
(
  relation[type=circuit](area.a);
  relation[route~"^(raceway|circuit)$"](area.a);
);
out body qt;`;
}

/** The list of countries: every boundary relation with an ISO 3166-1 alpha-2 code. */
export const COUNTRIES_QUERY = `[out:json][timeout:300];
relation["ISO3166-1"~"^[A-Z]{2}$"][boundary=administrative];
out tags;`;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Waits until the status endpoint reports a free slot, as the manual suggests. */
async function waitForSlot(endpoint: string, log: (s: string) => void): Promise<void> {
  const status = endpoint.replace(/interpreter$/, "status");
  for (let i = 0; i < 20; i++) {
    let text: string;
    try {
      const res = await fetch(status, { headers: { "User-Agent": USER_AGENT }, signal: AbortSignal.timeout(30_000) });
      text = await res.text();
    } catch {
      return; // A broken status page should not block the real request.
    }
    if (/slots? available now/.test(text)) return;
    const waits = [...text.matchAll(/in (\d+) seconds/g)].map((m) => Number(m[1]));
    if (waits.length === 0) return;
    const wait = Math.min(...waits) + 2;
    log(`  waiting ${wait}s for an Overpass slot`);
    await sleep(wait * 1000);
  }
}

export async function overpass(query: string, log: (s: string) => void = () => {}): Promise<any> {
  let backoff = 30_000;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const endpoint = ENDPOINTS[(attempt - 1) % ENDPOINTS.length];
    await waitForSlot(endpoint, log);
    let problem: string;
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "User-Agent": USER_AGENT, "Content-Type": "application/x-www-form-urlencoded" },
        body: "data=" + encodeURIComponent(query),
        signal: AbortSignal.timeout(700_000),
      });
      const text = await res.text();
      if (res.ok) {
        const json = JSON.parse(text);
        // A timeout or memory abort arrives inside a 200 response, as a remark.
        if (typeof json.remark === "string" && /runtime error|timed out|out of memory/i.test(json.remark)) {
          problem = `remark: ${json.remark}`;
        } else {
          await sleep(PAUSE_MS);
          return json;
        }
      } else if (res.status === 429 || res.status >= 500) {
        problem = `HTTP ${res.status}`;
      } else {
        throw new FatalError(`Overpass HTTP ${res.status}: ${text.slice(0, 300)}`);
      }
    } catch (error) {
      if (error instanceof FatalError) throw error;
      problem = (error as Error).message;
    }
    if (attempt === MAX_ATTEMPTS) throw new Error(`Overpass failed after ${attempt} attempts: ${problem}`);
    log(`  ${new URL(endpoint).host}: ${problem}, attempt ${attempt}/${MAX_ATTEMPTS}, retrying in ${backoff / 1000}s`);
    await sleep(backoff);
    backoff = Math.min(backoff * 2, 600_000);
  }
  throw new Error("unreachable");
}

class FatalError extends Error {}
