# Module Dependency Diagram

Shows import dependencies from `server.js` through `src/app.js`, feature modules, middleware, utilities, constants, and the MySQL pool.

```mermaid
flowchart LR
  subgraph Entry["Entry &amp; App"]
    direction TB
    Server["server.js"] --> App["src/app.js"]
    Server --> Env["src/config/env.js"]
    App --> ErrMW["middleware/<br/>error.middleware.js"]
  end

  subgraph RoutesMW["Routing &amp; Auth"]
    direction TB
    ModRoutes["Feature *.routes.js"]
    AsyncMW["middleware/<br/>async-handler.js"]
    AuthMW["middleware/<br/>auth.middleware.js"]
    ModCtrl["*.controller.js"]
    ModRoutes --> AsyncMW
    ModRoutes --> AuthMW
    ModRoutes --> ModCtrl
  end

  subgraph Domain["Services &amp; Models"]
    direction TB
    ModSvc["*.service.js"]
    ModVal["*.validation.js"]
    ModModel["*.model.js"]
    ModSvc --> ModVal
    ModSvc --> ModModel
  end

  subgraph Shared["Utils, Constants &amp; DB"]
    direction TB
    Utils["utils/validation.js,<br/>format.js, logger.js"]
    Crypto["utils/crypto.js"]
    Constants["constants/<br/>board.constants.js"]
    Pool["database/pool.js"]
    Utils --> Constants
    Crypto --> Constants
  end

  App --> ModRoutes
  ModCtrl --> ModSvc
  AuthMW --> Pool
  AuthMW --> Crypto
  ModSvc --> Utils
  ModModel --> Pool
  Server --> Pool
```

[← Back to Software Architecture](../architecture.md)
