# Fix: localization across the console (en · ja · zh · ko)

The console supports four languages (`frontend/src/i18n/routing.ts`: en, zh, ja, ko; locale in a cookie, `localePrefix: 'never'`), but most of what we built recently ignores them. Switch the console to 한국어 and you see both kinds of failure:

- **Raw keys** on the dashboard: `dashboard.kpiOnline`, `dashboard.legendFree`, `dashboard.panelCongested`, `dashboard.approach`…
- **English text** in the Korean UI: the whole Agent inbox ("Needs you", "Mark all read", "Why", "Approve", "Snooze 1 h"…), the inbox item titles, and the alert texts ("Detector fault at T04", "1 of 4 detector loops report a fault…").

Everything below was measured on `01bf816`. Fix it in stages, commit after each one, run lint, typecheck and tests in both `backend/` and `frontend/` before every commit, and don't push.

## The three causes (verified)

1. **`ko.json` is missing 137 keys**: `dashboard` 65, `map` 43, `desk` 29. `ja.json` and `zh.json` have all 572 keys of `en.json`. When a key is missing, next-intl renders the key path itself. That's the raw `dashboard.*` text.
2. **About 600 hard-coded English strings in 35 frontend files** (JSX text, `placeholder`/`title`/`aria-label`/`label`/`alt` props, and label/title/hint/message string fields). None of these files call `useTranslations`. Largest:

   | Area                                                                                                                                                                  | Approx. strings |
   | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------- |
   | `components/admin/maintainers/*` (6 files)                                                                                                                            | 150             |
   | `components/admin/ai/*` (5 files)                                                                                                                                     | 130             |
   | `components/inbox/Panes.tsx` + `InboxView.tsx`                                                                                                                        | 87              |
   | `components/analytics/AnalyticsView.tsx`, `ExperimentView.tsx`, `HistoryView.tsx` (+ heatmap, table, compare, load, usePanel)                                         | ~140            |
   | `components/agent/AgentOrb.tsx`, `AgentContext.tsx`, `cards/*`                                                                                                        | 67              |
   | `components/admin/MaintainersView.tsx`, `components/auth/InviteForm.tsx`, `SessionProvider.tsx`, `charts/ChartCanvas.tsx`, `map/NetworkMapCanvas.tsx`, `app/[locale]` | ~25             |

   Re-run the scan yourself; treat these numbers as a floor, not a list.

3. **The backend writes user-facing sentences in English**, and the frontend shows them as-is:
   - alert titles and details: `engine/alertEngine.ts` RULES
   - inbox suggestion titles and "Why" bullets, incident titles and analysis: `lib/ai/analysers/*` (flapping, maxOut, modeMismatch, runner), stored in `suggestion` / `incident`
   - approval-card previews (title, row labels, checks, field labels, done notes): `lib/ai/actions/kinds/{people,junction,schedule}.ts`, about 90 strings
   - coverage warnings and shift-rule violations: `lib/maintainers/{coverage,shiftRules}.ts`
   - refusal explanations and navigation titles: `lib/ai/tools/console.ts`, `lib/ai/assistant.ts`
   - **The AI chat is never told the user's language.** Nothing in `assistant.ts`, `prompt.ts`, `ai.routes.ts` or `AgentContext.tsx` passes the locale, so the model always answers in English.

## Rules for the fix

- **One source of display text: the frontend message files.** The backend sends **message keys with parameters**, not sentences. The frontend renders them with `t(key, params)`.
- **Proper names stay as they are:** junction names and road names (from OSM), people's names and usernames, junction codes (T04), and model ids. Don't translate them.
- **Numbers, dates and times** use next-intl's formatter (`useFormatter`) with the active locale and `timeZone: 'Asia/Dhaka'`. Don't build "15:18" or "4m 02s" by string concatenation. Durations, counts and relative times ("4 min ago") must read naturally in every language.
- **Plurals and variables** use ICU messages (`{count, plural, one {...} other {...}}`). Never glue `count + ' alerts'` together.
- **Keep terms consistent with what ko/ja/zh already use.** Reuse existing translations where they exist (e.g. nav labels, "Agent inbox" = 에이전트 받은편지함, maintainers = 담당자, zones = 구역). Add a short glossary at the top of a new `frontend/src/messages/GLOSSARY.md` (term → en/ja/zh/ko) and follow it everywhere: suggestion, incident, alert, maintainer, zone, primary/backup, on shift / off shift / on leave / invited / suspended, adaptive/fixed/manual/AI mode, approve/reject/snooze, one click / type to confirm, green wave, phase, approach, queue, wait.
- Match the script and style already in `zh.json` (keep whichever Chinese variant it uses) and the tone of the existing ko/ja copy: short and plain, as UI labels.
- **Translate properly. Don't copy English into ja/zh/ko.** Only proper names, codes and product names (GREENWAVE) may be identical to English. The owner will have native speakers review afterwards, so keep keys well-named and grouped by page.

## Stage 1: Korean parity (quick win)

