# Builder prompt: AI settings that switch things off, and a zone-aware inbox

Paste everything below the line into the builder **after the per-phase timing work (`timing-prompt.md`) is committed**. Parts of it build on that work.

---

## Goal

Two kinds of fix, found by reading the code at `230f924`:

1. **The AI control settings that _switch something off_ are not fully enforced.** The settings that _allow_ things work. But a per-action policy set to **Off** is not checked anywhere, and the **junction scope** only covers part of the AI's work. Today every gap still only creates a suggestion that a person must approve, so none of this is a safety hole. The screen promises behaviour the backend doesn't deliver, though, and it must.
2. **The Agent inbox treats maintainers as admins without admin powers.** They get "Needs you" items and badge counts they can't act on, a network-wide briefing (including AI spend), and no word about outcomes in their own zones. They also can't close an incident or create a work order in their zones.

Work in the stages below. **Commit after each stage**, run the backend and frontend suites before each commit, and **do not push**. Every new text is keyed in en/ja/zh/ko (the lint rule and parity test must pass). Report per stage: what changed, test counts, and anything you decided.

## Stage 1: per-action "Off" really blocks the action

Today `mayApplyAutomatically()` (`lib/ai/agentConfig.ts`) only asks "is it Auto?". Nothing asks "is it Off?":

- The analysers in `lib/ai/analysers/runner.ts` create suggestions of kind `rule` (~line 220), `mode` (~340), `timing` (~379) and `wave` (~482) whatever the policy says. Only `wave` is gated, by a capability.
- The reviewer (`lib/ai/reviewer.ts`, ~line 436) still sends timing and prefer proposals to the inbox when their policy is Off.
- The chat assistant's action cards (`lib/ai/actions/kinds/*.ts`, `lib/ai/tools/act.ts`) never look at the policy.

Fix:

1. Add one helper next to `mayApplyAutomatically`, e.g. `mayPropose(config, action)`, which returns false when the overall autonomy is Off **or** that action's policy is Off. Use it on **every** path that can propose or apply an AI action:
   - analysers: do not create the suggestion;
   - reviewer: do not propose that part; record the decision as "not proposed: policy off";
   - chat cards: the card is refused with a clear, keyed reason ("Timing changes by the AI are switched off in AI control");
   - inbox `applyAction`: refuse at approval time if the policy was switched Off after the suggestion was written.
2. Map each suggestion/card kind to its action once, in one table: `timing`, `prefer`, `wo` (work orders), `mode`, `wave`, `rule`. Don't scatter string checks.
3. When a policy is switched to Off, existing **pending** suggestions of that kind are marked `expired` (reason "switched off in AI control") so they leave "Needs you". Audit it.
4. Tests: one per action kind and path. Off → nothing created and approval refused; Suggest → created, not applied; Auto → applied only where `NEVER_AUTO` allows.

## Stage 2: junction scope applies everywhere

The scope in AI control is respected by the reviewer (`reviewer.ts:332`) and by switching to AI mode (`guard.ts:21`), but **not** by the analysers or the chat assistant's actions.

1. One helper, `inAiScope(config, junctionIds)`: an empty scope means all junctions; otherwise **every** junction the item touches must be in scope.
2. Analysers: skip findings outside the scope. A network-wide finding (no junction, e.g. an alert-rule debounce) is still allowed. A multi-junction one (a green-wave corridor) needs all its junctions in scope.
3. Chat action cards that act on a junction refuse outside the scope, with a keyed reason. Read-only tools still answer about every junction the user can see; the scope limits what the AI **changes**, not what it **explains**.
4. Tests for each.

## Stage 3: the AI's effective green range

After the timing work, each phase has human limits (`min_green` / `max_green`). AI control also has AI-wide bounds (`limits.minFloor` / `maxCeil`, via `boundsFromLimits()`). Make the AI's effective range for a phase the **intersection**: `max(min_green, minFloor) … min(max_green, maxCeil)`.

- The safety check, the reviewer's prompt context and the "ask to widen a limit" logic all use this one function.
- If the intersection is empty (the admin set a phase limit outside the AI bounds), the AI leaves that phase alone. Show this on the desk's limits table as "outside the AI bounds — the AI does not tune this phase".
- Also check that the chat assistant's `set_timing` card (`lib/ai/actions/kinds/junction.ts` ~line 259, `allowed: adminOnly`) follows the new rule: admin, **or** a maintainer with `timing` for that junction's zone. Do the same for `set_mode` + Manual, which needs `manual` since the timing work.

## Stage 4: maintainers can close incidents and create work orders, in their own zones

`POST /incidents/:id/close` and `POST /incidents/:id/work-order` in `routes/inbox.routes.ts` are `authorize('ADMIN')`. The chat card `create_work_order` (`kinds/junction.ts` ~line 610) is `adminOnly`.

