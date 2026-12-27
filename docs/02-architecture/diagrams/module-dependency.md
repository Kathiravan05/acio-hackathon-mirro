# Module Dependency Diagram

Detailed import and dependency graph covering `server.js`, `src/app.js`, middleware, all 12 HTTP feature modules (incl. M4 `history`, M5 `comments` and `notifications`), the M3 realtime CRDT/WebSocket subsystem (13 folders under `src/modules/`), shared infrastructure/utilities, and the frontend `public/js/` modules.

> Split into focused diagrams so each graph renders at a readable scale instead of shrinking horizontally.

## 1A. Backend Entry, Route Mounting & M3 Realtime

```mermaid
flowchart TB
  Server["server.js"] --> Env["config/env.js"]
  Server --> App["src/app.js"]
  Server --> Pool["database/pool.js"]
  Server --> RtGw["realtime.gateway.js (ws)"]
  Pool --> Env

  App --> ErrMW["middleware/error.middleware.js"]
  App --> Routes

  subgraph Routes["HTTP Route Modules (mounted in src/app.js)"]
    direction TB
    HealthR["health"] ~~~ AuthR["authentication"] ~~~ WsR["workspaces"]
    TplR["templates"] ~~~ BoardR["boards"] ~~~ ObjR["objects"]
    ShareR["sharing"] ~~~ LogR["logs"] ~~~ HistR["history (M4)"]
    CmtR["comments (M5)"] ~~~ NotifR["notifications (M5)"] ~~~ EvalR["eval (env-gated)"]
  end

  subgraph Realtime["M3 Realtime Subsystem (src/modules/realtime/)"]
    direction TB
    RtGw --> RtAuth["realtime.auth.js"]
    RtGw --> RtPres["realtime.presence.js"]
    RtGw --> RtRooms["realtime.rooms.js (Y.Doc)"]
    RtRooms --> RtSync["realtime.sync.js (Yjs ↔ MySQL)"]
    RtAuth --> Pool
    RtSync --> Pool
  end
```

## 1B. Cross-Module Service & Realtime Dependencies

```mermaid
flowchart TB
  AuthS["auth.service"] --> WsS["workspace.service"]
  AuthS --> BoardM["board.model"]

  BoardS["board.service"] --> WsS
  BoardS --> WsM["workspace.model"]
  BoardS --> TplM["template.model"]
  BoardS -->|"applyRestMutation"| RtRooms["realtime.rooms"]

  ObjS["object.service"] --> BoardM
  ObjS -->|"applyRestMutation"| RtRooms
  ShareS["share.service"] -->|"notifyAccessChange"| RtRooms
  ShareS -->|"invite/role alert"| NotifS["notification.service (M5)"]
  CmtS["comment.service (M5)"] -->|"flush &amp; broadcast"| RtRooms
  CmtS -->|"mention/reply alert"| NotifS
  NotifS -->|"notifyUser"| RtGw["realtime.gateway"]
```

## 1B-2. M4 History ↔ Realtime Dependencies

```mermaid
flowchart TB
  HistS["history.service (M4)"] --> HistM["history.model (M4)"]
  HistS -->|"compact / replace"| RtRooms["realtime.rooms"]
  HistS -->|"seedRoomDocFromDb"| RtSync["realtime.sync"]
  RtRooms --> RtSync
  RtRooms -->|"append / compact"| HistM
  RtSync -->|"listBoardObjects"| ObjM["object.model"]
  RtSync -->|"snapshot / deltas"| HistM
```

## 1C. Shared Infrastructure & Utilities

```mermaid
flowchart TB
  Constants["constants/board.constants.js"]
  Env["config/env.js"]
  Pool["database/pool.js"]
  Crypto["utils/crypto.js"]
  Validation["utils/validation.js"]
  Format["utils/format.js"]
  Logger["utils/logger.js"]
  Geom["utils/board-geometry.js"]
  AuthMW["middleware/auth.middleware.js"]
  AsyncMW["middleware/async-handler.js"]

  Pool --> Env
  Crypto --> Constants
  Validation --> Constants
  Geom --> Validation
  Logger --> Pool
  Logger --> Crypto
  AuthMW --> Pool
  AuthMW --> Crypto
```

## 2. Backend Feature Module Layering & File Matrix

Each HTTP feature module follows the same layered import chain:

```mermaid
flowchart LR
  R["*.routes.js"] --> MW["auth.middleware / async-handler"]
  R --> C["*.controller.js"]
  C --> S["*.service.js"]
  S --> V["*.validation.js"]
  S --> M["*.model.js"]
  M --> DB["database/pool.js"]
```

