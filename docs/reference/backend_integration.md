# GREENWAVE — Backend Integration Reference

This document describes the integration that exists in the current repository.
GREENWAVE is a traffic-intersection **simulation**. It does not connect to road
sensors, traffic controllers, or real fleet systems.

## Runtime responsibilities

| Component        | Responsibility                                                                                                                                                                               |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Next.js frontend | Authenticated operator screens and browser-side simulation of detailed vehicle movement, queues, and junction controls.                                                                      |
| Express API      | Authentication, role checks, junction and timing APIs, supported commands, telemetry, and audit ingestion.                                                                                   |
| Audit runner     | Maintains a phase-level engine for each junction, receives client snapshots, and records detected drift/events. It does not simulate individual vehicles.                                    |
| PostgreSQL       | Stores users, junction definitions, phase durations, migration history, and supported event records.                                                                                         |
| Socket.IO        | Authenticates connections using the JWT and serves the legacy simulation engine's `tick-update` and `simulation-status` events. It is not the transport used for the desk's audit snapshots. |

### Snapshot and command flow

The browser simulation owns the detailed vehicle state. `SimSync` forwards
supported operator commands over REST and posts a snapshot every five seconds
to `/api/commands/:id/snapshot`. The audit runner compares phase-level values
with its own engine and records discrepancies in the event log. This is an
audit comparison, not synchronization of the browser's vehicle state into the
server.

The frontend may listen for a `snapshot` socket event, but the current backend
does not emit that event from the audit runner. Do not describe the new desk as
receiving live audit snapshots over WebSocket.

## Junction catalog

| ID      | Code | Name           | Shape | Legs |
| ------- | ---- | -------------- | ----- | ---: |
| `cross` | J07  | CENTRAL CROSS  | cross |    4 |
| `round` | J12  | RING PLAZA     | round |    4 |
| `y`     | J21  | MERIDIAN SPLIT | y     |    3 |
| `t`     | J33  | HARBOR TEE     | t     |    3 |
| `penta` | J45  | CIVIC PENTA    | penta |    5 |

Definitions are seeded by database migrations and exposed through the junction
API. Their simulation state does not make the application a real traffic
control system.

## Main REST surface

All routes below are under `/api`. Except login and health/readiness endpoints,
the API requires a valid bearer JWT. Admin-only routes also require the
`ADMIN` role.

| Route                                                                     | Access        | Purpose                                                               |
| ------------------------------------------------------------------------- | ------------- | --------------------------------------------------------------------- |
| `POST /auth/login`                                                        | Public        | Accept `{ email, password }`; return a JWT and user payload.          |
| `GET /auth/me`                                                            | Authenticated | Revalidate the current user/session.                                  |
| `GET /junctions`, `GET /junctions/:id`                                    | Authenticated | Read junction definitions.                                            |
| `PUT /junctions/:id/durations`                                            | Admin         | Persist supported phase-duration changes and update the audit engine. |
| `GET /junctions/:id/snapshot`                                             | Authenticated | Read the audit engine snapshot.                                       |
| `POST /commands/:id/{reset,set-mode,preempt,ped-call,force-phase}`        | Admin         | Apply a supported command to the audit engine and write an event.     |
| `POST /commands/:id/snapshot`                                             | Authenticated | Submit a browser simulation snapshot for audit comparison.            |
| `GET /telemetry/junctions`, `GET /telemetry/junction/:id`                 | Authenticated | Read current audit-engine status.                                     |
| `GET /telemetry/junction/:id/events`, `GET /telemetry/junction/:id/spark` | Authenticated | Read event rows or phase-derived history points.                      |
| `GET /telemetry/junction/:id/drifts`                                      | Admin         | Read recent audit discrepancies.                                      |
| `GET /analytics/summary`, `GET /analytics/series`                          | Authenticated | Rolling KPIs and time-bucketed trends from desk snapshots.            |
| `GET /history`                                                            | Authenticated | Raw snapshot rows with bounded pagination and a 7-day range.          |
| `GET /docs`, `GET /openapi.json`                                          | Public        | View Swagger UI or the generated OpenAPI document.                    |

The older `/signals` and `/simulation` routes remain for compatibility.
`/history` and `/analytics` are now first-class read-only surfaces: the desk's
validated snapshots are stored in `metrics_snapshots` (migration V008), and the
dashboard KPIs plus the `/analytics` and `/history` screens read from them.
Both endpoints require a JWT, accept only allowlisted/parameterised inputs,
and return simulation measurements only — never account data. Time ranges are
capped at 7 days to match retention.

## Authentication and session behavior

Login requires an `@gravirei.com` email address and password. The frontend stores
the JWT and cached user in local storage. On page reload it restores the cached
session immediately, then calls `/auth/me`; a definitive 401/403 clears the
session, while a temporary network failure keeps the restored session visible.
The JWT is also used to authenticate the Socket.IO connection.

For a local setup, the frontend example environment file points to
`http://localhost:3001`; the API server's default port is also `3001`. Set
`JWT_SECRET` and `ADMIN_PASSWORD` in `backend/.env` before applying the initial
migrations. See [the migration reference](database_migrations.md) for the
one-time seeded-admin password behavior.

## Useful implementation locations

- `frontend/src/lib/sim/sync.ts` — command forwarding and periodic snapshots.
- `frontend/src/views/analytics/AnalyticsView.tsx`, `frontend/src/views/history/HistoryView.tsx` — KPI/dashboard and raw drill-down screens.
- `backend/src/models/metrics.model.ts` — parameterised metric aggregation and raw reads.
- `backend/src/engine/auditRunner.ts` and `junctionEngine.ts` — audit lifecycle
  and phase-level state.
- `backend/src/routes/commands.routes.ts` — validated commands and snapshot
  ingestion.
- `backend/src/routes/telemetry.routes.ts` — snapshot, event, and drift reads.
- `backend/src/websocket/liveSocket.ts` — authenticated legacy tick broadcasts.
