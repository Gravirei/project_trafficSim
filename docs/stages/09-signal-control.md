# Stage 9 — Adaptive cyclic signal control

Status: **complete** · merged to `main` in `5105a41` (2026-12-10)

## Summary

The adaptive signal controller was rebuilt to follow how deployed traffic
signal systems work: phases run in a **fixed ring order**, each green is
**sized by measured traffic density**, and the green is **actuated** (it ends
early when traffic stops arriving). The ring order makes starvation impossible
by construction, and a watchdog enforces the bound as defence in depth.

Single-lane junctions moved to **split phasing** (one phase per approach,
serving all its movements), and the default demand was lowered to what a
single-lane junction can physically carry.

On all 28 Rajshahi junctions, over a simulated hour at the default demand,
99–100% of arriving vehicles are admitted and every safety property holds.
Before this change, the busiest single-lane junction (T14) admitted 1%.

## Why it was needed

### The gridlock

After the network moved to left-hand traffic (`5e5f5a1`), single-lane
junctions used two phases per pair of opposite approaches: `THROUGH + LEFT`,
then a protected `RIGHT`. On a single lane all three movements share the lane.

The adaptive controller chose the next phase by **longest queue**
(`nextAdaptivePhase`). When a right-turning vehicle reached the head of a
lane, it waited for the `RIGHT` phase. Every vehicle behind it was counted in
the `THROUGH + LEFT` queue, which therefore always looked longer, so the
`RIGHT` phase was never chosen. The lane never moved again.

Measured with the real simulator on the database junctions, one simulated hour
at the then-default demand:

| Junction      | Arrivals admitted | Phases served (of the plan)          |
| ------------- | ----------------- | ------------------------------------ |
| T14           | 1%                | 2 of 4 (both RIGHT phases never ran) |
| T16           | 27%               | 2 of 4                               |
| T07           | 51%               | 2 of 3                               |
| T01 (2 lanes) | 81%               | 4 of 4                               |

Before `5e5f5a1` the same measurement gave 79–93%, so this was a regression.

### Why not M/M/1

The original plan modelled each approach as an M/M/1 queue. A signalised
approach is not one: vehicles are served at a steady headway during green and
not at all during red, so service is neither exponential nor continuous. The
project's goal is a modern traffic control system, so the controller follows
the methods real controllers use (below). Arrivals remain a Poisson process,
which is how traffic simulators generate demand.

## How modern controllers work (research summary)

| Method                                                                  | Idea                                                                                                                                                                                                         | What we took from it                                                                                                                                                            |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Actuated control** (NEMA; FHWA _Traffic Signal Timing Manual_, ch. 5) | Fixed phase sequence; skip phases with no call; minimum green, gap-out after a passage time with no detection, max-out at a maximum green; rest in green with no conflicting call; detector failure → recall | Ring order with skip, min green, gap-out, max-out, rest in green, recall                                                                                                        |
| **SCATS** (Sydney; NCHRP 03-79A)                                        | Measures each approach's degree of saturation and adjusts cycle length and splits to balance it; the phase sequence stays fixed                                                                              | Cycle length and splits from measured flow ratios                                                                                                                               |
| **Webster (1958)**                                                      | Delay-minimising cycle `C₀ = (1.5L + 5) / (1 − Y)`, greens shared in proportion to flow ratios                                                                                                               | The cycle-length formula and proportional splits                                                                                                                                |
| **Max-pressure** (Varaiya 2013; review arXiv 2611.04029)                | Serve the phase with the most "pressure"; throughput-optimal in theory                                                                                                                                       | Pure max-pressure starves low-demand phases — exactly our bug. Deployed variants (cyclic max-pressure) keep a fixed cycle and use pressure only for splits, which is what we do |

References:

