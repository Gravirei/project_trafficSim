# 1. Requirements

## 1.1 Project summary

GREENWAVE is a web-based traffic-intersection simulation and operator console.
It models vehicle and pedestrian movement in the browser, offers controls for
several junction layouts, and sends selected commands and periodic snapshots to
an Express audit service backed by PostgreSQL.

The project is a simulation. It does not connect to real traffic controllers,
road sensors, emergency fleets, or electrical/power equipment.

## 1.2 Stakeholders and actors

| Actor                  | Goal                                                                             | Access                                      |
| ---------------------- | -------------------------------------------------------------------------------- | ------------------------------------------- |
| Administrator/operator | Sign in, inspect the network, operate a junction, and manage users/configuration | Read and control; admin-only API operations |
| Viewer                 | Inspect protected junction and telemetry information                             | Read-only API operations                    |
| Developer/maintainer   | Run, test, extend, and deploy the application                                    | Repository and development tooling          |

## 1.3 Functional modules

The application is divided into these user-facing and service modules. Together
they exceed the assignment minimum of five functional modules.

| Module                                  | Main responsibility                                                                                    | Persistence / current limit                                                                               |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------- |
| Authentication and access control       | Email/password sign-in, session restore, `ADMIN`/`VIEWER` roles, protected routes.                     | User accounts persist in PostgreSQL; the browser stores the JWT and cached user in local storage.         |
| Network dashboard                       | Show the operator landing view and high-level network summary.                                         | Fleet, alert, and uptime summary values are static demonstration data.                                    |
| Junction map and catalog                | List and select the five configured junction layouts.                                                  | Junction definitions are stored in PostgreSQL and loaded through the API.                                 |
| Junction simulation desk                | Simulate signal phases, vehicles, queues, and pedestrian/emergency events for a selected junction.     | Detailed vehicle motion and most runtime state live in browser memory; they are not persisted.            |
| Operator controls                       | Change mode, reset/advance phase, and request supported pedestrian/emergency handling.                 | The browser applies simulation controls locally; supported commands are also sent to the audit API.       |
| Audit, telemetry, and configuration API | Validate commands/snapshots, compare phase state, expose events and drift, and update phase durations. | Supported configuration and event records persist in PostgreSQL; this is not real-world sensor telemetry. |

## 1.4 User stories and acceptance criteria

| ID    | User story                                                                                      | Acceptance criteria                                                                                                     | Status in current implementation                                                                                                              |
| ----- | ----------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| US-01 | As an operator, I want to sign in so that protected screens and controls are available to me.   | Valid credentials return a JWT; invalid credentials are rejected; a stored session is revalidated after reload.         | Implemented. The seeded email is `admin_auth@gravirei.com`; session data is stored in browser local storage.                                  |
| US-02 | As a viewer, I want to inspect the network without being able to issue control commands.        | Authenticated read routes work for viewers; admin-only command routes reject viewer tokens.                             | Implemented in backend middleware/routes.                                                                                                     |
| US-03 | As an operator, I want to choose a junction and inspect its signal phases and approaches.       | The map lists the five seeded junctions and selecting one opens its control desk.                                       | Implemented; the map's animated signal indicators use browser-side state.                                                                     |
| US-04 | As an operator, I want to see traffic and queues change while a junction simulation runs.       | The control desk animates vehicles, queues, phase state, and summary measures.                                          | Implemented in the browser simulation. The audit engine does not simulate individual vehicles.                                                |
| US-05 | As an operator, I want to change control behavior and request pedestrian or emergency handling. | Fixed, actuated, and manual modes, phase advance, pedestrian calls, and emergency preemption are available in the desk. | Implemented locally; only selected commands are mirrored to the backend. See the integration reference.                                       |
| US-06 | As an administrator, I want to configure a junction and manage accounts.                        | Admin-protected APIs validate and save supported account, command, and phase-duration changes.                          | Backend APIs exist. Not every configuration control in the desk is connected to the persistent duration API.                                  |
| US-07 | As an operator, I want to review recent events after opening a desk.                            | Recent backend event rows can be fetched and displayed as a best-effort backfill.                                       | Partly implemented; most live simulation log entries remain browser-side.                                                                     |
| US-08 | As an operator, I want to understand network health at a glance.                                | Dashboard shows fleet state, alerts, and uptime.                                                                        | Visual dashboard exists, but fleet, alerts, and uptime values are static demonstration data. They must not be presented as live measurements. |

