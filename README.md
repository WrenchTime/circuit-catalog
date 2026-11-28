# circuit-catalog

Race tracks of the world from OpenStreetMap: car and motorcycle circuits, karting tracks, motocross and dirt tracks, grouped into venues and cut into small geographic tiles, one folder per country. The [WrenchTime](https://github.com/WrenchTime) app downloads the tiles it needs over HTTPS to recognise a track by position and draw it before the first lap. Nothing here is bundled in the app.

The files are regenerated every month by a GitHub Action from the OpenStreetMap extracts published by [Geofabrik](https://download.geofabrik.de/), filtered with [osmium](https://osmcode.org/osmium-tool/). They are generated, never edited by hand.

## Licence and attribution

**Data** (`countries.json` and the country folders): Circuit catalog © WrenchTime by MNCS Technologies. Contains data © OpenStreetMap contributors, available under the [Open Database License 1.0](https://opendatacommons.org/licenses/odbl/1-0/). See <https://www.openstreetmap.org/copyright>. The data is under the ODbL 1.0 only, with no further condition. Anyone showing this data must credit "© OpenStreetMap contributors" and keep derived databases under the ODbL.

**Code** (`src/`, `test/`, `.github/`, `package.json`): MIT, Copyright (c) 2026 WrenchTime by MNCS Technologies. Anyone reusing the code keeps that notice, as the MIT License requires. Both notices are in [LICENSE](LICENSE).

### How to cite

- **Redistributing the database**, whole or adapted: keep the copyright notices intact, as the ODbL requires. The notice travels in `countries.json` and every country's `index.json` (`attribution`) and in [LICENSE](LICENSE):

  > Circuit catalog © WrenchTime by MNCS Technologies. Contains data © OpenStreetMap contributors, available under the Open Database License 1.0.

- **Using the data in a product** (an app, a map, a report): "© OpenStreetMap contributors" is required. We would also appreciate a mention of "WrenchTime by MNCS Technologies" beside it. That is a request, not a condition of the licence.

No data from any other source enters this repository: no vendor track databases, no other datasets, and no start/finish lines placed by app users.

## Files

Fetch from `https://raw.githubusercontent.com/WrenchTime/circuit-catalog/main/<path>`. GitHub serves them gzip-compressed.

| Path | Contents |
| --- | --- |
| `countries.json` | Every country published: its bounding box, venue count, build date and the hash of its index. |
| `<CC>/index.json` | One country (ISO 3166-1 alpha-2 code): its tiles with venue counts and hashes, its name index. |
| `<CC>/tiles/<lat>_<lon>.json` | That country's venues whose centre falls in that 1 degree cell, one venue per line. |
| `<CC>/names.json` | Compact name index for search: the country's named venues. |
| `regions.json` | Configuration, not read by the app: each country's Geofabrik extracts and whether it is built. |

A country folder is self-contained: it can be read, downloaded or deleted without looking at another one. All coordinates are integer **microdegrees** (degrees × 10^6, WGS84), `[lat, lon]`. All lengths are metres. Keys and lists are sorted. Every file carries `formatVersion` (currently `2`); a reader must ignore files whose version is newer than it knows.

### Finding the tracks near a position

1. Read `countries.json` and keep the countries whose `bbox` holds the position (widened by the search radius).
2. For each, read `<CC>/index.json` and fetch the tiles of the position's cell and its eight neighbours that appear in `tiles`.
3. Refetch a cached country index when its `hash` in `countries.json` changes, and a cached tile or `names.json` when its `hash` in the country index changes.

### Grid

A tile is a 1 × 1 degree cell named after its south-west corner: `floor(lat)_floor(lon)`, for example `45_9` for Monza (45.62, 9.29) and `-34_-59` for a point at (-33.9, -58.4). A venue lives in exactly one tile, the one holding its centre, even when its bounds cross into the next cell; look in the neighbouring tiles too when searching near an edge. Two countries can both have a tile with the same name, each with its own venues.

The size comes from the Italy run, one of the denser countries: with 2 degree cells the largest tile was 121 KB, with 1 degree it is 59 KB (21 KB gzipped) and most are under 30 KB.

### `countries.json`

```json
{
  "formatVersion": 2,
  "attribution": "Circuit catalog © WrenchTime by MNCS Technologies. Contains data © OpenStreetMap contributors, available under the Open Database License 1.0.",
  "license": "ODbL-1.0",
  "licenseUrl": "https://www.openstreetmap.org/copyright",
  "tileDegrees": 1,
  "countries": [
    { "code": "IT", "bbox": [36761040, 6958381, 46437283, 18475706], "venues": 719, "buildDate": "2026-11-28", "hash": "945a…" }
  ]
}
```

`bbox` is `[minLat, minLon, maxLat, maxLon]` of the country's venues, or `null` when it has none. `hash` is the first 16 hex digits of the SHA-256 of `<CC>/index.json`. The file has no date of its own: it changes only when a country does.

### `<CC>/index.json`

```json
{
  "formatVersion": 2,
  "country": "IT",
  "buildDate": "2026-11-28",
  "attribution": "Circuit catalog © WrenchTime by MNCS Technologies. Contains data © OpenStreetMap contributors, available under the Open Database License 1.0.",
  "license": "ODbL-1.0",
  "licenseUrl": "https://www.openstreetmap.org/copyright",
  "tileDegrees": 1,
  "venues": 719,
  "bbox": [36761040, 6958381, 46437283, 18475706],
  "tiles": { "45_9": { "venues": 34, "hash": "c60a…", "bytes": 41168 } },
  "names": { "venues": 310, "hash": "b304…", "bytes": 21204 }
}
```

`hash` is the first 16 hex digits of the SHA-256 of the file's bytes. `buildDate` moves only when some other content of the country changed; a rebuild with no change is byte-identical.

### A tile

```json
{"formatVersion":2,"tile":"45_9","venues":[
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

### `<CC>/names.json`

```json
{"fields":["id","name","kind","lat","lon"],"formatVersion":2,"venues":[
["w100059991","Lignano Circuit","karting",45732208,13073091]
]}
```

## How venues are made

From everything the country's extracts hold, so a facility on a border is grouped whole:

1. **Ways**: every `highway=raceway` way with its tags. Ways whose every `sport` value is a model or bicycle sport (`rc_car`, `model`, `cycling`, `mtb`, `bmx`, …) are skipped.
2. **Grouping**: two ways are one venue when they share a node, come within **150 m** of each other, lie in the same named sport area, or belong to the same circuit relation. The 150 m was measured on Italy: the parts of one facility (proving grounds, motocross tracks drawn in pieces, a kart track beside its circuit) were 75 to 130 m apart, separate facilities further than 300 m.
3. **Id**: `w` + the lowest OSM way id among the venue's ways. OSM never reuses ids and a split way keeps its id on one part, so the id survives ordinary edits; it changes when that way is deleted or when two venues merge or part.
4. **Name**, first found: the named area holding most of the venue's length (`leisure=sports_centre|stadium|track` or any `landuse`, with `sport` containing `motor`, `karting`, `motocross` or `speedway`); a `type=circuit` or `route=raceway|circuit` relation; a way name that reads like a facility ("Autodromo …", "… Karting"); the longest-named way. Pit lane and paddock names never name a venue. Model car tracks recognised by name are dropped.
5. **Kind**: `sport` of the ways weighted by length (`motor`, `karting`, `motocross`; `speedway` is `other`; `enduro`, `supermoto` are motocross; `autocross`, `rallycross` motor); else the area's or relation's `sport`; else name words (kart, motocross, autodromo, circuit…); else motocross when most of the length is unpaved; else `other`.
6. **Dropped**: unnamed venues shorter than **250 m**.
7. **Simplified**: Douglas-Peucker at **1 m**, endpoints kept.
8. **Start/finish**: nodes tagged `raceway=start-finish|start|finish` (and the rare spellings `start/finish`, `start;finish`, `start-finish;start`, `startline`) that lie on a venue's way or within 30 m of it, plus a circuit relation's `start` member.

Then each venue goes to one country, the one whose national boundary holds its centre (see "One venue, one country").

### Tags, verified

Checked on [taginfo](https://taginfo.openstreetmap.org) and the wiki on 2026-11-28:

- [`highway=raceway`](https://wiki.openstreetmap.org/wiki/Tag:highway%3Draceway): 46,102 ways, de facto. 85% carry `sport`: `motor` 19,721, `motocross` 9,238, `karting` 8,357.
- `raceway=*` on nodes, documented on that page for start and finish: `start-finish` 348 nodes, `start` 147, `finish` 97.
- [`type=circuit`](https://wiki.openstreetmap.org/wiki/Relations/Proposed/Circuit) (draft proposal): 221 relations; `route=raceway` 14.
- Enclosing areas: `leisure=sports_centre` with `sport=motor` 1,591, `karting` 1,453, `motocross` 1,152, as the raceway wiki page recommends for the whole facility.

Assumed, not measured: that `landuse=*` areas with a motor `sport` are facilities, and the word lists used for names.

Not used: `highway=raceway` on relations and `area:highway=raceway` (surface outlines that would duplicate the ways), circuits on public roads that are not `highway=raceway`.

### One venue, one country

Extracts overlap at borders, and Geofabrik includes a little of each neighbour. A venue belongs to the country whose national boundary contains its centre; a venue outside the job's country is dropped, as the neighbour's own job owns it.

- **The boundary** is the relation tagged `boundary=administrative` with `ISO3166-1=<code>` (or `ISO3166-1:alpha2`), the one with the lowest `admin_level` (2 for a country), taken from the extract itself. Its member ways are joined into rings by their end points, and a point is inside by the even-odd rule over every ring, so an enclave (San Marino and the Vatican inside Italy) is outside the country around it and an exclave (Campione d'Italia) inside its own.
- **A boundary cut by the extract**: Geofabrik keeps ways and multipolygon relations that cross an extract's edge complete, but not boundary relations (osmium's smart strategy completes `type=multipolygon` only), so the part of an outline outside the extract, usually its maritime line at sea, can be missing. The open chains are then closed greedily, each end joined to the nearest open end by a straight line; the run log says how many gaps were bridged and the longest. Right for venues on land well inside, approximate on a coast near such a gap.
- **Sea borders** follow the boundary as mapped: a country drawn with its territorial waters keeps its islands and piers, one drawn along the coastline loses a venue whose centre lies offshore.
- **Neighbours**: another country's boundary competes for a venue only when it is complete in the data; a partial one, closed by a straight line, could cut into the job's country. Where two usable boundaries claim one point, a complete outline beats a bridged one, then the higher `admin_level` wins (a territory with its own code), then the lower code.
- A country with no boundary in its extracts fails and keeps its published folder.

## Source: Geofabrik extracts

OpenStreetMap data comes from the free extracts published by [Geofabrik GmbH](https://www.geofabrik.de/), which we thank for the service. Their pages ([download server](https://download.geofabrik.de/), [technical information](https://download.geofabrik.de/technical.html), [data downloads](https://www.geofabrik.de/data/download.html), read on 2026-11-28) state the data is OpenStreetMap's under the ODbL 1.0 and that OpenStreetMap must be acknowledged as the source; they set no explicit rule for automated downloads. The generator stays light anyway:

- One extract at a time per job, one connection, at most two jobs at once, a descriptive `User-Agent` naming this repository.
- Each download is checked against the `.md5` Geofabrik publishes beside it, retried at most twice, and deleted as soon as osmium has filtered it.
- Countries that share an extract are built in one job, so the extract is downloaded once per run; the run is monthly, while the extracts change daily.

### Extraction

For each extract (`src/geofabrik.ts`):

```sh
osmium tags-filter --overwrite -o <name>.osm.pbf <extract>.osm.pbf \
  w/highway=raceway n/raceway wr/sport=*motor wr/sport=*karting wr/sport=*motocross wr/sport=*speedway \
  r/type=circuit r/route=raceway,circuit r/ISO3166-1 r/ISO3166-1:alpha2
osmium cat --overwrite -f opl,add_metadata=false -o <name>.opl <name>.osm.pbf
```

`tags-filter` ORs single-tag expressions (a leading `*` is a substring match) and adds what matching objects reference: the nodes of ways, and the members of relations with the nodes of their member ways, which is what gives a boundary its geometry ([osmium-tags-filter](https://docs.osmcode.org/osmium/latest/osmium-tags-filter.html)). The expressions are therefore wider than what the generator wants, and `src/opl.ts` narrows them to exactly the objects of the earlier Overpass query (raceway ways, start/finish nodes, named sport areas, circuit relations) plus the national boundaries. [OPL](https://osmcode.org/opl-file-format/) is osmium's line-based text format, one object per line; `src/opl.ts` reads it into the element shape `src/venues.ts` consumes.

### `regions.json`

```json
{ "code": "IT", "name": "Italy", "extracts": ["europe/italy/italy-latest.osm.pbf"], "enabled": true }
```

`extracts` are paths under `https://download.geofabrik.de/`, taken from Geofabrik's [machine-readable index](https://download.geofabrik.de/index-v1.json), whose `iso3166-1:alpha2` sits on the smallest extract that mostly contains each country.

- A country can need several extracts: list them all (a country too large for a runner can be split into its regional extracts by hand); they are merged by OSM id.
- One extract can hold several countries (Geofabrik bundles the GCC states, Haiti and the Dominican Republic, and others): they share its path and run in one job. San Marino and the Vatican have no extract of their own and point to Italy's.
- A country with no extract (`[]`) cannot be built until one is set.
- **To enable a country**, set `"enabled": true` and commit; the next run builds it. `node src/cli.ts regions` refreshes the file from Geofabrik's index, adding new codes, never overwriting an extract list already set and keeping `enabled`.

## Running locally

Node 26 or newer, no dependencies (TypeScript runs through Node's type stripping). A real build needs `osmium` on the path.

```sh
npm test                                            # unit tests
node src/cli.ts build --countries IT                # download, filter and write IT/ (needs osmium)
node src/cli.ts build --from-cache --countries IT,MT,SM   # rebuild from the version 1 Overpass answers in .cache/raw
node src/cli.ts index                               # rewrite countries.json from the country folders
node src/cli.ts plan --countries IT,SM,MT           # the workflow's job matrix
node src/cli.ts regions                             # refresh regions.json from Geofabrik
```

`--from-cache` reads `.cache/raw/<CC>.json` (ignored by git) through the same grouping, assignment and output code; with the boundary relations saved as OSM API `relation/<id>/full.json` files in `.cache/raw/boundaries/` it assigns by boundary, without them each venue keeps the country its answer was asked for. `--out <dir>` writes the country folders elsewhere (the Action uses `dist/`); without it `countries.json` is rewritten too. A run logs counts at each stage: OSM objects after filtering, selected objects, each boundary (ways, missing ways, rings, gaps bridged), venues by country, files changed.

## The Action

`.github/workflows/build.yml` runs on the 3rd of every month and on manual dispatch, with an optional comma-separated `countries` (default: the enabled ones).

1. **plan**: runs the tests and groups the countries into jobs, one per set of countries sharing an extract.
2. **build**, a matrix job per group, at most two at once: installs `osmium-tool` with apt, builds its countries into `dist/`, uploads them as an artifact, and uploads the filtered `.osm.pbf` files for debugging (kept 7 days). A failed country fails its job and writes nothing, so its folder stays as it was; the others go on.
3. **publish**: replaces the folders that came back, rewrites `countries.json`, and commits once with the default `GITHUB_TOKEN`, only when something changed.
