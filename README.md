# circuit-catalog

Race tracks of the world from OpenStreetMap: car and motorcycle circuits, karting tracks, motocross and dirt tracks, grouped into venues and cut into small geographic tiles. The [WrenchTime](https://github.com/WrenchTime) app downloads the tiles it needs over HTTPS to recognise a track by position and draw it before the first lap. Nothing here is bundled in the app.

The files are regenerated every month by a GitHub Action from OpenStreetMap through the Overpass API. They are generated, never edited by hand.

## Licence and attribution

**Data** (`index.json`, `tiles/`, `names/`): Circuit catalog © WrenchTime by MNCS Technologies. Contains data © OpenStreetMap contributors, available under the [Open Database License 1.0](https://opendatacommons.org/licenses/odbl/1-0/). See <https://www.openstreetmap.org/copyright>. The data is under the ODbL 1.0 only, with no further condition. Anyone showing this data must credit "© OpenStreetMap contributors" and keep derived databases under the ODbL.

**Code** (`src/`, `test/`, `.github/`, `package.json`): MIT, Copyright (c) 2026 WrenchTime by MNCS Technologies. Anyone reusing the code keeps that notice, as the MIT License requires. Both notices are in [LICENSE](LICENSE).

### How to cite

- **Redistributing the database**, whole or adapted: keep the copyright notices intact, as the ODbL requires. The notice travels in `index.json` (`attribution`) and in [LICENSE](LICENSE):

  > Circuit catalog © WrenchTime by MNCS Technologies. Contains data © OpenStreetMap contributors, available under the Open Database License 1.0.

- **Using the data in a product** (an app, a map, a report): "© OpenStreetMap contributors" is required. We would also appreciate a mention of "WrenchTime by MNCS Technologies" beside it. That is a request, not a condition of the licence.

No data from any other source enters this repository: no vendor track databases, no other datasets, and no start/finish lines placed by app users.

## Files

Fetch from `https://raw.githubusercontent.com/WrenchTime/circuit-catalog/main/<path>`. GitHub serves them gzip-compressed.

| Path | Contents |
| --- | --- |
| `index.json` | Format version, build date, every tile with its venue count and hash, the tiles each country touches, the name shards. |
| `tiles/<lat>_<lon>.json` | The venues whose centre falls in that 1 degree cell, one venue per line. |
| `names/<n>.json` | Compact name index for search: named venues only. |
| `regions.json` | The countries the generator walks (not needed by the app). |

All coordinates are integer **microdegrees** (degrees × 10^6, WGS84). All lengths are metres. Every file carries `formatVersion` (currently `1`); a reader must ignore files whose version is newer than it knows.

### Grid

A tile is a 1 × 1 degree cell named after its south-west corner: `floor(lat)_floor(lon)`, for example `45_9` for Monza (45.62, 9.29) and `-34_-59` for a point at (-33.9, -58.4). A venue lives in exactly one tile, the one holding its centre, even when its bounds cross into the next cell; look in the neighbouring tiles too when searching near an edge.

The size comes from the Italy run, one of the denser countries: with 2 degree cells the largest tile was 121 KB, with 1 degree it is 59 KB (21 KB gzipped) and most are under 30 KB.

### `index.json`

```json
{
  "formatVersion": 1,
  "buildDate": "2026-11-28",
  "attribution": "Circuit catalog © WrenchTime by MNCS Technologies. Contains data © OpenStreetMap contributors, available under the Open Database License 1.0.",
  "license": "ODbL-1.0",
  "licenseUrl": "https://www.openstreetmap.org/copyright",
  "tileDegrees": 1,
  "venues": 719,
  "tiles": { "45_9": { "venues": 31, "hash": "1f0c…", "bytes": 41168 } },
  "countries": { "IT": ["36_14", "36_15", "…"] },
  "names": [{ "path": "names/0.json", "hash": "…", "venues": 310, "countries": ["IT"] }]
}
```

`hash` is the first 16 hex digits of the SHA-256 of the file's bytes: refetch a tile when it changes. `buildDate` moves only when some other content changed.

### A tile

```json
{"formatVersion":1,"tile":"45_9","venues":[
{"id":"w19842206","name":"Autodromo Nazionale di Monza","kind":"motor","country":"IT",
 "center":[45620653,9288644],"bbox":[minLat,minLon,maxLat,maxLon],"lengthM":12282,
 "osm":{"area":null,"circuit":null},
 "startFinish":[{"id":123,"type":"start-finish","point":[lat,lon]}],
 "ways":[{"id":19842206,"name":"…","kind":"motor","surface":"asphalt","oneway":true,"raceway":"pitlane","area":true,"points":[lat0,lon0,dLat1,dLon1,…]}]}
]}
```

- `name`: string or `null`. `kind`: `motor`, `karting`, `motocross` or `other`.
- `center`: middle of `bbox`. `bbox`: the venue's raceway ways only.
- `lengthM`: total length of the venue's ways, before simplification.
- `osm.area`: the named area that named the venue (`w<id>` or `r<id>`), or `null`. `osm.circuit`: a circuit relation id, or `null`.
- `startFinish`: OSM nodes marking the start and finish; `type` is `start-finish`, `start` or `finish`. Often empty.
- `ways`: the raceway ways, simplified. Optional keys are present only when OSM has them: `name`, `kind` (from the way's own `sport`), `surface`, `oneway` (only `true`), `raceway` (the raw OSM value, e.g. `pitlane`), `area` (`true` for a closed way tagged `area=yes`, an outline rather than a course line).
- `points`: delta-encoded microdegrees. The first pair is absolute, each later pair is the difference from the previous point; add them up to decode.

### A name shard

```json
{"fields":["id","name","kind","country","lat","lon"],"formatVersion":1,"venues":[
["w100059991","Lignano Circuit","karting","IT",45732208,13073091]
]}
```

Countries are never split across shards; a new shard starts once one passes about 1 MB.

## How venues are made

Per country (the area of the boundary relation tagged `ISO3166-1=<code>`):

1. **Ways**: every `highway=raceway` way with its tags. Ways whose every `sport` value is a model or bicycle sport (`rc_car`, `model`, `cycling`, `mtb`, `bmx`, …) are skipped.
2. **Grouping**: two ways are one venue when they share a node, come within **150 m** of each other, lie in the same named sport area, or belong to the same circuit relation. The 150 m was measured on Italy: the parts of one facility (proving grounds, motocross tracks drawn in pieces, a kart track beside its circuit) were 75 to 130 m apart, separate facilities further than 300 m.
3. **Id**: `w` + the lowest OSM way id among the venue's ways. OSM never reuses ids and a split way keeps its id on one part, so the id survives ordinary edits; it changes when that way is deleted or when two venues merge or part.
4. **Name**, first found: the named area holding most of the venue's length (`leisure=sports_centre|stadium|track` or any `landuse`, with `sport` containing `motor`, `karting`, `motocross` or `speedway`); a `type=circuit` or `route=raceway|circuit` relation; a way name that reads like a facility ("Autodromo …", "… Karting"); the longest-named way. Pit lane and paddock names never name a venue. Model car tracks recognised by name are dropped.
5. **Kind**: `sport` of the ways weighted by length (`motor`, `karting`, `motocross`; `speedway` is `other`; `enduro`, `supermoto` are motocross; `autocross`, `rallycross` motor); else the area's or relation's `sport`; else name words (kart, motocross, autodromo, circuit…); else motocross when most of the length is unpaved; else `other`.
6. **Dropped**: unnamed venues shorter than **250 m**.
7. **Simplified**: Douglas-Peucker at **1 m**, endpoints kept.
8. **Start/finish**: nodes tagged `raceway=start-finish|start|finish` (and the rare spellings `start/finish`, `start;finish`, `start-finish;start`, `startline`) that lie on a venue's way or within 30 m of it, plus a circuit relation's `start` member.

A venue on a border, or in a territory with its own code, can come from two countries; the one with the more specific boundary (higher `admin_level`) keeps it.

### Tags, verified

Checked on [taginfo](https://taginfo.openstreetmap.org) and the wiki on 2026-11-28:

- [`highway=raceway`](https://wiki.openstreetmap.org/wiki/Tag:highway%3Draceway): 46,102 ways, de facto. 85% carry `sport`: `motor` 19,721, `motocross` 9,238, `karting` 8,357.
- `raceway=*` on nodes, documented on that page for start and finish: `start-finish` 348 nodes, `start` 147, `finish` 97.
- [`type=circuit`](https://wiki.openstreetmap.org/wiki/Relations/Proposed/Circuit) (draft proposal): 221 relations; `route=raceway` 14.
- Enclosing areas: `leisure=sports_centre` with `sport=motor` 1,591, `karting` 1,453, `motocross` 1,152, as the raceway wiki page recommends for the whole facility.

Assumed, not measured: that `landuse=*` areas with a motor `sport` are facilities, and the word lists used for names.

Not used: `highway=raceway` on relations and `area:highway=raceway` (surface outlines that would duplicate the ways), circuits on public roads that are not `highway=raceway`.

## Overpass etiquette

Following the [Overpass commons](https://dev.overpass-api.de/overpass-doc/en/preface/commons.html):

- One request per country, one request at a time, about 250 requests a month in all, well under the guideline of 10,000 requests and 1 GB a day.
- A descriptive `User-Agent` naming this repository.
- Before each request the `/api/status` page is read and the generator waits for a free slot.
- 10 s pause after every request; on 429, 502, 504 or a timeout remark, exponential back-off from 30 s to 10 min, up to 8 attempts, alternating between the configured instances (`overpass-api.de`, then `overpass.private.coffee`; override with `OVERPASS_URL`, comma-separated).
- A country that fails keeps its published venues; the run reports it and goes on.

## Running locally

Node 26 or newer, no dependencies (TypeScript runs through Node's type stripping).

```sh
npm test                               # unit tests
node src/cli.ts build --region IT      # fetch one or more countries (IT,MT) and rewrite the files
node src/cli.ts build                  # every country in regions.json (hours; leave it to the Action)
node src/cli.ts build --resume         # continue a run: countries already fetched are not asked again
node src/cli.ts build --no-fetch       # rebuild from the responses cached in .cache/raw
node src/cli.ts countries              # refresh regions.json
```

Responses are cached in `.cache/raw/` (ignored by git). A run without `--resume` forgets the cache for the countries it fetches. Countries not fetched keep the venues already in `tiles/`.

## The Action

`.github/workflows/build.yml` runs on the 3rd of every month and on manual dispatch (with an optional comma-separated `region`). It runs the tests, the generator, and commits `index.json`, `tiles/` and `names/` with the default `GITHUB_TOKEN` only when something changed.
