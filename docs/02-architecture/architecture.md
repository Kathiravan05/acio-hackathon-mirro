# Mirro — Software Architecture Documentation

This document describes the modular software architecture of **Mirro** (`acio-hackathon-mirro`) at **Milestones M1 & M2 Complete**.

---

## 1. Architecture Overview

| Dimension | Implemented Choice | Rationale |
| --- | --- | --- |
| **Application Architecture** | Modular Monolith (single Express 5 process serving both static HTML/CSS/JS pages and REST `/api/*` endpoints) | Keeps memory footprint within 160–256 MB RAM on low-cost hosts with zero CORS or SSR overhead. |
| **Architectural Style** | Feature-based Layered Architecture (`routes → controller → service → model → MySQL pool`) + client-side MVC-style modular canvas engine | Enforces strict separation between HTTP transport, validation, business logic, SQL persistence, and Canvas rendering. |
| **Frontend Architecture** | Plain HTML5 + modular CSS3 + Vanilla ES5/ES6 classic browser scripts (`core/`, `components/`, `pages/`, `board/`) | Zero bundler/framework overhead; `sessionStorage` Bearer auth enables multi-tab multi-user testing; HiDPI Canvas 2D with viewport culling scales smoothly to 2,000+ objects. |
| **Backend Architecture** | Node.js 22 ESM (`"type": "module"`), Express 5.1, `server.js` entrypoint → `src/app.js` → 9 domain modules under `src/modules/` | Eliminates monolithic route files; pure utils (`crypto`, `validation`, `board-geometry`, `format`) carry zero DB dependencies for fast unit testing. |
| **Database Architecture** | MySQL 8+ / MariaDB 10.6+ via `mysql2/promise` pool (`connectionLimit: 5`, `utf8mb4`), 11 normalized relational tables + transactional batch mutations | Enforces referential integrity via foreign keys and ACID transactions while bounding connection memory usage. |
| **External Integrations** | None currently (zero third-party APIs or external auth providers). M3 (`ws` + `yjs`) and M6 (async AI facilitator) are planned future milestones. | Avoids external runtime dependencies in M1–M2. |

---

## 2. Architecture Diagrams

### 2.1 Overall System Architecture Diagram

```mermaid
flowchart LR
  subgraph Browser["Browser Client (public/)"]
    Pages["5 HTML Pages: login, signup, dashboard, board, share"]
    CoreJS["Core: api.js, undo.js"]
    CompJS["Components: confirm.js, share.js, logs.js"]
    DashJS["Pages: dashboard.js"]
    BoardJS["Canvas Engine: public/js/board/ (9 scripts)"]
    Pages --> CoreJS
    Pages --> CompJS
    Pages --> DashJS
    Pages --> BoardJS
  end

  subgraph Backend["Node.js 22 + Express 5 (server.js + src/)"]
    Entry["server.js + src/app.js"]
    MW["Middleware: requireAuth, requireBoardRole, asyncHandler, errorMiddleware"]
    Modules["9 Feature Modules (src/modules/*)"]
    Shared["Shared: config/, constants/, utils/, database/"]
    Entry --> MW
    Entry --> Modules
    Modules --> Shared
    MW --> Shared
  end

  DB[("MySQL 8 / MariaDB<br/>11 Tables + Templates")]

  CoreJS -->|"HTTPS/HTTP JSON + Bearer Token"| Entry
  Shared -->|"Parameterized SQL (mysql2 pool 5)"| DB
```

### 2.2 Component Architecture Diagram

