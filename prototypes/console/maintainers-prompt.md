# Build: the redesigned Maintainers page

The owner approved the design in `prototypes/console/maintainers.html` (data: `maintainers-data.js`). Open it in a browser and keep it open while you work. It is the reference for layout, wording and behaviour:

- the header line, the 4 stat cards and "+ Invite maintainer"
- sub-tabs **Team · Coverage · Schedule · Activity** (badges on Coverage and Schedule count problems)
- the slide-over drawer with **Profile · Zones & access · Activity · Security** and a save bar
- the invite dialog and its "Invite created" step

Replace `frontend/src/components/admin/MaintainersView.tsx` (route `/app/admin/maintainers`). Keep the console shell, the auth pattern and the admin-only access. The people, shifts and activity in the demo are illustrative: the real page shows real data. Of the 5 maintainer accounts in the dev DB, all are test leftovers (e.g. `holder1796696571914`); see Stage 0.

Work in stages and commit after each one. Run lint, typecheck and tests in `backend/` and `frontend/` before every commit. Don't push.

## What exists today (verified)

- `users`: id, username, email, password_hash, role, created_at, must_change_password, password_changed_at. There is no full name, phone, title or status.
- `subsystems` (id, slug, name, description) holds the 5 V009 placeholders: Downtown Core, Ring District, Meridian, Harbor Side, Five Points.
  - `seedJunctions.ts` assigned the 28 Rajshahi junctions to them round-robin (`index % 5`), so they mean nothing geographically.
  - `maintainer_subsystem` (user_id, subsystem_id, assigned_at) has no primary/backup role.
- Access: `backend/src/lib/access.ts` (`controllableJunctionIds`, `canControlJunction`) joins maintainer_subsystem → junction_subsystem.
- Admin routes: `backend/src/routes/admin.routes.ts` has users list/create/delete, `PUT /users/:id/subsystems`, `POST /users/:id/reset-password`, and subsystems CRUD.
- Auth: `auth.routes.ts` signs a plain JWT `{id, username, role}`. Nothing can invalidate it before it expires.
- Commands reach a junction through two paths: REST `commands.routes.ts` (`applyAndAudit`) and the socket `websocket/liveSocket.ts` (`junction:command`, `junction:take-control`).
- `alerts.acknowledged_by` / `acknowledged_at` exist; ack times can be computed from them.
- `audit_log` records `auth.login`, `command.*`, `control.taken/released`, `admin.*` with actor_id and created_at.
- There is no work-order table. The AI's drafts are `suggestion` rows of kind `wo`.

## Stage 0: clean the test leftovers

Add a script `npm run db:clean-test-users`. By default it is a dry run listing what it would delete. `--yes` deletes it.

- Remove MAINTAINER accounts whose username matches the test patterns (`holder\d+`, `other\d+`, `outsider\d+`, `verifier_.*`), plus their assignments.
- Audit entries stay; `actor_id` may become dangling, so show "deleted user" in the UI.
- Make sure the backend tests (which run on `mydb_test`) never create users in `mydb`. Same guard as for experiments.

## Stage 1: data model (backend)

Migration `V0xx__maintainers.sql`:

1. **Zones = subsystems.** Keep the tables. Add `color TEXT` and `sort INT`. Replace the 5 placeholders with 5 geographic zones and reassign every junction (one zone per junction):
   - `west` West `#7d8cff`: T01 T02 T09 T15 T23 T24
   - `north` North `#3fcfb6`: T06 T08 T10 T14 T16 T17 T20
   - `central` Central `#f2c14b`: T04 T05 T07 T18 T19 T21
   - `east` East `#e88ac6`: T22 T25 T26 T27
   - `highway` Highway `#ff8a5b`: T03 T11 T12 T13 T28

   Map junctions by `code`. The descriptions are in `maintainers-data.js`. Drop the old placeholder rows only after reassignment. Also update `seedJunctions.ts` so a reseed uses the zone lists instead of round-robin.
   In the UI, call them "zones". Keep the route and table names. Rename the sidebar item "Subsystems" → "Zones"; that page stays as it is otherwise.

2. `maintainer_subsystem`: add `role TEXT NOT NULL DEFAULT 'primary' CHECK (role IN ('primary','backup'))`. Both roles grant access to the zone's junctions. The role only matters for coverage.
3. `users`: add
   - `full_name TEXT`, `phone TEXT`, `title TEXT`
   - `status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended'))`, `suspended_at`, `suspended_by`
   - `token_version INT NOT NULL DEFAULT 0`
   - `last_login_at TIMESTAMPTZ` (set on login)
