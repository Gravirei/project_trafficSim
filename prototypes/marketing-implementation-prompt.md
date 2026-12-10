# Task: rebuild the GREENWAVE marketing page from the approved HTML demo

You're working in the repo at `/home/gravirei/Documents/Projects/3rd_year_project/project_trafficSim`. It's a npm workspaces monorepo with `frontend/` (Next.js 16 App Router, React 19, Tailwind CSS 4, next-intl with `en`, `ja` and `zh`) and `backend/`.

The product owner approved a standalone demo, **`prototypes/marketing-demo.html`**. Your job is to replace the current marketing page with a production version of that demo. It must keep **the same design, the same styling, the same section order and copy, and the same interactive behaviour**. Treat the demo file as the visual and behavioural spec. Read all of it before you start: the CSS, the markup and the `<script>`. Open it in a browser too, so you see the animations running.

Don't redesign anything, "improve" the look, add sections or change wording. If something in the demo can't be reproduced exactly, keep it as close as you can and list the difference in your final report.

---

## 1. What exists today (verified)

- Route: `frontend/src/app/[locale]/(marketing)/page.tsx` renders `<MarketingPage />`.
- Layout: `frontend/src/app/[locale]/(marketing)/layout.tsx` sends only the `marketing`, `common`, `locale` and `theme` message namespaces to the client. Keep that rule: put new strings in `marketing`.
- The current page is `frontend/src/components/marketing/MarketingPage.tsx`, an async server component that uses `getTranslations('marketing')`. Its helpers in the same folder are `AppearanceMenu.tsx`, `CountUp.tsx`, `LiveJunction.tsx`, `LocaleMenu.tsx`, `Marquee.tsx`, `Reveal.tsx` and `Signal.tsx`.
- The old glass/glow styling lives in `frontend/src/app/globals.css`: classes `.mkt-glass`, `.mkt-glow`, `.mkt-pill`, `.mkt-bg`, `.mkt-rise` and their keyframes, around lines 284–357. The old background image is `frontend/public/marketing-bg.png`.
- Strings are in `frontend/src/messages/{en,ja,zh}.json`, under the `"marketing"` key.
- Fonts are **self-hosted on purpose**. `frontend/src/app/[locale]/layout.tsx` loads Inter and JetBrains Mono from `frontend/src/app/fonts/*.woff2` with `next/font/local`, and has a comment saying a build that calls a font CDN can't be reproduced. **Don't use Google Fonts links or `next/font/google`.**
- Root scripts: `npm run lint`, `npm run typecheck`, `npm run test` (Vitest). Lint-staged runs ESLint with `--max-warnings 0`.

## 2. Design spec (from `prototypes/marketing-demo.html`)

Copy these values exactly. They're in the demo's `:root` and component CSS.

**Palette**

| Token             | Value                                            | Use                                            |
| ----------------- | ------------------------------------------------ | ---------------------------------------------- |
| page              | `#cfd6f6`                                        | page background, top bar, footer               |
| ink / ink-2       | `#1c2462` / `#4a538f`                            | text on light sections                         |
| navy-1 → navy-2   | `#1d2668` → `#283a92`                            | dark section vertical gradient                 |
| panel             | `#22307c`                                        | window body on dark                            |
| frame / frame-2   | `#3c50b6` / `#5163c9`                            | window borders and title bars, accents         |
| light-1 → light-2 | `#e4e8fc` → `#f3f4fe`                            | light section vertical gradient                |
| rule              | `#9aa4dc`                                        | hairlines                                      |
| mint / mint-2     | `#a6f0e6` / `#6fdccd`                            | primary accent, highlight strips, green signal |
| pink / pink-2     | `#e88ac6` / `#c5579f`                            | secondary accent, busiest lane, red signal     |
| lav               | `#dcd9fa`                                        | step card                                      |
| amber             | `#f2d06b`                                        | yellow signal, lit windows                     |
| shadow            | `#9aa6e4` (light) / `#121a55` / `#0f1650` (dark) | hard offset shadows                            |

**Type**

