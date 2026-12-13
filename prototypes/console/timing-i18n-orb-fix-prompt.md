# Builder prompt: phase and zone names are not translated; the assistant hides behind the timing editor

Paste everything below the line into the builder.

---

## The bugs (seen in Chinese, at `54bb8dc`)

1. **Zone names stay English and in capitals.** The zone filter shows "CENTRAL · EAST · HIGHWAY · NORTH · WEST" next to translated buttons ("全部", "任何模式"). The junction header says "Central 区域", and the zone section headings are English too.
2. **Phase names stay English.** "P1 · N ALL MOVEMENTS", "P2 · NE ALL MOVEMENTS" in the editor's green rows and range rows; "P3 SW ALL MOVEMENTS · 绿灯" under the cycle preview. The same happens wherever a phase name is shown: desk, dashboard event log ("PHASE 1 — NE ALL MOVEMENTS"), history, timing history, assistant cards and notices.
3. **The assistant hides behind the timing editor.** While `TimingEditor` is open, the bot button and the chat panel are underneath it and can't be reached.

## Root causes

1. **Zones:**
   - `TimingCard.tsx:155`, `TimingPlansView.tsx:156/268` and `TimingJunctionView.tsx:230` print `row.zone`, the raw `subsystems.name`.
   - The segmented-button style uppercases it.
   - Zone names are typed by an admin on the Zones page, so they are user data: there is no translation for them anywhere.
2. **Phases:**
   - The phase `name` is an English string stored in `junction_def.phases` ("N ALL MOVEMENTS", "E · W THROUGH + LEFT", "E · W RIGHT").
   - It's passed straight through, e.g. `TimingJunctionView.tsx:306` `phaseNames={timing.plan?.phases.map((phase) => phase.name)}` into `desk/timing/labels.ts`, `TimingHistoryCard`, `CyclePreview`, and the backend controller log.
   - Nothing builds the name from what the phase actually is, which is already in the data: `moves: [[legIdx, 'T' | 'L' | 'R'], …]` plus `junction_def.leg_names`.
3. **Stacking:**
   - The editor drawer is `z-index: 70` / `71` (`components/desk/timing/timing.css` ~lines 492, 501).
   - The assistant is `.orb` 60, `.orb-nudge` 59, `.orb-panel` 61 (`components/agent/agent.css` ~lines 153, 249, 301).
   - So any side panel above 61 covers the assistant.

## Fix

### 1. Phase names built from structure, in every language

- **One function in each place, not one per screen:**
  - **frontend:** `phaseLabel(phase, legNames, t)` in `frontend/src/lib/junction/phaseLabel.ts`;
  - **backend:** I18nText `{ key, params }` for any server text that names a phase (controller log, timing history rows, AI cards, notices, assistant answers).
- **Build the label from the phase's moves:**
  - **legs:** the approaches it serves, in leg order, with **compass codes translated** (N/NE/E/SE/S/SW/W/NW + numbered variants like E2):
    - en: N, NE…
    - ja: 北, 北東…
    - zh: 北, 东北…
    - ko: 북, 북동…

    Put the compass words in the glossary. Keep the code itself (`N`) available for compact places like the cycle-strip blocks ("P1").

  - **movement:** pick one key from the set of turns:
    - all of the leg's movements → "all movements" / 全方向 / 全部方向 / 전 방향;
    - through + left → "through + left" / 直進+左折 / 直行+左转 / 직진+좌회전;
    - right only → "right turn" / 右折 / 右转 / 우회전;
    - otherwise a joined list of the turns.

    Left-hand traffic: right turns are the protected ones, as now.

  - **Shape:** ICU, e.g. en `{legs} · {movement}` → "N · all movements", "E · W · through + left"; ja/zh/ko joined naturally ("北 · 全方向", "东·西 直行+左转"). Sentence case; no capitals.
