# Backend Layered Architecture Diagram

Every domain module inside `src/modules/<feature>/` separates HTTP routing, controllers, validation, business logic, and SQL models.

```mermaid
flowchart TD
  Req(["HTTP / WS Request"]) --> Server["server.js<br/>(http.createServer)"]
  Server -->|"HTTP /api/*"| App["src/app.js<br/>(1MB JSON parser + static public/)"]
  Server -->|"WS /ws/boards/:boardId"| WS["src/modules/realtime/<br/>(WS Auth + Y.Doc Rooms + Presence)"]
  App --> Routes["*.routes.js<br/>(Endpoints + requireAuth / requireBoardRole)"]
  Routes --> Controller["*.controller.js<br/>(Extract req params/body/user, send JSON)"]
  Controller --> Validation["*.validation.js + utils/validation.js<br/>(Sanitize, clamp, whitelist)"]
  Controller --> Service["*.service.js<br/>(Business rules, transactions, logging)"]
  Service --> Model["*.model.js<br/>(Parameterized SQL queries)"]
  Service -.->|"applyRestMutation / replaceRoomState<br/>(boards, objects, history)"| WS
  WS -->|"snapshot seed + delta append<br/>(history.model)"| Pool["src/database/pool.js<br/>(mysql2 connectionLimit: 5)"]
  Model --> Pool
  Routes -.->|"Unhandled rejected Promise"| ErrMW["src/middleware/error.middleware.js<br/>(500 JSON)"]
```

[← Back to Software Architecture](../architecture.md)