- FHWA, _Traffic Signal Timing Manual_, chapter 5 — https://ops.fhwa.dot.gov/publications/fhwahop08024/chapter5.htm
- FHWA, _Signal Timing on a Shoestring_ (Webster) — https://ops.fhwa.dot.gov/publications/signal_timing/03.htm
- NCHRP 03-79A, _Performance Based Management…_, §2.5.2 SCATS — https://onlinepubs.trb.org/onlinepubs/nchrp/docs/NCHRP03-79A_FR-Volume1.pdf
- _A Review of Max-Pressure Traffic Signal Control Algorithms_ (2026) — https://arxiv.org/html/2611.04029

## Design

The controller lives in `backend/src/engine/sim/controller.ts`. It is a pure
state machine over `SimState`, stepped 30 times a second by the server.

```mermaid
stateDiagram-v2
    [*] --> Green
    Green --> Yellow: gap-out / max-out / request / watchdog / preempt
    Green --> Green: rest in green (no other call)
    Yellow --> AllRed: after yellow (3 s)
    AllRed --> AllRed: extend up to 3 s while a vehicle is in the box
    AllRed --> Walk: pedestrian call
    AllRed --> Green: next phase in ring order
    Walk --> Green: next phase in ring order
```

### 1. Phase order: fixed ring, skip empty phases

`nextPhase` serves phases in the order they appear in the junction's phase
plan. In actuated and AI modes it takes the first phase after the current one
that has a **call**; phases without a call are skipped (and logged as
`SKIPPED — NO DEMAND`). Fixed and manual modes never skip.

A phase has a call when a vehicle wanting one of its movements is inside the
detection zone (230 world units before the stop line), or when one of its
approaches has a failed detector (recall, below).

The order is never changed by queue length, AI preference or demand. Only an
emergency preemption, an explicit operator request, or the starvation watchdog
(section 4) jumps the ring, and all three still pass through yellow and
all-red.

### 2. Green length: sized by density

When a phase starts, its green is planned once and shown to operators as the
countdown (`ctl.plan`). It is not recalculated mid-green, so the countdown
does not jump.

1. **Measured flow.** Each approach keeps a smoothed arrival rate (`arrRate`,
   120 s window), as an upstream count detector would report.
2. **Flow ratio of a phase** `y = (arrival rate of the movements it serves on
its busiest approach) / (saturation flow × lanes they use)`. Saturation flow
   is `1 / 1.25 s`, measured in this simulator (1.21–1.27 s per vehicle).
3. **Cycle length (Webster)** `C = (1.5L + 5) / (1 − Y)`, where `L` is the lost
   time per cycle (yellow + all-red + 2 s start-up loss, per phase) and `Y` is
   the sum of flow ratios, capped at 0.9. `C` is kept in `[40, 120] s`, and
   never below every phase's lost time plus its minimum green.
4. **Split** `(C − L) × y / Y` for this phase.
5. **Queue floor.** The green is never shorter than the time to discharge the
   vehicles already waiting (including any held upstream), with arrivals
   continuing during the green: `(queue × 1.25 s + 2 s) / (1 − y)`.
6. **AI preference.** In AI mode, if the AI layer prefers this phase, its green
   is multiplied by 1.2.
7. **Bounds.** The result is clamped to `[minGreen, maxGreen]` (5–60 s by
   default; the AI may tune these within the safety envelope).

With no flow measured yet, the database plan (`thru` / `left`) is used.

### 3. Within the green: actuated

- **Minimum green** always runs.
- **Gap-out:** after the minimum, if no vehicle has been detected for the
  **passage time (3 s)** and another phase is waiting, the green ends.
- **Max-out:** if the planned green is reached and another phase is waiting,
  the green ends.
- **Rest in green:** with no conflicting call, the phase stays green however
  long it has run. Changing would only add lost time.
- **Recall:** a phase with a failed detector does not gap out; it is served
  for its full planned green, because the controller cannot see its queue.

### 4. Safety guarantees

