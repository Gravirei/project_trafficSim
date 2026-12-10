# Task: rebuild the junction desk view, and fix the junction geometry so vehicles drive on the road

You're working in the repo at `/home/gravirei/Documents/Projects/3rd_year_project/project_trafficSim`. It's a npm workspaces monorepo:

- `frontend/`: Next.js 16, React 19, Tailwind 4, next-intl (en/ja/zh)
- `backend/`: Express, Socket.IO, PostgreSQL, and a server-side TypeScript traffic simulator

The network is in Rajshahi, Bangladesh: 28 junctions seeded from OpenStreetMap by `backend/src/scripts/seedJunctions.ts`.

The owner approved a standalone demo. It's the **visual and behavioural spec**:

- `prototypes/console/junction.html`: the page
- `prototypes/console/junction.js`: geometry, the demo simulator, and the renderer. Read the header comment first.
- `prototypes/console/console.css`: the console's Pixel Deck tokens

Open the HTML in a browser and try it: zoom, pan, the overlay toggles, light and dark. Its live values are simulated in the browser. In the app they come from the server simulation.

Don't redesign anything. If something can't match the demo, keep it as close as you can and list the difference in your report.

> **One deliberate difference from the demo:** the demo has a junction **dropdown** (T14, T01, …) at the top left of the view's title bar so the owner could compare shapes. **The real app must not have it.** The title bar shows only that junction's code and road name, the same name the network map shows, for example `T07 · New Market Rd`, from `junction_def.code` and `junction_def.name`. Operators open a desk from the Network map, the dashboard or the junction list (`/app/desk/<id>`), not by switching inside the desk.

---

## 1. What's wrong today (verified 2026-12-09)

1. **Vehicles drive outside the road.** `geometryFor()` in `seedJunctions.ts` sets the road half-width `hw` from the lane count (34 for 2-lane roads, 68 for 4 or more), but always sets lane offsets `off0 = 17` and `off1 = 51`.
   - On a 2-lane road (`hw = 34`) the outer lane is 17 world units **beyond the road edge**, so through and right-turning vehicles run along the pavement.
   - This affects 27 of the 28 Rajshahi junctions; only T01 has `hw = 68`.
   - Path construction uses `J.off0` / `J.off1` (`buildTurn` in `backend/src/engine/sim/geometry.ts` and `frontend/src/lib/sim/geometry.ts`).
2. **Legs are rotated 90°.** `leg_angles` are **compass bearings** (0° = north, clockwise; `bearing()` in the seed). But:
   - the sim geometry treats them as screen angles (`ux = cos a, uy = sin a`, so 0° = east)
   - `compass8()` names them with `COMPASS8 = ['E','SE','S',…]`

   So T14's real north leg is labelled "E", and the desk is drawn turned 90° compared with the network map.

3. **Right-hand-traffic phasing in a left-hand-traffic country.** `buildPhases()` pairs opposite legs into "THROUGH" (T and R) and "LEFT" (L) phases, which is US-style. Bangladesh drives on the **left**: L is the short kerb-side turn and R crosses oncoming traffic.
4. **The desk view looks dated and doesn't match the console's Pixel Deck style.** `frontend/src/lib/sim/render-static.ts` and `render-dynamic.ts` draw a fixed 900×900 bitmap with no zoom and dense surroundings.

Facts about how the desk works, so you change the right places:

- The **server** simulates and sends vehicle `x, y, ang` in a **900×900 world**, centre (450, 450), `SP = 510` (`backend/src/engine/sim/serialize.ts`, `constants.ts`).
- The **client** rebuilds the road and path geometry from the junction definition (`frontend/src/lib/sim/geometry.ts`) to draw roads, signal heads and detectors.
- The backend and frontend geometry files are near-identical copies, so **any geometry change must be identical on both sides**, or cars and roads disagree.
- Vehicle types today are `'car' | 'truck' | 'EV'`.
- `frontend/src/components/desk/DeskView.tsx` has controls that **must be kept**:
  - control mode buttons (`setMode`), advance phase
  - take or release the control lock, and "held by"
  - the simulation drawer (demand, preempt an approach)
  - `AiPanel`, queue depth, served
  - the connection state

  Pedestrians, crosswalk calls and emergency preemption also exist in the sim. Keep them working and restyle them to match.

## 2. Geometry: one source of truth

Port the geometry from `prototypes/console/junction.js` (`JX.build`, `JX.posAt`). The demo uses a 480 scene with its centre at 240. The app keeps its **900 world** (centre 450), so multiply every demo length by **900 / 480 = 1.875**.

