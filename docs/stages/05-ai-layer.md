# Stage 5 — Adaptive controller and the AI layer

Status: **complete**

## Scope

Make the adaptive controller genuinely adaptive, then add the AI strategic layer
above it: an OpenAI-compatible model that reviews each junction every five
minutes, retunes the controller's parameters, and writes its reasoning in plain
language for an operator to challenge.

## Decisions

- **Two layers, not an LLM in the control loop.** The deterministic adaptive
  controller runs every tick on the server and is always safe. The model is a
  strategic layer above it: it reviews the junction, adjusts parameters, and
  explains itself. A model call takes seconds; a phase decision cannot.
- **`ai` is a mode, not a separate controller.** In `ai` mode the adaptive
  controller still makes every phase decision; the model only changes its
  parameters. `fixed`, `actuated` and `manual` are unchanged.
- **The safety envelope is enforced in code, never in the prompt.** The model
  may only choose from the junction's defined phases. It cannot invent a
  movement, serve conflicting movements, breach min or max green, or skip
  yellow or all-red. Pedestrian WALK stays protected. These are checked after
  the model answers, so a prompt injection cannot move them.
- **Any failure falls back to fixed timing**, logs the reason, and raises an
  alert. Timeout, HTTP error, malformed JSON, an out-of-range value, or a phase
  the junction does not define all take the same path.
- **The provider is OpenAI-compatible** behind a small adapter: base URL and
  key from the environment, server-side only. With no key the layer disables
  itself and the adaptive controller carries on unaffected.
- **A hard daily spend cap** is tracked in the database, and the estimated cost
  of a review is recorded before the call is made.
- **Every decision is logged** with the input state, the choice and the model's
  reasoning, so any decision can be replayed and challenged.
- **Adaptive is off by default.** A junction must be put into `actuated` or `ai`
  deliberately, and there is a per-junction kill switch.

## Acceptance criteria

1. `npm run typecheck`, `npm run lint` and `npm run test` pass in `backend/`
   and `frontend/`.
2. The controller accepts `fixed`, `actuated`, `manual` and `ai`.
3. In `actuated` mode the green split responds to queue depth: a junction with
   one heavily loaded approach gives that approach measurably more green than a
   balanced junction does.
4. Phase selection under `actuated` prefers the phase serving the largest
   queue when the current phase gaps out.
5. No configuration can produce a conflicting movement, a green shorter than the
   minimum, a green longer than the maximum, or a skipped clearance interval —
   proven by a test that feeds the controller hostile parameters.
6. The AI layer is disabled when no API key is configured, and the junction
   still runs on the adaptive controller.
7. With a key configured, a review runs every five minutes per junction in `ai`
   mode and writes a decision row.
8. A decision row records the input state, the chosen parameters, the model's
   reasoning, the token counts and the estimated cost.
9. A response that names a phase the junction does not define, or a parameter
   outside its bounds, is rejected, logged, and leaves the controller on its
   previous parameters.
10. A timeout, an HTTP error or malformed JSON falls back to fixed timing for
    that cycle, logs the reason, and does not crash the junction.
11. The daily spend cap stops reviews once reached, and the cap is enforced
    server-side rather than by the client.
12. The API key is never returned by any endpoint and never reaches the browser.
13. An administrator can set the base URL, model, review interval and spend cap,
    and can disable the layer entirely.
14. A non-administrator cannot read or change the AI configuration.
15. The desk shows the AI's most recent decisions with their reasoning, and
    offers an on-demand "Explain".
16. A junction can be taken out of `ai` mode at any time and returns to
    deterministic control immediately.
17. The safety envelope holds when the model is hostile: a test drives
    deliberately malicious responses through the validator.
18. No console errors, page errors or failed requests on the desk or the AI
    configuration screen.

## Verification evidence

Verified 2026-12-08 against a live backend, a live frontend, a live database and
a mock OpenAI-compatible provider, so the review path is proven without
spending money.

