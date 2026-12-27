# Overall System Architecture Diagram

High-level view of how the browser client (`public/`), Express 5 modular monolith (`server.js` + `src/`), and MySQL 8 / MariaDB database communicate.

```mermaid
flowchart TD
  subgraph Browser["Browser Client (public/)"]
    Pages["5 HTML Pages<br/>login, signup, dashboard, board, share"]
    Scripts["JS Modules<br/>core/, components/, pages/,<br/>vendor/yjs.min.js + 11 board/ scripts"]
    Pages --> Scripts
  end

  subgraph Backend["Node.js 22 + Express 5 + ws (server.js + src/)"]
    Entry["server.js + src/app.js"]
    MW["Middleware<br/>requireAuth, requireBoardRole, asyncHandler, errorMiddleware"]
    Modules["13 Feature Modules<br/>auth, workspaces, templates, boards, objects,<br/>sharing, logs, history, comments, notifications, health, eval, realtime"]
    Shared["Shared Layer<br/>config/, constants/, utils/, database/"]
    Entry --> MW
    Entry --> Modules
    Modules --> Shared
    MW --> Shared
  end

  DB[("MySQL 8 / MariaDB<br/>16 Tables + Templates")]

  Browser -->|"HTTP JSON + Bearer Token"| Backend
  Browser <-->|"WS /ws/boards/:boardId (Yjs + Presence + Comments)"| Backend
  Browser <-->|"WS /ws/notifications (Alerts + Board Changes)"| Backend
  Backend -->|"Parameterized SQL (mysql2 pool limit 5)"| DB
```

[← Back to Software Architecture](../architecture.md)
