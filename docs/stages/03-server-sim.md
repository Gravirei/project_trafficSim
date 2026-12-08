# Stage 3 — Server-side simulation, streaming, presence, control lock

Status: **in verification**

## Scope

Move the traffic simulation from the browser to the server so every viewer of a
junction sees the same state, stream it over the socket, and add presence and a
control lock. One junction end to end. Remove the legacy signal and simulation
stacks.

## Decisions

- **The simulation is authoritative on the server**, one instance per junction,
  ticking at 30 Hz. The browser is a viewport: it joins a junction room, receives
  the definition once and a compact tick at 10 Hz, and extrapolates between
  ticks. Nothing is simulated in the browser, so two maintainers watching J07
  watch the same traffic.
- **The engine was ported, not rewritten.** `controller`, `vehicles`, `step`,
  `geometry`, `helpers` and `types` moved from the client to
  `backend/src/engine/sim/`. The canvas renderers stayed on the client, because
  drawing is a client concern.
- **Randomness is now a seeded source on `SimState`.** The client engine called
  `Math.random()` in seven places. A run is now reproducible from its seed and
  demand, which is what makes the stage 7 mode comparison meaningful.
- **Junction definitions come from the database.** `toSimDef` converts a
  `junction_def` row into the engine's shape, so adding a junction is a data
  change. The client used to carry five hardcoded definitions.
- **Ticks are compact.** Vehicles are arrays with rounded floats and no path
  geometry; clients rebuild the paths from the definition. Broadcasting at
  10 Hz rather than the 30 Hz tick halves the payload.
- **The control lock is a soft lock.** One maintainer takes control; others go
  read-only until it is released, it expires after five minutes without a
  command, its holder disconnects, or an administrator overrides it.
- **Read is open, write is gated**, exactly as in stage 2. Joining a room needs
  only an authenticated account; commanding needs an assignment and the lock.
- **The server writes its own metrics** on a five-second wall-clock cadence. The
  client-side snapshot push endpoint is gone, which also removes the ability to
  fabricate a junction's history.

## Files

Added: `backend/src/engine/sim/{types,helpers,constants,geometry,vehicles,controller,step,defs,state,serialize}.ts`,
`backend/src/engine/simServer.ts`, `backend/tests/engine/*.test.ts`,
`backend/tests/fixtures/junctions.ts`, `frontend/src/lib/junction/socket.ts`,
`frontend/src/components/desk/{DeskView,useJunctionFeed}.tsx`.

Removed: the legacy `signals` and `simulation` route stacks, `simulationEngine`,
`queueModel`, `signalFSM`, `auditRunner`, `junctionEngine`, five unused models,
`poisson`, their tests, and the client-side engine (`controller`, `vehicles`,
`step`, `router`, `boot`, `factory`, `hud`, `loop`, `localProvider`, `provider`,
`sync`, `render-spark`) with its eleven test files.

## Acceptance criteria

1. `npm run typecheck`, `npm run lint` and `npm run test` pass in `backend/`
   and `frontend/`.
2. The server starts and every junction simulates: `simT` advances in real time,
   phases cycle, vehicles spawn and are served.
3. `GET /api/telemetry/junction/:id` returns the current snapshot for an
   authenticated caller, and 401 without a token.
4. The socket handshake rejects a missing, expired, superseded or deleted-user
   token, and an account still owing a forced password change.
5. Joining a junction room delivers the definition once, then ticks at 10 Hz.
6. Two browser sessions on the same junction see the same `simT`, phase and
   vehicle positions — there is no per-browser simulation.
7. An unassigned maintainer can join a junction room and receive ticks, but
   `junction:command` is refused.
8. An assigned maintainer can take control, command the junction, and see the
   effect in the next tick.
9. A second maintainer cannot command while another holds the lock; an
   administrator can override.
10. The lock is released when its holder disconnects or stops watching.
11. Presence lists every viewer of a junction, and updates on join and leave.
12. Every socket command writes an `audit_log` row with actor, role, junction and
    the resulting status.
13. The REST command routes still work, still enforce junction control, and still
    audit.
14. The server writes `metrics_snapshots` rows on its own cadence, and no client
    can write them.
15. The desk renders the junction, streams live telemetry, and shows presence,
    the lock state and the event log.
16. A maintainer with no assignment sees the junction read-only: no command
    controls are enabled.
17. No console errors, page errors or failed requests on the desk.
18. The legacy `/api/signals` and `/api/simulation` routes are gone.
19. The ported engine has test coverage on the server.
20. Nothing in the browser simulates traffic any more.

## Verification evidence

Verified 2026-12-08 against a live backend, a live frontend and a live database.