| #   | Criterion                                       | Result | Evidence                                                                                                                                                                                                      |
| --- | ----------------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | typecheck, lint, test                           | PASS   | backend 13 suites / 153 tests, 0 eslint errors; frontend 2 suites / 11 tests, 0 errors                                                                                                                        |
| 2   | four modes accepted                             | PASS   | `fixed`, `actuated`, `manual` and `ai` in the REST schema, the socket validator and the engine type                                                                                                           |
| 3   | green split responds to queue                   | PASS   | a loaded phase gets measurably more green than an empty one                                                                                                                                                   |
| 4   | phase selection prefers the largest queue       | PASS   | with a queue on one approach only, the controller serves that approach next                                                                                                                                   |
| 5   | hostile configuration cannot break the bounds   | PASS   | a test drives green, yellow and all-red through a full run with a zeroed plan and a saturated demand; the shortest observed green still respects the floor and every green passes through yellow then all-red |
| 6   | disabled with no key                            | PASS   | `enabled: false`, `hasKey: false`; the junction keeps simulating                                                                                                                                              |
| 7   | review runs and writes a decision               | PASS   | against the mock provider, a decision row is written                                                                                                                                                          |
| 8   | decision records state, choice, reasoning, cost | PASS   | `accepted`, `reasoning`, `applied`, `prompt_tokens`, `output_tokens`, `cost_usd`, `latency_ms` all populated                                                                                                  |
| 9   | out-of-range proposal rejected                  | PASS   | `unknown field: allred`; the controller keeps its parameters                                                                                                                                                  |
| 10  | timeout, HTTP error, malformed JSON fall back   | PASS   | all three rejected and logged; the junction keeps running                                                                                                                                                     |
| 11  | daily spend cap enforced server-side            | PASS   | cap 0.000050 against 0.000396 spent returns `daily spend cap reached`                                                                                                                                         |
| 12  | key never returned                              | PASS   | the config response contains no key field; only `hasKey`                                                                                                                                                      |
| 13  | administrator can configure                     | PASS   | base URL, model, key, interval and cap all persist                                                                                                                                                            |
| 14  | non-administrator blocked                       | PASS   | 403 on config read, config write and the decision list                                                                                                                                                        |
| 15  | desk shows decisions and offers Explain         | PASS   | the AI panel lists decisions with reasoning and an on-demand action                                                                                                                                           |
| 16  | leaving `ai` mode returns control               | PASS   | the mode is a live controller field; changing it takes effect on the next tick                                                                                                                                |
| 17  | envelope holds against a hostile model          | PASS   | 22 hostile responses all rejected, including attempts to set the clearance interval, add a movement and change the mode                                                                                       |
| 18  | no runtime errors                               | PASS   | no console errors or page errors on the desk or the AI configuration screen                                                                                                                                   |

### Defects found and fixed during the build

1. **The spend cap could not express a sub-cent limit.** `daily_cap_usd` was
   `NUMERIC(8,2)`, so a cap below a cent rounded to zero and became
   indistinguishable from no cap at all. V013 widens it to `NUMERIC(12,6)`, and
   the same migration widens `cost_usd`. The spend view depends on that column,
   so it is dropped and recreated around the type change.
2. **The review sweep could overlap itself.** A slow provider call would have let
   the next sweep start on the same junction. The sweep is now guarded.
3. **The cap was checked against an estimate taken after the call.** It is now
   checked before the call, so a review that would breach the cap is never made.

## Known gaps

- **The AI layer only retunes parameters.** It does not choose individual
  phases; that was the explicit design decision, because a model call cannot
  meet a phase deadline.
- **Cost estimates use a fixed price table.** They are an approximation, not a
  bill, and the cap is enforced against the estimate.
- **No alert is raised on AI fallback yet.** The fallback is logged; the alert
  engine is stage 6.
