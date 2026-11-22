# Traffic Simulation System

![CI](https://github.com/Gravirei/project_trafficSim/actions/workflows/ci.yml/badge.svg)
![Node](https://img.shields.io/badge/node-%3E%3D20-brightgreen)
![License](https://img.shields.io/badge/license-MIT-blue)

A web-based traffic-intersection simulation and operator console. The browser models junction phases, vehicles, and queues; a PostgreSQL-backed API stores supported configuration and audit events. It is a simulation, not a connection to real traffic infrastructure.

## Features

- **Browser-based junction simulation** — signal phases, vehicle movement, queues, pedestrian calls, and emergency handling
- **Five junction layouts** — cross, round, Y, T, and penta, with a map and a control desk for each
- **Operator controls** — fixed, actuated, and manual modes with selected commands forwarded to the audit API
- **JWT authentication and roles** — email/password login with `ADMIN` and `VIEWER` route permissions
- **Backend audit and telemetry** — REST API compares phase-level client snapshots and stores supported events
- **Demo dashboard metrics** — fleet, alert, and uptime figures are static presentation data, not live measurements

## Tech Stack

| Layer    | Tech                                               |
| -------- | -------------------------------------------------- |
| Frontend | Next.js 16, React 19, TypeScript, Socket.IO client |
| Backend  | Node.js, Express 5, TypeScript, Socket.IO          |
| Database | PostgreSQL                                         |
| Auth     | JWT (jsonwebtoken) + bcryptjs                      |
| Dev DB   | Docker + pgAdmin                                   |

## Project Structure

```
project_trafficSim/
├── docker-compose.yml       # postgres + backend + frontend; optional pgAdmin profile
├── .github/workflows/ci.yml # lint + typecheck + test + Docker build
├── backend/
│   ├── src/
│   │   ├── config/     # environment, database, migrations, logging, OpenAPI
│   │   ├── engine/     # simulation and audit engines
│   │   ├── routes/     # auth, junctions, commands, telemetry + legacy routes
│   │   ├── models/     # PostgreSQL queries
│   │   └── websocket/  # Socket.IO + JWT auth
│   ├── database/migrations/ # versioned PostgreSQL migrations
│   └── Dockerfile
├── frontend/
│   ├── src/
│   │   ├── app/        # dashboard, desk, login, and map routes
│   │   ├── components/ # auth, layout, and shared UI
│   │   └── lib/        # API client, auth session, and simulation modules
│   └── Dockerfile
└── docs/              # numbered assignment report + reference/archive material
```

See [Assignment documentation](docs/README.md) for requirements, the selected
process model, prototype, design, testing, and submission evidence. The
root-level `INDUSTRY_STANDARD_PLAN.md` is a historical refactor plan.

## Getting Started

### Prerequisites

| Requirement | Version | Windows                                         | macOS                           | Linux                   |
| ----------- | ------- | ----------------------------------------------- | ------------------------------- | ----------------------- |
| Node.js     | 20+     | `winget install OpenJS.NodeJS` or `nvm-windows` | `brew install node@20` or `nvm` | `nvm` / package manager |
| npm         | 10+     | bundled with Node                               | bundled                         | bundled                 |
| Docker      | 24+     | Docker Desktop                                  | Docker Desktop / Colima         | Docker Engine           |

> `.nvmrc` and `.node-version` both point to `20` — use `nvm use` (macOS/Linux) or `nvm use 20` (Windows nvm-windows) or `fnm use`.

### Quickstart (Docker — recommended, works identically on Windows/macOS/Linux)

```bash
# 1. Configure env (all platforms: copy example, no shell-specific syntax)
#    Windows (PowerShell/CMD):  copy .env.example .env
#                               copy backend\.env.example backend\.env
#    macOS/Linux:               cp .env.example .env && cp backend/.env.example backend/.env
cp .env.example .env                         # set JWT_SECRET
cp backend/.env.example backend/.env          # set ADMIN_PASSWORD before first start
cp frontend/.env.example frontend/.env.local

# 2. Start full stack (needs Docker Desktop / Engine running)
docker compose up --build
# Frontend: http://localhost:3000
# Backend:  http://localhost:3001/api/health
#           http://localhost:3001/api/ready
# pgAdmin (tools profile):  docker compose --profile tools up -d

# Stop:
docker compose down
```

### Local dev (without Docker full stack)

Works the same on **Windows (PowerShell/CMD), macOS, Linux** — no `PGPASSWORD` or Unix-only `&&` required.

```bash
# 1. Database only (requires Docker)
npm run db:up          # cross-platform: docker compose -f postgres-setup/docker-compose.yml up -d
# Alternative full-stack wait: npm run db:up:wait

# Configure backend/.env from backend/.env.example and set JWT_SECRET and
# ADMIN_PASSWORD before the first migration.

# 2. Apply versioned migrations (also run automatically when the backend starts)
npm run db:migrate --workspace=backend

# 3. Run backend + frontend together (cross-platform)
npm run dev            # → node scripts/dev.mjs (Windows-safe, no PowerShell && issue)
# Alternative: runs separately
npm run start:backend  # → npm run dev --workspace=backend (tsx watch)
npm run start:frontend # → npm run dev --workspace=frontend (next dev)

# Or run individually:
# Terminal 1:
npm run dev --workspace=backend   # http://localhost:3001
# Terminal 2:
npm run dev --workspace=frontend  # http://localhost:3000
```

<details>
<summary>Windows-specific notes</summary>

- Use **PowerShell** or **CMD** — `npm run dev` now uses `node scripts/dev.mjs` so `&&` and `PGPASSWORD=...` are not required.
- If `docker` not found, install **Docker Desktop** and enable WSL2 backend.
- `psql` is **not required** — the backend migration runner uses the Node `pg` driver.
- Line endings are normalized to `LF` via `.gitattributes:1` — no CRLF issues on clone.
- If `npm ci` fails on native deps, run `npm install` or `npm rebuild`.

</details>

<details>
<summary>macOS / Linux notes</summary>

- `brew install node@20` + `docker` / `colima` works.
- `npm run dev:legacy` still available for Unix shells if you prefer `&&` + `concurrently`.

</details>

### Scripts (from repo root — all cross-platform)

```bash
npm run lint              # eslint across workspaces
npm run typecheck         # tsc --noEmit
npm run build             # build both apps
npm run test              # backend Jest + frontend Vitest suites
npm run format            # prettier write
npm run db:up             # docker compose postgres up -d
npm run db:down           # docker compose postgres down
npm run dev               # cross-platform dev (node scripts/dev.mjs)
npm run dev:docker        # docker compose up --build (full stack)
npm run dev:docker:down   # docker compose down
```

## Environment Variables

| Var                               | Required             | Default                     | Description                                               |
| --------------------------------- | -------------------- | --------------------------- | --------------------------------------------------------- |
| `JWT_SECRET`                      | ✅                   | —                           | Set a random secret of at least 32 characters             |
| `ADMIN_PASSWORD`                  | ✅ (first migration) | —                           | Unique initial admin password; set before first migration |
| `CORS_ORIGIN`                     | —                    | `http://localhost:3000`     | Comma-separated allowlist                                 |
| `DB_HOST/PORT/USER/PASSWORD/NAME` | —                    | `localhost:5432/admin/mydb` | Postgres                                                  |
| `NEXT_PUBLIC_API_URL`             | —                    | `http://localhost:3001`     | Frontend API base                                         |

See `backend/.env.example` and `frontend/.env.example`.

## Initial Admin Account

| Username | Email                     | Password                                                                       |
| -------- | ------------------------- | ------------------------------------------------------------------------------ |
| `admin`  | `admin_auth@gravirei.com` | Set `ADMIN_PASSWORD` in the backend environment before starting the migrations |

The migration runner hashes this value when it applies a seed migration. V007
updates an existing installation only if that migration is still pending; once
V007 has been recorded, changing `ADMIN_PASSWORD` does not rotate the account.

## API Overview

The current frontend primarily uses the authenticated junction, command, and
telemetry APIs. The backend also retains older signal, simulation, history,
and analytics routes for compatibility. See the
[backend integration reference](docs/reference/backend_integration.md) for the
current route surface and boundaries.

- `GET /api/docs` — Swagger UI
- `GET /api/openapi.json` — generated OpenAPI 3.0 document

## Running Tests

```bash
npm test
```

This runs the configured backend and frontend test suites. See
[the testing report](docs/05_testing.md) for current evidence and coverage
limitations.

## License

MIT
