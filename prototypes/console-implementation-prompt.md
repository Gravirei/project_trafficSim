# Task: move the network to Rajshahi, Bangladesh, and rebuild the console Dashboard and Network map from the approved demos

You're working in the repo at `/home/gravirei/Documents/Projects/3rd_year_project/project_trafficSim`. It's a npm workspaces monorepo:

- `frontend/`: Next.js 16, React 19, Tailwind 4, next-intl (`en`, `ja`, `zh`), MapLibre GL 6
- `backend/`: Express, Socket.IO, PostgreSQL, a TypeScript traffic simulator

There are two parts. **Do Part A first.** Part B's screens should show Rajshahi data.

The owner approved two standalone HTML demos. They are the **visual and behavioural spec**. Open them in a browser and read their code before you start:

- `prototypes/console/dashboard.html`
- `prototypes/console/network-map.html`
- shared files: `prototypes/console/console.css`, `console.js`, `network-data.js`

The demos show **Tokyo** data with **simulated** live values (the "Demo data" tag). Use them for layout, styling and behaviour only. The real screens show Rajshahi data from the API and socket.

Don't redesign anything or add features beyond what's described here. If something can't match the demo, keep it as close as you can and list the difference in your report.

---

## Part A: change the city from Tokyo to Rajshahi

### What exists today (verified)

- `backend/src/scripts/seedJunctions.ts` (`npm run db:seed-junctions --workspace=backend`) reads real OpenStreetMap intersections inside `BBOX = { south: 35.668, west: 139.762, north: 35.679, east: 139.776 }` (central Tokyo).
  - It tries Overpass first, then falls back to the OSM API `/api/0.6/map`.
  - It keeps nodes where 3–5 major roads meet (primary, secondary, tertiary, trunk), prefers more lanes and then named roads, spaces junctions at least 0.0012° apart, and keeps at most 30.
  - Junction ids are `osm<nodeId>`, and codes are `T01…`.
  - The fallback junction name is `` `TOKYO ${code}` ``.
  - It **upserts and never deletes** existing `osm…` junctions.
- Today the database holds 22 Tokyo junctions (`osm…` ids, T01–T22).
- Every table that references `junction_def(id)` uses `ON DELETE CASCADE`: devices, detectors/alerts, metrics_snapshots, phase_durations, junction_subsystem, event/preempt/ped logs, ai_decision, experiment runs. `audit_log` uses `ON DELETE SET NULL`. See `backend/database/migrations/V004…V015`.
- The traffic simulator (`backend/src/engine/simServer.ts`) and the device simulator (`backend/src/engine/deviceSimulator.ts`, which creates `CAB-<code>` cabinets and one detector per leg with `ON CONFLICT DO NOTHING`) load junctions **only at startup**.
- `frontend/src/components/map/NetworkMap.tsx` hard-codes a fallback centre `[139.769, 35.6735]` and the label "Tokyo / Network".
- Test fixtures use Tokyo coordinates: `backend/tests/fixtures/junctions.ts`, `backend/tests/commands.test.ts`, `backend/tests/analyticsHistory.test.ts`.
- `docs/stages/04-network-map.md` describes the Tokyo seed.

### What to change

1. **Bounding box.** Set it to Rajshahi city centre: `BBOX = { south: 24.350, west: 88.570, north: 24.390, east: 88.640 }`. This covers Greater Road, Natore Road, Station Road, Upashahar, Shaheb Bazar and the Dhaka–Rajshahi Highway.
   - I ran the seed's own selection rules on Overpass data for this box on 2026-12-09. They gave **28 junctions** (21 three-way, 7 four-way, 20 named), spanning lat 24.3569–24.3890 and lng 88.5713–88.6328.
   - Expect roughly that. If you get fewer than 15, stop and report.
2. **OSM API fallback must tile the box.** The OSM API rejects this box ("You requested too many nodes (limit is 50000)"), because Rajshahi has many mapped buildings.
   - When the fallback is used, split the box into a grid of tiles (for example 4×4, about 0.01°×0.0175° each).
   - Fetch them one after another with a short delay and a descriptive User-Agent.
   - Merge the nodes and ways, de-duplicating by id, then filter to the same road classes as today.
   - Log which source answered, as the script already does.