- **Orientation.** Keep `leg_angles` in the database as compass bearings; the network map and road links rely on them. Convert **only inside the sim geometry**: `screenAngle = bearing − 90°`, so the desk is **north-up**, like the map.
- **Lanes.** `lanesPerDir = hw >= 68 ? 2 : 1`. Lane width is demo `LW = 14` (≈26 world), sidewalk `SW = 11` (≈21 world), gutter 2 (≈4 world). Road half-width is `w = lanesPerDir × LW + gutter`. Lane `k` centres sit at `(k + 0.5) × LW` from the centre line, so they're **always inside the road**.
- **Left-hand traffic.**
  - **Lanes:** inbound lanes are on the driver's left, which is the clockwise normal `(-u.y, u.x)` of the leg's outward unit vector in screen space. Outbound lanes are on the anticlockwise normal `(u.y, -u.x)`.
  - **Turn classification:** `delta = atan2(cross(f, g), dot(f, g))`, with `f = −u_in` and `g = u_out`. `|delta| ≤ 40°` is a through movement (T), `delta > 0` a right turn (R), `delta < 0` a left turn (L), and `|delta| > 160°` a U-turn, which is dropped.
  - **Lane use with 2 lanes per direction:** L uses the kerb lane, R uses the inner lane, and T may use either.
- **Junction box** from road-edge intersections (`corners()` in the demo), so skewed, T and acute-Y junctions join cleanly. Handle wide gaps (> 150°) with a straight edge. Clamp acute intersections to 5 × the half-width.
- **Stop line** per leg: beyond the furthest box corner on that leg, then +3 gap, a 9-unit zebra crossing, +3 (demo units). Turn paths are a cubic Bézier from the stop line to the exit's crossing.
- **Put it in one module and use it from both sides**, for example a small `shared/sim-geometry` workspace package or a file both tsconfigs include. **Delete the duplicate.** If sharing isn't practical in this repo, keep two copies but add a test that runs the same junctions through both and asserts identical paths.
- **Delete `off0` / `off1`** from `geometryFor()` and the `JunctionDef` types, and derive everything from `hw`. Keep `hw` in the database.

### Seed fixes (`seedJunctions.ts`)

- **Leg names:** use proper compass names, `['N','NE','E','SE','S','SW','W','NW'][round(bearing / 45) % 8]`. Keep the existing "suffix duplicates" logic (`W`, `W2`).
- **Phases for LHT:** keep the opposite-leg pairing (legs at least 120° apart). For each group, emit:
  - `"<legs> THROUGH + LEFT"`: T and L moves, `dur: 'thru'`
  - `"<legs> RIGHT"`: R moves, `dur: 'left'` (the shorter plan), only if the group has any right turn

  This matches the demo's phase list.

- **Re-run the seed** against the local database **after taking a backup** (`pg_dump`). The ids and junction set don't change, so nothing is deleted; `junction_def` rows are updated in place (names, phases, geometry). Then **restart the backend** so the simulator reloads the definitions.

### Vehicles (server)

Add the demo's vehicle mix. Spawn shares: car 46%, CNG auto-rickshaw 30%, bus 10%, truck 8%, motorbike 6%, plus the existing EV for preemption. Sizes are demo `len × w` scaled by 1.875:

| Vehicle | Demo size | World size (approx.) |
| ------- | --------- | -------------------- |
| car     | 16 × 7.4  | 30 × 14              |
| CNG     | 11 × 6.8  | 21 × 13              |
| bus     | 36 × 9.2  | 68 × 17              |
| truck   | 25 × 8.6  | 47 × 16              |
| bike    | 7.5 × 3   | 14 × 6               |
| EV      | 18 × 8    | 34 × 15              |

Extend `VehicleType` on both sides. Following gaps and spawn spacing scale too (demo 5 and 7). Check that queue counts, detector occupancy and the alert rules still behave.

## 3. The desk view (frontend)

Match `junction.html` / `junction.js`:

- **Layout.** A Pixel Deck window frame fills the left column. The right column is 340px and holds the panel stack. Below 1180px they stack vertically.
- **Title bar (blue).**
  - **Left:** `CODE · Road name`, read-only, with **no dropdown**.
  - **Right:** the overlay toggles **Queues**, **Detectors**, **Lane paths**: white outline on the blue bar, mint when pressed, defaulting to on, on, off.
  - **No** junction summary text ("3 approaches · …").
  - **No** Surge or Send-ambulance buttons; the real controls stay in the panels.
- **The canvas fills the whole window body** at any aspect ratio. The scene covers the **longer** side and crops the shorter one, and pan limits keep it covered at every zoom level. **No blank bands.**
- **Rendering is vector, not pixel art:**
  - redraw each frame into a canvas sized to `clientWidth/Height × devicePixelRatio`
  - **never** use `image-rendering: pixelated` or upscale a bitmap
  - draw the static scene (ground, buildings, roads, markings) through the zoom/pan transform every frame, so it stays sharp at any zoom
  - if profiling shows it's too slow, cache it to an offscreen canvas **at the current zoom** and rebuild it when the zoom changes
