# Overall System Architecture Diagram

High-level view of how the browser client (`public/`), Express 5 modular monolith (`server.js` + `src/`), and MySQL 8 / MariaDB database communicate.

```mermaid
flowchart TD
  subgraph Browser["Browser Client (public/)"]
    direction LR
    Pages["5 HTML Pages<br/>login, signup, dashboard, board, share"]
    Scripts["JS Modules<br/>core/ + components/ + pages/<br/>+ 9 board/ Canvas scripts"]
    Pages --> Scripts
  end

  subgraph Backend["Node.js 22 + Express 5 (server.js + src/)"]
    direction LR
    Entry["server.js + src/app.js"]
    MW["Middleware<br/>requireAuth, requireBoardRole,<br/>asyncHandler, errorMiddleware"]
    Modules["9 Feature Modules<br/>auth, workspaces, templates, boards,<br/>objects, sharing, logs, health, eval"]
    Shared["Shared Layer<br/>config/, constants/, utils/, database/"]
    Entry --> MW
    Entry --> Modules
    Modules --> Shared
    MW --> Shared
  end

  DB[("MySQL 8 / MariaDB<br/>11 Tables + Templates")]

  Browser -->|"HTTPS/HTTP JSON + Bearer Token"| Backend
  Backend -->|"Parameterized SQL (mysql2 pool limit 5)"| DB
```

[← Back to Software Architecture](../architecture.md)
