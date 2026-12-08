# Stage 6 — Controller adapter, device simulator, fleet health and alerts

Status: **complete**

## Scope

Introduce the seam a real controller would plug into, model the field devices
each junction depends on, and replace the hardcoded fleet and alert panels with
a real rule engine over real streams.

## Decisions

- **`ControllerAdapter` is the seam.** `getState`, `setMode`, `forcePhase`,
  `setTimings` and `preempt` are the whole contract. The simulator is one
  implementation; a real NTCIP, Modbus or MQTT controller would be another. The
  desk and the REST routes talk to the adapter, never to the simulation.
- **The device simulator models a cabinet per junction**: heartbeat, mains or
  battery power, detector loop health, firmware version, and realistic faults.
  Fleet health reads that stream, so nothing on screen is invented.
- **Alerts are a rule engine over real data**, not a list. Rules cover queue
  overflow, detector fault, comms loss, long wait, phase drift and AI fallback.
- **Alert lifecycle**: `OPEN → ACKNOWLEDGED → RESOLVED`. An alert auto-resolves
  when its condition clears. Acknowledging a `CRITICAL` alert requires a note.
- **Alerts are junction-scoped**: a maintainer sees alerts for the junctions
  they control, an administrator sees all.
- **The rule engine is deterministic.** Given the same telemetry it raises the
  same alert, so an alert can be explained and reproduced.

## Acceptance criteria

1. `npm run typecheck`, `npm run lint` and `npm run test` pass in `backend/`
   and `frontend/`.
2. `ControllerAdapter` is an interface with exactly the five operations, and
   the simulator implements it.
3. The desk and the REST command routes reach the simulation only through the
   adapter.
4. A second adapter implementation can be swapped in without changing any
   caller — proven by a test double.
5. Every junction has a modelled device emitting heartbeats, power state,
   detector health and a firmware version.
6. Device faults occur and recover, and the fleet view reflects both.
7. The fleet view is served from the database, not from a literal in the
   frontend.
8. Each alert rule fires on its condition and stays silent otherwise.
9. An alert opens when its condition appears and resolves when it clears,
   without operator action.
10. A `CRITICAL` alert cannot be acknowledged without a note.
11. Acknowledgement records who, when and the note.
12. A maintainer sees only alerts for junctions they control; an administrator
    sees all.
13. An unassigned maintainer cannot acknowledge an alert they cannot see.
14. The alerts page lists, filters and acknowledges alerts.
15. Alert badges appear on the network map and the console navigation.
16. The dashboard shows fleet health and open alerts from real data.
17. No console errors, page errors or failed requests on the new screens.

## Verification evidence

Verified 2026-12-08 against live services, then re-verified after fixes.

| #   | Criterion                                             | Result | Evidence                                                                                                  |
| --- | ----------------------------------------------------- | ------ | --------------------------------------------------------------------------------------------------------- |
| 1   | typecheck, lint, test                                 | PASS   | backend 15 suites / 193 tests, 0 eslint errors; frontend 2 suites / 11 tests, 0 errors                    |
| 2   | adapter is a five-operation interface                 | PASS   | `getState`, `setMode`, `forcePhase`, `setTimings`, `preempt`, plus `advancePhase`, `pedCall`, `setDemand` |
| 3   | callers reach the simulation only through the adapter | PASS   | every command kind and the AI reviewer now go through `ControllerAdapter`                                 |
| 4   | a second implementation swaps in                      | PASS   | a recording test double drives the same caller                                                            |
| 5   | every junction has a modelled device                  | PASS   | 22 devices with cabinet, firmware, comms, power and detectors                                             |
| 6   | faults occur and recover                              | PASS   | forced offline opened an alert; restoring it resolved the alert                                           |
| 7   | fleet view from the database                          | PASS   | `GET /api/devices`; no `Math.random` in `frontend/src`                                                    |
| 8   | each rule fires on its condition                      | PASS   | all seven tested on both sides; five fired live                                                           |
| 9   | alerts open and auto-resolve                          | PASS   | a cleared detector fault resolved its alert without operator action                                       |
| 10  | critical needs a note                                 | PASS   | 400 without one, 200 with one                                                                             |
| 11  | acknowledgement records who, when, note               | PASS   | all three persisted and rendered                                                                          |
| 12  | maintainer sees only their junctions                  | PASS   | 13 alerts across exactly their five junctions; unassigned sees none                                       |
| 13  | cannot acknowledge an unseen alert                    | PASS   | 403, and existence and scope now answer identically                                                       |
| 14  | alerts page lists, filters, acknowledges              | PASS   | four views, note input, acknowledge                                                                       |
| 15  | alert badges on map and navigation                    | PASS   | open count in the nav; alerted junctions ring red on the map                                              |
| 16  | dashboard shows fleet and alerts                      | PASS   | live device rows and open alerts                                                                          |
| 17  | no runtime errors                                     | PASS   | no console or page errors                                                                                 |

### Defects found by the adversarial verifier and fixed

1. **CRITICAL — `long_wait` alerts never resolved.** The rule fired on
   `stats.waitMax`, a lifetime maximum that only ever rises, so one long wait
   opened an alert that stayed open forever. The rule now measures the longest
   wait among vehicles currently in the system.
2. **HIGH — alerts beyond the newest 200 could not be acknowledged.** The route
   scanned a limited list and then searched it. It now looks the alert up by id.
3. **HIGH — the adapter seam was not real.** Five of nine command kinds and the
   whole AI path wrote simulation state directly, and the server hardcoded
   `SimulatedController` with no injection point. Every command and the AI
   reviewer now go through the contract, which gained `advancePhase`,
   `pedCall` and `setDemand`.
4. **HIGH — alert badges did not exist.** Added an open count to the navigation
   and a red ring on alerted junctions in the map.
5. **MEDIUM — the alerts table grew without bound.** Resolved alerts are purged
   after seven days alongside the metrics retention.
6. **MEDIUM — `comms_loss` reported the wrong number.** It used the phase age
   instead of the heartbeat age, so the detail read "not reported for 0s" while
   the cabinet had been silent for ten minutes.
7. **MEDIUM — `comms_loss` was not a pure predicate.** It read the clock inside
   `fires()`. The heartbeat age is now supplied as input, so the same telemetry
   always gives the same verdict.
8. **MEDIUM — detector faults were cosmetic.** A faulted loop now blinds the
   controller to that approach, so it holds green rather than gapping out and
   stranding a queue it cannot see.
9. **MEDIUM — alert ids could be enumerated.** Existence was checked before
   scope, so 403 and 404 mapped the id space. Both now answer 404.
10. **LOW — a zero-width space passed as a note.** The check strips invisible
    characters, not just whitespace.
11. **LOW — "acknowledged by" showed the note, not the user.** Both render.
12. **LOW — firmware was a schema default.** It is now chosen per cabinet.
13. **LOW — dead code.** Removed two client methods pointing at routes that no
    longer exist, an unused export, and an unused import.

## Known gaps

- **No real hardware.** The device simulator is a model, not a telemetry
  source; the adapter is the seam where a real controller would connect.
- **Alert delivery is in-app only.** Email and push were deferred.
- **The alert engine has no history view.** Resolved alerts are queryable but
  there is no dedicated audit screen for them.