- **Use it everywhere a phase is named:**
  - the timing list/card tooltips, junction page, editor rows, range rows, review diff, notices, the cycle-preview "now playing" line, `TimingHistoryCard`, `labels.ts`;
  - the desk, the dashboard and desk event logs (the backend sends keys + params, not "PHASE 1 — NE ALL MOVEMENTS"), the history page, assistant cards and replies. The assistant gets the localized label in its tool output, as for other names.

  `grep -rn "phase.name\|phases\[.*\]\.name\|ALL MOVEMENTS"` across `frontend/src` and `backend/src` and convert every hit. The stored English `name` stays in the DB for the audit log and the AI prompt context, but it's never shown to a reader.

- **Tests:**
  - a table test of `phaseLabel` for T01's four phases, T14's and T07's in all four languages;
  - a parity test that no rendered phase label contains "ALL MOVEMENTS" or "THROUGH" in ja/zh/ko;
  - the event-log line rendered in zh.

### 2. Zone names: translatable, and never forced into capitals

Zones are admin-typed names, like road names, so they can't be keys. Give admins a way to name them per language, and stop shouting them:

- **Migration:** add `subsystems.name_i18n JSONB NOT NULL DEFAULT '{}'` (`{ "ja": "中央", "zh": "中部", "ko": "중앙" }`). Seed the five existing zones:

  | en      | ja       | zh   | ko       |
  | ------- | -------- | ---- | -------- |
  | North   | 北部     | 北区 | 북부     |
  | East    | 東部     | 东区 | 동부     |
  | West    | 西部     | 西区 | 서부     |
  | Central | 中央     | 中区 | 중앙     |
  | Highway | 幹線道路 | 公路 | 간선도로 |

  Put these in the glossary for native review.

- **Zones page:** optional per-language name fields under the name ("Name in 日本語 / 中文 / 한국어", empty = use the name). Validation and audit as for the name.
- **API:** every response that carries a zone name also carries `nameI18n`. One frontend helper, `zoneName(zone, locale)`, falls back to the plain name. Use it on the timing list (filter buttons, section headings, card footers), the junction header ("中区 区域" → use an ICU key, `{zone}区域` / `{zone}ゾーン` / `{zone} 구역` / "{zone} zone"), the Maintainers page, Zones page, coverage, the map and the assistant.
- **No forced capitals** for names anywhere: remove `text-transform: uppercase` from buttons that hold a zone name. The demo's capitals were a prototype accident; keep the letter-spacing only for the fixed labels like "All".
- **Tests:** a zone with and without a translation, in zh and ja; the filter shows the translated name; the stored filter value in the URL stays the zone id, not the translated name.

### 3. The assistant stays usable while a side panel is open

- **Layering:** the assistant (`.orb`, `.orb-nudge`, `.orb-panel`, `.orb-toast`) must sit above page-level side panels and their scrims. Define the layers once, as CSS variables in `console.css` (e.g. `--z-page-overlay: 70`, `--z-assistant: 85`, `--z-toast: 90`, `--z-modal: 95`), and use them in `timing.css`, `timingPlans.css` and `agent.css`, and in the other drawers in the console: the Maintainers drawer, the inbox panes and any other `position: fixed` panel. Grep for `z-index` and list in your report what you set and why.
- **Position:** when a right-side panel is open, the bot button and the chat panel move left of it rather than covering its footer buttons ("检查修改" / Review changes). Give the drawer a CSS variable for its width, set a `data-side-panel="open"` (or a class) on the console root while it's open, and offset `.orb` / `.orb-panel` by that width. On narrow screens, where the drawer is full width, the bot stays on top and the open chat panel overlays the drawer.
- **Scrim and focus:** clicking the bot while the editor is open must open the chat without closing the editor or losing its draft. The editor's outside-click-to-close must ignore clicks on the assistant, and Esc closes whichever was opened last.
- **Context:** while the editor is open, the chat's page context says so (junction and "timing editor open"), so "give the north approach 20 s" builds the timing card for that junction.
- **Tests:**
  - with the editor open: the bot is visible and clickable (`elementFromPoint` at its centre is the bot), the chat opens, the draft is kept, and Review changes is not covered;
  - the same for the Maintainers drawer.

## Done means

All suites pass with the tests above. A live check, reported with screenshots in zh and ja:

- the timing list's filters and headings;
- T07's junction page and editor;
- the desk event log;
- the chat opened while the editor is open.

One commit per part (1, 2, 3). Do not push.
