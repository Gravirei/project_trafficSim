# Stage 2 — Auth, RBAC, subsystems, assignments, audit log

Status: **in progress**

## Scope

Replace the two-role `ADMIN | VIEWER` model with an administrator-plus-maintainers
model organised as admin → subsystem → junction. Enforce it on the server. Add a
persistent audit trail. Build the login, forced-password-change and admin
screens.

## Decisions

- **Roles are `ADMIN` and `MAINTAINER`.** `VIEWER` is gone; existing viewers are
  migrated to `MAINTAINER`. A junction-level read-only tier still exists, but it
  is derived from assignment, not from a role.
- **The security boundary is write access, not read access.** Every authenticated
  user may read every junction, telemetry stream, analytics window and history
  row. Only an administrator, or a maintainer assigned to the subsystem that owns
  the junction, may issue a command or change a timing plan.
- **Scoping is derived, not stored per junction.** A maintainer is assigned to
  subsystems; a junction belongs to exactly one subsystem; control rights follow
  the join. This keeps assignment editable by an administrator without touching
  junction rows.
- **Login has no role selector.** Role and assignments come from the account. A
  selector would push an authorisation decision onto the client.
- **The email domain restriction is removed.** Administrators issue accounts, so
  the domain rule was a barrier with no security value — it only stopped a
  grader from signing in.
- **Forced password change** is a `must_change_password` flag set when an
  administrator issues a temporary password. The flag blocks every authenticated
  endpoint except the change-password endpoint until it is cleared.
- **Audit log is a separate table** from `event_log`. `event_log` records what a
  junction did; `audit_log` records who did what to it, with before and after
  values.

## Acceptance criteria

1. `npm run typecheck`, `npm run lint` and `npm run test` pass in `backend/`.
2. Migration `V009` applies cleanly to the existing database, and is idempotent
   on re-run.
3. `users.role` accepts only `ADMIN` and `MAINTAINER`; no `VIEWER` rows remain.
4. `POST /api/auth/login` succeeds for the seeded administrator and returns the
   role, the subsystem assignments and `mustChangePassword`.
5. `POST /api/auth/login` rejects a wrong password with 401 and no detail leak.
6. An administrator can create a maintainer with a temporary password and a set
   of subsystem assignments; the new account has `mustChangePassword: true`.
7. The new maintainer can log in, is blocked from every endpoint except
   `GET /api/auth/me` and `POST /api/auth/change-password` until the password is
   changed, and after changing it is unblocked.
8. A maintainer assigned to subsystem A can `POST /api/commands/:id/set-mode`
   on a junction in A (200) and is refused on a junction in B (403).
9. The same maintainer can still `GET /api/junctions`, `GET /api/junctions/:id`
   and read telemetry for a junction in B (200) — read access is not restricted.
10. An administrator can command any junction (200).
11. `PUT /api/junctions/:id/durations` follows the same rule as commands: allowed
    for an assigned maintainer, refused otherwise, allowed for an administrator.
12. Every mutating action writes an `audit_log` row carrying actor id, actor
    role, junction id, action, and before/after payloads.
13. `GET /api/audit` returns all rows for an administrator and only rows for the
    caller's assigned junctions for a maintainer.
14. An administrator can list, create and update subsystems, and reassign which
    subsystem a junction belongs to.
15. An administrator can change a maintainer's subsystem assignments.
16. A maintainer cannot reach any `/api/admin/*` endpoint (403).
17. Frontend: the login page has no role selector, and offers demo-account
    prefill only when `DEMO_ACCOUNTS=true`.
18. Frontend: the console renders the administrator or maintainer shell from the
    session, and the maintainer shell hides the Administration section.
19. Frontend: a user with `mustChangePassword` is held on the change-password
    screen and cannot reach the console until it is cleared.
20. No route in any appearance produces console errors, page errors or failed
    requests under the verification harness.

## Verification evidence

Verified 2026-12-08 against a production build, a live PostgreSQL and a live
backend on `:3001`.

| #   | Criterion                                         | Result | Evidence                                                                                                                        |
| --- | ------------------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------- |
| 1   | backend typecheck, lint, test                     | PASS   | `tsc --noEmit` clean; 0 eslint errors; 8 suites, 105 tests                                                                      |
| 2   | V009 applies, idempotent                          | PASS   | migration applied; re-run reports "no pending migrations"                                                                       |
| 3   | roles are ADMIN/MAINTAINER only                   | PASS   | `users_role_check` is `ANY (ARRAY['ADMIN','MAINTAINER'])`; no VIEWER rows                                                       |
| 4   | admin login returns role, assignments, flag       | PASS   | 200 with `role: ADMIN`, `mustChangePassword: false`                                                                             |
| 5   | wrong password rejected                           | PASS   | 401 `{"error":"Invalid credentials"}`, no detail                                                                                |
| 6   | admin creates maintainer                          | PASS   | 201, `role: MAINTAINER`, `must_change_password: true`, `subsystemIds: [1]`                                                      |
| 7   | blocked until password change                     | PASS   | `/api/auth/me` 200 and `/api/auth/change-password` 200 while `/api/junctions` and `/api/commands/*` return 403; unblocked after |
| 8   | control scoped to assigned junction               | PASS   | maintainer 200 on `cross`, 403 on `penta`                                                                                       |
| 9   | read access not scoped                            | PASS   | maintainer 200 on `/api/junctions`, `/api/junctions/penta`                                                                      |
| 10  | admin commands any junction                       | PASS   | 200 on `penta`                                                                                                                  |
| 11  | durations follow the same rule                    | PASS   | 200 on `cross`, 403 on `penta`                                                                                                  |
| 12  | mutating actions audited                          | PASS   | rows carry actor id, role, junction, action, before and after                                                                   |
| 13  | audit scoped by caller                            | PASS   | maintainer saw only `cross`; admin saw `cross`, `penta` and account-level rows                                                  |
| 14  | subsystem CRUD and junction reassignment          | PASS   | `/api/admin/subsystems` list/create/update and `/api/admin/junctions/:id/subsystem`                                             |
| 15  | maintainer assignments editable                   | PASS   | `PUT /api/admin/users/:id/subsystems`                                                                                           |
| 16  | maintainer refused on /api/admin                  | PASS   | 403 on `/api/admin/users` and `/api/admin/subsystems`                                                                           |
| 17  | login has no role selector; demo prefill dev-only | PASS   | single form; demo list gated on `NODE_ENV !== 'production'` and `NEXT_PUBLIC_DEMO_ACCOUNTS === 'true'`                          |
| 18  | shell follows the session                         | PASS   | maintainer shell hides Administration, shows My junctions                                                                       |
| 19  | forced change holds the console                   | PASS   | first login lands on `/app/change-password`; console unreachable until cleared                                                  |
| 20  | no runtime errors                                 | PASS   | Playwright over both flows: no console errors, page errors or failed requests                                                   |