4. `maintainer_permission (user_id, perm, PRIMARY KEY(user_id, perm))`, with perm in `control | mode | manual | preempt`.
   - Acknowledging alerts is always allowed.
   - `timing` and `approve` stay admin-only and are not stored.
   - Templates: trainee = none; technician = control, mode, preempt; senior = control, mode, manual, preempt.
   - Backfill existing maintainers with the technician set.
5. `shift (user_id, day DATE, kind TEXT CHECK (kind IN ('M','E','N')), PRIMARY KEY(user_id, day))`. Times in Asia/Dhaka: M 06–14, E 14–22, N 22–06 (ends the next day). Put the hours in one constant.
6. `leave (id, user_id, from_day DATE, to_day DATE, note TEXT, created_by)`. A shift on a leave day is ignored and shows as Leave.
7. `invite (id, user_id, token_hash TEXT, expires_at, used_at, created_by)`.
   - Store only a SHA-256 of a random 32-byte token.
   - An invited user has no usable password until the invite is accepted.

**Derived status** (one function, used everywhere), checked in this order:

1. suspended
2. invited (open invite, no password set)
3. on leave (leave covering today)
4. on shift (a shift covering _now_ in Asia/Dhaka, including last night's N until 06:00)
5. otherwise off shift

## Stage 2: rules the backend enforces

- **Suspended users** can't log in. Existing tokens stop working because suspending bumps `token_version`. Their socket is disconnected, and any junction they control is released and logged.
- **`token_version`** goes into the JWT and is checked in `middleware/auth.ts` and in the socket handshake (`liveSocket.ts`). "Sign out everywhere" = bump it.
- **Permissions** are checked in BOTH command paths:
  - `commands.routes.ts` and `liveSocket.ts`
  - `take-control` → control; `setMode` → mode; manual hold/advance while in manual → manual; `preempt` → preempt
  - Refuse with 403 and an audit entry `command.refused` with the reason.
  - Admins pass every check.
- **Access** (`access.ts`): suspended users get no junctions.
- **Shift rules** (one module, unit-tested), applied when saving shifts:
  - at least 8 h rest between shifts
  - no shift on leave days
  - at most one shift per day
  - An invited or suspended user can't be given shifts.
  - Return all violations with readable messages; the UI shows them.
- **Coverage model** (one function, unit-tested), per zone:
  - primaries and backups with their derived status
  - whether anyone covering it is on shift now
  - warnings: "Nobody on shift for this zone right now", "Covered by the backup only: …", "No backup assigned", "Backup unavailable (…)" — the demo's exact wording
  - Also per-day on-duty counts for M/E/N, used for the Schedule gap rows.

## Stage 3: API (`admin.routes.ts`, admin only unless stated)

- `GET /api/admin/maintainers` → each maintainer with derived status, zones+roles, junction count, permissions, open items, median ack (7 d), acks (7 d), commands (7 d), and last activity (most recent audit entry, as text + time).
  - **Open items** = open alerts at their junctions that aren't muted, plus pending suggestions there.
  - **Median ack** = median of acknowledged_at − opened_at for alerts they acknowledged in the last 7 days.
- `GET /api/admin/maintainers/:id` → the above plus contact details, acks per day (7 d), sessions info (last_login_at, token_version), invite state, and today's activity.
- `PATCH /api/admin/maintainers/:id` → full_name, phone, title, zones [{zoneId, role}], permissions[]. Audit the before/after.
- `POST /:id/suspend`, `POST /:id/reactivate`, `POST /:id/sign-out-everywhere`, `POST /:id/reset-password` (reuse the existing one), `POST /:id/invite/resend`, `DELETE /:id` (body must contain `confirm: <username>`). Audit all of them.
- `POST /api/admin/maintainers/invite`
  - body: full_name, username, email, phone, template, zones[], method `link|temp`
  - returns either the invite URL (once) or a generated temporary password (once)
  - Nothing secret is stored in clear or written to logs or the audit log.
- `GET /api/invite/:token` and `POST /api/invite/:token` (public): show who the invite is for; set a password (same rules as the change-password flow); mark it used; log in.
- Frontend: a public page `/invite/[token]` in the marketing/auth style.
- `GET /api/admin/coverage` → the coverage model for all zones now.
- `GET /api/admin/shifts?week=YYYY-Www` and `PUT /api/admin/shifts` (a batch of {userId, day, kind|null}), the latter validated by the shift rules. `GET/POST/DELETE /api/admin/leave`.
- `GET /api/admin/maintainers/activity?from&to&kind&userId`:
  - a feed built from audit_log for maintainers and admin actions on maintainers
  - kinds: control, mode, preempt, ack, login, admin, view (view only if desk opens are logged; otherwise leave that chip out)
  - Mark a mode change as "flagged" when the junction is still in that non-adaptive mode, and link it to the matching inbox suggestion if there is one.

Tests: the status function (incl. a night shift past midnight), the shift rules, the coverage warnings, permission refusals in both command paths, a suspended user's token rejected, invite accept (expired and used tokens rejected), and that the invite token never appears in the audit log.

## Stage 4: frontend

Build it like the demo, section by section:

- **Header:**
  - the intro line and **+ Invite maintainer**
  - 4 stat cards: Team (with status breakdown), On shift now (names), Zone coverage (`staffed/total`, "N need attention", with an amber border when N > 0), Median acknowledge time (7 d)
- **Team:**
  - search (name, username, junction code), zone filter, status chips with counts, Cards/Table switch
  - Cards: avatar with initials, name, @username · title, status, zone chips (backup dashed), and three figures: junctions, open items, median ack. Then a workload bar (thresholds as in the demo) and the last-activity line. On-leave and invited users show their leave/invite line instead.
  - The **third figure** uses "commands (7 d)" if you prefer, since there is no work-order table. Say so in your report.
  - Inactive users are dimmed. Empty state: "No maintainers match. Clear filters".
- **Coverage:**
  - an SVG map of the 28 junctions at their real positions (`junction_def.map_pos`), with the roads from `junction_link` coords, coloured by zone. A pink outline means the zone has nobody on shift.
  - hover tooltip: junction, zone, primary and backup with status. Click a junction to highlight its zone.
  - The zone list shows primary and backup rows with status, the warnings or the green "Primary on shift and a backup available.", and an **Assign…** button that opens a small dialog to pick primary/backup people.
  - Reuse the network map's projection code if there is one.
- **Schedule:**
  - a week grid (Mon–Sun, today highlighted, previous/next week), one row per non-suspended maintainer
  - Click a cell to cycle Off → Morning → Evening → Night → Off. Leave cells are hatched and locked; invited users are locked.
  - Coverage rows "Morning/Evening/Night on duty" turn red at 0 ("0 — gap") and amber at 1.
  - Changes are saved as a batch with a save bar. Rule violations from the server show inline on the cells.
  - Add leave from the drawer's Profile tab (from/to/note).
- **Activity:** kind chips, a person select, entries grouped by day, a flagged mode change highlighted with "Review the suggestion in the inbox →", and Export CSV.
- **Drawer** (slides from the right; Esc and backdrop close it; focus moves into it and back to the card):
  - **Profile:** contact details, member since, leave, 7-day stats with the per-day bars, this week's shifts
  - **Zones & access:** primary/backup/none per zone with the junction codes, "Can act on N of 28 junctions", a template select, and permission switches. Acknowledge is "always on"; timing and approve are "admin only" and disabled.
  - **Activity:** today's entries and "See all activity →", which opens the Activity tab filtered to that person.
  - **Security:**
    - password state (set / invite pending with expiry) and last sign-in
    - **Resend invite / Copy invite link** for invited users
    - **Send password reset** and **Sign out everywhere**
    - Danger zone: **Suspend/Reactivate** (with confirm) and **Delete** (type the username)
  - Leave out the demo's "Two-step sign-in" row: there is no 2FA. Note it as future work.
  - A save bar appears for unsaved zone/permission/profile changes.
- **Invite dialog:**
  - fields: full name, username (filled from the first name until edited), email, phone, role template, zones (primary/backup per zone), and method (invite link, recommended / temporary password)
  - **Create invite** stays disabled until name, username and a valid email are present
  - Then the "Invite created" step shows the link or password once, with Copy, and "It will not be shown again" for passwords.

Style: the console's Pixel Deck tokens and both themes, as in the demo. Inputs and selects use the console input style, not the browser default. No horizontal scroll at 1280 px. The page header comes from the console shell.

## Stage 5: verify and report

1. Run the migrations on dev and test DBs. Run the cleanup script dry, then with `--yes`; report the counts.
2. Create two real maintainers through the invite flow (one link, one temp password). Accept the link invite in a private window and log in as that maintainer. Check:
   - they see only their zones' junctions
   - a refused command (no "manual" permission) is blocked with 403 on both paths
   - suspending them logs them out within one request
3. Put a shift on someone for "now" and confirm the stat cards, the coverage and the status chips update. Try a shift that breaks the 8 h rest rule and confirm it is refused with the message.
4. Compare `/app/admin/maintainers` with the demo side by side at 1600 and 1280 px, dark and light. Check there are no console errors.
5. Report:
   - what you built
   - any deviation from the demo and why (e.g. the "work orders" figure, the 2FA row)
   - the cleanup counts
   - anything you couldn't verify

After this ships, the next task is the AI assistant expansion (`prototypes/console/ai-assistant.html`). Its maintainer tools will build on these endpoints, so keep each action a clean single endpoint with its own validation and audit entry.