| Module | Internal Files | Shared Imports | Cross-Module Imports |
|---|---|---|---|
| `health/` | `health.routes.js` | `config/env.js` | — |
| `authentication/` | `routes`, `controller`, `service`, `validation`, `model` | `auth.middleware`, `async-handler`, `pool`, `env`, `crypto`, `logger` | `workspace.service.js`, `board.model.js` |
| `workspaces/` | `routes`, `controller`, `service`, `model` | `auth.middleware`, `async-handler`, `pool`, `crypto`, `logger` | — |
| `templates/` | `routes`, `controller`, `model` | `auth.middleware`, `async-handler`, `pool` | — |
| `boards/` | `routes`, `controller`, `service`, `model` | `auth.middleware`, `async-handler`, `pool`, `constants`, `crypto`, `validation`, `format`, `logger` | `workspace.service.js`, `workspace.model.js`, `template.model.js`, `realtime.rooms.js` |
| `objects/` | `routes`, `controller`, `service`, `validation`, `model` | `auth.middleware`, `async-handler`, `pool`, `constants`, `crypto`, `validation`, `format`, `logger` | `board.model.js`, `realtime.rooms.js` |
| `sharing/` | `routes`, `controller`, `service`, `model` | `auth.middleware`, `async-handler`, `pool`, `constants`, `crypto`, `logger` | `realtime.rooms.js`, `notification.service.js`, `realtime.gateway.js` |
| `logs/` | `routes`, `controller`, `model` | `auth.middleware`, `async-handler`, `pool` | — |
| `history/` | `routes`, `controller`, `service`, `model` | `auth.middleware`, `async-handler`, `pool`, `crypto`, `validation`, `logger` | `realtime.rooms.js`, `realtime.sync.js` |
| `comments/` | `routes`, `controller`, `service`, `validation`, `model` | `auth.middleware`, `async-handler`, `pool`, `crypto`, `logger` | `realtime.rooms.js`, `notification.service.js`, `realtime.gateway.js` |
| `notifications/` | `routes`, `controller`, `service`, `model` | `auth.middleware`, `async-handler`, `pool`, `crypto` | `realtime.gateway.js` |
| `eval/` | `routes`, `controller`, `service` | `async-handler`, `pool`, `env`, `crypto` | — |
| `realtime/` | `gateway`, `auth`, `presence`, `rooms`, `sync` | `pool`, `constants`, `crypto`, `validation`, `format`, `logger` | `object.model.js`, `history.model.js` |

## 3. Frontend Script Dependencies (`public/js/`)

```mermaid
flowchart TB
  subgraph Pages["HTML Entry Pages"]
    direction LR
    Login["login / signup / share.html"]
    DashPage["dashboard.html"]
    BoardPage["board.html"]
  end

  subgraph SharedJS["core/, components/, vendor/"]
    direction LR
    Api["core/api.js"]
    Undo["core/undo.js"]
    Confirm["components/confirm.js"]
    LogsUI["components/logs.js"]
    HistUI["components/history.js (M4)"]
    CmtUI["components/comments.js (M5)"]
    NotifUI["components/notifications.js (M5)"]
    ShareUI["components/share.js"]
    Yjs["vendor/yjs.min.js"]
  end

  DashJS["pages/dashboard.js"]

  subgraph BoardJS["board/ (Canvas 2D + M3 Realtime)"]
    direction TB
    Init["init.js"]
    ApiSync["api-sync.js"]
    RtSyncJS["realtime-sync.js"]
    PresenceJS["presence.js"]
    Interact["interactions.js"]
    Layers["layers-stack.js"]
    Editor["editor.js"]
    HitTest["hit-testing.js"]
    Renderer["renderer.js"]
    GeomJS["geometry.js"]
    State["state.js"]
  end

  Login --> Api
  DashPage --> DashJS
  DashJS --> Api
  DashJS --> Confirm
  DashJS --> LogsUI
  DashJS --> NotifUI

  BoardPage --> Init
  BoardPage --> ShareUI
  BoardPage --> LogsUI
  BoardPage --> HistUI
  BoardPage --> CmtUI
  BoardPage --> NotifUI
  BoardPage --> Confirm

  Init --> ApiSync
  Init --> RtSyncJS
  Init --> PresenceJS
  Init --> Renderer
  Init --> Interact
  Init --> Layers
  Init --> State

  ApiSync --> Api
  ApiSync --> RtSyncJS
  ApiSync --> Undo
  RtSyncJS --> Yjs
  RtSyncJS --> State
  Interact --> HitTest
  Interact --> GeomJS
  Interact --> Editor
  Renderer --> GeomJS
  Renderer --> State
```

[← Back to Software Architecture](../architecture.md)


