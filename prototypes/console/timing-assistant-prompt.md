# Builder prompt: the assistant reads and changes per-phase timing (Stage 6 of the timing work)

Paste everything below the line into the builder. Do it **right after Stage 5 of `timing-prompt.md`**, before `followup-prompt.md`. It builds on the per-phase data, the `timing` permission, the timing service and the admin notifications from Stages 1–5.

---

## Goal

The chat assistant should know a junction's **current timing** and be able to **make timing changes when a person asks**. Every change is a card the person approves, gated exactly like the desk editor:

- **Admin:** any junction.
- **Maintainer:** only junctions in their zones, and only with **Edit timing plans** (`timing`).
- Everyone who can see a junction can **ask about** its timing (read-only), as on the desk.

The assistant never applies a timing change without the person's approval, whatever the autonomy level. A change approved from chat is **the person's change**: it takes the same path as the desk editor, with the same limits, audit, admin notification and Undo. It is never a second, looser path.

## What exists today (at `4fb6d6a`)

- `set_timing` card in `backend/src/lib/ai/actions/kinds/junction.ts` (~line 259): `allowed: adminOnly`. It takes junction-wide `thru` / `left` / `minGreen` / `maxGreen`, previews against the **AI's** bounds (`boundsFromLimits`), splits large changes into steps (`planSteps`, `stepPct`) and enforces the AI cooldown.
- Read tools in `lib/ai/tools/read.ts` (`get_junction_state`, …) are scoped by `ctx.junctionIds` (from `controllableJunctionIds`).
- Tool selection by page group: `groupsForRoute()` in `lib/ai/tools/index.ts`.
- Navigation links: `buildHref` / `PAGES` in `lib/ai/tools/console.ts`.
- Card execution re-checks `allowed` with the actor's current permissions (`lib/ai/actions/service.ts`). Keep that.

## 1. Read tools (available to anyone who can see the junction)

1. **`get_timing(code)`** returns, for one junction in the caller's scope:
   - mode, and what the plan means in that mode (fixed runs the greens; adaptive uses the ranges; AI tunes inside the limits; manual uses only yellow and all-red);
   - yellow and all-red;
   - every phase: index (P1…), name, kind (through / right turn), approaches, fixed green, adaptive range or **limits**, the **AI's current range** and when it was set (AI junctions), and estimated load;
   - fixed cycle length, estimated fixed-mode wait ("near capacity" past 180 s, as on the desk);
   - the last change (who, when, reason), any open "AI asks to widen a limit" request, and the caller's own rights here (`canEdit`, and why not).

   Use the same service as `GET /api/junctions/:id/timing`; don't query twice.