| Guarantee                                      | How it is enforced                                                                                                                                                                                                |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| No two greens without clearance                | Every phase change goes Green → Yellow (3 s) → All-red (2 s) → Green. Operator `forcePhase` is a request served after clearance; `advancePhase` only ends a green and never cuts a yellow, all-red or walk short. |
| All-red holds while the box is occupied        | All-red is extended up to 3 s while any vehicle is still between its stop line and its clearance point.                                                                                                           |
| No conflicting movements                       | Only the phases in the junction's plan are ever shown, and every plan is conflict-free (split phasing, or paired opposite approaches with a protected right).                                                     |
| No starvation                                  | Ring order: once a phase has a call, every other phase is served at most once before it. The wait is therefore bounded by `maxWait = phases × (maxGreen + yellow + all-red + 3) + walk + 5` seconds.              |
| Starvation impossible even if a bug slipped in | A watchdog tracks how long each call has waited (`callSince`). Past `maxWait`, it forces that phase next and logs `WATCHDOG`. In every test and soak run it has tripped **0** times.                              |
| No vehicle stranded in the box                 | Keep-box-clear: a vehicle does not enter on green if the vehicle ahead on its path is standing inside the box.                                                                                                    |
| No lost arrivals                               | An arrival that finds the approach entry blocked waits upstream (`pending`) and enters as soon as there is room. It is never discarded.                                                                           |

### 5. Phase plans: split phasing on single-lane junctions

Phase plans are built in `backend/src/engine/sim/phasePlan.ts`, which is
shared by the seed and the `db:rebuild-phases` script.

- **Single-lane approaches (`hw < 68`, 27 of 28 junctions): split phasing.**
  One phase per approach, serving all its movements (`N ALL MOVEMENTS`,
  `E ALL MOVEMENTS`, …). The whole lane empties during its green, so a turning
  vehicle can never block the vehicles behind it, and because one approach
  moves at a time the plan is conflict-free by construction. This is the FHWA
  recommendation for shared lanes without turn bays.
- **Two-lane approaches (T01):** opposite approaches paired, `THROUGH + LEFT`
  then a protected `RIGHT`. Right-turners have their own inner lane there, so
  they do not block through traffic.

Measured on all 28 junctions at half the old default demand: split phasing
admitted 97–100% of arrivals at every junction (28/28 at ≥95%); the paired
plan admitted 23–100% (median 64%, 1/28 at ≥95%).

### 6. Arrivals and demand

- **Arrivals are a Poisson process.** In each 1/30 s tick an arrival occurs on
  an approach with probability `rate × dt`, which approximates a Poisson
  process (exponential gaps). The test suite checks the gaps have a
  coefficient of variation between 0.85 and 1.15.
- **Default demand is 20 per approach** (about 0.13 veh/s, 480 veh/h), down
  from 40. A single lane discharges about 0.8 veh/s and, under split phasing,
  only one approach moves at a time; 40 on every approach (about 960 veh/h)
  exceeded that physical capacity, so queues grew under any controller.

## Parameters

All in `CONTROL` in `backend/src/engine/sim/constants.ts`.

| Parameter               | Value      | Meaning                                                      |
| ----------------------- | ---------- | ------------------------------------------------------------ |
| `passage`               | 3 s        | Gap-out: time with no detection before a green may end early |
| `satHeadway`            | 1.25 s     | Discharge headway of a standing queue, per lane (measured)   |
| `startLoss`             | 2 s        | Start-up lost time per green                                 |
| `cycleMin` / `cycleMax` | 40 / 120 s | Bounds on the adaptive cycle length                          |
| `maxFlowRatio`          | 0.9        | Cap on the total flow ratio in Webster's formula             |
| `rateWindow`            | 120 s      | Smoothing window of the arrival-rate estimate                |
| `detectZone`            | 230 units  | Detection zone before the stop line                          |
| `preferWeight`          | 1.2        | Weight on the AI's preferred phase                           |

