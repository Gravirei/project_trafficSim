# 5. Software Testing

## Test layers

| Layer                         | Current evidence                                                                                      | Purpose                                                                                                  |
| ----------------------------- | ----------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Backend unit tests (Jest)     | FSM, queue, junction engine, command validation, audit runner/drift tests.                            | Check domain transitions and validation without relying on a live external service where mocks are used. |
| Frontend unit tests (Vitest)  | Simulation factory, geometry, movement/controller, API client, auth session, sync, and routing tests. | Check deterministic simulation helpers and client behavior.                                              |
| API integration tests         | `backend/tests/api.test.ts` uses Supertest and a PostgreSQL service in CI.                            | Check HTTP status, auth protection, and route contracts.                                                 |
| Browser end-to-end (Selenium) | No Selenium test/config was found in the repository.                                                  | Required by the assignment's marking scheme; add a short login-to-control-desk scenario.                 |

There are currently seven backend test files and thirteen frontend test files.
Mocks are present; for example, `auditDrift.test.ts` mocks junction,
phase-duration, and event-log models. Existing tests demonstrate unit testing
and dependency isolation, but the repository does not establish that they were
written test-first.

## TDD evidence

For any feature actually developed using TDD, provide one trace with:

1. the requirement or issue;
2. the failing test added first (red);
3. the smallest implementation that made it pass (green);
4. refactoring while keeping the test green;
5. the relevant commits or pull request.

**Do not describe existing tests as TDD unless the history supports that order.**
If the team did not use TDD for earlier increments, apply TDD to a small new
feature or bug fix and describe the earlier tests accurately.

## Coverage report

Backend Jest configuration defines global thresholds of 50% branches, 60%
functions/lines/statements, and higher thresholds for `src/engine`. No current
coverage summary is committed, and the frontend Vitest configuration has no
coverage reporting configured. Generate and attach the actual report before
submission; thresholds are policy, not measured coverage.

## CI status

GitHub Actions is configured to run lint, typecheck, build, frontend tests,
backend tests, and Docker builds in
[`ci.yml`](../.github/workflows/ci.yml). The latest observed run on the current
`main` commit failed at frontend lint (52 errors and 33 warnings), before the
test steps. See the
[latest CI run](https://github.com/Gravirei/project_trafficSim/actions/runs/45064226882).
Update this section after fixing lint and obtaining a green run.

## Selenium scenario to add

Suggested end-to-end flow: open the site, sign in, reach the dashboard, select
one junction, verify the desk renders, change a control mode, and confirm a
backend command/event or visible state change. Keep the test isolated from
external traffic and use a test database/account. Record the actual result and
browser/version in the test report.
