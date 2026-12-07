# Stage 1 — Design system, i18n, app shell, marketing page

Status: **in verification**

## Scope

Replace the hand-rolled CSS-module UI with a token-driven design system, add
four-locale i18n, build the console shell, and rebuild the public marketing
page. Split routing so the marketing site and the operator console are
separate entry points.

## Decisions

- **Tailwind v4 + shadcn utilities over CSS variables.** `[data-theme]` owns
  surfaces and text, `[data-accent]` owns the brand accent. Appearance is a
  per-operator preference held in `localStorage`, with a pre-paint bootstrap
  script so a saved light theme does not flash dark.
- **The accent sits outside the signal palette** (cobalt / cyan / violet). Red,
  amber and green mean signal state and alert severity only.
- **next-intl with `localePrefix: 'never'`.** Locale is a cookie, not a URL
  segment, so the marketing/console split stays one clean prefix. Routes still
  live under `app/[locale]/` because next-intl rewrites internally even when the
  prefix is hidden — without that segment every route 404s.
- **No gradients or filled cards in UI chrome.** Hairline separators, light
  large numerals against tiny muted labels, translucent glass reserved for
  selection detail. The only filled element on the marketing page is the
  primary call-to-action.
- **Marketing has no link into the console.** The contact call-to-action is a
  `mailto:` until the backend grows a pilot-request endpoint; a form that
  submits nowhere would be exactly the fake behaviour this programme removes.
- **Next 16 `proxy.ts` instead of `middleware.ts`**, which is deprecated.

## Files

Added: `frontend/postcss.config.mjs`, `src/proxy.ts`, `src/i18n/{routing,request}.ts`,
`src/messages/{en,zh,ja,ko}.json`, `src/lib/utils.ts`,
`src/components/appearance/AppearanceProvider.tsx`,
`src/components/layout/{ConsoleShell,Placeholder}.tsx`,
`src/components/marketing/{MarketingPage,Signal,LocaleMenu,AppearanceMenu}.tsx`,
`src/app/[locale]/**`, `scripts/verify-ui.mjs`, `docs/stages/`.

Removed: `src/views/**`, `src/components/ui/**`, the old `src/components/layout/*`,
`src/hooks/**`, `src/types/index.ts`, `frontend/traffic.html`, and the old
top-level routes. The simulation engine (`src/lib/sim/**`) and API client are
kept for the stage 3 port.

Also fixed a pre-existing `lint-staged` bug: the eslint command never forwarded
`"$@"`, so every commit linted the whole workspace rather than the staged
files, and any pre-existing warning anywhere blocked unrelated commits.

## Acceptance criteria

1. `npm run build` and `npx tsc --noEmit` pass in `frontend/`.
2. `npx eslint .` reports zero errors.
3. `npm run test` passes — the retained simulation engine is unbroken.
4. Every route returns HTTP 200:
   `/`, `/app`, `/app/map`, `/app/my-junctions`, `/app/analytics`, `/app/history`,
   `/app/alerts`, `/app/admin/{maintainers,subsystems,ai,audit}`, `/app/login`,
   `/app/desk/J07`.
5. **The marketing page contains no link or reference to `/app`.** This is a hard
   requirement, not a preference.
6. All four locales render: the `lang` attribute matches and translated strings
   appear, not the English fallback.
7. All four appearances render without layout breakage: dark and light, each
   with cobalt, cyan and violet.
8. No console errors, uncaught page errors or failed network requests on any
   route in any appearance.
9. Visual language holds: no gradients in UI chrome, no filled card surfaces,
   hairline separators, accent distinct from the signal palette.
10. The console sidebar is present, collapses, and hides the Administration
    section for a maintainer.
11. The console role is still hardcoded to `admin` — this is expected at stage 1
    and stage 2 replaces it.

## Verification evidence

Verified 2026-12-08 against a production build on `http://127.0.0.1:3113`.

