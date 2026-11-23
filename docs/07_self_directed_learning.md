# 7. Self-Directed Learning

## Tool candidate

**Swagger/OpenAPI** is a concrete project-supported candidate: the backend
generates an OpenAPI 3.0 document from Zod schemas and serves Swagger UI at
`/api/docs`. Confirm that this tool/technique was not taught in the sessional.
If it was taught, choose a different tool that was genuinely learned and applied
independently. GitHub Actions is another implemented candidate, but CI is also
listed as a sessional technique in the marking scheme.

| Item                    | Evidence to document                                                                                                  |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Tool/technique selected | `STUDENT TO COMPLETE: confirm Swagger/OpenAPI or replace with the tool actually learned.`                             |
| Why it was needed       | Explain the project problem it solved, such as keeping API request/response docs visible and usable.                  |
| Alternative considered  | Compare with maintaining API examples manually in the README or using another API documentation tool.                 |
| How it was applied      | Describe the Zod schema registration, `/api/openapi.json`, and `/api/docs`; verify these against the running project. |
| Learning resources      | `STUDENT TO COMPLETE: list the actual docs, tutorial, or course material used.`                                       |

## Learning log

Fill a row each time you study or apply the selected tool. Use actual dates and
resources; do not backdate entries.

| Date                | Goal/question | Resource used | Challenge | What I learned/applied | Evidence/commit |
| ------------------- | ------------- | ------------- | --------- | ---------------------- | --------------- |
| 2026-11-23 | How does this project generate and serve API documentation? | Repository source (`backend/src/config/openapi.ts`, `backend/src/routes/auth.routes.ts`) plus a Codex-assisted walkthrough (AI assistance disclosed below). | The old integration note described login with username, email, and password; tracing the Zod schema showed login actually accepts email and password. | Traced the route schema into the OpenAPI setup and documented the Swagger UI (`/api/docs`) and JSON spec (`/api/openapi.json`); corrected the login description in the project docs. | `5ba2e86`; `docs/reference/backend_integration.md` |
| STUDENT TO COMPLETE |               |               |           |                        |                 |
| STUDENT TO COMPLETE |               |               |           |                        |                 |
| STUDENT TO COMPLETE |               |               |           |                        |                 |

## AI-use disclosure

Codex assisted with repository review and drafting/reorganization of this
documentation set. The student should state this assistance in the submitted
report and describe any other AI or online-code use accurately. The student is
responsible for checking and explaining every design and code claim in the viva.
