# 4. Design Patterns and UML

## Architecture overview

```mermaid
flowchart LR
  UI[Next.js operator UI] --> SIM[Browser simulation / LocalProvider]
  UI --> API[Express REST API]
  SIM --> SYNC[SimSync: commands + snapshots]
  SYNC --> API
  API --> AUDIT[AuditRunner]
  AUDIT --> ENGINE[JunctionEngine per junction]
  API --> DB[(PostgreSQL)]
  AUDIT --> DB
```

The browser simulation owns detailed vehicle motion. The backend audit engine
tracks phase-level state, accepts snapshots, handles supported commands, and
persists selected records. The two engines are related but are not a single
authoritative simulation.

## Pattern candidates in the implementation

The pattern names below describe the code as it exists. The alternatives are
design alternatives rejected for this assignment's documented rationale; do
not claim they were recorded during the original implementation unless that is
true.

| Pattern and category                       | Problem                                                                                                | Implementation                                                                              | Alternative considered and reason for rejection                                                                                            |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| State machine / State pattern — Behavioral | Keep signal and junction phase transitions valid as time advances or commands arrive.                  | `backend/src/engine/signalFSM.ts` and `backend/src/engine/junctionEngine.ts` hold the transition state and rules. | Scattering transitions through React handlers was rejected because it couples timing rules to UI events and makes transition tests harder. |
| Factory — Creational                       | Build a complete, valid initial simulation state for junctions with different leg counts and geometry. | `frontend/src/lib/sim/factory.ts` (`createSimState`) initializes defaults and calls `buildPaths` from `frontend/src/lib/sim/geometry.ts`. | Repeating object literals in each route/view was rejected because new fields and defaults would drift between junctions. |
| Observer/callback — Behavioral             | Let the simulation engine publish ticks without depending directly on a specific transport.            | `backend/src/engine/simulationEngine.ts` defines `setOnTick`; `backend/src/websocket/liveSocket.ts` registers the callback and broadcasts updates. | Importing Socket.IO into the simulation engine was rejected because it would couple domain logic to transport infrastructure. |
| Singleton service instance — Creational    | Provide one runner and one legacy simulation engine per backend process.                               | `backend/src/engine/auditRunner.ts` exports `auditRunner`; `backend/src/engine/simulationEngine.ts` exports `simulationEngine`. | Constructing independent runners in each route module was rejected because each route could observe a different simulation state. |

The Factory, State-machine, and Observer/callback examples already cover
creational and behavioral categories. Confirm with the instructor that the
state-machine implementation is acceptable as a behavioral pattern; if not,
present the callback Observer and module-level Singleton explicitly and ask
which classification they expect.

## UML class diagram

```mermaid
classDiagram
  direction LR

  class SimulationProvider {
    <<interface>>
    +getState(id)
    +step(id, dt)
    +frame(id, dtReal, now)
    +setMode(id, mode)
    +preempt(id, leg)
    +pedCall(id)
  }
  class LocalProvider {
    +getState(id)
    +step(id, dt)
    +frame(id, dtReal, now)
  }
  class SimState {
    +J JunctionDef
    +ctl ControllerState
    +vehs Vehicle[]
    +peds Pedestrian[]
    +stats SimulationStats
  }
  class JunctionDef {
    +id string
    +shape string
    +legs number
    +phases JunctionPhase[]
  }
  class JunctionEngine {
    +step(dt)
    +applyCommand(cmd)
    +snapshot()
    +setDurations(patch)
  }
  class AuditRunner {
    +initialize()
    +pushClientSnapshot(snapshot)
    +applyCommand(id, cmd)
    +getDrifts(id)
  }
  class JunctionModel {
    +getAll()
    +getById(id)
  }
  class PhaseDurationModel {
    +getAll()
    +update(id, patch)
  }
  class EventLogModel {
    +append(id, simT, tag, message)
    +getSince(id, since, limit)
  }
  class SimulationEngine {
    +initialize()
    +start()
    +stop()
    +setOnTick(callback)
  }
  class SignalFSM {
    +tick()
    +getState()
    +getTimeRemaining()
  }
  class QueueModel {
    +addVehicle()
    +processVehicles()
    +getMetrics()
  }

  SimulationProvider <|.. LocalProvider
  LocalProvider "1" o-- "0..*" SimState : caches
  SimState --> JunctionDef : configured by
  AuditRunner "1" *-- "1..*" JunctionEngine : owns
  AuditRunner --> JunctionModel : loads definitions
  AuditRunner --> PhaseDurationModel : loads timings
  AuditRunner --> EventLogModel : records drift
  JunctionEngine --> JunctionDef : models
  JunctionEngine --> PhaseDurationModel : uses timings
  SimulationEngine "1" *-- "0..*" SignalFSM : legacy engine
  SimulationEngine "1" *-- "0..*" QueueModel : legacy engine
```

`SimulationEngine`, `SignalFSM`, and `QueueModel` are the older single-
intersection engine retained for compatibility. `AuditRunner` and
`JunctionEngine` are the current backend audit path. The diagram models the
main responsibilities; it omits UI components and individual database columns
to keep the class relationships readable.