| #   | Criterion              | Result          | Evidence                                                                                                                                                                      |
| --- | ---------------------- | --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | build + tsc            | PASS            | `npx tsc --noEmit` exit 0; `npm run build` succeeds, 15 routes emitted                                                                                                        |
| 2   | eslint                 | PASS            | 0 errors, 19 warnings — all in retained `src/lib/sim/**` and test code                                                                                                        |
| 3   | tests                  | PASS            | 13 files, 100 tests                                                                                                                                                           |
| 4   | routes 200             | PASS            | all 13 app routes plus `/robots.txt` and `/icon.svg`                                                                                                                          |
| 5   | no `/app` on marketing | PASS            | zero `/app` hrefs; zero console strings (`maintainers`, `subsystems`, `aiControl`, `auditLog`, `operatorTitle`, `demoAccounts`, `roleAdmin`, `systemTree`) in the served HTML |
| 6   | four locales           | PASS            | `lang` and translated headlines confirmed for en/zh/ja/ko via `NEXT_LOCALE` cookie                                                                                            |
| 7   | four appearances       | PASS            | dark and light × cobalt/cyan/violet rendered at 1440×900, no breakage                                                                                                         |
| 8   | runtime cleanliness    | PASS            | harness over 26 route×appearance pairs: no console errors, page errors or failed requests                                                                                     |
| 9   | visual language        | PASS            | computed-style sweep: 0 gradients, 0 box-shadows; accent outside the signal palette                                                                                           |
| 10  | sidebar                | PASS            | collapses 232px → 56px, persists; Administration block gated on `role === 'admin'`                                                                                            |
| 11  | role hardcoded         | PASS (expected) | `(console)/layout.tsx` renders `role="admin"` until stage 2                                                                                                                   |

### Defects found by the verifier and fixed

1. **HIGH — the public page shipped the console's message catalogue.** The root
   layout passed `getMessages()` (every namespace) to `NextIntlClientProvider`,
   so anonymous visitors received the console's navigation and authentication
   strings. Fixed by moving the provider into per-route-group layouts that pass
   only the namespaces they read: `marketing, common, locale, theme` for the
   public site; `nav, auth, common, theme, locale, placeholder` for the console.
2. **MEDIUM — primary call-to-action failed WCAG AA** at 3.68:1 in the default
   appearance. Split the accent into `--accent` (text, markers, data lines) and
   a `--accent-solid` / `--accent-on` pair for filled surfaces. Measured after
   the fix: dark cobalt 5.17, dark cyan 9.17, dark violet 6.66, light cobalt
   5.17, light cyan 5.36, light violet 5.70 — all above 4.5:1.
3. **MEDIUM — the test suite was already red before this stage.**
   `src/lib/auth/__tests__/session.test.ts` failed 4 tests at the pre-stage-1
   commit. Root cause: Node 22+ defines a global `localStorage` whose value is
   `undefined` without `--localstorage-file`, and vitest skips copying any key
   already present on `global`, so jsdom's implementation never reached the
   tests. Fixed in `src/test/setup.ts` by restoring it from the jsdom instance
   vitest exposes on `globalThis`.
4. **LOW — wrong headings** on the login and desk placeholders (both showed
   another screen's title). Added `nav.login` and `nav.desk`.
5. **LOW — `marketing.footer.rights` was English in ja and ko.** Translated.
6. **LOW — the signal illustration had a hardcoded English `aria-label`.** It
   is decorative and the adjacent heading always states the state, so it is now
   `aria-hidden` rather than carrying a string that would need translating.
7. **LOW — dead code.** Removed the unused `adminOnly` nav field, the `.hairline`
   utility, and the unused `theme.label`, `theme.mode`, `locale.label` and
   `placeholder.title` message keys.
8. **LOW — no favicon, and the console was crawlable.** Added `src/app/icon.svg`
   and `src/app/robots.ts` which disallows `/app`.

### Accepted, not defects

- **`/app/my-junctions` is unreachable for the only shipped role.** It is a
  maintainer-only nav entry and stage 1 renders as administrator. Stage 2
  introduces the maintainer role and makes it reachable.
- **`components/auth/AuthProvider.tsx` and `RequireAuth.tsx` are imported by
  nothing.** Deliberately retained for stage 2, which rewrites authentication.
- **`src/lib/sim/**` carries 19 eslint warnings.** Stage 3 rewrites the engine.
- **No static rendering.** Expected with cookie-based locale; the marketing page
  therefore gets no edge cache. Revisit at stage 8 if it matters.
- **`frontend/eslint.config.mjs` disables three React Compiler rules globally**,
  which masks a `setState`-in-`useEffect` in `AppearanceProvider`. The effect is
  the standard hydration pattern for reading `localStorage`; changing the shared
  lint config is out of scope for this stage.

## Known gaps

- **Translations are machine-generated and unreviewed.** zh/ja/ko need a native
  speaker before any demo.
- **Contact is a `mailto:` link**, not a form, until a backend endpoint exists.
- **Marketing copy is placeholder**, rewritten around traffic control. Real team
  details replace it later.
- **Accent not yet chosen** between cobalt, cyan and violet.
- **The legacy sim engine still carries eslint warnings**, deliberately left
  alone because stage 3 rewrites it.