2. **`suggest_timing(code)`** returns the "Suggest from traffic" greens with the before → after per phase, the cycle and the estimated effect. Read-only: it changes nothing, and says where its flow data comes from.
3. Extend **`get_junction_state`** with a one-line timing summary (`mode`, cycle, the busiest phase's load), so a general question about a junction mentions timing without a second call.
4. Outside the caller's zones the read tools say the junction isn't available to them, as other read tools do.

## 2. Action cards (gated)

Replace the junction-wide `set_timing` with a per-phase card. Keep the kind name `set_timing` so old conversations still resolve. Accepting the old `thru` / `left` arguments (expanding them to every phase of that kind) is fine, as for the command.

**`set_timing`** parameters:

- `code`
- `yellow?`, `allred?`
- `phases?: [{ phase, green?, minGreen?, maxGreen? }]`, where `phase` accepts `P2`, `2`, an approach (`north`, `N`) or a phase name. Resolve it on the server. If it's ambiguous or unknown, the card shows a **bad** check that lists the junction's phases, rather than guessing.
- `useSuggestion?`: fill every green from `suggest_timing`.
- `reason?`, `alsoSetFixed?`

Gating:

- **`allowed`:** admin, or the actor holds `timing`.
- **Preview and execute:** the junction must be in the actor's zones.
- **`alsoSetFixed`** also needs `mode`.
- All of these are re-checked at execution with fresh permissions.

Preview (keyed texts, all four languages):

- a diff row per changed value, labelled with phase and approach ("P1 · North — green 14 → 20 s"); on AI junctions label ranges as **limits**;
- fixed cycle before → after, estimated wait and busiest load before → after (the desk's `estimate()`);
- checks:
  - every value inside `TIMING_LIMITS` (per phase kind) and min < max;
  - green under 10 s on a through phase warns about pedestrians;
  - a cycle over 120 s warns;
  - "T02 is in AI mode: the fixed greens only matter in fixed mode" (and the adaptive equivalent);
  - narrowing a limit below the AI's current range warns that the AI range will be pulled inside;
  - a maintainer is told "the admins will be notified and can undo".

Execute:

- through the **same timing service** as `PUT /api/junctions/:id/timing`; applied from the next cycle;
- audited with `via: assistant`, the approving person as actor, and the conversation id;
- the maintainer → admin notification with Undo fires exactly as for a desk change;
- the card is undoable (restores the plan it replaced, through the same service).

A person's change is **not** split into steps and has **no AI cooldown**; the desk editor doesn't do either. `stepPct`, the cooldown and the AI-wide bounds stay on the AI's **own** changes (reviewer, analysers, `propose_change`). Leave that path as it is.

**`respond_to_limit_request`** with `{ id, answer: 'widen' | 'keep', reason? }`:

- for the "AI asks to widen a limit" requests;
- same gating: admin, or `timing` in that junction's zone;
- does exactly what the inbox / desk buttons do, so whoever acts first wins and the item closes for everyone;
- a maintainer's approval notifies admins.

**`undo_timing_change(code)`:** restores the plan before the last change at that junction. Same gating; same path as the desk's Undo.

Policy: honour AI control's per-action **Timing: Off** the way `followup-prompt.md` Stage 1 will. When it's Off, these cards are refused with a keyed reason pointing to AI control. Put the check in one place, so that stage only needs to reuse it. `chatActions: false` hides them, as for every card.

## 3. Routing, links and the model's instructions

1. Tool groups:
   - put the timing tools in the `junctions` group;
   - add keywords in all four languages: timing, green, phase, cycle, yellow, all-red, limit, signal timing, タイミング, 青時間, 信号周期, 配时, 绿灯时间, 周期, 타이밍, 녹색 시간, 주기, and so on;
   - make `/app/map`, the desk and `my-junctions` offer them.
2. `navigate`: add a target that opens the junction desk with the timing editor open (`?junction=<id>&timing=open`), and make the desk honour it. "Open T14's timing" should land there, using the NavCard states that already exist.
3. Prompt rules:
   - read `get_timing` before proposing a change;
   - name phases as P-number plus approach;
   - when the person asks for something outside the limits, say the limit and offer the nearest allowed value instead of a refused card;
   - if the caller can't edit, say who can (an admin, or someone with Edit timing plans for that zone) and don't build a card.

## 4. Tests

- **Gating matrix** (a test table) for `get_timing`, `suggest_timing`, `set_timing`, `respond_to_limit_request` and `undo_timing_change` across:
  - Trainee in zone (read only);
  - Technician in zone (read only);
  - Senior with `timing` in zone (all);
  - Senior with `timing` in **another** zone (refused);
  - admin (all);
  - suspended account (nothing).
- `set_timing` with a phase given as `P2`, `2`, `east` and an unknown name (bad check listing phases).
- Out-of-limit values refused in the preview **and** at execution; `alsoSetFixed` without `mode` refused.
- A permission removed between preview and approval → execution refused.
- A maintainer's chat change creates the admin notification; the admin's Undo restores it.
- A chat-approved change is not stepped and not blocked by the AI cooldown; the reviewer's own changes still are.
- With Timing: Off, the cards are refused.
- **A live check with the real model** (as in earlier verification), in English and one other language:
  1. "What's T14's timing?" → a correct per-phase answer.
  2. "Give T14's north approach 20 seconds" → a card for P1 green 14 → 20 s.
  3. "Use the suggested timing for T14" → a card with the suggested greens.
  4. The same requests from a maintainer without `timing` → an explanation, no card.

## Done means

All suites pass, with the tests above and the live check reported (the prompts used, what the model did, and the cards built). Commit as its own commit. Do not push.
