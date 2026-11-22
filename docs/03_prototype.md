# 3. Prototype and Mock-up

## Purpose

The prototype makes the operator workflow concrete before describing the final
implementation: sign in, find a junction, open its desk, and inspect or change
its simulated signal behavior.

An early standalone canvas prototype is preserved at
[the legacy canvas demo](reference/legacy-canvas-demo.html). It is historical
and does not contain the full current application. The wireframes below record
the intended screen arrangement used to discuss the current interface.

## Low-fidelity screen mock-ups

### Operator sign-in

```text
+--------------------------------------------------+
| GREENWAVE                              Theme     |
|                                                  |
|             Operator sign-in                     |
|             Email      [___________________]    |
|             Password   [___________________]    |
|                         [ ENTER ]                |
|             Error / session status               |
+--------------------------------------------------+
```

### Network dashboard and map

```text
+-------------------------------------------------------------+
| GREENWAVE  OPS DASHBOARD       Search       User / Sign out  |
+---------------------+---------------------------------------+
| Fleet / site list   | Network map with selectable junctions |
| Alerts              |                                       |
| Overview measures   |                                       |
+---------------------+---------------------------------------+
```

The current dashboard's fleet, alert, and uptime values are static demo data;
they are visual placeholders rather than live telemetry.

### Junction control desk

```text
+-------------------------------------------------------------+
| Junction name / status                         Back to map   |
+---------------------+----------------------+----------------+
| Control mode        | Intersection canvas  | Phase / timer  |
| Timing controls     | vehicles + signals   | Queue depth    |
| Demand by approach  |                      | Wait measures  |
| Pedestrian /        |                      | Event log      |
| emergency controls  |                      |                |
+---------------------+----------------------+----------------+
```

## Primary interaction flow

```mermaid
flowchart LR
  A[Visitor] --> B[Sign in]
  B --> C[Operations dashboard]
  C --> D[Network map]
  D --> E[Select junction]
  E --> F[Control desk]
  F --> G[Operate local simulation]
  F --> H[Send supported command / snapshot]
  H --> I[Backend audit API]
  I --> J[(PostgreSQL)]
```

## Prototype review checklist

- Confirm the email/password flow and error state.
- Confirm the junction map has a clear route into each desk.
- Confirm the desk separates operator inputs, visual simulation, and telemetry.
- Capture screenshots of the running product for the final report; do not use
  the legacy HTML page as proof of current backend behavior.