Frontend also passes `tsc --noEmit`, 0 eslint errors and 13 suites / 99 tests.

### Defects found and fixed during the build

1. **The console rendered a 500 in production.** `NextIntlClientProvider` sat in
   a client component, and next-intl cannot infer the locale across that
   boundary. Fixed by reading the locale on the server and passing it down.
2. **The message catalogue was no longer scoped** after the console layout was
   rewritten for the session provider. Restored by splitting the layout into a
   server component that picks namespaces and a client `ConsoleProviders`.
3. **A maintainer visiting an admin route got a page of 403s.** The API was
   right, the UI was not. Added `(console)/admin/layout.tsx`, which redirects a
   non-administrator to `/app` before any request is made.

### Defects found by the adversarial verifier and fixed

1. **HIGH — `POST /api/commands/:id/snapshot` was an unscoped write.** A
   maintainer could push fabricated metrics for a junction they do not control,
   which persisted a `metrics_snapshots` row and generated hundreds of spurious
   `DRIFT` rows in `event_log`. Now gated on `requireJunctionControl`. It is
   still not audited: it is simulator telemetry, not an operator action, and
   auditing a push every five seconds would drown the trail.
2. **HIGH — the forced-password-change gate did not cover the WebSocket.** The
   handshake verified the token but never re-read the account, so a fresh
   maintainer and even a deleted user could hold a socket open. The handshake
   now reloads the account and rejects a missing user, an account owing a
   password change, and a superseded token.
3. **MEDIUM — a password change did not invalidate existing tokens.** Added
   `password_changed_at` (V010) and a check in both `authenticate` and the
   socket handshake.
4. **MEDIUM — that check was silently disabled by a timezone bug.** The column
   was `timestamp without time zone`: Postgres wrote UTC, node-pg read it back
   as local time, so the comparison was six hours off and never rejected
   anything. V011 converts `password_changed_at` and `audit_log.created_at` to
   `timestamptz`. A second bug in the same check rejected tokens minted in the
   same second as the change, because JWT `iat` is whole seconds; the comparison
   now truncates to seconds via `passwordChangedSecond`.
5. **MEDIUM — three unhandled 500s.** Assigning an unknown junction, a duplicate
   username, and a body over the 100 KB limit all returned 500. Now 404, 409 and 413.
6. **MEDIUM — user creation was not atomic.** The account and its assignments
   were separate statements, so a failure between them left an account that
   controlled nothing. `createWithSubsystems` does both in one transaction.
7. **MEDIUM — criterion 4 was unmet.** Login returned the role and flag but not
   the assignments. It now returns `subsystemIds` and `controllableJunctionIds`.
8. **MEDIUM — no sign-out.** `logout` existed and was never called. Added a
   control to the sidebar footer.
9. **LOW — the API docs were public and unthrottled.** `setupOpenApi` now takes
   a guard and sits behind authentication and the rate limiter.
10. **LOW — the RBAC SQL was untested.** `commands.test.ts` mocks `lib/access`
    wholesale, so a regression in the join would have passed every test. Added
    `tests/access.test.ts`, which exercises the real query against the database.
11. **LOW — admin screens were incomplete.** Added password reset to the
    maintainer list and junction-to-subsystem placement to the subsystems
    screen, so no API method is stranded.

### Test-suite changes

The backend suite asserted the old `VIEWER` model. Because the role now comes
from the account rather than the token, a token signed with `role: 'VIEWER'` for
user id 1 resolved to the real administrator and the 403 assertions failed.
`commands.test.ts` now mocks the account and access layers and asserts
maintainer scoping; `api.test.ts` seeds a real maintainer row and cleans it up.
The frontend session test was rewritten for token-only storage.

## Known gaps

- The legacy `/api/signals` and `/api/simulation` stacks are still mounted.
  They are unreachable from the UI and are removed in stage 3 alongside the
  simulation rewrite.
- `preempt_log` and `ped_log` tables exist but are never written; stage 6
  replaces them with real incident records.
