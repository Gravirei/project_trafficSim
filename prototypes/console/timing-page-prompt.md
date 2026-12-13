# Builder prompt: a Timing plans page (list of junctions + per-junction timing view)

Paste everything below the line into the builder.

---

## Goal

Timing plans get their own home in the console. Today the editor is a panel on the junction desk, and **closing it drops the user back onto the junction desk**, so there's no place to look at or work through timing across the network. Build:

1. A **Timing plans** item in the left sidebar, opening **`/app/timing`**: every junction the user may see, as **cards grouped by zone**, with load at a glance.
2. **`/app/timing/[id]`**: one junction's timing view (cycle preview, control mode, timing plan, recent changes), with the **existing side-panel editor** (`TimingEditor`). Opening a junction you may edit opens the panel straight away. **Closing the panel leaves you on this page.**
3. The junction desk's **Edit timing plan** opens `/app/timing/[id]` instead of editing in place.

**The approved design is the demo `prototypes/console/timing-editor.html`** (data in `timing-editor-data.js`). Open it in a browser:

- `#/` is the list;
- clicking a card goes to `#/T14` with the panel open;
- `#/T15?from=desk&edit=1` is how the desk opens it.

Use the "Demo: view as" switch to see admin, a maintainer with "Edit timing plans" (Mahbub: North and Central) and a technician without it (Nusrat: North). Read `renderList()`, `glyph()`, `strip()`, `route()` and `renderDeskHead()` in `timing-editor.js`. The demo's modes and traffic volumes are made up; everything else is real data.

Work in the stages below. **Commit after each stage**, run the backend and frontend suites before each commit, and **do not push**. Your working tree has an uncommitted change adding a `timing` message namespace in `frontend/src/app/app/layout.tsx`; finish or fold it into Stage 2. Report per stage.

## What exists today (checked at `87c3554`)

- **Per-junction endpoints** in `backend/src/routes/junctions.routes.ts`: `GET/PUT /:id/timing`, `GET /:id/timing/suggest`, `POST /:id/timing/test`, `POST /:id/timing/undo`, `GET /:id/timing/history`. There is **no** list endpoint.
- **Estimates:** `backend/src/lib/timing/estimate.ts` and `lib/timing/suggest.ts`; the frontend mirror is `frontend/src/lib/timing/estimate.ts`.
- **Desk timing UI:** `frontend/src/components/desk/timing/` (`TimingEditor`, `TimingPlanCard`, `TimingHistoryCard`, `CyclePreview`, `useTimingData`, `timing.css`, `labels.ts`).
- **The desk's wiring:** `JunctionDeskView.tsx` already has an `openTiming` prop that opens the editor once the plan loads (~line 142), and `openEditor` / `editor` state (~line 72).
- **Desk route:** `frontend/src/app/app/desk/[id]/page.tsx` (outside the `(console)` group). Console pages live in `frontend/src/app/app/(console)/…`.
- **Sidebar:** `frontend/src/components/layout/ConsoleShell.tsx`, the `OPERATIONS` entries (~line 41).
- **Scope:** `controllableJunctionIds()` / `canControlJunction()` in `backend/src/lib/access.ts`; the `timing` permission from the timing work.

## Stage 1: one endpoint for the list

`GET /api/timing/overview` returns, in **one call**, every junction in the caller's scope (`controllableJunctionIds`; admins get all, a suspended account gets none):

```ts
{
  code, id, name, zone, mode,
  legs: [{ name, angle }],                         // junction_def.leg_names / leg_angles
  phases: [{ idx, name, kind, legs: [legIdx], green, load }],
  yellow, allred, cycle,                           // fixed cycle, seconds
  busiest: { idx, load }, estWait,                 // fixed-mode estimate; estWait null past 180 s ("near capacity")
  flags: {
    nearCapacity,                                  // busiest load ≥ 0.9
    aiRequest,                                     // an open "widen a limit" suggestion
    changedAt,                                     // last timing change, any source
    changedBy,                                     // only for admins: an unseen maintainer change notice, with the name
  },
  canEdit,                                         // admin, or `timing` and the junction in the caller's zones
}
```

- Loads and waits come from `lib/timing/estimate.ts`, using **the same flows as `/:id/timing/suggest`**, so the card, the desk and the suggestion describe the same traffic. No simulator runs. Cache the flow lookup for a few seconds if it's slow, and say what you did.
- Tests:
  - scope (admin 28; a maintainer only their zones; suspended none);
  - `canEdit` per role and zone;
  - each flag;
  - the fields match `GET /:id/timing` for the same junction.

## Stage 2: the list page, `/app/timing`

1. **Sidebar:** add **Timing plans** under Operations, right after Network map, for every role. Use a lucide icon that reads as signal timing (e.g. `Timer`), with the `aria-label` from messages.
2. **Header:**
   - who: "All 28 junctions", or "Your 13 junctions · North & Central";
   - one line about rights: "You can edit every plan." / "You can edit these plans; admins are notified of each change." / "Read only — editing needs “Edit timing plans”."