- Headings (`h1`, `h2`, big numbers, logo): **Pixelify Sans**, weight 700.
- Body: **DM Sans**, 400–700.
- Both fonts are SIL OFL. Download the woff2 files once (Latin subset; for Pixelify Sans one variable file covering 500–700 is fine). Commit them to `frontend/src/app/fonts/` and load them with `next/font/local`, exposed as CSS variables (for example `--font-pixel` and `--font-display`). Use them only in the marketing route; don't change the console's fonts.
- `ja` and `zh` have CJK glyphs that Pixelify Sans doesn't cover. Make sure the font stacks fall back cleanly (`ui-monospace` / system sans), so those locales render readable headings without tofu.
- Labels (eyebrows, footers, buttons) are DM Sans, 700, uppercase, letter-spacing about 0.08–0.12em, 10–13px.

**Visual language (keep all of this)**

- **Full-bleed bands.** Each section's background runs edge to edge. The content aligns to one centred column using `--wrap: 1280px` and `--gut: max(32px, calc((100vw - var(--wrap)) / 2))` as horizontal padding.
- **Two-column rows (`.pair`).** The halves go edge to edge. The odd child gets `padding-left: var(--gut)` and the even child gets `padding-right: var(--gut)`. Use `nth-child(odd/even)`, not `first/last-child`: one `.pair` holds four slides in two rows.
- Navy (`.dark`) and themed (`.light`) sections alternate. Where two light bands touch, add a 2px `rule` top border, and a 2px vertical rule between two light halves of a pair (horizontal once they stack on mobile). On light sections, mint text switches to `--good-ink`: the second hero line, the side headings, and the solid button's shadow becomes `--frame`. Plain mint is unreadable on the whitish background.
- **No breadcrumb/header line** at the top of sections (the user removed the "Greenwave / Section … tag" row on purpose; don't add it back). Each section opens with its small uppercase eyebrow, then the heading. Each section keeps the small uppercase **footer caption row** at the bottom.
- **Window frames.** Each has a 3px `frame` border and a title bar in `frame` with white uppercase text and three tiny squares on the right. The shadow is hard and offset, with no blur: `10px 10px 0` (6px inside `.pair`).
- **Buttons** are square, have a 2px border and are uppercase with a hard `4px 4px 0` shadow. They lift on hover and press flat on active. The solid variant is a mint fill with navy text.
- Faint star dots on the section backgrounds: a `::before` with radial gradients, inverted at low opacity on light sections.
- No rounded corners anywhere. Pixel canvases use `image-rendering: pixelated`.
- Scroll reveal: opacity plus an 18px rise, once per section. Respect `prefers-reduced-motion`, which means no reveal and no non-essential motion. You can reuse or adapt the existing `Reveal.tsx`.

**Section order and content.** Port the copy verbatim from the demo.

1. **Sticky top bar**: logo (three squares + "GREENWAVE"), nav anchors (The numbers, Adaptive AI, How it decides, Fixed vs adaptive, Modes, Contact), a "Request a pilot" button (`white-space: nowrap`), and the theme toggle. Keep `LocaleMenu` in the top bar, restyled to match: uppercase, square, no rounded pills. See section 4 for appearance.
2. **Opener** (themed `.light`, `min-height: calc(100vh - 62px)`; the only `h1`). It carries over the old landing hero (`frontend/src/views/landing/AnimatedSignal.tsx` at commit `4c6436e`), redrawn in pixel style:
   - an eyebrow with a short leading rule
   - "Who moves, / who waits." with "waits." in mint (`--good-ink` on light)
   - the pink bar, then the long lead paragraph with **must** and **time** in bold
   - two buttons, then the uppercase feature list
   - on the right, a **44×104 logical pixel traffic-signal canvas** shown at about 220px wide, with the same sequence as the old component: red 4 s → green 4 s → yellow 1.6 s
   - under the signal, a pixel-font countdown coloured by state (`--sig-r/y/g`, which have light and dark values) and the uppercase caption for each state
   - behind everything, faint vertical dashed **lane lines that scroll down**, at opacity .3
   - on mobile the signal moves above the text at 120px wide
3. **Adaptive pitch** (themed `.light`, `.hero.second`, no min-height): an eyebrow "Adaptive signal control", then "Green where / it's needed." as an `h2.display` and the lead. There are **no buttons** here, because page 1 already has them. Instead there is a **live readout**: three small paper boxes (Signal: Green/Yellow/Red coloured by `--sig-*`; Cars waiting; Next green: "Now" or the seconds left), driven by the pixel street's own signal state and queue, with the one-line note under it. Then a window with the **animated side-view pixel street** (200×118 logical canvas: night sky, twinkling stars, moon, two skyline layers, a signal that cycles G/Y/R, cars that queue at the stop line, and a pink queue counter).
4. **The numbers** (navy `.dark`, `id="numbers"`). It carries over the old landing's ticker and counters (`Ticker.tsx`, `Counter.tsx` at `4c6436e`):
   - a full-bleed **mint ticker strip** pinned to the top of the section: a 46 s linear marquee of traffic terms with small pink square separators; the list is duplicated once so `translateX(-50%)` loops seamlessly; it pauses on hover
   - the eyebrow, "Intersections are where / safety is won or lost.", and the lede
   - **three stat windows** whose numbers **count up once when scrolled into view**: IntersectionObserver at threshold 0.6, 1.3 s ease-out cubic, `toLocaleString`
   - the source footnote
   - the figures are **40% / 1,000+ / 10%**, with the copy and sources exactly as in the demo. Don't restore the old page's "25% of urban delay", which no source supports
5. **Pair**, both halves themed `.light` with a 2px vertical rule between them: "What it does" (numbered Count/Decide/Explain plus an "At a glance" stats window with 30 / 4 / 5) and "An empty lane on green".
6. **Adaptive AI mode** (dark, `id="adaptive"`), the flagship:
   - a live **top-down 128×128 pixel junction**
   - the per-lane density panel: square rows, the busiest lane in pink, the green seconds or "skip" for each lane
   - a phase box with a progress bar and the last four log lines
   - a mint callout
   - **Surge north / Surge east / Reset** buttons
7. **How a green gets its length** (light, `id="loop"`): four step cards with the arrowed connector line and staggered offsets.
8. **One junction, two controllers** (light, `id="compare"`): fixed and adaptive canvases driven by **the same arrivals**, avg-wait and cars-waiting meters, a mint callout, and a "Run again" button.
9. **Pair, two rows** (`id="modes"`): Four modes (light, table), The AI reviewer (dark, sample proposal window with WITHIN BOUNDS / APPLIED chips), then **Five junction shapes (dark, SVG icons)** and **Safety envelope (light)**. That order makes a checkerboard.
10. **Closer** (dark, `id="contact"`): "Keep the clearance. / Change the green.", the pitch, the `mailto:hello@greenwave.example` button, and a "Pilot / In scope" window.
11. **Footer** on the page background: logo and tagline.

Below 920px everything stacks into one column, the nav links hide, the flow becomes 2×2, and the shapes become 3 columns. Match the demo's media query.

## 3. The simulation must stay faithful to the real controller

The demo's `Junction` class mirrors `backend/src/engine/sim/controller.ts` and `backend/src/lib/ai/safety.ts`. Keep these rules exactly. Marketing copy depends on them being true.

- Adaptive green = `clamp(plan × queue_i ÷ average_queue, minGreen 5, maxGreen 60)`, with plan 20 s. It's recomputed every tick. When the junction is empty it uses the plan.
- The next phase is the longest queue other than the current phase. If nothing is waiting, it falls back to sequence order.
- After min green: if the lane is empty, **gap out** when another lane has demand, otherwise **rest in green**. If the lane isn't empty and the green has reached its plan, **max out**.
- Yellow is 3 s and all-red is 2 s, fixed in every mode. Saturation headway is 2 s. Fixed mode gives each phase 20 s in rotation.
- Traffic is left-hand. Lane geometry, the demand pattern (the heavy approach rotates every 90 sim-s), the seeded mulberry32 RNG, `SPEED = 3` sim-seconds per real second, and the colours all stay as in the demo.
- **Avg wait counts cars that are still queued as well as cars already served.** Otherwise a controller that serves nobody looks good. The comparison **pre-warms 60 sim-seconds** on mount and on "Run again".
- Grid children need `min-width: 0` (see the demo's rule above the 920px media query). Without it, the lane panel stretched the flagship column past a 390px viewport.
- Clamp the frame delta to at least 0. A negative first `dt` gave a negative pattern index and crashed the demo. That bug is already fixed in the HTML; don't reintroduce it.

**Suggested structure** (adjust if the codebase suggests better):

- `frontend/src/components/marketing/sim/junction.ts`: pure TypeScript with no DOM: `rng`, `Demand`, `Junction`, constants. Fully typed with no `any`.
- `frontend/src/components/marketing/sim/render.ts`: canvas drawing helpers (background, cars, stop bars, hero street).
- Client components (`'use client'`): `HeroStreet.tsx`, `AdaptiveJunction.tsx` (canvas + density panel + controls), `ControllerCompare.tsx`, `JunctionShapes.tsx` (can be a server component; it's static SVG).
- `MarketingPage.tsx` stays an async server component. It renders the static sections and passes translated strings down as props to the client islands.
- Use one `requestAnimationFrame` loop per island. Clean up on unmount, and **pause when off-screen** with `IntersectionObserver`, so three canvases don't burn CPU for nobody. Under `prefers-reduced-motion`, render a static frame, or step slowly and show no hero animation. Write down which one you chose.
- Update the density panel's DOM at most about every 100 ms, or through refs, so React isn't re-rendering 60 times a second.
- Use `useId`/refs, not hard-coded element IDs, so a component could be rendered twice.
- Add client islands for the new parts too: `PixelSignal.tsx` (signal canvas + countdown), `Ticker.tsx`, and `CountUp` for the stats. The existing `frontend/src/components/marketing/CountUp.tsx` and `Marquee.tsx` can be adapted if they match the behaviour above. Under `prefers-reduced-motion`: the lane lines and ticker stop, the counters jump straight to their final value, and the signal keeps cycling (it carries meaning) but without extra motion.

Add a Vitest unit test for `junction.ts`. For example:

- adaptive green stays within 5–60 s
- an empty lane is skipped
- yellow and all-red durations never change
- over 600 sim-seconds with seeds 1–20, adaptive average wait is below fixed (the demo prototype gave about 15 s vs about 70 s)

## 4. Styling approach

- Put marketing-only CSS in a scoped place: a CSS module or a `.gw-` prefixed block in `globals.css`. Use either Tailwind utilities with arbitrary values or plain CSS. Pick whichever keeps the result **pixel-identical** to the demo and readable. Keep the palette as CSS custom properties scoped to the marketing root, not as global theme tokens that would leak into the console.
- Delete the old marketing-only code that is no longer used: the `.mkt-*` rules and keyframes in `globals.css`, `public/marketing-bg.png`, and whichever of `LiveJunction.tsx`, `Signal.tsx`, `Marquee.tsx`, `CountUp.tsx` end up unused. Grep first. `frontend/src/app/[locale]/layout.tsx` matches some of those names, so check what it uses before you delete anything.
- **Appearance (light and dark).** The demo supports both themes, the same way the app does. It reads `<html data-theme="light|dark">`, which `frontend/src/components/appearance/AppearanceProvider.tsx` sets from localStorage `greenwave-appearance` (default `dark`). Port it like this:
  - Every colour on the "light" sections comes from the theme variables in the demo's `:root` block (`--page`, `--ink`, `--ink-2`, `--light-1/2`, `--rule`, `--shadow`, `--paper`, `--paper-2`, `--accent-ink`, `--hot-ink`, `--good-ink`, `--card-*`, `--code-bg`, `--stars-*`). The `:root[data-theme='dark']` block overrides them. Copy both sets exactly, scoped to the marketing root, for example `[data-theme='dark'] .gw-root`. No hard-coded white or light colour may remain in a section that changes with the theme.
  - Navy (`.dark`) sections, pixel canvases, the mint callouts and the solid buttons look the same in both themes. In dark mode, the light sections turn into deep `#0f1546`→`#121a50` bands, so the dark/light alternation still reads.
  - In dark mode, the pastel step cards turn into tinted dark cards with matching borders (mint / lavender / pink).
  - The **accent** setting (cobalt/cyan/violet) does **not** affect the marketing page.
  - Replace `AppearanceMenu` in the marketing header with the demo's square pixel **sun/moon toggle** (`#themeToggle`). Drive it through `useAppearance().setMode`, not by writing to the DOM directly, so the console and the marketing page share one setting. Its `aria-label` is translated and flips between "Switch to light mode" and "Switch to dark mode".
  - The existing `appearanceBootstrapScript` already sets `data-theme` before paint. Check that there is no flash of the wrong theme on load in either mode.
  - Verify **both themes** at 1600px and 390px. `?theme=light|dark` in the demo URL forces a theme for comparison screenshots.

## 5. i18n

- Move **every** user-facing string from the demo into `marketing` in `en.json`. Use clear nested keys (for example `marketing.hero.title1`, `marketing.adaptive.lanes.north`). Replace keys that are no longer used; don't leave dead ones.
- Add natural Japanese and Chinese translations for every key in `ja.json` and `zh.json`. Keep technical terms consistent with the existing translations in those files.
- Strings built inside the simulation (lane names, "3 cars waiting", "Empty — will be skipped", "skip", the phase label "Phase 2 · North · Green") come from translations, passed in as props. Use next-intl ICU plurals where counts appear. The controller log lines ("GAP-OUT — NO FURTHER DEMAND" and so on) imitate the real controller log and can stay in English.
- `marketing` must stay the only namespace the public layout needs.

## 6. Accessibility and quality bar

- Use semantic landmarks (`header`, `nav`, `main`, `section` with `aria-labelledby`, `footer`) and one `h1`.
- Every canvas gets `role="img"` and a translated `aria-label` describing what it shows. The density panel is readable text, so screen readers get the numbers.
- Buttons are real `<button>`s with visible focus states that use the hard-shadow style, not the browser default outline removed.
- Text contrast meets WCAG AA on both dark and light sections.
- No layout shift: canvases keep their aspect ratio before the first frame.
- No console errors or hydration warnings. Keep the canvas drawing client-only.

## 7. Verify before you report

1. Run `npm run lint`, `npm run typecheck` and `npm run test` from the repo root. All must pass with zero warnings.
2. Run `cd frontend && npm run build`. It must succeed **without network font fetches**.
3. Run the dev server and open `/en`, `/ja` and `/zh`. Take full-page screenshots at **1600px and 390px** (Playwright is installed in the root `node_modules`). Compare them side by side with `prototypes/marketing-demo.html` at the same widths. Section order, colours, fonts, spacing, borders, shadows, alignment to the centred column, and the dark/light checkerboard should all match.
4. Watch the live junction for about 30 s. Queues build, the busiest lane turns pink, empty lanes show "skip", gap-out and max-out appear in the log, and Surge and Reset work. After "Run again", the comparison shows adaptive below fixed on avg wait.
5. Toggle the theme on the marketing page. Every section must switch: no white boxes left in dark mode and no dark text on dark backgrounds. The choice must survive a reload and match the console. Changing the accent must not change the marketing page. The console pages must still look as they did.
6. At 390px, check that `document.documentElement.scrollWidth === 390`, meaning no horizontal overflow, in both themes.

## 8. Report back with

- the list of files added, changed and deleted
- screenshots: 1600px and 390px, light **and** dark, `en` plus one CJK locale
- the lint, typecheck, test and build output summary
- every place where you differ from the demo, and why
- anything you couldn't verify

Don't commit unless asked. Leave `prototypes/marketing-demo.html` in place as the reference.
