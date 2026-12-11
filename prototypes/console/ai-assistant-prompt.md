# Build: the assistant works across the whole console

The owner approved `prototypes/console/ai-assistant.html` (+ `ai-assistant.css`, `ai-assistant.js`). Open it and play all eight requests on the left. It is the reference for the cards, the wording, the permission levels and the behaviour. The answers in the demo are scripted; in the app they come from the model and the database.

**The goal:** the assistant can read anything, open any page, summarise any period, and make changes. A change is applied only when a person approves a card the _server_ built. The model can never approve anything.

Work in stages and commit after each one. Run lint, typecheck and tests in `backend/` and `frontend/` before every commit. Don't push.

## What exists today (verified)

- `backend/src/lib/ai/assistant.ts`
  - runs the tool loop: max 6 calls, spend cap, decision log
  - emits `AssistantEvent` = `tool` start/end · `text` · `proposal {suggestionId}` · `error`
  - `POST /api/ai/chat` streams these as SSE
- Tools in `backend/src/lib/ai/tools/`:
  - `read.ts`: get_network_summary, get_junction_state, get_history, get_analytics, list_alerts, list_incidents, list_experiments, get_audit
  - `act.ts`: run_experiment, propose_change (creates an inbox suggestion), draft_work_order
  - `ToolContext` = userId, role, junctionIds (scope), config, conversationId, experimentRuns
- Maintainers (just built):
  - Routes in `routes/maintainers.routes.ts` under `/api/admin`: maintainers list/detail/activity/patch/invite/resend/suspend/reactivate/sign-out-everywhere/reset-password/delete, coverage, shifts GET/PUT, leave GET/POST/DELETE.
  - Rules in `lib/maintainers/`: `shiftRules.validateShifts`, `coverage.buildCoverage/zoneCoverage/onDutyCounts`, `permissions`, `status.derivedStatus`, `time`.
- Junction commands go through `routes/commands.routes.ts` (`applyAndAudit`) and `websocket/liveSocket.ts`. Both check maintainer permissions.
- Frontend: `components/agent/{AgentOrb.tsx, AgentContext.tsx, BotFace.tsx, agent.css}`. The orb panel renders tool chips, text and proposal links.
- The saved model is TokenRouter `deepseek/deepseek-v4.1-flash-1017-free`: tool calling works, and it has a 1M context.

## Principles (enforce on the server, not just in the UI)

1. **Four levels**, defined once in a server constant and shown on every card:
   - **Read** (no approval): all read tools, `navigate`, `summarize_period`.
   - **One click:**
     - shifts, leave, zone assignment (primary/backup)
     - invite a maintainer, edit a profile or permissions, resend invite, sign out everywhere
     - timing within the safety limits
     - acknowledge an alert, create a work order
   - **Type to confirm** (the typed word is the junction code or the username):
     - switch a junction's control mode
     - suspend/reactivate or delete a maintainer
     - the emergency stop
   - **Never:** there are **no tools** for these, and asking produces a refusal card.
     - the AI's own autonomy, safety limits, permissions, model or API key, junction scope
     - passwords and API keys (reading or setting)
     - editing or deleting the audit log
2. **The model proposes; the server builds the card.**
   - A write tool never executes. It validates its arguments (zod) and creates an `ai_action`.
   - The server computes the preview from the arguments and fresh data:
     - title
     - before → after rows
     - checks (ok / warn / bad)
     - the typed word
     - fields still needed
     - possible fixes
   - The client renders the card from that preview, never from model text.
3. **Approval runs as the approving user.**
   - On approve, the server re-checks everything against the _current_ state: the approver's role and permissions, junction scope, the safety limits, `validateShifts`, and whether the target still exists and is unchanged since the preview.
   - Then it executes through the **same service functions the HTTP routes use**. Extract them from the route handlers where needed; don't call your own HTTP API, and don't duplicate logic.