## 1.5 Functional requirements

| ID    | Requirement                                                                                                                                       | Priority | Verification/evidence                                                                |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------- | -------: | ------------------------------------------------------------------------------------ |
| FR-01 | The system shall authenticate users by email and password and return a signed JWT.                                                                |     Must | `POST /api/auth/login`; API tests and manual login demonstration.                    |
| FR-02 | The system shall distinguish `ADMIN` and `VIEWER` roles and enforce admin-only operations on the server.                                          |     Must | Auth middleware and protected route tests. UI visibility alone is not authorization. |
| FR-03 | The system shall expose five seeded junction definitions: cross, round, Y, T, and penta.                                                          |     Must | Junction list API, map, database seed migration.                                     |
| FR-04 | The browser shall simulate signal phases, arrivals, vehicle movement, queues, pedestrian calls, and emergency preemption for a selected junction. |     Must | Junction desk live demonstration and simulation unit tests.                          |
| FR-05 | The operator shall be able to select fixed, actuated, or manual behavior and issue supported control commands.                                    |     Must | Desk controls; backend command API for reset, mode, preempt, and force-phase.        |
| FR-06 | The backend shall persist user records, junction definitions, phase durations, and supported event/log records in PostgreSQL.                     |     Must | Versioned migrations and database queries after a restart.                           |
| FR-07 | The backend shall provide authenticated junction and telemetry endpoints with input validation.                                                   |     Must | OpenAPI document, route tests, and `/api/docs`.                                      |
| FR-08 | The client shall push a periodic simulation snapshot to the backend audit runner.                                                                 |   Should | `SimSync` sends snapshots every five seconds; audit runner records detected drift.   |
| FR-09 | The system shall expose a readable API reference.                                                                                                 |   Should | Swagger UI at `/api/docs` and raw OpenAPI at `/api/openapi.json`.                    |

## 1.6 Non-functional requirements

| ID                     | Requirement                                                                                                                         | Current evidence/status                                                                                                             |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| NFR-01 Security        | Hash passwords, sign and verify JWTs, enforce roles on the server, validate request bodies, and use rate limiting/security headers. | Implemented in the backend. Browser JWT storage uses local storage, so stored credentials are accessible to same-origin JavaScript. |
| NFR-02 Data durability | Persist configuration and supported audit/event records across backend restarts.                                                    | PostgreSQL tables and migrations exist. Browser vehicle positions and much live simulation state are not durable.                   |
| NFR-03 Maintainability | Keep UI, simulation logic, API routes, domain engines, and database access in separate modules.                                     | Implemented through the `frontend/src/lib/sim`, `backend/src/engine`, `backend/src/routes`, and `backend/src/models` structure.     |
| NFR-04 Portability     | Support Node.js 20+, npm workspaces, and Docker-based setup on common developer platforms.                                          | Scripts and Dockerfiles exist; verify the documented setup path before the live demo.                                               |
| NFR-05 Reliability     | Validate configuration at startup and expose health/readiness endpoints.                                                            | Implemented; readiness checks the PostgreSQL connection.                                                                            |
| NFR-06 Performance     | Keep the client simulation interactive while rendering frames through the browser animation loop.                                   | Implemented with `requestAnimationFrame`; no performance benchmark is currently included.                                           |
| NFR-07 Usability       | Make operator controls, status, and errors understandable during a short demonstration.                                             | Visual UI exists; complete a keyboard/accessibility review before claiming full accessibility.                                      |

## 1.7 Scope boundaries

- Traffic demand and detector behavior are simulated; no roadside sensor data is
  ingested.
- The dashboard's fleet-health, alert, and uptime fields are demonstration data.
- The browser is authoritative for vehicle motion; the server is an audit model
  for junction phases and selected commands.
- `/analytics` and `/history` are authenticated read-only screens backed by
  validated desk snapshots (`metrics_snapshots`). Fleet-health and alert
  entries remain demonstration data.
