# Builder prompt: the editor opens by itself only from the junction desk; a "Go to junction desk" button

Paste everything below the line into the builder.

---

## What to change

1. **The timing editor panel opens by itself only when the page is opened from the junction desk.**
   - From the **junction desk** (`Edit timing plan`): `/app/timing/<id>?from=desk&edit=1`. The panel opens straight away, as now.
   - From the **Timing plans list** (a card or a compact row): the junction page opens with the panel **closed**. The user reads the plan, the preview and the history, and opens the editor with **Edit timing plan** on the plan card.
   - **prev / next** between junctions: panel closed (already so; keep it).
2. **The page head is the same however the page was opened:**
   - **left:** the crumb, `T08 · Airport Road`, then **always "← All timing plans"** (back to the list, keeping its filters), then "North zone · 3 phases";
   - **right:** ← prev / next →, then a new **"Go to junction desk"** button.

   The desk link moves out of the back link and into that button. Today, when the page is opened from the desk, the back link turns into "← Junction desk" and a second, small "All timing plans" link appears. Both of those go: there is one back link ("← All timing plans") and one desk button, always.

## Where it is today (at `b3a3a64`)

- `frontend/src/components/timing/links.ts`: `timingHref()` adds `edit=1` whenever `row.canEdit`. It's used by `TimingCard.tsx` (~lines 86 and 149, the card and the compact row).
- `TimingJunctionView.tsx`: `openEditor={params.get('edit') === '1'}` (~line 99), and the URL is cleaned of `edit` after opening (~line 195). Keep that mechanism.
- `JunctionDeskView.tsx` (~lines 107 and 386) already builds `?from=desk&edit=1`. Keep it.
- The desk lives at `/app/map?junction=<id>`.
- The page head (`TimingJunctionView.tsx` ~lines 210–235) switches the back link on `fromDesk` (`backToDesk` vs `backToList`) and adds an extra `allPlans` link when `fromDesk`.
- The assistant's `navigate` target `timing` (`backend/src/lib/ai/tools/console.ts` ~line 624) also adds `edit=1` for anyone who may edit.

## Changes

1. **List links:**
   - `timingHref()` no longer adds `edit`; the card and row link to `junctionHref(code, search)` (keeping the list's filters).
   - The card footer keeps **Edit →** / **View →** as the label for what the user may do there, but both just open the page.
   - Remove `timingHref` if nothing else uses it, and update its tests.
2. **The desk path:** `?from=desk&edit=1` still opens the panel once, and closing it leaves the user on the timing page. `from=desk` no longer changes the head: remove the `fromDesk` switch on the back link and the extra `allPlans` link. The back link is always `t('backToList')` → `listHref(search)`. Drop the `backToDesk` / `allPlans` message keys if nothing else uses them, in all four languages. `from=desk` may stay in the URL; it only means "open the editor".
3. **"Go to junction desk" button:**
   - in the page head, right-aligned (after the prev/next buttons, the last item in the row);
   - a ghost button with a lucide icon (e.g. `MonitorDot` or `LayoutDashboard`) and the label "Go to junction desk", keyed in en/ja/zh/ko (`timing.goToDesk`);
   - links to `/app/map?junction=<junction id>` (the id, not the code, the same as the back link);
   - shown for every role that can see the page;
   - with unsaved editor changes, it goes through the same "Discard your changes?" confirm as closing the panel;
   - it is the **only** way to the desk from this page; there is no "← Junction desk" back link any more.

   On narrow widths the head row wraps; the button stays visible and doesn't overlap the title.

4. **The assistant:** "open T14's timing" / "show me T14's timing plan" now opens the page with the panel **closed**. Add `edit=1` only when the person asked to **change or edit** the timing ("edit", "change", "set", "adjust", and the ja/zh/ko equivalents), and only if they may edit. Give the `navigate` tool an explicit `edit: boolean` argument rather than guessing from the wording on the server, and say in the tool description when to set it. Update the NavCard tests.

## Tests

- The list card and compact row hrefs have no `edit`; filters are still carried.
- Opening `/app/timing/<id>` → panel closed; `/app/timing/<id>?from=desk&edit=1` → panel open once, URL cleaned, closing stays on the page.
- The head is identical with and without `from=desk`: one "← All timing plans" link (href = the list with the carried filters), no "Junction desk" back link, no second "All timing plans" link, and the "Go to junction desk" button at the right.
- The "Go to junction desk" href for T14 is `/app/map?junction=<T14 id>`, for admin, a maintainer with `timing`, and a technician; the confirm appears with unsaved changes.
- navigate: `timing` without `edit` → no `edit=1`; with `edit: true` for an editor → `edit=1`; for a viewer → never.
- Live check, reported:
  1. From the list, open T14: the editor is closed.
  2. Click Edit timing plan: it opens.
  3. Click Go to junction desk: T14's desk.
  4. On the desk, click Edit timing plan: the timing page with the editor open, and the head still shows "← All timing plans" on the left and "Go to junction desk" on the right.

## Done means

All suites pass, the live check is reported, one commit, do not push.
