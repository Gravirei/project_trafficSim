# 8. Reflection Essay (500–700 words)

This is a partial draft: the first two sections describe the documented,
Codex-assisted OpenAPI walkthrough. Check that they match your own learning
experience, complete the remaining sections, and keep the final essay between
500 and 700 words. Disclose AI assistance accurately.

## Suggested structure

### 1. Technical decision and reason (about 100–130 words)

I focused my self-directed study on Swagger/OpenAPI because the project already
had several API routes, but their request and response details were not easy to
inspect. OpenAPI provides a machine-readable description of those routes, while
Swagger UI presents that description as an interactive page. I considered
keeping examples only in the README, but manually maintained examples can drift
from the code and are less convenient to explore. The OpenAPI integration was
already in this repository; during this assignment, I studied how it works
rather than claiming that I built it. Before submitting this as my new
technique, I still need to confirm it was not taught in the sessional.

### 2. Learning process and resources (about 100–130 words)

I used the repository source as my main learning resource: `openapi.ts`,
`auth.routes.ts`, and `app.ts`. With Codex's help, I traced the login Zod schema
into the OpenAPI registry and found where the backend serves the JSON document
and Swagger UI. One challenge was that an older integration note described
login as requiring a username, email, and password; the route schema showed it
accepts only email and password. I treated the route code as the primary
evidence and compared the registered OpenAPI paths with the routes mounted by
Express. That revealed the current spec does not yet include the newer
junction, command, and telemetry routes. I have not used an external tutorial
for this walkthrough, and I will verify the details and explain them myself in
the viva.

### 3. Challenge and response (about 120–160 words)

`STUDENT TO COMPLETE:` Describe one concrete problem, the debugging or learning
steps you took, and the project evidence showing the result.

### 4. Evaluation and limitations (about 100–130 words)

`STUDENT TO COMPLETE:` Say what worked, what did not, what you would change,
and what evidence supports that evaluation. Include the current limits of the
project rather than presenting demo data as real operational data.

### 5. Next skill (about 80–110 words)

`STUDENT TO COMPLETE:` Identify a realistic next skill, why it follows from
this project, and one concrete first step.

## Submission check

- Final word count: `STUDENT TO COMPLETE` (must be 500–700 words).
- The essay matches the learning log and actual Git/project history.
- AI assistance is disclosed according to the assignment note.