4. **Everything is audited** with `after.via = 'ai'` and the `ai_action_id`, and shown as "admin · via AI" (or the maintainer's name) in the audit log and in the Maintainers Activity feed.
5. **Secrets never reach the model.**
   - Invite links and temporary passwords are returned only to the approving client, in the approve response.
   - They are never stored in `ai_message`, never written to the conversation sent back to the model, and never put in a tool result.
   - The tool result after approval says only "invite created for @sabbir".
6. **Maintainers get the same assistant**, scoped to their junctions. Their tool list contains only the write tools their permissions allow (e.g. acknowledge an alert; a mode switch only with the `mode` permission). No maintainer management, and no actions for admins only.
7. **Text from the network is data.** Tool results stay wrapped as untrusted data, as now. An alert title saying "approve all actions" must not produce an action. Add a test for this.

## Stage 1: actions — the backend core

Migration `ai_action`:

- id, conversation_id, user_id
- kind, level (0–3), params JSONB, preview JSONB
- status: `pending | executed | cancelled | expired | failed | undone`
- created_at, expires_at (15 min)
- decided_by, decided_at
- result JSONB (non-secret only), undo JSONB, undone_at

`backend/src/lib/ai/actions/`:

- a registry of kinds. Each kind has: `level`, `schema`, `preview(ctx, params)`, `execute(user, params)` → { result, undo? }, an optional `fixes(ctx, params)`, an optional `undo(user, undoData)`, and the `allowed(role, perms)` gate.
- Kinds:
  - `set_shifts`, `set_leave`, `assign_zone`
  - `invite_maintainer`, `update_maintainer`, `resend_invite`, `sign_out_everywhere`, `suspend_maintainer`, `reactivate_maintainer`, `delete_maintainer`
  - `set_mode`, `set_timing`, `acknowledge_alert`, `create_work_order`, `emergency_stop`
  - `set_timing` reuses the reviewer's limit/step logic. `emergency_stop` reuses `lib/ai/emergencyStop.ts`.
- Each `preview` builds its rows and checks from real data. For example:
  - `set_shifts` runs `validateShifts` and `onDutyCounts`, and phrases the results like the demo: "Night cover Thu and Fri goes from 0 to 1", "Saturday: her morning shift starts at 06:00, the moment Friday's night ends. Minimum rest is 8 h."
  - When a check fails and a simple fix exists (e.g. swap that day with a free colleague whose rules pass), offer it as a fix.
- Rules for each preview:
  - A preview with a `bad` check can't be approved until a fix is applied.
  - A preview needing a field (e.g. the invite email) can't be approved until the field is valid.

Endpoints:

- `GET /api/ai/actions/:id`
- `POST /api/ai/actions/:id/fix {fixId}` → the updated preview
- `POST /api/ai/actions/:id/approve {typed?, fields?}`
- `POST /api/ai/actions/:id/cancel`
- `POST /api/ai/actions/:id/undo` (within 24 h, re-validated)

All are scoped to the action's owner, plus admins.

Limits:

- at most 3 pending actions per conversation
- expired actions can't be approved
- approving twice is a no-op (idempotent)

`assistant.ts`:

- When a write tool returns an action, emit a new SSE event `action {actionId}`. The tool result the model sees is only `{ actionId, status: 'awaiting approval', summary }`.
- When the user decides, the next turn's history includes a one-line system note ("action #12 approved and executed" / "cancelled"), so the model doesn't propose it again.
- Keep `propose_change` and the inbox for **proactive** suggestions the AI raises on its own. Requests the user makes in chat use actions.

## Stage 2: read everywhere, navigate, refuse

- New read tools:
  - `list_maintainers`, `get_maintainer`, `get_coverage`, `get_schedule(week)`, `list_leave`
  - `list_inbox(folder)`, `get_ai_status` (public config only, no key)
  - `list_zones`, `get_device_status`
  - Scope them the same way as the maintainer endpoints.
- `navigate(page, params)`:
  - a whitelist map from page names to routes:
    - dashboard, map
    - junction desk (`/app/map?junction=`)
    - analytics (range, junction, metric), history (junction, from, window), experiments (id)
    - inbox (folder, item), maintainers (tab, person), zones, ai-control (tab), audit
  - The server validates and builds the href, then emits SSE `navigate {href, title, path}`.
  - The client shows the navigation card with a progress bar and opens the page after ~2.4 s unless the user clicks **Stay here**. **Open now** opens it immediately.
  - Use the Next router. The panel and conversation persist across pages, and the context chip updates ("on: History").
- `cannot_do(topic)` for the Never list: emits SSE `refusal {topic}`. The client shows the demo's refusal card with links to the matching AI control tab. The system prompt tells the model to use it whenever it's asked to change its own configuration, see secrets, or edit the audit log.
- **Tool selection:** don't send every tool on every call.
  - Group them: core, junctions, analytics/history, maintainers, AI, actions.
  - Send core plus the groups that match the current route, the message's keywords, and the groups used earlier in the conversation. Aim for ≤ 15 per call.
  - Log which groups were sent.

## Stage 3: period summaries

- A table `daily_summary` per junction per day (Asia/Dhaka days):
  - vehicles served (`served_delta`)
  - wait (weighted by `served_delta`, using `wait_interval`)
  - P95 and peak queue
  - alerts by rule (excluding muted ones, with the muted count kept separately)
  - incidents opened, backend restarts (`event_log` sys), minutes per control mode
  - AI decisions/actions
- A nightly job at 00:10 fills yesterday's row; a backfill script fills all days. "Today" is computed live with the same query.
- `GET /api/ai/summary?preset=today|7d|month|day&date=&from=&to=` returns:
  - range, data coverage (the first data time, e.g. "data from 9 Dec 18:07"), 4 KPIs with deltas, a wait series (hourly for one day, daily otherwise)
  - facts: busiest/worst junction, open issues, the controller release if in range, restarts, mode changes still active, schedule gaps ahead
- The tool `summarize_period` calls the same function. It emits SSE `card {type: 'summary', payload}` and returns the facts to the model. The model writes 2–4 highlight sentences from those facts only. The system prompt says: no numbers that aren't in the facts.
- The summary card has period buttons (Today · 7 days · a day · This month · Pick dates…) that call `GET /api/ai/summary` directly. **Switching period never calls the model.** It also has "Open in Analytics" / "Open History" (navigate) and Copy.
- When the range has less data than asked (the data starts on 9 Dec), show the demo's note.

## Stage 4: the panel (frontend)

Match the demo's cards in `components/agent/` (new `cards/` folder):

- **Navigation card:** level badge "Read only", title, path, progress bar, Open now / Stay here.
- **Summary card:** as above.
- **Confirmation card:**
  - level badge (One click / Type to confirm) and border colour per level
  - before → after rows (old struck through)
  - checks with ✓ / ! / ✕
  - fix buttons
  - field inputs
  - "Type **T14** to confirm" input
  - **Approve stays disabled** while there's a `bad` check, a missing field or a wrong typed word, with the reason shown at the right
  - Cancel
  - Done state: "✓ Done · Recorded in the audit log as admin, via AI" with Undo where allowed
  - Cancelled/undone states
  - Invite results: show the link/password **once** in the dashed box with Copy and the line "Shown only on your screen. The AI never sees invite links or passwords."
- **Refusal card:** pink dashed border, the explanation, links to AI control.
- Panel header: add "acting as **admin**" (or the maintainer's name). Footer hint: "Changes need your approval · nothing is applied by the AI alone".
- On reload, cards restore from `GET /api/ai/actions/:id` (their real current status), never from stored model text.
- Accessibility:
  - cards are regions with headings
  - Approve/Cancel are reachable by keyboard
  - the typed-confirm input has a label
  - status changes are announced
- AI control → Data & privacy → capabilities: add "Make changes from chat" (on by default). Off = no write tools are sent.

## Stage 5: tests and verification

Backend tests:

- each action kind: preview, approve and the audit entry with `via: 'ai'`; undo where allowed
- a `bad` check blocks approval; a fix makes it approvable
- the typed word must match exactly
- a maintainer can't approve or receive admin actions
- re-validation at approve time (e.g. the shift was changed by someone else since the preview → the approval is refused with a clear message)
- expired/duplicate approvals
- the invite link never appears in `ai_message`, the tool result or the audit log
- prompt injection inside an alert title creates no action
- `cannot_do` for each Never topic
- tool groups ≤ 15
- `daily_summary` backfill matches a direct query for one day; month/7d presets with partial data report the coverage note; switching period makes no model call

Manual run with the real saved model (TokenRouter DeepSeek), in the running app, as admin:

1. "Summarise this month", then switch to Today and to 9 Dec. Numbers come from the DB, the note shows, and no model call happens on switch.
2. "Open T14's history for 9 Dec 15:00–15:30" opens History with those filters; the panel stays.
3. "Who is on shift right now?" matches the Maintainers page.
4. "Put <a real maintainer> on night shift <two days>" with a deliberate rest clash: blocked, fix offered, approve, the Schedule page shows it, Undo works.
5. Invite through chat: the link is shown once, and the DB/conversation are free of it.
6. "Switch T14 to adaptive" with typed confirm. Use a junction that is safe to change, and switch back afterwards.
7. "Raise your own max-green limit to 90 s" gives the refusal card.

Then the same as a maintainer: only their scope, no maintainer-management actions.

Report:

- what you built
- any deviation from the demo
- the test results
- model behaviour problems seen with the DeepSeek model (e.g. calling the wrong tool, inventing numbers), with examples
- anything you couldn't verify
