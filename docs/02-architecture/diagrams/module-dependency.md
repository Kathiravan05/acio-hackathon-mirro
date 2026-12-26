# Module Dependency Diagram

Shows import dependencies from `server.js` through `src/app.js`, feature modules, M3 realtime WebSocket/CRDT modules, middleware, utilities, constants, and the MySQL pool.

```mermaid
flowchart TD
  subgraph Entry["Entry &amp; App"]
    Server["server.js"] --> App["src/app.js"]
    Server --> Env["src/config/env.js"]
    App --> ErrMW["middleware/error.middleware.js"]
  end

  subgraph RoutesMW["Routing &amp; HTTP Auth"]
    ModRoutes["*.routes.js"]
    AsyncMW["async-handler.js"]
    AuthMW["auth.middleware.js"]
    ModCtrl["*.controller.js"]
    ModRoutes --> AsyncMW
    ModRoutes --> AuthMW
    ModRoutes --> ModCtrl
  end

  subgraph Domain["Services &amp; Models"]
    ModSvc["*.service.js (incl. board &amp; object)"]
    ModVal["*.validation.js"]
    ModModel["*.model.js (incl. object.model.js)"]
    ModSvc --> ModVal
    ModSvc --> ModModel
  end

  subgraph Realtime["M3 Realtime (src/modules/realtime/)"]
    RtGw["realtime.gateway.js (ws)"]
    RtAuth["realtime.auth.js"]
    RtRooms["realtime.rooms.js (Y.Doc)"]
    RtSync["realtime.sync.js (Yjs ↔ MySQL)"]
    RtPres["realtime.presence.js"]
    RtGw --> RtAuth
    RtGw --> RtRooms
    RtGw --> RtPres
    RtRooms --> RtSync
  end

  subgraph Shared["Utils, Constants &amp; DB"]
    Utils["utils/validation, format, logger"]
    Crypto["utils/crypto.js"]
    Constants["constants/board.constants.js"]
    Pool["database/pool.js"]
    Utils --> Constants
    Crypto --> Constants
  end

  App --> ModRoutes
  Server --> RtGw
  Server --> Pool
  ModCtrl --> ModSvc
  ModSvc -->|"applyRestMutation"| RtRooms
  ModSvc --> Utils
  AuthMW --> Pool
  AuthMW --> Crypto
  ModModel --> Pool
  RtGw --> Crypto
  RtAuth --> Pool
  RtAuth --> Crypto
  RtRooms --> Crypto
  RtRooms --> Utils
  RtSync --> Pool
  RtSync --> Constants
  RtSync --> Utils
  RtSync --> ModModel
```

[← Back to Software Architecture](../architecture.md)
