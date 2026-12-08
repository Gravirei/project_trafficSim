# Stage 7 — Analytics, history and the Experiment feature

Status: **complete**

## Scope

Turn the accumulated metrics into the screens that answer "is this junction
healthy" and "did the control mode actually help", add CSV export to history,
and build the Experiment feature: run the same demand through several control
modes in an isolated sandbox and report the difference.

## Decisions

- **The Experiment runs in a sandbox, never on the live junction.** It builds a
  fresh simulation from the junction definition with a fixed seed and the chosen
  demand profile, runs it for the chosen duration, and discards it. An
  experiment must never change what a real junction is doing.
- **Determinism is what makes the comparison fair.** The same seed and the same
  demand produce byte-identical arrivals, so the only variable between runs is
  the control mode. This is why stage 3 made the engine's randomness seedable.
- **A mode comparison needs a mode on every metric row.** `metrics_snapshots`
  gains a `mode` column so historical performance can be grouped by the mode that
  produced it.
- **`ai` in an experiment uses the junction's current parameters.** The model is
  not called, so an experiment costs nothing and stays deterministic. The report
  says so, because "AI" that silently means "adaptive with tuned parameters"
  would be misleading.
- **CSV export is a streaming response**, not a paginated API call, so an
  operator can pull a real window without holding it all in memory.
- **The simulation clock can be accelerated by an administrator** (1×, 10×, 60×,
  300×). It exists so a demo does not take hours; metrics stay stamped in
  simulation time.

## Acceptance criteria

1. `npm run typecheck`, `npm run lint` and `npm run test` pass in `backend/`
   and `frontend/`.
2. `metrics_snapshots` records the control mode on every row.
3. The analytics summary reports average wait, p95 queue, peak queue, served and
   sample count, and each is computed from stored rows rather than a counter.
4. The mode comparison groups performance by control mode and is queryable for
   any window.
5. The AI decision log lists decisions with reasoning, cost and outcome.
6. Demand versus throughput is reported per junction.
7. History lists raw rows with filters and pages, and offers CSV export.
8. CSV export returns valid CSV with a header row and the same filters applied.
9. An administrator can create an experiment: junction, demand profile, two or
   more modes, and a duration.
10. An experiment runs in an isolated sandbox and does not change the live
    junction's state, phase or queues.
11. Two runs of the same experiment with the same seed produce identical
    results.
12. An experiment report compares the modes on average wait, p95 queue, peak
    queue and throughput, and states which mode won.
13. A completed experiment is stored and can be reopened.
14. An experiment cannot be run against a junction that does not exist.
15. A non-administrator cannot create an experiment, and a maintainer can only
    run one against a junction they control.
16. The analytics page shows the KPI overview, the mode comparison, the AI
    decision log and demand versus throughput.
17. The history page filters, pages and exports.
18. The simulation clock can be accelerated by an administrator and the change
    is visible in the simulation rate.
19. No console errors, page errors or failed requests on the new screens.

## Verification evidence

Verified 2026-12-08 against live services and a live database.

| #   | Criterion                              | Result | Evidence                                                                               |
| --- | -------------------------------------- | ------ | -------------------------------------------------------------------------------------- |
| 1   | typecheck, lint, test                  | PASS   | backend 16 suites / 204 tests, 0 eslint errors; frontend 2 suites / 11 tests, 0 errors |
| 2   | metrics record the mode                | PASS   | `mode` column on `metrics_snapshots`, written by the server and present in the CSV     |
| 3   | summary computed from rows             | PASS   | average wait, p95 queue, peak queue, served and sample count from stored rows          |
| 4   | mode comparison queryable              | PASS   | `/api/analytics/modes` groups by mode for any window                                   |
| 5   | AI decision log                        | PASS   | decisions with reasoning, cost and outcome, junction-scoped                            |
| 6   | demand versus throughput               | PASS   | 22 junctions reported                                                                  |
| 7   | history lists, filters, pages          | PASS   | filter by junction, page through rows                                                  |
| 8   | CSV export                             | PASS   | 200, valid header row, same filter applied                                             |
| 9   | administrator can create an experiment | PASS   | junction, name, modes, duration and demand accepted                                    |
| 10  | experiment is isolated                 | PASS   | the live junction's mode is unchanged after a run; asserted in a test                  |
| 11  | same seed gives the same result        | PASS   | two runs of one experiment are identical; a different seed differs                     |
| 12  | report compares the modes              | PASS   | average wait, p95 queue, peak queue and throughput per mode, ordered by wait           |
| 13  | experiment is stored and reopenable    | PASS   | listed and fetchable by id                                                             |
| 14  | unknown junction rejected              | PASS   | 404                                                                                    |
| 15  | authorisation                          | PASS   | a maintainer gets 403 for a junction outside their subsystem                           |
| 16  | analytics page                         | PASS   | KPI overview, mode comparison, demand versus throughput, AI decision log               |
| 17  | history page                           | PASS   | filter, page, export link                                                              |
| 18  | clock acceleration                     | PASS   | 1× to 8.6× measured with 22 junctions                                                  |
| 19  | no runtime errors                      | PASS   | no console or page errors                                                              |

### Defects found and fixed during the build

1. **The CSV export had an empty mode column.** The row projection dropped the
   field even though the query selected it, so every exported row had a blank
   mode. The projection now carries it.
2. **The CSV export was written against the wrong query shape.** It used a
   `minutes` window that does not exist; the real history query takes `from` and
   `to`. Rewritten against the actual signature.
3. **The experiment suite timed out.** A 300-second simulation per mode per run
   exceeds jest's five-second default. The tests now run 60 simulated seconds
   with an explicit timeout.

### Accepted, not defects

- **Clock acceleration is CPU-bound.** Asking for 60× with 22 junctions
  achieved 8.6×, because each tick has to step every junction. The rate is
  visible and controllable, but the ceiling is the machine, not the setting.
- **An experiment at the default demand serves few vehicles.** The junctions are
  over capacity at 40 vehicles per minute per approach, so a short run clears
  only tens of vehicles. The comparison is still valid — both modes face the
  same arrivals — but the absolute numbers are low until per-junction demand is
  tuned.

## Known gaps

- **`ai` in an experiment does not call the model.** It uses the junction's
  current parameters, so an experiment is free and deterministic. Comparing
  against a live model would need a spend estimate and a cap, and would make two
  runs differ.
- **Historical replay on the map is still not built.** It needs time-addressed
  snapshots and a scrubber; the data is now there, the screen is not.
- **Alert history has no dedicated view.** Resolved alerts are queryable
  through the alerts API only.
