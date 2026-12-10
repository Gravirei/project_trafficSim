# Build: redesigned Analytics, History and Experiments pages

The owner approved three standalone HTML designs. Build them into the console so the real pages look and behave like the demos, using live data from the backend. Open the demos in a browser before you start and keep them open while you work. They are the reference for layout, spacing, colours, chart types and interactions:

- `prototypes/console/analytics.html`
- `prototypes/console/history.html`
- `prototypes/console/experiments.html`
- Shared by all three: `prototypes/console/charts.js` (Chart.js theming, the annotation plugin and the formatters), `prototypes/console/analytics.css` (page styles), plus the existing `console.css` and `console.js`.
- Demo data, which shows the shape each chart needs: `analytics-data.js`, `history-data.js`, `experiments-data.js`. Do not ship these. The real pages read from the API.

Pages to replace: `frontend/src/components/analytics/{AnalyticsView,HistoryView,ExperimentView}.tsx`, routed from `frontend/src/app/[locale]/app/(console)/{analytics,history,experiments}/page.tsx`. Keep the routes, the console shell, the sidebar and the auth/session pattern (`useSession()` → `api`). Keep the role and junction scoping every route already applies.

Work in stages, in this order. Commit after each stage with a clear message. Run lint, typecheck and tests in both `backend/` and `frontend/` before every commit.

---

## Stage 0: fix the data first

The charts are only as honest as the data. Three problems found while building the demos must be fixed before the pages are built on them.

### 0.1 Tests must not write into the development database

`backend/tests/experiment.test.ts` (and any other test that writes) runs against `DB_NAME=mydb`, the same database the app uses. That is why all 232 stored experiments are test leftovers ("test comparison", "listable", 60 s, T06).

- Make the backend test run use a separate database, e.g. `mydb_test`. Set it in Jest setup before `src/config/db` is imported. Run the migrations and the junction seed on it from a script (`npm run db:test:prepare`) or a Jest global setup.
- If a test somehow resolves to the dev database name, it must fail loudly instead of writing.
- Add a one-off script, `npm run db:clean-test-experiments`, that deletes the leftover test experiments and their runs from the dev DB. Match: name in ('test comparison', 'listable') AND duration_s = 60. Default to a dry run that prints the count; delete only with `--yes`.

### 0.2 Store a wait that means something

`metrics_snapshots.wait_avg` is `waitSum/served` since the simulator started. It is a running average that climbs for hours, reaches ~4,000 s after a gridlock, and resets on every backend restart. `served` is a cumulative counter that also resets on restart.

- Migration `V017__windowed_metrics.sql`: add `served_delta INTEGER` and `wait_interval NUMERIC(8,2)` to `metrics_snapshots`. Both are nullable, because old rows have no value.
- In `backend/src/engine/simServer.ts`, where the 5-second snapshot is written (around `insertSnapshot`, line ~291), keep the previous `served` and `waitSum` per junction:
  - `served_delta = served − prevServed`
  - `wait_interval = (waitSum − prevWaitSum) / served_delta`, or NULL when `served_delta` is 0
  - On the first snapshot after start, or if the counter went backwards, write NULL for both.
- Keep writing `wait_avg` and `served` unchanged; other code reads them.
- All new analytics and history queries use:
  - Average wait = `SUM(wait_interval * served_delta) / NULLIF(SUM(served_delta), 0)`, falling back to `AVG(wait_avg)` only for rows where `served_delta IS NULL` (old data). Label the fallback in the UI the way the demo footnotes do.
  - Throughput = `SUM(served_delta)`. For old rows, derive it from positive steps of `served` between consecutive snapshots of the same junction (`LAG`), ignoring negative steps and steps over 200. That is how the demo computed it.
- Check `EXPLAIN ANALYZE` on the new queries over the ~400k existing rows. Add a `(junction_id, recorded_at)` index if one doesn't exist. Every endpoint below should answer in well under 500 ms for a 7-day window.

### 0.3 Write events to `event_log`

