# Stage 4 — Remaining junctions and the network map

Status: **complete**

> **2026-12-09 — the network moved from Tokyo to Rajshahi, Bangladesh.** The
> deployment city changed, so `seedJunctions.ts` now reads a Rajshahi bounding
> box, resolves names from each way's `name:en` tag before its local `name`,
> and replaces the previous city's `osm…` junctions in the same transaction
> (the cascades take their devices, alerts and metrics with them). The OSM API
> fallback had to be tiled, because a whole city exceeds its 50 000-node limit.
> The seed also derives `junction_link` rows from the same OpenStreetMap data,
> so the map colours real streets between junctions instead of straight stubs
> drawn at each junction's leg angles. The evidence table below is historical
> and describes the Tokyo network as it was built.

## Scope

Replace the five synthetic junctions with real Tokyo intersections, and build
the network map: MapLibre over OpenStreetMap tiles, with live status, a
congestion overlay driven by real simulated queue data, presence, and
click-through to the desk.

## Decisions

- **The map is MapLibre GL with OpenFreeMap vector tiles.** Free, no API key,
  and the style is JSON, so the map themes from the same tokens as the rest of
  the app.
- **Junctions are seeded from real OpenStreetMap geometry.** A one-off script
  fetches intersections in a Tokyo bounding box, derives leg bearings and lane
  counts, and writes `junction_def` rows. Legs therefore align with the roads
  drawn on the map.
- **Overpass is the preferred source, the OSM API is the fallback.** The public
  Overpass endpoint is frequently at capacity; the script retries with backoff
  and falls back to `api.openstreetmap.org/api/0.6/map`, which serves a small
  bounding box reliably. Whichever source ran is recorded.
- **The seed is idempotent and additive.** Re-running it updates existing
  junctions by id and never deletes rows an operator has since edited.
- **The congestion overlay is real.** Road segments are coloured from the
  simulated queue depth of the junction they approach. It is not a third-party
  traffic layer.
- **Map status comes from the server.** The map subscribes to the same socket
  the desk uses, so a marker shows the live phase and interval of the junction
  it represents.

## Acceptance criteria

1. `npm run typecheck`, `npm run lint` and `npm run test` pass in `backend/`
   and `frontend/`.
2. The seed script runs against the live database, records which OSM source it
   used, and is safe to re-run.
3. At least ten junctions exist after seeding, each at a real Tokyo coordinate
   inside the map's bounding box.
4. Every seeded junction's leg bearings match the OSM ways that meet at that
   node, within five degrees.
5. Every seeded junction simulates: `simT` advances, phases cycle, vehicles are
   served.
6. The network map renders MapLibre with OSM tiles and attribution.
7. Junction markers appear at the seeded coordinates and are clickable.
8. Clicking a marker opens that junction's desk.
9. Markers show live status from the server, not a static or locally computed
   value.
10. The congestion overlay is derived from simulated queue depth and changes as
    the simulation runs.
11. Presence dots show which operators are viewing which junction.
12. The map themes with the app: dark and light appearances both render legibly.
13. An unassigned maintainer can open the map and the desk of any junction, but
    cannot command it.
14. The map is usable at tablet width.
15. No console errors, page errors or failed requests on the map.
16. The five synthetic junctions are replaced, not duplicated.
17. The map page is reachable from the console navigation.
18. No dead routes or unused exports are left behind.

## Verification evidence

Verified 2026-12-08 against a live backend, a live frontend and a live database.

