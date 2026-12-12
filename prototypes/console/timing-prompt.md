# Builder prompt: per-phase timing plans, timing permission, AI limits, timing editor

Paste everything below the line into the builder.

---

## Goal

Make junction timing plans real-world: **each phase gets its own fixed-mode green and its own adaptive green range**, editable from the junction desk by admins and by maintainers who hold a new **"Edit timing plans"** permission for that junction's zone. On **AI-mode** junctions, the per-phase ranges become **limits set by people**: the AI tunes inside them and can only _ask_ to widen one. Also fix a permission gap in Manual mode.

The approved design is the demo `prototypes/console/timing-editor.html` + `timing-editor.js`. Open it in a browser and read the JS before you start. Its `estimate()` (Webster delay and per-phase load) and `suggestFromTraffic()` (Webster optimum cycle) can be ported as they are. Use the demo's "Demo: view as" switch to see all three roles.

Work in the stages below. **Commit after each stage** with a clear message, run the backend and frontend test suites before each commit, and **do not push**. Report at the end of each stage what you changed, the test counts, and anything you had to decide.

## What exists today (checked on `230f924`)

- `phase_durations` (V004) holds **one** `thru`, `left_phase`, `yellow`, `allred`, `truck_share` per junction. `PhaseDurationModel` in `backend/src/models/phaseDuration.model.ts`.
- `planDur()` in `backend/src/engine/sim/controller.ts:40` returns `S.G.thru` or `S.G.left` by the phase's `dur`. Every phase of the same kind gets the same green.
- `S.G.minGreen` / `maxGreen` / `preferredPhase` are **one per junction and in memory only** (`simServer.setControllerParam`, `resetGreenBounds`). They reset on restart.
- `TIMING_LIMITS` in `engine/sim/constants.ts`: thru 7–120, left 5–60, yellow 3–6, allred 1–4 (from `1a5d519`). The AI bounds are `minGreenFloor 5`, `maxGreenCeiling 60` in `lib/ai/safety.ts`.
- Permissions in `lib/maintainers/permissions.ts`:
  - `permissionFor()` maps `setMode` → `mode` and `setTiming` → `admin`, so timing is admin-only today.
  - The templates: trainee none, technician `control mode preempt`, senior `+ manual`.
  - The table is `maintainer_permission` (V025), with a CHECK on the perm list.
- Zone scope: `canControlJunction()` / `controllableJunctionIds()` in `lib/access.ts`.
- Inbox approval: `POST /suggestions/:id/approve` in `routes/inbox.routes.ts` is `authorize('ADMIN')`.
- Notification precedent: `engine/manualIdleWatch.ts` raises an inbox item for admins **and** the junction's maintainers via `InboxModel.upsertIncident`. Follow that pattern.
- The console has no timing editor UI yet. The desk is `frontend/src/components/desk/JunctionDeskView.tsx`.
- There are 28 junctions: 21 with 3 phases and 7 with 4, so **91 phases**. Only T01's two right-turn phases use `left`. All 28 rows hold the defaults 14/7/3/2.

## Stage 1: permissions (small, do it first)

1. **Switching to Manual needs `manual`.** Today `setMode` always needs only `mode`, so a signal technician can put a junction into Manual. They then can't hold or advance phases, and the junction is stuck until the 10-minute timeout. Make `permissionFor()` look at the command: `setMode` with `mode: 'manual'` needs **both** `mode` and `manual` (or simply `manual`; choose one and say which). Apply it on every path: REST `set-mode`, the socket, AI action kinds, and inbox `applyAction`. Add tests: a technician is refused Manual but can still switch to adaptive/fixed/AI; a senior technician can switch to Manual.
2. **New permission `timing`, labelled "Edit timing plans".**
   - Migration: extend the `maintainer_permission` CHECK.
   - It is in **no template**, so an admin grants it per person. Add the checkbox and label to the Maintainers drawer (`components/admin/maintainers/Drawer.tsx`) in all four languages.
   - `setTiming` (and the new per-phase timing commands below) need `timing`. Admins pass as now.
   - Zone scope applies as for every other command: a maintainer can only change junctions in their assigned zones.
3. The frontend mode buttons should show Manual as unavailable, with a tooltip, when the user lacks `manual`. The demo shows this under "Maintainer".

## Stage 2: per-phase timing data