3. **Filter bar** (stays visible while scrolling):
   - search (code or road name);
   - a **Needs attention** toggle with its count (near/over capacity, AI request waiting, and for admins an unseen maintainer change);
   - zone selector (only the zones the user can see);
   - mode selector (any / adaptive / fixed / AI);
   - sort (needs attention first — default, then busiest; busiest first; code);
   - a **cards / compact** switch.

   Keep the filters in the URL query (`?zone=North&need=1&sort=load&view=compact`), so going back from a junction returns to the same filtered list.

4. **Colour key** under the filters: under 90% load, 90–100%, over capacity. Roads and cycle blocks are coloured by the load of the phase that serves them; block width = green seconds.
5. **Cards view:** one section per zone, headed by the zone name, a count, "N need attention" and a rule line. The cards are in a responsive grid (≈ 270 px minimum). **Card anatomy** (match the demo):
   - code (large, pixel font) and a mode tag; road name, one line with ellipsis;
   - **a small plan glyph:** roads at the real leg angles, each road's outer part coloured by the highest load among the phases serving that leg, centre dot (bigger for two-lane junctions);
   - three numbers: cycle (s), busiest load (% and which phase; amber ≥ 90%, pink ≥ 100%), est. wait ("3m+" past 180 s);
   - **the cycle strip:** one block per phase green (flex = green seconds, coloured by that phase's load, labelled P1…), with a thin neutral gap for yellow + all-red;
   - footer: flags (over/near capacity, AI asks, changed by <name> for admins, changed today), else "N phases · saved <date>", and **Edit →** or **View →** depending on `canEdit`;
   - attention cards get a pink border and a left stripe; the hard-shadow hover lift as in the demo.

   The whole card is a link (keyboard-focusable, Enter opens).

6. **Compact view:** one row per junction: code, name · zone, mode tag, the same cycle strip, cycle, flags, Edit/View.
7. Empty state with "Clear filters". Loading skeleton cards, and an error state with retry.

## Stage 3: the junction timing page, `/app/timing/[id]`

1. **Header row:**
   - **← All timing plans** (back to the list, keeping its filters), or **← Junction desk** when opened with `?from=desk` (then also show a small "All timing plans" link);
   - code · name (pixel font), "zone · N phases";
   - **← prev / next →** through the junctions the user can see, in code order.
2. **Body, as on the desk:**
   - **left:** `CyclePreview` (the junction drawing at real angles, the cycle bar, 1×/4×);
   - **right:** the control-mode card (reuse the desk's control; extract it into a shared component if it's inline today; the same permission rules, including Manual needing `manual`), `TimingPlanCard` with its notices (maintainer change with Undo, AI "widen a limit" request) and `TimingHistoryCard`.
3. **Editor:** the existing **`TimingEditor` side panel**, unchanged in behaviour.
   - **`?edit=1` opens it once** after the plan loads, using the same mechanism as the desk's `openTiming`. Then replace the URL without `edit=1`, so reload and back don't reopen it.
   - **Closing the panel** (✕, Esc, outside click) or **applying** leaves the user on `/app/timing/[id]`.
   - If the editor discards a draft silently on close today, add a "Discard your changes?" confirm when there are unsaved edits.
4. **Rights:**
   - Cards link with `?edit=1` only when `canEdit`.
   - Read-only users get the page without the panel and with the read-only note.
   - A junction outside the user's zones shows "T01 is in the West zone, which isn't one of yours" and loads no data. The backend already refuses it; make sure the page shows the message, not a crash.

## Stage 4: wire the rest of the console to it

1. **Junction desk:**
   - `TimingPlanCard`'s **Edit timing plan** on the desk navigates to `/app/timing/[id]?from=desk&edit=1`;
   - remove the editor panel from `JunctionDeskView`, and keep the plan summary card and history there;
   - old links that open the desk with the timing editor (`openTiming`) redirect to the new page.
2. **Assistant:** the `navigate` target for "open T14's timing" (`lib/ai/tools/console.ts` `buildHref` / `PAGES`) now points to `/app/timing/<id>?edit=1` for users who can edit, otherwise `/app/timing/<id>`. Add a `timing` page (the list) to the navigate targets, and update the NavCard tests.
3. **Inbox:** timing items (maintainer change notices, AI "widen a limit" requests) link to `/app/timing/<id>`.

## i18n and tests

- Every new string is keyed in en/ja/zh/ko under the `timing` namespace (the lint rule and parity test must pass). Add any new terms to `GLOSSARY.md`.
- Frontend tests:
  - the list for each role (count, Edit/View, zone groups);
  - each filter, and the URL round trip;
  - Needs-attention count;
  - glyph colours and strip widths from a fixture;
  - card → `/app/timing/T14?edit=1` for an editor, without `edit` for a viewer;
  - the panel opens once, closing stays on the page, reload doesn't reopen;
  - `?from=desk` back link;
  - the desk button's href;
  - navigate hrefs.
- Live check, reported:
  - `npm run dev`; as admin open the list (28 cards), open T14 (panel opens), close it (still on T14), apply a change (list shows "changed today");
  - as a maintainer with `timing` in North, only North/Central cards;
  - as a technician, View only.

## Done means

All suites pass, with the tests above. The live check is reported with what you saw. A commit per stage. Do not push.