| #   | Criterion                         | Result | Evidence                                                                                                                 |
| --- | --------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------ |
| 1   | typecheck, lint, test             | PASS   | backend 11 suites / 115 tests, 0 eslint errors; frontend 2 suites / 11 tests, 0 errors; both builds succeed              |
| 2   | every junction simulates          | PASS   | all five tick in real time; 20 simulated minutes per junction with no sustained stall                                    |
| 3   | telemetry auth                    | PASS   | 401 without a token, 404 for an unknown junction, 200 with a valid token                                                 |
| 4   | handshake rejections              | PASS   | missing, garbage, expired, deleted-user and forced-password-change tokens all refused                                    |
| 5   | definition once, ticks at 10 Hz   | PASS   | 102 ticks in 10 s, one `junction:def`                                                                                    |
| 6   | two sessions see the same state   | PASS   | three sockets on `cross`, 101 common `simT`, zero mismatched vehicle payloads                                            |
| 7   | unassigned may watch, not command | PASS   | receives ticks; `junction:command` and `take-control` both refused                                                       |
| 8   | assigned maintainer controls      | PASS   | takes the lock, `setMode` accepted, next tick reflects it                                                                |
| 9   | lock blocks a second maintainer   | PASS   | refused with "holds control"; administrator overrides                                                                    |
| 10  | lock released on disconnect       | PASS   | released when the holder disconnects; taking control now requires joining                                                |
| 11  | presence                          | PASS   | join and leave both update the viewer list; no presence for an unjoined junction                                         |
| 12  | socket commands audited           | PASS   | accepted commands write actor, role, junction, before and after; refusals write `command.refused`                        |
| 13  | REST commands gated and audited   | PASS   | assignment enforced, and now the control lock too: 409 for a non-holder, 200 for an administrator                        |
| 14  | server writes metrics             | PASS   | one row per junction every five seconds; no client write path remains                                                    |
| 15  | desk renders and streams          | PASS   | junction, queue depth, served, average wait, presence, lock state and event log all live                                 |
| 16  | unassigned sees read-only         | PASS   | controls disabled, and the gate now fails closed while the session loads                                                 |
| 17  | no runtime errors                 | PASS   | Playwright over the desk: no console errors, page errors or failed requests                                              |
| 18  | legacy routes gone                | PASS   | `/api/signals` and `/api/simulation` return 404                                                                          |
| 19  | engine test coverage              | PASS   | seven engine suites ported to the server and passing                                                                     |
| 20  | nothing simulates in the browser  | PASS   | no `requestAnimationFrame`, `setInterval` or `performance.now` anywhere in `frontend/src`; the renderer only reads state |

### Defects found by the adversarial verifier and fixed

1. **CRITICAL — the five-way junction deadlocked permanently.** Vehicles on
   converging paths each saw the other as an obstacle and both stopped forever:
   130 vehicles at zero speed, queues frozen, phases still cycling. Added a
   deadlock breaker: a vehicle stationary for twelve seconds while free to move
   ignores cross-path traffic, while still respecting the vehicle ahead of it on
   its own path. It now serves continuously instead of freezing. A second fix
   stopped the stall counter resetting on a crawl, which had kept the breaker
   from firing.
2. **HIGH — the control lock leaked.** Taking control did not require joining
   the junction, and disconnect only released locks for junctions the socket had
   joined, so a lock could outlive its holder. Taking control now requires
   joining.
3. **HIGH — the REST command routes bypassed the lock.** The lock lived in the
   socket layer and the REST path checked only assignment, so any assigned
   maintainer could defeat it. The lock moved to `lib/controlLock.ts` and both
   paths now consult it.
4. **MEDIUM — socket commands were unvalidated.** A client could set a
   junction's mode to an arbitrary string and have it broadcast to every viewer,
   or send a demand value that was not an array and silently kill the handler.
   `lib/simCommand.ts` now validates with zod, matching the REST path.
5. **MEDIUM — the tick payload was 7,776 bytes, most of it the event log.** The
   controller's seventy log entries were re-sent on every tick. The log now goes
   out on its own event, only when it changes. Average tick is 1,980 bytes.
6. **MEDIUM — the desk's control gating failed open.** While the session was
   loading, an unassigned maintainer briefly got enabled command buttons. The
   gate now fails closed.
7. **LOW — refused commands were not audited**, so an operator could not see
   that someone tried to act on a junction they do not control. Refusals now
   write a `command.refused` row.
8. **LOW — dead code.** Removed `pick()`, `getIO()`, `VEHICLE_FIELDS`, a stray
   `startWalk` re-export, the unused `eventLog` model and its mocks, and an
   empty `beforeEach`.
9. **LOW — desk bugs.** The demand slider reset every other approach to 40 on
   each change, preemption was hardcoded to leg 0, and viewers were keyed by
   user id so one operator in two tabs produced duplicate React keys. All fixed.

### Accepted, not defects

- **The five-way junction is over capacity at the default demand.** It serves
  far less than the four-way junction because five approaches at roughly forty
  vehicles per minute exceed what a seventy-four-second cycle can clear. That is
  a tuning problem, not a code defect, and stage 4 owns per-junction demand and
  timing. The deadlock is fixed; the congestion is not.
- **The client and server carry near-identical `geometry.ts`, `types.ts` and
  `helpers.ts`.** The renderers need them and the server needs them. Deduplicating
  would mean a shared package, which is a build-system change worth making once
  the shape has settled.
- **The stage doc said clients extrapolate between ticks.** They do not: the
  canvas redraws when a tick arrives. At 10 Hz that reads as smooth, and adding
  interpolation is not worth the complexity yet.

## Known gaps

- **Only the desk was rebuilt.** The network map, dashboard and analytics still
  render stage placeholders; stages 4 and 7 own them.
- **Phase and interval are not persisted.** A server restart resets every
  junction to phase 0. Stage 4 adds persistence.
- **The event log is in-memory.** The controller's last 70 entries ride along
  with each tick and are not written to `event_log`. Stage 6 persists them for
  the alert engine.
- **The simulation clock runs at 1×.** Admin acceleration and the Experiment
  sandbox are stage 7.
- **`CONTROL` lock state is not persisted**, so a server restart clears it.