1. **New table `phase_timing`** (next migration number):
   - Columns: `junction_id`, `phase_idx`, `green`, `min_green`, `max_green`, `ai_min_green` (nullable), `ai_max_green` (nullable), `ai_set_at` (nullable), `updated_at`.
   - Primary key `(junction_id, phase_idx)`, FK to `junction_def` with ON DELETE CASCADE.
   - DB CHECKs: `green BETWEEN 5 AND 120`, `min_green/max_green BETWEEN 5 AND 60`, `min_green < max_green`, and the AI values inside `[min_green, max_green]` when not null.
   - The per-kind green limit (thru 7–120, left 5–60) depends on the phase's `dur` in `junction_def.phases`, so enforce it in code, in the same single place as `TIMING_LIMITS`.
2. **Seed it in the migration** from today's values: each phase's `green` = its junction's `thru` or `left_phase` by the phase's `dur`; `min_green` 5 and `max_green` 60 (`DEFAULT_GREEN_BOUNDS`); AI columns null. **Behaviour must not change on day one.** Add a test that runs one junction for a few cycles before and after and gets identical phase timings.
3. `phase_durations` keeps `yellow`, `allred` and `truck_share` (clearance stays per junction). Stop reading `thru` / `left_phase`, and leave the columns in place for now. Say in your report whether anything still reads them.
4. **Limits:** extend `TIMING_LIMITS` with `range: { min: 5, max: 60 }` and keep one `timingRefusal()`-style check for the whole plan.
5. **`db:rebuild-phases`** (`src/scripts/rebuildPhases.ts`): when a junction's phases are rebuilt, re-seed its `phase_timing` rows. Keep a value where the phase index and kind still match; otherwise use the default for the kind. Write what changed to the audit log, so timings are never silently lost.
6. `PhaseTimingModel` with typed numeric coercion. Remember that `pg` returns NUMERIC as a string; see the comment in `phaseDuration.model.ts`.

## Stage 3: controller and AI

1. `SimState.G` gets per-phase arrays: `greens[]`, `minGreens[]`, `maxGreens[]`, `aiMin[]`, `aiMax[]` (null = no AI tuning). Load them at startup from `phase_timing`.
   - `planDur(S, p)` returns `greens[p]`.
   - The adaptive green for phase `p` is clamped to `[minGreens[p], maxGreens[p]]` in adaptive mode. In AI mode it is clamped to the AI range intersected with the limits. The floor computation (`controller.ts` ~line 116) sums the per-phase minimums.
2. **Command shape:** `setTiming` becomes `{ kind: 'setTiming', yellow?, allred?, phases?: [{ idx, green?, minGreen?, maxGreen? }] }`.
   - It is validated as a whole against the limits and applied **from the start of the next cycle** (the current phase finishes its yellow and all-red).
   - It is persisted, and audited with before/after and an optional `reason`.
   - Keep accepting the legacy `{ thru, left }` for now by expanding it to every phase of that kind, so old callers and tests keep working, and mark it deprecated.
   - Update every caller: the REST `durationPatchSchema` route, the socket, `lib/ai/actions/kinds/junction.ts`, `reviewer.ts`, `revert.ts`, `experimentRunner.ts` `VariantParams`, `analysers/runner.ts`, and `tools/read.ts` / `act.ts`.
3. **AI tunes inside human limits:**
   - `minGreen` / `maxGreen` proposals become per-phase AI ranges (`aiMin` / `aiMax`), persisted in `phase_timing.ai_*` so they survive a restart.
   - `safety.ts` refuses any AI range outside the phase's limits, with a clear reason. The AI can **never** change `min_green` / `max_green` itself, whatever the autonomy level.
   - When a person narrows a limit below the AI's current range, pull the AI range inside it from the next cycle.
   - The emergency stop (`resetGreenBounds`) clears the AI ranges and `preferredPhase`; it does not touch the human limits.
4. **"Ask to widen a limit":**
   - Track per-phase max-outs: a green ended at its effective max while that phase still had a queue.
   - When a phase on an AI junction maxes out in most cycles over a window (start with ≥ 80% of the cycles in the last 30 min, configured in one place) and its queue is growing, the reviewer creates an inbox suggestion: "widen P2's longest-green limit 35 → 45 s". Include the evidence and a sandbox comparison, as reviewer suggestions already do.
   - It is **never auto-applied**.
   - After a decline, don't ask again for that phase for 24 h.
5. `preferredPhase` stays as it is.

## Stage 4: API, approvals and notifications

1. `GET /api/junctions/:id/timing` returns `{ yellow, allred, phases: [{ idx, name, kind, legs, green, minGreen, maxGreen, aiMinGreen, aiMaxGreen, aiSetAt }], limits, updatedAt, updatedBy }`. Anyone who can see the junction can read it.
2. `PUT /api/junctions/:id/timing` with `{ yellow?, allred?, phases?, reason?, alsoSetFixed? }`:
   - Guarded by `requireJunctionControl` plus the `timing` permission (admins always).
   - It goes through `executeCommand`, so limits, audit and the socket all apply.
   - `alsoSetFixed` also sends `setMode fixed`, which needs `mode`.