3. **Names.** Use the way's `name:en` tag when it has one, otherwise `name`, otherwise `` `RAJSHAHI ${code}` ``. Remove the Tokyo fallback. Many Rajshahi roads have Bengali `name` tags and English `name:en` tags; operators read English. Bengali names are fine when no English one exists, so make sure fonts and layout render Bengali without breaking.
4. **Replace the Tokyo junctions.** Inside the seed's existing transaction, after choosing the new set, delete every `junction_def` row whose id starts with `osm` and is **not** in the new set. The cascades remove the Tokyo devices, alerts, metrics and so on.
   - Keep the existing guard: if nothing was found, throw and delete nothing.
   - Keep the existing "don't touch operator-created rows" intent: only `osm…` ids are deleted.
   - **Before running the seed against the local database, take a backup:** `docker exec <postgres container> pg_dump -U admin mydb > /tmp/greenwave-before-rajshahi.sql`. This deletes the Tokyo history.
5. **Store road links for the map** (needed by Part B). The new map colours **real streets between junctions**, not straight stubs. Compute the links during the seed from the same OSM data, before the data is discarded:
   - Build an undirected graph from consecutive node pairs of the major-road ways (include `*_link` classes for the walk).
   - From each chosen junction node, walk out along every neighbour. At each non-junction node, continue to the neighbour whose bearing is closest to the current heading.
   - Stop when you reach **another chosen junction** (that's a **link**), when the turn would exceed **55°**, after **900 m**, or at a dead end.
   - Walks that reach no junction become **stubs**, cut to **170 m**. Drop stubs under 30 m.
   - For each end, record the **leg index** it belongs to: the junction leg whose `leg_angles` value is closest to the bearing of the walk's first segment.
   - De-duplicate a link found from both ends (same junction pair and same intermediate nodes). Keep both carriageways of dual roads.
   - Store the results with a new migration `V016__junction_links.sql`: table `junction_link` (`id serial`, `a_id TEXT REFERENCES junction_def ON DELETE CASCADE`, `a_leg int`, `b_id TEXT NULL REFERENCES junction_def ON DELETE CASCADE` (null for a stub), `b_leg int NULL`, `road TEXT`, `length_m int`, `coords JSONB` as a `[lng,lat]` array).
   - The seed replaces all rows for `osm…` junctions in the same transaction.
   - Serve them from a new authenticated endpoint, `GET /api/junctions/links`, and add `getJunctionLinks()` to `frontend/src/lib/api/client.ts` with a typed `ApiJunctionLink`.
   - Reference implementation: `prototypes/console/derive-links.py`, the Python that generated the demo's `network-data.js`. Port its logic to TypeScript.
6. **Frontend city references.**
   - Change the NetworkMap fallback centre to Rajshahi `[88.6042, 24.3745]`.
   - Replace every "Tokyo" label with **"Rajshahi"**, using a translation key such as `map.city` in en/ja/zh. The demos say "Tokyo network"; the real UI says "Rajshahi network".
   - Show the console clock in **`Asia/Dhaka`** (UTC+6), labelled "Rajshahi" or "UTC+6". Don't use "BST", which also means British Summer Time.
7. **Tests and docs.**
   - Move the Tokyo coordinates in the three test files to plausible Rajshahi ones (for example `{ lat: 24.3683, lng: 88.5811 }`), and keep tests green.
   - Add a dated note to `docs/stages/04-network-map.md` saying the network moved from Tokyo to Rajshahi on 2026-12-09, and why. Don't rewrite the historical evidence table.
8. **Apply it locally.**
   - Run migrations, then `npm run db:seed-junctions --workspace=backend`.
   - **Restart the backend** so both simulators load the new junctions and create `CAB-Txx` devices and detectors.
   - Verify: `select count(*) from junction_def` matches the seed's output, there are no `osm` ids outside the box, every junction has a device row, and `junction_link` has rows.

---

## Part B: rebuild the Dashboard and the Network map

### What exists today (verified)

- `frontend/src/components/dashboard/DashboardView.tsx`: three numbers plus a long fleet table plus an alerts list. **No map.** This is what the owner rejected.
- `frontend/src/components/map/NetworkMap.tsx`: MapLibre with OpenFreeMap styles (`styles/dark` and `styles/positron`, chosen by `useAppearance().mode`).
  - It draws **straight 140 m lines from each junction at its leg angles** (`APPROACH_METRES`). These cut through buildings and overlap. **The owner explicitly dislikes them. Remove them.**
  - It uses socket `network:subscribe` → `network:status` once a second (`{ junctions: [{ id, phase, interval, queues[], served, waitAvg }], viewers }`), polls `api.getAlerts('open')` every 15 s, and opens `/app/desk/<id>`.
- The routes are under `frontend/src/app/[locale]/app/(console)/` (the dashboard `page.tsx` and `map/`). The console has already been restyled in the Pixel Deck language (commit `460829c`); keep that.

### Backend addition

Extend `simServer.networkStatus()` with the fields the new screens show:

- `mode` (`S.ctl.mode`)
- `t`: seconds elapsed in the current interval (`S.ctl.t`)
- `plan`: the current green limit. Use the controller's own `adaptiveGreen()` in actuated/AI mode and `planDur()` in fixed mode, from `backend/src/engine/sim/controller.ts`.
- `resting`

Update the frontend type to match. Don't invent values on the client.

### Shared map component

Create **one** map component used by both screens, with a prop for the embedded and full modes. Port `GW.networkMap` from the demo's `console.js`:

- **Basemap:** keep OpenFreeMap dark/positron and switch with the theme.
- **Road congestion layer** from `junction_link`:
  - Split each link at its **midpoint by length**. Each half is coloured by the queue on the approach it feeds: the `a` half by `queues[a_leg]` of junction `a`, the `b` half by junction `b`. Stubs use their own junction and leg.
  - Colours: free ≤6 `#3fcfb6`, busy 7–12 `#f2c14b`, congested ≥13 `#e2588f` (the existing thresholds), and no data `#8a93c9` when the cabinet is offline or there's no status.
  - Draw three line layers, as in the demo:
    - a casing (dark `#070a24` on the dark map, white on the light map)
    - the coloured line, with zoom-interpolated widths 13→5/3, 16→11/6, 18→18/11
    - a dashed "flow" line, animated by stepping `line-dasharray`, and disabled under `prefers-reduced-motion` and for offline approaches
- **Junction markers:** HTML markers as in the demo (`.jm`).
  - a square dark tile with a white border and an inner lamp coloured by interval (G / Y / R, grey when offline)
  - the code label under it
  - a red border that blinks in steps when the junction has an open critical alert
  - a mint outline when selected
  - keyboard focusable, with an `aria-label` giving code, name and queue
- **Behaviour:**
  - fit the bounds of all junctions
  - re-apply layers after a theme `setStyle` (on `style.load`)
  - update the GeoJSON source and the marker state on each `network:status`
  - clicking empty map clears the selection
- Use **one** socket subscription and **one** alerts/fleet poll per page, with no duplicate intervals. Clean up on unmount.

### Dashboard (match `dashboard.html`)

Order, top to bottom:

1. **Map window:** a Pixel Deck window frame with title bar "Rajshahi network / Live · N junctions" and an "Open full map ↗" link to the map route.
   - The map has a fixed height of `min(62vh, 640px)` with a minimum of 420px.
   - Use `cooperativeGestures`, so the page scrolls and the map zooms only with Ctrl/⌘ + scroll.
   - Overlays: Queued / On green / Critical tiles at top left, the legend at bottom left, and a **junction pop card** at top right. The card shows code, name, mode chip, shape/legs, queue per approach, the alert count and an "Open desk →" button.
2. **KPI strip (6 tiles):**
   - Junctions online `n/N` with offline and degraded counts
   - Vehicles queued, with a stepped pixel sparkline of the last 30 min
   - Avg wait: the served-weighted mean of `waitAvg`, with a sparkline
   - On green now `n/live`
   - Open alerts, critical and warning, in the alarm style
   - Adaptive AI: junctions in actuated or AI mode `n/N`
   - Keep sparkline history in memory, sampled every 30 s. Don't fake history: start empty and draw once there are 2+ points.
3. **Three panels:**
   - Most congested approaches: the top 8 approaches by queue, with code, road, leg name, a square bar and a big count
   - Open alerts: latest 9, with severity square, title, detail and age, plus an "All →" link to `/app/alerts`
   - Control modes (bars) plus Field devices (Online / Issues / On battery counts and a list of cabinets that aren't normal)
4. **Junctions table:** offline first, then by total queue. Columns: code, road, mode chip, signal (phase + interval), queue per approach (coloured), total, cabinet, comms, power, firmware. It replaces the old fleet table.
5. **Any row, alert or approach** selects that junction on the map and scrolls the map into view.

### Network map (match `network-map.html`)

- The map fills the content area.
- **Left panel (300px):**
  - a filter input (`/` focuses it, Esc clears the selection)
  - filter chips: **All, Congested, Alerts, Adaptive AI, Comms issue**. "Comms issue" means offline _or_ degraded.
  - a list sorted by total queue, with offline junctions last. Each row shows code, name, a critical-alert square, a worst-approach bar and the total.
  - filtering dims non-matching markers.
- **Top right:** Queued / On green / Congested approaches / Alerts.
- **Right drawer** when a junction is selected:
  - header with code and name
  - mode chip, shape, legs and coordinates
  - a pixel signal head with the live interval, "Phase p of n" and a `t/plan s` countdown from the new status fields, plus a one-line explanation ("Held by operator" / "Fixed 20 s plan" / "Green sized by queue share, 5–60 s")
  - approaches with a ▶ on the ones being served
  - its open alerts
  - its cabinet
  - "Open desk →" and "History" buttons
  - offline cabinets say "Cabinet offline. No live phase or queue data." Never show stale numbers as live.
- **Legend** at bottom left of the map area: the queue colours plus the signal colours and the critical-alert ring.

### Styling rules (Pixel Deck: "restyle primitives, keep density")

- Copy the tokens and component styles from `prototypes/console/console.css` into the console's styling, scoped to the console. Keep the existing light/dark mechanism (`<html data-theme>` from `AppearanceProvider`, storage key `greenwave-appearance`); the demo uses the same mechanism.
- **Pixelify Sans** only for page titles, big KPIs and counts. **DM Sans** for UI text. **JetBrains Mono** for codes, timers, cabinets and firmware.
- Fonts must be **self-hosted** with `next/font/local`, as the repo already requires. Don't load Google Fonts or unpkg in the app; the demo's CDN links are prototype-only.
- Square corners everywhere, and hard offset shadows with no blur. The map is the **only** full window frame on the dashboard; the other panels are flat bordered panels.
- Don't use `innerHTML`. Render with React, and **don't rebuild rows under the pointer every tick**; the demo had to fix exactly that. Update values in place with stable keys, and throttle the expensive lists to about 1 per second.
- Every new string goes in `en`, `ja` and `zh`. Bengali junction names come from data, not translations.

### Accessibility

- One `h1` per page (the status-bar title), and landmarks for panels.
- Markers and rows are keyboard operable.
- The drawer and pop card can be closed with Esc and the × button, and return focus to the element that opened them.
- Colour is never the only signal: queues have numbers, and severity has text in the tooltip or label.

---

## Verify before you report

1. Run `npm run lint`, `npm run typecheck` and `npm run test` from the root. Everything must pass with zero warnings. Add unit tests for:
   - the link-walk function (a small synthetic graph: link found, stub cut at 170 m, a turn over 55° stops the walk)
   - the half-split colouring (which leg colours which half)
   - the OSM API tiling (fetch is mocked)
2. Run `cd frontend && npm run build`.
3. Run the backend and frontend locally and log in as the head administrator. Take screenshots of **Dashboard** and **Network map**, light and dark, at 1600px, and compare them with the demos.
   - Junctions sit on real Rajshahi streets, and the congestion lines follow those streets.
   - The pop card, drawer, filters, the Comms issue filter, the theme switch and "Open desk" all work.
   - No console errors.
4. Confirm the backup file exists, the junction count matches the seed's output, and there are no Tokyo rows left.

## Report back with

- the files added, changed and deleted, plus the new migration
- the seed's output: the source used, the candidate count, the chosen count, and the link and stub counts
- the screenshots
- the lint, typecheck, test and build results
- any differences from the demos, and anything you couldn't verify

Don't commit unless asked. Leave `prototypes/` in place as the reference.