```mermaid
flowchart TB
  subgraph ClientComponents["Client Components & Canvas Engine"]
    AuthPages["login.html / signup.html / share.html"]
    DashPage["dashboard.html + pages/dashboard.js"]
    BoardPage["board.html"]
    ApiHelper["core/api.js (sessionStorage Bearer client)"]
    UndoMgr["core/undo.js (50-step Undo/Redo)"]
    ConfirmModal["components/confirm.js"]
    ShareModal["components/share.js"]
    LogsDrawer["components/logs.js"]
    CanvasGroup["board/: state, geometry, renderer, hit-testing, api-sync, layers-stack, editor, interactions, init"]

    AuthPages --> ApiHelper
    DashPage --> ApiHelper
    DashPage --> ConfirmModal
    DashPage --> LogsDrawer
    BoardPage --> CanvasGroup
    CanvasGroup --> ApiHelper
    CanvasGroup --> UndoMgr
    CanvasGroup --> ConfirmModal
    CanvasGroup --> ShareModal
    CanvasGroup --> LogsDrawer
  end

  subgraph ServerComponents["Backend Modules"]
    Health["health (liveness)"]
    Auth["authentication (signup, login, logout, me)"]
    Workspaces["workspaces (Personal auto-seed, CRUD)"]
    Templates["templates (MySQL is_active templates)"]
    Boards["boards (CRUD, background, template clone)"]
    Objects["objects (7 types, batch transactions)"]
    Sharing["sharing (members, expiring share_links)"]
    Logs["logs (activity_logs + user_audit_logs)"]
    Eval["eval (env-gated grader fixture)"]
  end

  ApiHelper --> Health
  ApiHelper --> Auth
  ApiHelper --> Workspaces
  ApiHelper --> Templates
  ApiHelper --> Boards
  ApiHelper --> Objects
  ApiHelper --> Sharing
  ApiHelper --> Logs
  ApiHelper --> Eval
```

### 2.3 Frontend Architecture Diagram

`public/board.html` loads classic `<script>` tags sequentially so shared `window.*` symbols (`apiRequest`, `UndoManager`, `confirmDialog`) and board module functions initialize in deterministic order without a bundler:

```mermaid
flowchart TD
  HTML["board.html (anti-flash auth-pending guard)"] --> CSS["CSS: base/style.css + board layout, selection-bar, share-access, layers-stack"]
  HTML --> S1["1. core/api.js"]
  S1 --> S2["2. components/confirm.js"]
  S2 --> S3["3. core/undo.js"]
  S3 --> S4["4. components/share.js"]
  S4 --> S5["5. components/logs.js"]
  S5 --> B1["6. board/state.js (canvas state, tool, zoom, selection)"]
  B1 --> B2["7. board/geometry.js (bounds, connectors, mirror math, fonts)"]
  B2 --> B3["8. board/renderer.js (HiDPI Canvas 2D + viewport culling)"]
  B3 --> B4["9. board/hit-testing.js (shape/handle/marquee/edge hits)"]
  B4 --> B5["10. board/api-sync.js (board/object CRUD + batch calls)"]
  B5 --> B6["11. board/layers-stack.js (z_index order + hidden-layer popover)"]
  B6 --> B7["12. board/editor.js (inline textarea, selection bar, bg picker)"]
  B7 --> B8["13. board/interactions.js (pointer drag/rotate/resize + shortcuts)"]
  B8 --> B9["14. board/init.js (auth check, load board, bind events)"]
```

### 2.4 Backend Architecture Diagram

Every domain module inside `src/modules/<feature>/` follows consistent responsibility boundaries:

```mermaid
flowchart LR
  Req(["HTTP Request"]) --> App["src/app.js (1MB JSON parser + static public/)"]
  App --> Routes["*.routes.js (Endpoint paths + requireAuth / requireBoardRole + asyncHandler)"]
  Routes --> Controller["*.controller.js (Extract req params/body/user, send status + JSON)"]
  Controller --> Validation["*.validation.js + utils/validation.js (Sanitize, clamp, whitelist)"]
  Controller --> Service["*.service.js (Business rules, transactions, logging)"]
  Service --> Model["*.model.js (Parameterized SQL queries via pool)"]
  Model --> Pool["src/database/pool.js (mysql2 connectionLimit: 5)"]
  Routes -.->|"Unhandled rejected Promise"| ErrMW["src/middleware/error.middleware.js (500 JSON)"]
```

### 2.5 Module Dependency Diagram