3. `GET /api/junctions/:id/timing/suggest` returns suggested greens for every phase, using Webster's method: cycle C₀ = (1.5L + 5)/(1 − Y), clamped to 40–120 s; greens split by each phase's critical flow ratio, then clamped to the limits.
   - Use measured per-movement flow (the controller's own flow estimate, and history from `metrics_snapshots` where it helps). **Tell me which source you used** and how many days.
   - The demo's `suggestFromTraffic()` is the reference.
4. `POST /api/junctions/:id/timing/test` with a draft plan runs a 15-minute A/B with identical arrivals through `ExperimentRunner`, saves it as an experiment, and returns `{ currentWait, draftWait, experimentId }`.
5. **Notify admins when a maintainer changes timing.**
   - When a non-admin applies a timing change, or approves an AI timing request, create an inbox item for admins (kind e.g. `timing_changed`). It holds the actor, a per-field before → after diff, the reason, and an **Undo** action. Undo restores the previous plan through the same command path, is audited "Undid <name>'s change", and tells the maintainer.
   - Follow the `manualIdleWatch` / `upsertIncident` pattern. Texts are keyed in all four languages.
6. **Approvals:** `POST /suggestions/:id/approve` stays admin-only, **except** for suggestions whose action is only timing (greens, AI ranges, limit widening). Those may also be approved by a maintainer with `timing` for that junction's zone, and that approval triggers the admin notification above. Whoever acts first wins, and the item closes for everyone. Users without the permission see the item read-only, with "needs Edit timing plans".

## Stage 5: junction desk UI (match the demo)

1. **Timing plan card:**
   - A per-phase table (phase, fixed green, adaptive range, or "limits · AI now" on AI junctions, and load), then yellow·all-red, fixed cycle and estimated wait.
   - A mode-aware note saying what each value does in the current mode.
   - "Edit timing plan" for users who may edit. For everyone else, a read-only note naming the permission.
2. **Notices on the card:** an admin sees "<name> changed this plan" or "<name> approved an AI request" with the diff, reason, **Undo** and **Mark as seen**. Users who may edit see the AI's "asks to widen a limit" card with **Widen** / **Keep**.
3. **Editor drawer:**
   - A green slider + number per phase, showing the phase's traffic and load.
   - **Suggest from traffic**, which fills the draft only and can be undone.
   - Yellow and all-red for the whole junction.
   - A per-phase range table. On AI junctions this table shows the limits with a bar: outline = limit, fill = the AI's current range. Warn when a new limit would cut the AI's range.
   - Impact estimate: cycle, average wait (show "near capacity" rather than a number when Webster's estimate passes 180 s), busiest-phase load, and per-phase load bars with a capacity marker.
   - A simulator test.
   - Review step: the diff, the checks, an "also switch to fixed" checkbox when not fixed, an optional reason, and **Apply from next cycle**. Validation messages as in the demo: yellow under 3 s is refused as the safety minimum; a green under 10 s warns about pedestrians.
4. **Cycle preview:** a junction diagram at the **real leg angles** (`junction_def.leg_angles`), the cycle bar with a playhead, and 1×/4×. It plays the draft while the editor is open.
   - **Left-hand traffic:** approach lanes, stop lines and signal heads are on the **driver's left** half of each road.
   - Draw kerbs, zebra crossings, stop lines, lane arrows that light up on green (a separate right-turn arrow where a junction has right-turn phases), heads rotated to the road, and pill labels with each leg's flow.
   - Copy `buildJunction()` from the demo. It must look right in light and dark themes.
5. **History** comes from the audit log, with Undo on the latest plan change.
6. Everything is localized in en/ja/zh/ko: use keys, with no hard-coded strings (the lint rule and parity test must pass). Add new terms (limit, adaptive range, fixed green, load, all-red) to `frontend/src/messages/GLOSSARY.md`.

## Done means

- All suites pass and the new tests cover:
  - limits on every path
  - the manual-permission fix
  - `timing` permission and zone scope
  - migration parity (no behaviour change on day one)
  - per-phase controller timing
  - AI ranges refused outside limits
  - limit-widen request, decline cooldown
  - the maintainer change → admin notification → Undo
  - maintainer approval of a timing suggestion
- On a live run:
  - an admin and a maintainer with `timing` can both apply a per-phase change on T14 that takes effect next cycle;
  - the admin sees the notice and Undo works;
  - a technician cannot enter Manual;
  - a restart keeps the per-phase values and the AI ranges.
- A report per stage. Do not push.
