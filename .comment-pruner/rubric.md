# Comment-pruner rubric — project_trafficSim

Calibrated 2026-12-01. Round 1: 5/8 groups accepted (banners, step narration and
one-line method docblocks were rejected and are now KEEP). Round 2: 196/209
comments agreed (93.8%) — gate passed. Every later shard uses this standard.
When in doubt, keep the comment.

## DELETE

- `// POST|GET /api/…` lines that merely restate the `router.*` call below.
  **Keep** any appended caveat as its own line: `(Admin Only)`,
  `(auth-required: …)`, `We do NOT require ADMIN here`.
- Comments that only restate the identifier directly below **in
  `vehicleLog.model.ts` and `server.ts` only**: `// Log a vehicle arrival`
  above `logArrival()`, `// Graceful shutdown` above `shutdown`,
  `// Initialize WebSocket` above `initializeWebSocket`.
  Round 2 rejected extending this to `queueHistory.model.ts`,
  `signal.model.ts`, `signalFSM.ts` and `liveSocket.ts` — **keep those**.
- ASCII banner shells (`// -----`) already handled by the mechanical sweep.

## TRIM

- `-- Table N: users` → `-- users` (drop the numbering, keep the entity label).
- `// Log multiple vehicle arrivals for a single signal in one query` →
  `// Batch insert: one query` when it sits above `logArrivalBatch`.
- Multi-line docblocks longer than ~6 lines: shorten to the non-obvious part,
  preserving all rationale, constraints and referenced file/line provenance.
  Never expand.

## KEEP (project-specific corrections from calibration)

- **Unicode section banners** `// ─── Phase controller state ───`. Calibration
  rejected deleting them: they are navigation aids in long engine files.
- **Step narration in `backend/src/engine/simulationEngine.ts`**
  (`// Generate new vehicle arrivals`, `// Log phase transition`, etc.).
  Calibration rejected deleting them; they mark the tick pipeline stages.
- **One-line method JSDoc blocks** (`/** Start the simulation loop */`).
  Treat as API documentation even when short.
- Unit/field labels where the type system cannot express units: `// ms`,
  `// seconds`, `// exact match`, `// Arrival rate (vehicles per second)`.
- Rationale, warnings and business rules: security allowlists and rate limits
  in `commands.routes.ts`, retention windows in `server.ts`, balking and
  stability bounds in `queueModel.ts`/`poisson.ts`, audit tick semantics in
  `junctionEngine.ts`/`auditRunner.ts`.
- Domain/math explanations: leg bearings and 135° threshold in
  `geometry.ts`, 5-leg penta geometry in `useMapController.ts`.
- Provenance: `Verbatim port of traffic.html lines …`, `Phase 7/8` plan notes,
  `frontend/src/lib/sim/audit.ts` cross-references.
- All comments in `.github/dependabot.yml` (they explain each policy's why).

## KEEP-ALWAYS (never modify)

- `// eslint-disable-*`, `// @ts-expect-error`, `// @ts-ignore`,
  `// prettier-ignore`, `/* @__PURE__ */`, shebangs, encoding cookies.
- `@param`, `@returns`, `@throws`, `@deprecated` doc tags and their blocks.
- TODO/FIXME/HACK, ticket links, URLs, dates, agent attribution with a date.

## Escalate (report, do not edit)

- File would lose >25% of lines or >40 comments.
- A comment explaining genuinely convoluted code — needs a refactor, not deletion.
- Tier 3 files (auth, security, migrations, build/CI glue) require explicit
  human diff approval before commit.