`event_log` exists (tags `phase|ev|ped|mode|sys`) but nothing writes to it. The History page's event stream and the chart annotations need it.

- When the sim server starts (`simServer.initialize`), write one `sys` row per junction: "Simulator started (counters reset)". These are the "backend restart" ticks on the charts.
- Persist the simulator's own log entries (`pushLog` in `backend/src/engine/sim/controller.ts` → `S.logs`) for tags `ev`, `ped`, `mode` and `sys`. Do NOT persist `phase`: every phase change is already in the snapshots, and it would flood the table. Batch the inserts (e.g. flush every few seconds), never per tick.
- Add a small constant list of controller releases in the backend, e.g. `CONTROL_RELEASES = [{ at: '2026-12-10T07:15:36Z', label: 'Adaptive cyclic control deployed' }]`, served with the annotations. It drives the labelled deploy line on the Analytics trend chart.

Tests for stage 0: windowed wait and served_delta across a counter reset; the event writer batches and skips `phase`; the test-DB guard refuses the dev database name.

---

## Stage 1: shared chart kit (frontend)

- Add `chart.js@^4.4` (the demos use 4.4.4). Don't add a React wrapper library. Write a small one:
  - `frontend/src/components/charts/ChartCanvas.tsx`: takes a `build(colors) => ChartConfiguration` function the way `CH.make` does in `charts.js`. It creates the chart on mount and destroys it on unmount, and rebuilds it when the theme changes or the config inputs change. Load `chart.js` only in the client (these pages are client components; keep it out of the marketing and desk bundles).
  - `frontend/src/components/charts/theme.ts`: port `CH.c()` (it reads colours from the console CSS variables, so both themes work), `CH.mode` and `CH.rule` colour maps, `alpha`, and Chart.js defaults (fonts, tooltip style, grid colours).
  - `frontend/src/components/charts/annotations.ts`: port `CH.annotations`. It draws a labelled vertical line for a release and short ticks on the x axis for restarts, and is toggled by "Events on charts".
  - `frontend/src/lib/format.ts` (or wherever the console already keeps formatters): time, hour and day formatters in Asia/Dhaka (the network's local time, as the console clock shows); `num`; `pct`.
- Port `analytics.css` into the console's styling approach (whatever the console pages already use: CSS module, global console stylesheet or Tailwind). Class names can change, but the result must look like the demo in dark and light.
- Big numbers (KPIs, fact tiles, percentages) use the mono font (JetBrains Mono), not the pixel font. Pixelify Sans "2" looks like "8".

---

## Stage 2: Analytics page

Match `analytics.html` section by section.

**Filter bar**

- Range 1 h / 6 h / 24 h / 7 d. Add `6h` to the backend window enum; keep `15m` in the API for existing callers.
- Junction select ("All 28 junctions" plus each junction, code and name).
- Mode chips (actuated / ai / fixed / manual).
- "Events on charts" checkbox.
- Copy link: all filter state lives in URL query params, so a copied link reopens the same view.
- Export CSV of the trend series currently shown, built client-side.

**KPI row (6 cards)**

- The cards: avg wait, avg queue, P95 queue, throughput (veh/h), alerts opened, control modes in use (with the share bar).
- Each card has a sparkline and the change from the first half to the second half of the window. Colour the change good or bad by direction, e.g. wait going down is good.

**Trend chart**

- Metric tabs: avg wait / avg queue / throughput / peak queue. Type tabs: line / area / bars.
- Bucket size follows the range: 1 h → 1 min, 6 h → 5 min, 24 h and 7 d → 60 min.
- Annotations come from Stage 0.3: release lines and restart ticks.

**Insights panel**

- Generated from the fetched data by a pure function `buildInsights(data)` in its own file, with unit tests. It shows up to 4 cards, as in the demo:
  1. Change in average wait before vs after the latest release. Compare equal-length stretches with no restart in them, and say which hours were compared.
  2. The junction with the longest queues (P95 and peak), with "Focus junction →", which sets the junction filter.
  3. The dominant alert rule and its share.
  4. Adaptive vs fixed median wait.
- Skip any card whose data isn't there (e.g. no release in the window). Never show NaN or "0% change" from empty data.

**Junction × hour heatmap**

- Average queue per junction per hour, with the same colour scale and legend.
- Grey means no data. Clicking a row focuses that junction.

**Three distribution charts**

- Wait by control mode: box plot on a log axis, p10/p25/median/p75/p90. Use `percentile_cont` in SQL; draw it the way the demo does, with floating bars plus a median marker.
- Queue distribution: histogram of peak queue per sample, in 5-vehicle bins.
- Queue vs wait: bubble chart, one bubble per junction, size by sample count.

**Bottom row**

- Junction ranking: horizontal bars, sortable by wait / P95 queue / avg queue. Clicking a bar focuses the junction.
- Alerts opened per hour, stacked by rule.

**Backend.** Extend `backend/src/routes/analytics.routes.ts`. Endpoints may be split or combined; one `/dashboard` call returning everything for a filter is fine if it stays fast. Every endpoint takes `window`, optional `junction`, and optional `modes`. They must return:

- KPIs plus sparkline series and the half-window change
- the trend series for all four metrics at the auto bucket size
- annotations: releases plus restarts in the window
- heatmap cells `{junctionId, code, name, hour, avgQueue}`
- per-mode wait percentiles
- the queue histogram
- per-junction `{avgWait, avgQueue, p95Queue, peakQueue, samples}`
- alerts per hour by rule

Validate inputs with zod like the existing routes. Add route tests next to `backend/tests/analyticsHistory.test.ts`.

**States.** Show loading skeletons in each panel, an empty state ("No data in this window") and an error state with retry. A failing panel must not blank the whole page.

---

## Stage 3: History page

Match `history.html`.

- **Filter bar:**
  - junction
  - window: 5 / 15 / 30 min, default 15
  - "From" date-time
  - Critical / Warnings chips
  - event search
  - All of it is reflected in the URL.
- **Overview chart:** the last 24 h for the junction in 5-minute buckets (avg queue, plus avg wait on a second axis). The inspected window is shaded. Clicking a point moves the window there.
- **Signal timeline:**
  - A ribbon of phase/interval segments (green / yellow / all-red, coloured as in the demo), built from consecutive snapshots.
  - Under it, a stacked area chart of the queue per approach (N/E/S/W, or the junction's own leg names) with a vertical cursor at the playhead.
  - The header counts snapshots and greens.
- **Replay:**
  - Play/pause, a scrubber, and 1× / 4× / 16× speed. Replay runs client-side over the snapshots already fetched; no polling while playing.
  - Everything at the playhead updates together: the cursor, the "At <time>" panel, the highlighted table row and the mini junction glyph.
- **"At <time>" panel:**
  - The mini junction glyph: the approaches with queue bars, and the green legs highlighted for the current phase.
  - Facts: signal (phase plus interval), phase name, total queued, longest approach, avg wait (the windowed one) and served.
  - The mode badge.
- **Events:** alerts plus `event_log` rows (stage 0.3) for the junction, grouped by day, newest first. Each shows severity colour, title, description and opened/resolved time. Clicking an event moves the window and playhead to it. The chips and search filter it.
- **Snapshots table:**
  - Sortable columns and a column chooser.
  - Queue-by-approach cells coloured by size, and signal shown as a G/Y/R badge.
  - Clicking a row moves the playhead.
  - "Export CSV" calls the existing `/history/export` with the current junction and from/to.

**Backend.** Reuse `GET /history` with `junction_id`, `from` and `to` (raise the limit enough for 30 min at 5 s, i.e. 360 rows). Add:

- `GET /history/overview?junction_id&hours=24`, returning 5-minute buckets.
- `GET /history/events?junction_id&from&to`, returning alerts and event_log rows merged and sorted.

Add tests.

---

## Stage 4: Experiments page

Match `experiments.html`.

**Cross-experiment summary**

- A grouped bar chart: for each experiment, the % change of adaptive vs fixed in avg wait, P95 queue and throughput.
- Clicking a group opens that experiment.

**New experiment form**

- Name, junction, duration (5/15/30/60 min), seed (with the dice button), one demand slider per approach (labelled with the junction's legs), and mode chips.
- Show the **expected-load gauge** live as the sliders move. Use the formula in the demo's `renderLoad()`: arrivals = demand/150 veh/s per approach; split-phasing capacity ≈ 0.8 × (1 − n·7/90) veh/s; a marker at 85%; green, amber or red with the explanatory sentence.
- Put that formula in one place, with a comment. It is an estimate for guidance and must not block running.
- `POST /experiments` runs inline and returns when done. While it runs, disable the button and show a progress bar with the "Running fixed vs actuated on T14…" text. If a real progress percentage isn't available, use an indeterminate bar. When it returns, select the new experiment.

**AI mode.** Offline experiment runs never call the AI reviewer (it is an LLM call made by the live sim server), so an "ai" run is identical to "actuated".

- Disable the AI chip, with the tooltip "Needs the live AI reviewer; offline runs would match actuated."
- Make the backend `createSchema` reject `ai` with a clear 400. Update the tests that used it.
- Existing stored runs with mode `ai` still display, with a "same as actuated (offline)" note.

**Experiment list.** Newest first: name, junction code, duration, seed, created time, and a winner badge ("Adaptive ▼32% wait", or a pink badge when fixed wins).

**Detail view**

- Header: name, junction code and name, phase count, duration, seed, creator, and mini demand bars per approach. Buttons: Duplicate & edit (fills the form), Re-run (admin only, existing `POST /:id/rerun`) and Export (JSON/CSV of the runs).
- Five comparison tiles: avg wait, P95 queue, peak queue, longest wait, throughput. Each has the % change and both values, coloured by whether the change is better or worse for that metric.
- A verdict sentence: "Adaptive wins on N of 5 metrics…", generated, as in the demo.
- Queue over time: both modes overlaid, every 15 s.
- Scorecard radar: each metric scaled so the better mode gets 100.
- Vehicles served: cumulative, both modes.
- With more than two modes, compare each against fixed as the baseline.

**Backend.**

- Migration (V018 or inside V017): add to `experiment_runs`
  - `max_wait NUMERIC`
  - `series JSONB`: an array of `{t, queue, served}`, sampled every 15 simulated seconds.
- Record both in `runMode` in `backend/src/engine/experimentRunner.ts`. Use the same queue count the runner already uses for P95.
- Old runs have NULL series; show "No time series for this run (recorded before …)" instead of the line charts.
- Add `npm run exp:seed-demo`, which creates and runs the six scenarios from the demo through `ExperimentRunner` (`experiments-data.js` lists name, junction, demand and seed for each). After the stage-0 cleanup, the page then has real content.

---

## Stage 5: verify before you report

1. `backend`: run the migrations on the dev DB and the test DB. Run `npm test`, lint and typecheck. Run the cleanup script dry and then with `--yes`; report the counts. Run `exp:seed-demo`.
2. `frontend`: run lint, typecheck and tests (including `buildInsights` and the CSV builders).
3. Run the app. Open each page next to its demo at 1600 px and at 1280 px wide, in dark and light. Check:
   - no console errors
   - no horizontal scroll
   - every panel has data or a proper empty state
   - the charts rebuild correctly when the theme is toggled
   - URL state round-trips through "Copy link"
4. Let the sim run for 2 minutes after the migration. Check that new snapshots have `served_delta`/`wait_interval`, that the avg wait KPI is in the tens of seconds and not thousands, and that a backend restart shows up as a tick on the Analytics trend and as an event in History.
5. Report back:
   - what you built
   - any deviation from the demos and why
   - the counts from the cleanup script
   - any query slower than 500 ms
   - anything you couldn't verify

Do not push to `origin`; the owner pushes.