Add the 137 missing `dashboard`, `map` and `desk` keys to `ko.json`, translated. Use `ja.json` / `zh.json` only to understand context, not as the source language.

Add a test `frontend/src/messages/parity.test.ts`:

- every locale has exactly the key set of `en.json`
- no value is empty
- every `{placeholder}` used in an English value exists in the translated value
- outside an allow-list (brand, codes, `locale.*` names, the e-mail placeholder…), no ja/zh/ko value is identical to English

## Stage 2: frontend strings

Move every hard-coded string in the files above into the message files, under page-level namespaces:

- `inbox`, `agent` (orb, panel, cards), `aiControl`, `maintainers`, `invite`, `analytics`, `history`, `experiments`
- extend `dashboard`/`map`/`desk` if needed

Add the keys to all four locales in the same commit.

- **Don't miss attributes** (placeholder, aria-label, title, alt), table headers, empty states, toasts, confirm() / prompt() texts, chart axis titles, legend labels and tooltip callbacks in the Chart.js configs, CSV column headers, and the "Demo data"-style badges.
- Keyboard-shortcut glyphs (Ctrl J), units next to numbers (s, veh/h, %), and status chips must also come from messages or the formatter.

Add a guard so this can't come back:

- an ESLint rule for literal strings in JSX in `src/components/**` and `src/app/**` (e.g. `eslint-plugin-i18next` `no-literal-string` in JSX-only mode, or a small custom rule)
- an allow-list for punctuation, symbols, codes and test files
- make lint fail on new literals

## Stage 3: text from the backend → keys + parameters

Change the API shape, not just the strings.

- **Structured text type:** `{ key: string, params?: Record<string, string | number> }` (call it `I18nText`). The frontend has one helper, `useServerText()`, that renders it with `t`, and falls back to a stored English `text` only when the key is unknown (old rows).
- **Alerts:**
  - add `title_key`, `detail_key` and `params JSONB` columns
  - `alertEngine` writes them along with the existing English `title`/`detail` (keep those for the audit log, CSV and the AI)
  - backfill the keys for existing open alerts by rule
  - the dashboard, inbox and history render the keys
- **Suggestions, incidents, briefings:**
  - analysers write `title_i18n` and `why_i18n` (an array of I18nText) next to the English text
  - for incidents, write `title_i18n`, and for analysis text that comes from a template, `analysis_i18n`
  - analysis prose written by the model can't be keyed. Show it in the language it was written in, with a small "written in English by the AI" note when that differs from the UI language. Don't machine-translate stored rows.
  - briefings: the numbers come from a template, so render the templated version in the user's language. The model's rephrasing is kept only for the locale it was written in.
- **Action cards:**
  - previews return I18nText for the title, row labels, check texts, field labels, placeholders, verb and done note
  - the fingerprint must stay independent of the language
  - card values that are data (names, codes, "Evening → Night" shift names) use keys for the fixed vocabulary (shift kinds, statuses, modes, roles) and stay raw for proper names
- **Coverage warnings and shift-rule violations:** return keys + params (e.g. `{key: 'coverage.backupOnly', params: {names: 'Tanvir', status: 'off'}}`), with the status itself as a key.
- **Refusal cards and navigation titles:** keys.
- Add backend tests that every key the backend can emit exists in `en.json`. Export the list of emitted keys from one module, so the frontend parity test can check them in all four locales.

## Stage 4: the AI speaks the user's language

- The frontend sends the active locale with every chat request: `POST /api/ai/chat` `{ ..., context: { route, junctionCode, locale } }`, validated against the 4 locales.
- `prompt.ts` adds: "Reply in <language name>. Keep junction codes, road names, people's names and numbers exactly as given." Tool results stay as they are (data).
- The connection test and the junction reviewer stay in English (they aren't shown as prose).
- Summary-card highlights written by the model follow the same rule. The card's own labels come from messages.
- Test with the fake model that the locale reaches the system prompt.

## Stage 5: verify and report

1. Run the parity test and the new lint rule (zero violations).
2. In the running app, switch through **en → ja → zh → ko** and visit every console page: dashboard, network map + junction desk, analytics, history, experiments, Agent inbox (each item type), Maintainers (all four tabs, the drawer's four tabs, invite dialog), the invite acceptance page, AI control (all eight tabs, model picker, test results), the bot panel (hello screen, chips, a summary card, a confirmation card, a refusal card), and the login page. For each:
   - no raw keys
   - no English except proper names and codes
   - dates, times and numbers formatted for the locale
   - nothing truncated or overflowing. Korean and Japanese labels can be longer, and the uppercase-with-letter-spacing labels must not mangle CJK text: drop `text-transform`/`letter-spacing` for CJK locales where it looks wrong.
3. Ask the bot one question in each locale (with the saved TokenRouter model), check that it answers in that language, and confirm that codes like T14 survive unchanged.
4. Report:
   - counts: keys added per locale, strings moved per area, backend keys introduced
   - screenshots or a short list of any page you couldn't fully cover
   - the terms you weren't sure how to translate, so a native speaker can check them first