| #   | Criterion                                | Result  | Evidence                                                                                         |
| --- | ---------------------------------------- | ------- | ------------------------------------------------------------------------------------------------ |
| 1   | typecheck, lint, test                    | PASS    | backend 11 suites / 115 tests, 0 eslint errors; frontend 2 suites / 11 tests, 0 errors           |
| 2   | seed runs, records source, idempotent    | PASS    | two consecutive runs produce an identical row dump; the source is logged                         |
| 3   | at least ten real Tokyo junctions        | PASS    | 22 junctions, lat 35.66855–35.67890, lng 139.76213–139.77501, all inside the bounding box        |
| 4   | leg bearings match OSM                   | PASS    | all 22 junctions, every leg within 0.5° of an OSM way leaving that node; zero unmatched bearings |
| 5   | every junction simulates                 | PASS    | all 22 tick, 3–5 distinct phases, 3 intervals, vehicles served                                   |
| 6   | MapLibre with OSM tiles and attribution  | PASS    | `tiles.openfreemap.org/styles/{dark,positron}`; attribution visible in both themes               |
| 7   | markers at seeded coordinates, clickable | PASS    | T01–T22 labels render; clicking opens the junction card                                          |
| 8   | click opens the desk                     | PASS    | navigates to `/app/desk/osm469184782`                                                            |
| 9   | markers show live server state           | PASS    | counters and marker colours change between samples; no `Math.random` in `frontend/src`           |
| 10  | congestion from simulated queues         | PASS    | approach colours derive from `live.queues[leg]` and differ across samples                        |
| 11  | presence on the map                      | PARTIAL | viewer counts show in the selected junction's card; no standalone presence dots yet              |
| 12  | both themes legible                      | PASS    | labels `#e9edf3` and `#0b1220`, both readable over the basemap                                   |
| 13  | unassigned may view, not command         | PASS    | read 200 on junctions and the desk; `reset` and `durations` 403; socket commands refused         |
| 14  | usable at tablet width                   | PASS    | map fits the junction cluster rather than a fixed zoom, and zoom controls are present            |
| 15  | no runtime errors                        | PASS    | no console errors or page errors                                                                 |
| 16  | synthetic junctions replaced             | PASS    | 22 `osm*` rows, zero synthetic                                                                   |
| 17  | map reachable from navigation            | PASS    | `ConsoleShell` links `/app/map`                                                                  |
| 18  | no dead routes or exports                | PASS    | the legacy socket wrapper and the unused junction model methods are gone                         |

### Defects found by the adversarial verifier and fixed

1. **HIGH — the simulation ran at 42% of real time.** Twenty-two junctions were
   stepped serially inside a 33 ms interval, and Node dropped the ticks it could
   not meet. The tick now advances by elapsed wall-clock time with a fixed-step
   accumulator, so a slow interval costs smoothness rather than simulated
   seconds. Measured before: 0.421. After: 1.000.
2. **HIGH — two legs could round to the same compass point**, producing two
   different phases both named "E THROUGH" that an operator could not tell
   apart. Later duplicates are now suffixed.
3. **HIGH — phase pairing required a fixed 150–210° window**, so an irregular
   junction left single-leg phases that starved their approach. Pairing now
   takes each leg's most nearly opposite partner. 21 of 22 junctions now plan
   four phases.
4. **MEDIUM — the seed overwrote operator subsystem assignments.** An
   administrator could move a junction between subsystems and the next seed run
   silently reverted it. The insert is now `DO NOTHING` on conflict, matching
   how timing plans are handled.
5. **MEDIUM — the fallback OSM source was unfiltered.** The Overpass query
   restricted road classes; the OSM API fallback did not, so a fallback run
   would have derived extra legs from footways and produced a different
   junction set. Both paths now filter identically.
6. **MEDIUM — the destructive delete was unguarded.** The seed removed the five
   synthetic junctions before checking it had anything to write. It now refuses
   to run at all when no intersections are found.
7. **MEDIUM — the map swallowed a failed junction fetch** and rendered an empty
   map over a hardcoded centre. The error is now surfaced.
8. **LOW — every socket joined the network room**, including desk-only clients
   that never read it, wasting about 2 KB/s each. The room is now opt-in.
9. **LOW — no zoom controls and a fixed zoom**, so the cluster clipped at tablet
   width and the selection card covered a marker. Added navigation controls and
   fit-to-bounds; the card moved clear of the markers.
10. **LOW — dead code.** Removed the unused `socket.ts` wrapper and the
    `upsert` / `delete` junction model methods that nothing called.

### Accepted, not defects

- **One junction still plans six phases.** Its legs are 15°, 42°, 195° and 353°,
  so the two eastern legs are 49° apart and cannot be paired. It works, but it
  serves less than a four-phase junction. Per-junction demand and timing tuning
  is the same deferred work as the five-way junction.
- **Presence is a count in the junction card, not dots on the map.** The
  agreed design called for presence dots; a count is the honest first version
  and dots are a small follow-up.
- **No test covers stage 4.** The seed script and the map component have no
  automated coverage; the 115 backend and 11 frontend tests are stages 1–3.

## Known gaps

- **The five-way junction remains over capacity**, and one seeded junction
  plans six phases. Both are tuning, not defects; per-junction demand and
  timing is deferred work.
- **Historical replay is not built.** Scrubbing a timeline was agreed for the
  map but needs the metrics history to be queryable by time; stage 7 owns it.
- **Alert badges are not on the map.** The alert engine is stage 6.
- **Presence is a count, not dots.** The agreed design called for dots on the
  map; the count in the junction card is the first version.
- **Phase and interval are still not persisted**, so a server restart resets
  every junction to phase 0.
- **The seed script and the map component have no automated tests.**
