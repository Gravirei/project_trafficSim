# 2. Process Model

## Selected model: Incremental SDLC

The project uses the **Incremental process model**. Each increment adds a
small, demonstrable part of the traffic-control application to a working
baseline. Requirements, design, implementation, and verification repeat for
each increment; feedback from a demo or review informs the next increment.

This model fits GREENWAVE because its simulation, junction data, backend API,
operator interface, and telemetry can be developed as separate but integrated
slices. A change to one junction shape or control flow can be tested without
waiting for every planned feature. The repository's phase-labeled commits also
show delivery in increments. This is a retrospective description of the
project's development history; it does not imply that formal sprint or review
records existed when every increment was built.

## Why this model

- **Compared with Waterfall:** Waterfall would freeze requirements and design
  early. This project evolved from a single-intersection simulation toward
  multiple junction shapes, a database-backed API, and an audit engine; feedback
  between slices was useful.
- **Compared with Scrum:** Scrum ceremonies, sprint roles, and a dedicated
  product owner are not evidenced in this individual/sessional repository.
  Incremental delivery keeps the useful short feedback loop without claiming a
  Scrum process that was not used.

## SDLC loop for each increment

1. **Plan:** identify a user need, scope, acceptance criteria, and risk.
2. **Analyze:** refine functional/non-functional requirements and data needs.
3. **Design:** update the architecture, interaction mock-up, and relevant UML.
4. **Implement:** add the smallest end-to-end feature slice, including a
   migration when persistent data changes.
5. **Verify:** write unit tests, isolate external dependencies with mocks, run
   API/browser checks, and review the acceptance criteria.
6. **Integrate/review:** merge through a pull request and run CI.
7. **Evaluate:** demonstrate the increment, record feedback, and create the next
   backlog item or release note.

## Project increments and evidence

| Increment                     | Deliverable                                                               | Repository evidence                                                                                  |
| ----------------------------- | ------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| 1. Simulation foundation      | Signal state machine, queue model, and a working four-way simulation.     | `backend/src/engine/signalFSM.ts`, `backend/src/engine/queueModel.ts`, and early simulation commits. |
| 2. Junction domain            | Junction definitions, migrations, and additional intersection layouts.    | `V003`/`V006` migrations, `JunctionModel`, and junction seed data.                                   |
| 3. Audit engine               | One server-side phase engine per junction, plus snapshot comparison.      | `JunctionEngine`, `AuditRunner`, and audit tests.                                                    |
| 4. Commands and telemetry     | Authenticated command and telemetry APIs backed by PostgreSQL.            | `commands.routes.ts`, `telemetry.routes.ts`, and event models.                                       |
| 5. Browser integration        | Login/session, map, junction desk, command forwarding, and snapshot push. | Next.js routes, `AuthProvider`, `SimSync`, and frontend tests.                                       |
| 6. Hardening and presentation | CI, API documentation, migrations, runbook, and assignment report.        | GitHub Actions, OpenAPI/Swagger, migrations, and this ordered documentation set.                     |

## Evidence and limits

The commit history includes phase-labeled feature commits, which supports the
incremental characterization. The repository currently has no recorded pull
request reviews or merge-conflict note. Those are separate configuration
management requirements and must be evidenced honestly; they are not implied
by this process-model choice.