Per junction, in `SimGlobals`: `minGreen` 5 s, `maxGreen` 60 s (AI-tunable
within the safety envelope), `yellow` 3 s, `allred` 2 s, `thru` / `left`
database plans used by fixed mode and as the start-up fallback.

## Modes

| Mode       | Order                          | Green length                                                         |
| ---------- | ------------------------------ | -------------------------------------------------------------------- |
| `fixed`    | Strict ring, nothing skipped   | Database plan (`thru` / `left`)                                      |
| `actuated` | Ring, skip phases with no call | Density-sized plan, gap-out / max-out                                |
| `ai`       | Same as actuated               | Same, with AI-tuned bounds and a ×1.2 weight on the preferred phase  |
| `manual`   | Operator holds the phase       | Until the operator advances or forces a phase (always via clearance) |

## Files

Added:

- `backend/src/engine/sim/phasePlan.ts` — phase plans (split phasing for single-lane junctions)
- `backend/src/scripts/rebuildPhases.ts` — re-plan existing junctions without re-reading OpenStreetMap
- `backend/src/scripts/soakSignals.ts` — soak test of the controller on the database junctions
- `backend/tests/engine/signalControl.test.ts` — safety and liveness regression tests

Changed:

- `backend/src/engine/sim/controller.ts` — the controller (rewritten)
- `backend/src/engine/sim/step.ts` — Poisson arrivals with an upstream hold, arrival-rate estimates
- `backend/src/engine/sim/vehicles.ts` — keep-box-clear; `trySpawn` reports whether it placed a vehicle
- `backend/src/engine/sim/types.ts`, `state.ts` — controller state (`plan`, `gap`, `request`, `callSince`, `cycleLength`, `watchdogTrips`), `arrRate`, `pending`, `preferredPhase`
- `backend/src/engine/sim/constants.ts` — `CONTROL` parameters, `arrivalRate()`, default demand 20
- `backend/src/engine/simulatedController.ts` — `forcePhase` via clearance; `advancePhase` never cuts clearance
- `backend/src/lib/ai/reviewer.ts` — applies `preferredPhase` as a bounded weight
- `backend/src/scripts/seedJunctions.ts` — uses `phasePlan.ts`
- `frontend/.../JunctionDeskView.tsx`, `ExperimentView.tsx` — default demand 20
- Three existing tests updated for the intended behaviour changes (force phase through clearance, rest in green with no other call, plans compared while neither phase is green)

The snapshot already carried `plans` (planned green per phase), so the desk
shows the new plans without a frontend change.

## Operations

```bash
# Re-plan the phases of the junctions in the database (no OSM download).
# Restart the backend afterwards: the simulator reads phases at startup.
npm run db:rebuild-phases --workspace=backend

# Soak-test the controller on every junction in the database.
npm run sim:soak --workspace=backend                       # 30 min, ×1 and ×1.5 demand
SECS=3600 SCALES=1,1.5,2 MODE=ai npm run sim:soak --workspace=backend
```

`sim:soak` exits with code 1 if any safety property fails.

The phase rebuild on the development database was preceded by a backup at
`/tmp/greenwave-before-split-phasing.sql`. To restore:
`docker exec -i traffic-postgres-standalone psql -U admin -d mydb < /tmp/greenwave-before-split-phasing.sql`
(into an empty database).

## Acceptance criteria

1. `npm run typecheck`, `npm run lint` and `npm run test` pass in `backend/` and `frontend/`.
2. Between any two different greens there is a yellow and an all-red, in every mode, including operator commands.
3. No call waits longer than `maxWait`; the watchdog never trips in normal operation.
4. Every phase of every junction is served when it has demand.
5. No vehicle is left standing inside a junction box.
6. No arriving vehicle is discarded.
7. Arrivals have exponential inter-arrival times.
8. A failed detector puts its phase on recall.
9. At the default demand, every Rajshahi junction admits at least 95% of arrivals.
10. Adaptive control does at least as well as fixed timing at every junction.