- **Zoom and pan.**
  - **Range:** 100%–600%.
  - **Wheel / trackpad:** zooms around the pointer.
  - **Drag:** pans, with grab/grabbing cursors.
  - **Double-click:** zooms in 2×.
  - **Pinch:** two-pointer zoom.
  - **Controls:** a + / − / ⟲ button group at top right, a zoom % readout at bottom right, and a hint at bottom left.
  - **Keyboard (canvas focused):** `+` `-` `0`, and the arrow keys pan.
  - `touch-action: none` on the canvas.
  - Use the demo's `zoomAt` / `clampView` maths with `cssBase = max(W, H) / sceneSize`.
- **Fixed-size overlays.** The compass and the per-approach queue tags are drawn in screen space and stay the same size while zooming.
- **Scene style** (the demo's `PAL`, light and dark, following `<html data-theme>`):
  - **Surroundings:** sparse. Large lots, about 45% built with one or two soft-edged blocks, the rest open ground, small parks or single trees. Nothing near the road.
  - **Road furniture:** kerb plus pavement. A double yellow centre line, dashed lane dividers on 2-lane-each-way roads, thin edge lines, zebra crossings, and lane arrows that show each lane's allowed moves.
  - **Stop bars** are coloured by that approach's through/left signal: green `#3fcfb6`, yellow `#f2c14b`, red `#e2588f`.
  - **Signal heads** sit on the **left kerb**, with a second lamp for the protected right turn.
  - **Detector zones** are dashed boxes per inbound lane that fill mint when occupied, driven by real detector or queue data.
  - The **Lane paths** overlay colours T mint, L amber and R pink.
  - **Vehicles** have rounded bodies with windscreen, rear window, roof, headlights and brake lights (from `brk`). Types:
    - buses with window strips, trucks with a cargo box
    - green CNGs with a dark canopy
    - bikes with a rider dot
    - the EV with a red/blue light bar and halo
- **Right-hand panels** (demo order and style):
  1. **Signal:** a pixel signal head; "Phase p of n", the interval and `t/plan s` (from the snapshot's `phase`, `interval`, `phaseT` and the controller's plan); the mode chip; and the phase list with each phase's planned green, a progress bar on the current one, and names from the new LHT phases.
  2. **Approaches:** queue bars per leg (leg names from the fixed compass names) and bearings.
  3. **On the road:** counts by vehicle type, served, and average wait.
  4. **Controller log:** from the existing `junction:log` socket event.
  5. **All the existing controls, restyled as panels:** control mode, advance phase, take/release the control lock and "held by", the simulation drawer (demand, preempt approach), and `AiPanel`. Keep their behaviour and permissions exactly as they are.
- **Pedestrians:** keep rendering them on the crossings, restyled to match: small rounded figures, with a WALK indication on the crossing.
- **Accessibility:**
  - the canvas has a translated `aria-label` with the code, name and zoom instructions, and is focusable
  - every control is a real button with a visible focus ring
  - toggles use `aria-pressed`
- **i18n:** every new string goes in `en`, `ja` and `zh`. Road names come from data.

## 4. Tests (add them)

- **Geometry, on-road invariant:** for **every seeded junction**, sample every movement path every few units, and assert that each point lies on a leg strip (`|lateral| ≤ w`, `t ≥ −2`) or inside the junction box polygon. This is the regression test for the reported bug.
  - The demo's equivalent check found 0 off-road points in about 7,300 samples across T14, T01, T16, T18, T07 and T12. The current code fails it on every `hw = 34` junction.
- **Geometry, other cases:**
  - orientation: a 0° bearing points up, 90° points right
  - lane offsets are inside `w` for 1 and 2 lanes per direction
  - turn classification on a cross, a T and an acute Y
  - the LHT lane sides
- **Seed:** compass names for a known bearing set, and the LHT phase list for a cross and a T.
- **Shared geometry:** if two copies remain, assert backend and frontend paths are identical.
- **Desk:** a render smoke test, plus a test that the zoom maths keeps the point under the cursor fixed and that pan clamping never exposes an edge.

## 5. Verify before you report

1. Run `npm run lint`, `npm run typecheck` and `npm run test`. All pass with zero warnings. Also run `cd frontend && npm run build`.
2. Take a DB backup, re-seed, and restart the backend.
3. Open `/app/desk/<id>` for T14, T01, T16, T07, T18 and T12. Take screenshots in light and dark at 1366×768 and 1600×1000, and compare them with the demo.
   - Vehicles stay in their lanes, on the left.
   - North is up and matches the network map.
   - There's no dropdown; the title shows `CODE · Road name`.
   - The canvas fills the window at both sizes.
   - Zoom and pan stay sharp at 600%.
   - The toggles work.
   - All the existing controls still work, including the control lock and preemption.
4. Check the server's live queues, alerts and the network map still agree after the re-seed.

## Report back with

- the files changed, added and deleted, including where the shared geometry now lives
- the seed output, and a before/after of one junction's `leg_names` and `phases`
- the screenshots
- the lint, typecheck, test and build results
- any differences from the demo, and anything you couldn't verify

Don't commit unless asked. Leave `prototypes/` in place as the reference.