1. Allow a maintainer when **every** junction of the incident is in their zones (`controllableJunctionIds`) **and** they hold `control` ("Take control and operate"). Admins as now. Network-wide incidents (no junction) stay admin-only.
2. Closing takes an optional note ("what was done"), kept on the incident and in the audit log.
3. Same rule for the chat card, through the same check, not a copy of it.
4. When a maintainer closes an incident or sends a work order, admins get an informational item (not a to-do) with who, what and the note.
5. Tests: in zone with permission → allowed; other zone → 403; without `control` → 403; network-wide → admin only.

## Stage 5: "Needs you" counts only what this person can act on

Today the folder, the badge and the bot's nudge (`InboxListModel.counts` / `newestPending` in `models/inboxList.model.ts`) count every open item in scope. The suggestion pane then shows maintainers only "admin only" (`frontend/src/components/inbox/Panes.tsx:262`).

1. One backend function, `canAct(user, item)`, used for the folder, the counts, the nudge **and** the action buttons (the frontend should get it as a field on each item, not work it out from the role):
   - **Admin:** everything open.
   - **Maintainer:** incidents in their zones when they hold `control`; timing suggestions (greens, AI ranges, limit widening) in their zones when they hold `timing`.
   - Everything else in their scope is still **visible**, but as information: it appears in its normal folder without the "needs you" mark, and the pane says who can act ("An admin decides this").
2. The badge and the nudge use the same rule, so a maintainer is never nudged about something they can't resolve.
3. Tests: the same suggestion is "needs you" for an admin and for a maintainer with `timing`, but not for a maintainer without it.

## Stage 6: briefings per zone, and outcome notices

1. **Briefings** (`writeBriefing` in `lib/ai/analysers/runner.ts`) are one network-wide text, and every maintainer sees all of it, **including today's AI spend in USD**.
   - **Admin:** the network briefing as now.
   - **Maintainer:** a briefing for **their zones**: waits, busiest junction, open incidents and pending items in their zones, and their shift if they have one. **No AI spend.** A short "network at a glance" line (overall average wait) is fine.
   - Build the zone section from the same data, filtered by zone; no second AI call is needed. Store it per zone (or per user if simpler; say which). The inbox shows each person their own.
2. **Outcome notices for maintainers**, informational and scoped to their zones:
   - a suggestion for one of their junctions was approved, rejected or undone (who and when);
   - their own timing change was undone by an admin (from the timing work), with the admin's name;
   - an incident in their zone was closed by someone else.

   These need a recipient. If the timing work added a per-user notice table for the admin notifications, reuse it; otherwise add one (`inbox_notice`: recipient user id, kind, i18n title/body, junction ids, created_at, read). Notices never count as "needs you".

3. Tests for each notice and for the briefing split (a maintainer's briefing never mentions other zones' junctions or the AI spend).

## Stage 7: the chat assistant's gating for maintainers

Checked live with `toolSpecs()` for a maintainer in zone North (T14) with no permissions. Most of the gating is right:

- people and schedule cards and people reads are admin-only;
- `set_mode` is only offered with `mode`;
- read tools return only their zones;
- cards re-check `allowed` with fresh permissions when they run.

These are not right:

1. **`get_ai_status`** (`lib/ai/tools/console.ts` ~line 326) has no gate. A maintainer gets the full AI configuration: autonomy, every capability, limits, action policy, model, provider, **today's spend and the daily cap**. AI control is an admin page. For maintainers, return only what helps them: whether the AI is on, the autonomy level, and whether **their** junctions are in the AI's scope. Spend, cap, model and provider are admin-only.
2. **`propose_change`** (`lib/ai/tools/act.ts` ~line 163) is offered to every maintainer, even one with no permissions, for **any** kind. That includes `rule`, a network-wide suggestion with no junction, which then lands in the admins' inbox from someone whose scope it is outside.
   - Require the permission that matches the kind: `mode` → `mode` (and `manual` for Manual), `timing` / `prefer` → `timing`.
   - `rule` and `wave` → admin only.
   - Record who asked ("proposed via the assistant by <name>"), so the admin sees it was a maintainer's request.
3. **`draft_work_order`** and **`run_experiment`** are offered to every maintainer, including a Trainee with no permissions.
   - Gate `draft_work_order` like Stage 4: their zones + `control`.
   - Gate `run_experiment` on `control`.
4. **`get_audit`** gives a maintainer the audit rows for their junctions, while the Audit log page is admin-only. That's acceptable (it's their junctions' history), but keep it deliberate:
   - keep it zone-scoped;
   - drop raw `after` payloads for maintainers (a summary line only);
   - add a test that a maintainer never sees rows without a junction.
5. Tests: the tool list a Trainee, a Technician, a Senior with `timing`, and an admin are offered matches a table you put in the test, so a future tool can't slip through without a decision.

## Done means

- All suites pass, with the tests above.
- On a live run:
  - with Timing set to Off in AI control, no timing suggestion appears from any path, and a pending one expires;
  - with the scope set to T01–T05, no analyser suggestion or chat change touches T14;
  - a maintainer in T14's zone with `control` can close a T14 incident with a note, but not a T01 one in another zone;
  - a maintainer without `timing` sees a timing suggestion as information, with no badge or nudge;
  - a maintainer's briefing lists only their zones and no spend.
- A report per stage. Do not push.
