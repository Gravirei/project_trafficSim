# Builder prompt: fix the Timing plans pages' layout (no scroll, clipped at the edges)

Paste everything below the line into the builder.

---

## The bug

On `/app/timing` (and the same applies to `/app/timing/[id]`):

1. **The page doesn't scroll.** Only the first zone or two are reachable; the rest is cut off at the bottom.
2. **Content runs to the edges.** The page header sits flush against the top and the sidebar, and the right-most card in each row is clipped (T08 in the Central row is cut through its border).
3. **It doesn't match the demo** (`prototypes/console/timing-editor.html`): there is no page heading, and the search box shows a stray underline.

## Root cause (checked in the code at `54bb8dc`)

- `ConsoleShell` renders pages inside `<main className="relative min-w-0 flex-1 overflow-hidden">` (`components/layout/ConsoleShell.tsx` ~line 271). **The page itself has to provide the scroll container and the padding.**
- Every other console page does that with the shared wrapper `<div className="content">`: `console.css` ~line 1245 sets `.gw-console .content { height: 100%; overflow: auto; padding: 20px 22px 40px; display: grid; gap: 14px; align-content: start; }`. Pages also open with the shared `.pagehead` (crumb + h1). See `HistoryView.tsx` ~line 552, `AnalyticsView`, `InboxView`, `MaintainersView`.
- `TimingPlansView` renders `<div className="tp-list">` and `TimingJunctionView` renders `<div className="tp-page">`, **without `.content`**. So there's no scroll container (the shell's `overflow-hidden` clips everything below the fold), no padding (the content touches the top, the sidebar and the right edge), and the cards' 4 px hard shadow and hover lift are cut off at the right edge.
- **The search underline:** `.gw-console input:not([type='checkbox']):not([type='range'])` (`console.css` ~line 833, specificity 0-3-1) beats `.gw-console .tp-search input` (0-2-1) in `components/timing/timingPlans.css`, so the global input border wins.

## Fix

1. **Use the shared page wrapper and header on both pages.**
   - `TimingPlansView`: root `<div className="content tp-list">`, starting with a `.pagehead` (crumb "Operations · Rajshahi network", h1 "Timing plans", both keyed in the `timing` namespace in all four languages), then the who/rights line, the filter bar, the legend and the zones.
   - `TimingJunctionView`: root `<div className="content tp-page">`, with a `.pagehead` whose crumb is "Timing plans" and h1 is "T14 · Jalaluddin Ahmad Road"; keep the back link, the zone/phases line and prev/next in the head row.
   - The loading, error and "not in your zones" states render inside the same wrapper, so they get the same padding.
   - Drop any width, height or padding rules in `timingPlans.css` that duplicated what `.content` now gives.
2. **Sticky filter bar:** `.content` has 20 px top padding, so give `.tp-bar` `top: -20px`, like the shared `.filterbar`, with an opaque `var(--bg)` background and vertical padding. That way, while scrolling, cards slide under it instead of showing through a gap above it.
3. **Search input:** raise the specificity of the reset to beat the global rule, matching the `gw-round` approach already used elsewhere. For example: `.gw-console .tp-search input:not([type='checkbox']):not([type='range']) { border: 0; box-shadow: none; padding: 0; background: none; }`, including `:focus`. The focus ring goes on `.tp-search:focus-within` instead.
4. **Match the demo's filter controls:** the zone and mode segmented buttons and the view switch use the demo's look: uppercase, letter-spaced labels, a 2 px frame, and the active button filled with mint and dark text. Compare side by side with the demo at 1600×1000 in light and dark themes.
5. **Cards at the edge:** with the padding back, check that the right-most card's shadow and hover lift are fully visible, and that the grid never causes horizontal scrolling at 1280, 1440 and 1600 px wide. The grid (`repeat(auto-fill, minmax(268px, 1fr))`) and every child of the junction page's two-column layout need `min-width: 0` where text can grow.
6. **The junction page:** the same check. It scrolls inside `.content`, the right column isn't clipped, and the editor side panel (`TimingEditor`) still opens over the page and scrolls on its own.

## Tests

- A component test for each view: the root element has the `content` class and the page renders a `.pagehead` h1.
- A Playwright check against `npm run dev`, logged in as admin, at 1600×1000 and 1280×800, light and dark. On `/app/timing`:
  - the `.content` element scrolls (`scrollHeight > clientHeight`, and scrolling to the bottom shows the last zone's cards);
  - `document.documentElement.scrollWidth <= innerWidth`;
  - every `.tp-card`'s right edge (plus 4 px of shadow) is inside `.content`'s right edge;
  - the search input's computed `border-bottom-width` is `0px`.

  On `/app/timing/<T14 id>`: scrolls to the history card; no horizontal overflow.

- Save screenshots of both pages and compare them with the demo (`prototypes/console/timing-editor.html#/` and `#/T14`). Report any difference you left in on purpose.

## Done means

Both pages scroll, nothing is clipped at any edge, the header and filters look like the demo, and the tests above pass with the rest of the suites. One commit. Do not push.