## Verification evidence

Verified 2026-12-10 against the development database (28 Rajshahi junctions).

| #   | Criterion                       | Result | Evidence                                                                                                                  |
| --- | ------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------- |
| 1   | typecheck, lint, test           | PASS   | backend 21 suites / 275 tests; frontend 5 files; 0 type errors; 0 lint warnings                                           |
| 2   | clearance between greens        | PASS   | 0 violations: soak on 28 junctions × 3 modes; 30 fixture cases (5 shapes × 3 modes × 2 demands); force-phase test         |
| 3   | bounded wait, watchdog idle     | PASS   | worst wait 62% of `maxWait` at default demand, 73% at ×1.5; watchdog trips 0 in every run                                 |
| 4   | every phase served              | PASS   | fixture tests assert all phases served within 10 min; "lone waiting vehicle while every other approach is saturated" test |
| 5   | box clear                       | PASS   | 0 vehicles stalled > 20 s inside a box, every run                                                                         |
| 6   | no lost arrivals                | PASS   | "holds arrivals upstream while the entry is blocked and releases them later" test                                         |
| 7   | Poisson arrivals                | PASS   | mean gap within 6–9 s of the expected 7.5 s; coefficient of variation within 0.85–1.15                                    |
| 8   | detector recall                 | PASS   | "puts the blind approach on recall instead of gapping out" test                                                           |
| 9   | ≥95% admitted at default demand | PASS   | adaptive, 1 h each: median 100%, worst 99%, 28/28 junctions                                                               |
| 10  | adaptive ≥ fixed                | PASS   | default demand, 30 min: fixed worst 87% (23/28 ≥95%); adaptive worst 99% (28/28); AI worst 97% (28/28)                    |

Soak results at ×1.5 the default demand (about 720 veh/h per approach),
adaptive, 1 h: safety OK, median 99% admitted, worst 74%, 22/28 junctions at
≥95%. This is near the physical capacity of a single-lane junction.

### Defects found and fixed

1. **CRITICAL — gridlock from longest-queue selection** (regression from
   `5e5f5a1`). Replaced by ring order with skip.
2. **HIGH — `forcePhase` switched greens directly**, with no yellow or
   all-red, and is reachable by operators through `POST /…/forcePhase`. Now a
   request served after clearance.
3. **HIGH — `advancePhase` during yellow or all-red jumped straight to the
   next green.** It now only ends a green.
4. **MEDIUM — detector faults were ignored by the controller.** The server
   tracked failed detectors (`blindLegs`) but the controller still saw every
   vehicle. Failed detectors now put their phases on recall.
5. **MEDIUM — arrivals were discarded when the approach entry was blocked**,
   so the realised arrival rate was lower than configured and stopped being
   Poisson under congestion. Arrivals now wait upstream.
6. **LOW — the AI's `preferredPhase` was recorded but had no effect.** It is
   now a bounded weight on that phase's green.

## Known limitations and follow-ups

- **Demand unit.** The UI labels demand "veh/min", but the arrival rate is
  `demand / 150` veh/s. Fixing the unit means converting the demand profiles
  of the 176 stored experiments, so it is a separate change.
- **Isolated control.** Each junction is controlled on its own. There is no
  coordination (common cycle and offsets for green waves) between neighbouring
  junctions yet.
- **No permissive right turns.** Right turns are either protected or served in
  split phasing. Filtering right turns through gaps in oncoming traffic would
  raise capacity but needs gap-acceptance logic in the vehicle model.
- **Synthetic test fixtures keep their old paired phase plans.** They still
  exercise every safety property, but their throughput is lower than the real
  junctions'.
- **The desk does not show the cycle length or vehicles held upstream.** Both
  are in the controller state (`ctl.cycleLength`, `pending`) and could be added
  to the snapshot.