```mermaid
flowchart TD
  Server["server.js"] --> App["src/app.js"]
  Server --> Env["src/config/env.js"]
  Server --> Pool["src/database/pool.js"]

  App --> ErrMW["middleware/error.middleware.js"]
  App --> ModRoutes["src/modules/*/ *.routes.js"]

  ModRoutes --> AsyncMW["middleware/async-handler.js"]
  ModRoutes --> AuthMW["middleware/auth.middleware.js"]
  ModRoutes --> ModCtrl["*.controller.js"]

  AuthMW --> Pool
  AuthMW --> Crypto["utils/crypto.js"]

  ModCtrl --> ModSvc["*.service.js / *.model.js"]
  ModSvc --> ModVal["*.validation.js"]
  ModSvc --> ModModel["*.model.js"]
  ModSvc --> Logger["utils/logger.js"]
  ModSvc --> Validation["utils/validation.js"]
  ModSvc --> Format["utils/format.js"]
  ModSvc --> Constants["constants/board.constants.js"]

  ModModel --> Pool
  Logger --> Pool
  Logger --> Crypto
  Validation --> Constants
  Crypto --> Constants
```

### 2.6 Application Deployment Architecture Diagram

```mermaid
flowchart LR
  Users(["Collaborators (Browser Tabs)"]) -->|"HTTPS"| Proxy["Reverse Proxy / Platform Ingress (Port 80/443)"]
  Proxy -->|"HTTP Port 3000"| NodeProc["Node.js 22 Process<br/>node --max-old-space-size=160 server.js<br/>Express 5 Static + REST API"]
  NodeProc -->|"Pool max 5 conns (localhost / private net)"| MySQLHost[("MySQL 8 / MariaDB 10.6<br/>Schema: mirro (11 tables)")]
```

---

## 3. Key Design Decisions & Trade-offs

| Decision | Why | Trade-off |
| --- | --- | --- |
| **Express clean routes** | Single process serves static HTML without `.html` extensions, saving RAM on 256 MB hosts | Explicit page route wiring in `src/app.js` |
| **`sessionStorage` + anti-flash guard** | Allows testing multiple users/roles simultaneously across separate browser tabs | Closing a tab clears that tab's session |
| **Privacy guard on `workspaceName`** | `LEFT JOIN workspace_members` hides an owner's private workspace name on shared boards | Shared boards show `Shared by <name>` instead of the owner's workspace |
| **Safe workspace deletion** | Reassigns owned boards to a fallback workspace inside a transaction | Cannot delete a user's last remaining workspace |
| **`BIGINT` ms timestamps** | Avoids Node/MySQL timezone drift on `expires_at` and log timestamps | Requires epoch conversion when inspecting raw SQL rows |
| **Separate `activity_logs` & `user_audit_logs`** | Collaborators see board history without exposing private login/audit events | Two lightweight indexed tables instead of one |
| **`ON DELETE SET NULL` on `user_audit_logs.board_id`** | Deleted boards remain visible in a user's private audit history | `boardName` becomes `null` after deletion (`details` retains the name) |
| **`parseJsonArray()` helper** | MariaDB returns `JSON` columns as strings while MySQL 8 may return parsed arrays | Minor normalization overhead on template read |
| **Pool `connectionLimit: 5`** | Keeps DB memory usage low on free/low-RAM tiers | Raise if traffic outgrows single-instance concurrency |

---

## 4. Milestone Roadmap

- **M1 — Workspaces, Auth, Roles & Sharing (Complete):** Salted `scrypt` + SHA-256 sessions, safe `?next=` redirects, workspaces CRUD, dynamic MySQL templates, per-board RBAC, Access Denied guard, Share modal & expiring `/share/:token` links, `activity_logs` + private `user_audit_logs`, env-gated eval hook.
- **M2 — Canvas 2D, 7 Object Types & Styling (Complete):** Viewport-culled HiDPI Canvas, pan/zoom, 7 object types (`sticky`, `rect`, `ellipse`, `halfcircle`, `text`, signed `connector`, `frame`), multi-select, move/resize/rotate/endpoint handles, colors & board backgrounds, 5 fonts with bold/italic/alignment, atomic frame+children mirroring, persistent `z_index` layering + hidden-object picker, transactional batch mutations, 50-step Undo/Redo.
- **M3–M6 (Planned):** M3 Realtime `ws` + `yjs` CRDT sync & presence; M4 Snapshots & version history; M5 Threaded comments & `@mentions`; M6 Async AI facilitator & PNG/SVG/PDF exports.
