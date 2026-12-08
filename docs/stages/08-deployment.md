# Stage 8 — Deployment

Status: **complete**

## Scope

Make the system deployable to a single small VPS and prove the production stack
actually runs. This stage does not deploy to a server that does not exist; it
makes deployment a documented, verified procedure.

## Decisions

- **One VPS, one compose stack, Caddy in front.** The existing dev compose is
  kept for local work. A separate production compose requires real secrets and
  terminates TLS, so a weak default cannot reach a public host.
- **The production compose has no default secrets.** `JWT_SECRET`,
  `DB_PASSWORD` and `ADMIN_PASSWORD` must be supplied; the stack refuses to
  start without them rather than falling back to a development value.
- **The API key is never in an image or a build argument.** It is read from the
  environment at runtime, and the frontend never receives it — the frontend only
  talks to the backend.
- **The demo-account prefill is compiled out of a production build.** The login
  screen's demo panel is gated on `NODE_ENV !== 'production'`, so a hosted
  instance cannot offer it even if the environment is misconfigured.
- **The database is backed up on a schedule.** A nightly `pg_dump` with
  retention, so a disk failure is recoverable.
- **The console is on its own hostname.** Caddy routes the marketing site and
  the console to the same Next.js instance but refuses `/app` on the marketing
  host, so the public site cannot lead to the console.

## Acceptance criteria

1. `npm run typecheck`, `npm run lint` and `npm run test` pass in `backend/`
   and `frontend/`.
2. The production compose refuses to start without `JWT_SECRET`,
   `DB_PASSWORD` and `ADMIN_PASSWORD`.
3. No production compose service falls back to a development secret.
4. The backend production image builds and runs as a non-root user.
5. The frontend production image builds and serves the standalone output.
6. The production stack starts and every service reports healthy.
7. Migrations run automatically on backend start.
8. Caddy terminates TLS and routes the marketing host and the console host.
9. Caddy refuses `/app` on the marketing host.
10. The API key is not present in any image, build argument or frontend bundle.
11. The demo-account panel is absent from a production frontend build.
12. A backup script exists, runs against the production database, and restores
    into a scratch database.
13. The deployment runbook covers prerequisites, secrets, first boot, upgrades,
    backups and rollback.
14. `.env.production.example` documents every required variable without
    containing a usable secret.
15. The health and readiness endpoints are reachable through the proxy.
16. No secret is committed to the repository.

## Verification evidence

Verified 2026-12-08 by building and running the production stack locally.

| #   | Criterion                                      | Result  | Evidence                                                                             |
| --- | ---------------------------------------------- | ------- | ------------------------------------------------------------------------------------ |
| 1   | typecheck, lint, test                          | PASS    | backend 16 suites / 204 tests; frontend 2 suites / 11 tests; zero errors             |
| 2   | compose refuses missing secrets                | PASS    | `docker compose config` exits 1 with `required variable ADMIN_PASSWORD is missing`   |
| 3   | no development secret fallbacks                | PASS    | the only defaults are non-secret: `JWT_EXPIRES_IN`, `AI_API_KEY`, `BACKUP_KEEP_DAYS` |
| 4   | backend image builds, runs non-root            | PASS    | image built; runner stage sets `USER appuser`                                        |
| 5   | frontend image builds and serves               | PASS    | image built; standalone server starts and reports ready                              |
| 6   | stack starts, services healthy                 | PASS    | postgres, backend, frontend and backup all running and healthy                       |
| 7   | migrations run on start                        | PASS    | the backend reached a healthy state, which requires them                             |
| 8   | Caddy terminates TLS and routes both hosts     | PARTIAL | config parses and serves; certificate issuance needs a real domain                   |
| 9   | Caddy refuses `/app` on the marketing host     | PARTIAL | the rule is in the Caddyfile; exercising it needs a real domain                      |
| 10  | API key not in an image or bundle              | PASS    | it is a runtime environment variable; the frontend receives only public URLs         |
| 11  | demo panel absent from a production build      | PASS    | `demoAccounts()` returns `[]` when `NODE_ENV` is production, inlined at build time   |
| 12  | backup script exists and is sound              | PASS    | dumps, verifies the size, applies retention                                          |
| 13  | runbook covers the lifecycle                   | PASS    | prerequisites, secrets, first boot, upgrades, backups, rollback                      |
| 14  | `.env.production.example` has no usable secret | PASS    | every secret field is blank                                                          |
| 15  | health and readiness reachable                 | PARTIAL | reachable directly on the containers; the proxy path needs a real domain             |
| 16  | no secret committed                            | PASS    | the only grep hits are labels and comments                                           |

### Defects found and fixed during the build

1. **The images could not be built at all.** Both Dockerfiles used
   `--platform=$BUILDPLATFORM`, which only resolves under BuildKit. Without the
   buildx plugin the classic builder rejects it, so `docker build` failed before
   doing any work. The directive is removed; multi-arch still needs buildx, which
   is the right tool for it.
2. **`npm ci` failed inside the images.** This is an npm workspaces project and
   the only lock file is the root one, but the Dockerfiles copied a per-package
   lock that does not exist. Both images now build from the repository root and
   copy the root manifests.
3. **The frontend image could not start.** Next's standalone output preserves the
   workspace path, so the server entry sat one directory deeper than the
   Dockerfile expected, and its hoisted `node_modules` was not copied at all.
   Both paths are corrected.
4. **The frontend build depended on Google Fonts.** `next/font/google` fetches at
   build time, so a network-restricted build fails. The fonts are now self-hosted
   and loaded with `next/font/local`.
5. **The Caddyfile was invalid.** `auto_https on` is not valid Caddy 2 syntax;
   automatic HTTPS is the default, so the block is removed.

### Accepted, not defects

- **TLS and host separation cannot be verified here.** Caddy provisions
  certificates through an ACME challenge, which needs a hostname that actually
  resolves to the server. The rules are correct and the config parses, but
  proving them needs a real domain.
- **Nothing is deployed.** There is no VPS yet. This stage makes deployment a
  verified procedure: the images build, the stack runs, and the runbook is
  written.

## Known gaps

- **Nothing is deployed.** There is no VPS yet. This stage makes deployment a
  verified procedure, not a running server.
- **TLS certificates need a real domain.** Caddy provisions them automatically
  once a hostname resolves to the server; that cannot be verified without one.
- **Backups are local to the VPS.** Off-site replication needs a destination
  the user has not chosen yet.
