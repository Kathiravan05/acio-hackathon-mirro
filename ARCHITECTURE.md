# Mirro — Architecture (Current Release 1.1)

This document describes the **current release 1.1** in `acio-hackathon-mirro/`: a lightweight collaborative whiteboard built with **plain HTML + CSS + JavaScript**, **Node.js (Express 5)**, and **MySQL / MariaDB** (designed to run comfortably in **2 GB RAM** system).

---

## 1. System Architecture Diagram

```mermaid
graph LR
  subgraph Client["Browser Client - public"]
    AuthUI["login.html / signup.html"]
    DashUI["dashboard.html + dashboard.js"]
    BoardUI["board.html + board.js"]
    ApiJS["js/api.js - Bearer Token"]
    ConfirmJS["js/confirm.js - Delete Modal"]
    UndoJS["js/undo.js - Undo and Redo"]
    AuthUI --> ApiJS
    DashUI --> ApiJS
    DashUI --> ConfirmJS
    BoardUI --> ApiJS
    BoardUI --> ConfirmJS
    BoardUI --> UndoJS
  end

  subgraph Server["Node.js Express 5 - server"]
    Routes["server.js - Routes and REST API"]
    AuthMW["auth.js - scrypt and RBAC"]
    DBPool["db.js - mysql2 Pool limit 5"]
    Routes --> AuthMW
    AuthMW --> DBPool
    Routes --> DBPool
  end

  subgraph DB["MySQL 8 / MariaDB"]
    Users[("users")]
    Sessions[("sessions")]
    Boards[("boards")]
    Members[("board_members")]
    Objects[("board_objects")]
    Templates[("templates")]
  end

  ApiJS -->|JSON + Bearer token| Routes
  DBPool -->|Parameterized SQL| DB
```

### Runtime Layer Summary

| Layer | Responsibility | Key Files |
| --- | --- | --- |
| **Presentation** | Clean HTML views, shared CSS, DOM updates via `textContent`/`.value` | `public/*.html`, `public/css/*.css` |
| **Client Helpers** | API calls + Bearer header, delete confirmation popup, Undo/Redo stack | `public/js/api.js`, `confirm.js`, `undo.js` |
| **Page Controllers** | Boards Hub (templates, create, filter, delete) & Board Canvas (drag, resize, edit, color, auto-expand) | `public/js/dashboard.js`, `board.js` |
| **API & Routing** | Clean page URLs (no `.html`), input validation, transactions, JSON responses | `server/server.js` |
| **Auth & RBAC** | `scrypt` password hashing, SHA-256 session tokens, per-board role checks | `server/auth.js` |
| **Persistence** | Pooled MySQL connections (`connectionLimit: 5`), MariaDB/MySQL JSON compatibility | `server/db.js`, `sql/schema.sql` |

---

## 2. Data Model (ERD)

```mermaid
erDiagram
  users ||--o{ sessions : has
  users ||--o{ boards : owns
  users ||--o{ board_members : joins
  boards ||--o{ board_members : grants
  boards ||--o{ board_objects : contains
  templates ||..o{ boards : clones

  users {
    string id PK
    string name
    string email UK
    string color
    string password_hash
    timestamp created_at
  }

  sessions {
    string token_hash PK
    string user_id FK
    bigint expires_at
    timestamp created_at
  }

  boards {
    string id PK
    string name
    string owner_id FK
    timestamp created_at
    timestamp updated_at
  }

  board_members {
    string board_id PK
    string user_id FK
    string role
  }

  board_objects {
    string id PK
    string board_id FK
    string type
    int x
    int y
    int w
    int h
    string text
    string color
    timestamp created_at
    timestamp updated_at
  }

  templates {
    string id PK
    string name
    string description
    string category
    string objects_json
    int is_active
    int sort_order
    timestamp created_at
  }
```

### Why `board_members` holds roles (not `users`)
The same user can be **owner** of one board, **editor** on a teammate's board, and **viewer** on another. Storing `role` on the `(board_id, user_id)` join table enables true per-board permissions.

---

## 3. Core Flowcharts

### A. Authentication & Session Flow

```mermaid
graph TD
  Start(["User submits login or signup"]) --> Validate{"Inputs valid?"}
  Validate -->|No| Err400["400 Bad Request"]
  Validate -->|Yes| Action{"Register or Login?"}

  Action -->|Register| CheckDup{"Email exists?"}
  CheckDup -->|Yes| Err409["409 Conflict"]
  CheckDup -->|No| HashNew["scrypt hash with random salt"]
  HashNew --> InsertUser["INSERT into users"]
  InsertUser --> CreateToken["makeToken 256-bit random"]

  Action -->|Login| FindUser["SELECT user by email"]
  FindUser --> Verify{"Password matches?"}
  Verify -->|No| Err401["401 Invalid credentials"]
  Verify -->|Yes| CreateToken

  CreateToken --> HashTok["SHA-256 hashToken"]
  HashTok --> SaveSess["INSERT into sessions expires_at ms"]
  SaveSess --> ReturnTok["Return token and user JSON"]
  ReturnTok --> StoreBrowser["Save token in sessionStorage"]
  StoreBrowser --> Redirect["Redirect to /dashboard"]
```

### B. Authorization (RBAC) Middleware Flow

```mermaid
graph TD
  Req(["Protected API Request"]) --> Bearer{"Has Bearer token?"}
  Bearer -->|Missing| R401a["401 Authentication required"]
  Bearer -->|Present| Hash["Compute SHA-256 token_hash"]
  Hash --> Lookup["JOIN sessions and users"]
  Lookup --> Valid{"Found and not expired?"}
  Valid -->|No| R401b["401 Invalid or expired session"]
  Valid -->|Yes| AttachUser["Attach req.user and req.tokenHash"]
  AttachUser --> NeedRole{"Board route?"}
  NeedRole -->|No| Handler["Run route handler"]
  NeedRole -->|Yes| CheckMem["SELECT role from board_members"]
  CheckMem --> HasRole{"Role exists?"}
  HasRole -->|No| R403a["403 No access"]
  HasRole -->|Yes| Rank{"Role rank sufficient?"}
  Rank -->|No| R403b["403 Insufficient role"]
  Rank -->|Yes| Handler
```

Role rank table: `viewer (1) < commenter (2) < editor (3) < owner (4)`.

### C. Dynamic Templates & Board Creation Flow

```mermaid
graph TD
  LoadDash(["Open /dashboard"]) --> FetchMe["GET /api/auth/me"]
  FetchMe --> RenderBoards["Render My Boards grid"]
  FetchMe --> FetchTpl["GET /api/templates is_active = 1"]
  FetchTpl --> RenderTpl["Render template cards"]

  RenderTpl --> ClickTpl["Click template or New Blank Board"]
  ClickTpl --> PostBoard["POST /api/boards"]
  PostBoard --> BeginTx["MySQL Transaction BEGIN"]
  BeginTx --> LoadTpl{"templateId set?"}
  LoadTpl -->|Yes| ParseJSON["Parse objects_json array"]
  LoadTpl -->|No| Blank["Empty array"]
  ParseJSON --> InsertBoard["INSERT into boards"]
  Blank --> InsertBoard
  InsertBoard --> InsertOwner["INSERT owner into board_members"]
  InsertOwner --> CloneObjs["INSERT objects into board_objects"]
  CloneObjs --> CommitTx["COMMIT"]
  CommitTx --> OpenBoard["Redirect to /board/boardId"]
```

> Adding or removing templates requires **zero code changes or redeploys** — run `INSERT INTO templates ...` or `UPDATE templates SET is_active = 0 WHERE id = '...'` directly in MySQL.

### D. Sticky Note Edit, Resize, Delete-Confirm & Undo/Redo Flow

```mermaid
graph TD
  Open(["Open /board/boardId"]) --> CheckAuth["GET /api/auth/me"]
  CheckAuth --> Match{"Board in me.boards?"}
  Match -->|No| BackDash["Redirect to /dashboard"]
  Match -->|Yes| RoleUI["Set canEdit for owner or editor"]
  RoleUI --> LoadObjs["GET /api/boards/id/objects"]
  LoadObjs --> Draw["Render sticky notes and expand board"]

  Draw --> Act{"User action"}
  Act -->|Add| PostObj["POST /objects"]
  Act -->|Drag Resize Edit Color| PatchObj["PATCH /objects/id"]
  Act -->|Click Delete| Confirm{"confirmDialog confirmed?"}
  Confirm -->|Cancel or Esc| NoOp["No API call"]
  Confirm -->|Delete| DelObj["DELETE /objects/id"]

  PostObj --> PushUndo["Push to 50-step Undo stack"]
  PatchObj --> PushUndo
  DelObj --> PushUndo

  PushUndo --> UndoKey{"Ctrl+Z or Undo btn?"}
  UndoKey -->|Yes| RunUndo["Run undo API call and refresh"]
  RunUndo --> PushRedo["Push to Redo stack"]
  PushRedo --> RedoKey{"Ctrl+Y or Redo btn?"}
  RedoKey -->|Yes| RunRedo["Run redo API call and refresh"]
```

---

## 4. API Endpoint Map

| Method | Path | Min Role | Purpose |
| --- | --- | --- | --- |
| `GET` | `/`, `/login`, `/signup`, `/dashboard`, `/board/:boardId` | Public HTML | Clean URLs (hide `.html` extension) |
| `GET` | `/api/health` | Public | Server liveness check |
| `POST` | `/api/auth/register` (alias `/api/auth/signup`) | Public | Create user (`scrypt`), create 7-day session |
| `POST` | `/api/auth/login` | Public | Verify password, issue 7-day session token |
| `POST` | `/api/auth/logout` | Authenticated | Delete session row from `sessions` |
| `GET` | `/api/auth/me` | Authenticated | Current user + boards (`role`, `objectCount`) |
| `GET` | `/api/templates` | Authenticated | Active MySQL templates (`is_active = 1`) |
| `GET` | `/api/boards` | Authenticated | List accessible boards |
| `POST` | `/api/boards` | Authenticated | Create blank board or clone MySQL template |
| `DELETE` | `/api/boards/:boardId` | `owner` | Delete board, members, and objects |
| `GET` | `/api/boards/:boardId/objects` | `viewer` | Fetch all objects for a board |
| `POST` | `/api/boards/:boardId/objects` | `editor` | Create object (bounds clamped server-side) |
| `PATCH` | `/api/boards/:boardId/objects/:id` | `editor` | Partial update (`x`, `y`, `w`, `h`, `text`, `color`, `type`) |
| `DELETE` | `/api/boards/:boardId/objects/:id` | `editor` | Delete object from board |

---

## 5. Key Design Decisions & Trade-offs

| Decision | Why | Trade-off |
| --- | --- | --- |
| **Express clean routes** | Single process hides `.html`, saves RAM on 2 GB | Slightly more route boilerplate in `server.js` |
| **`sessionStorage` for tokens** | Lets you open two tabs with **different users/roles** during testing | Closing a tab clears that tab's login |
| **`expires_at` as Unix `BIGINT` ms** | Avoids MySQL/Node timezone mismatches on `NOW()` comparisons | Less human-readable in phpMyAdmin than `DATETIME` |
| **Templates in MySQL (`is_active`)** | Add, edit, or hide templates live with SQL — no redeploy needed | Requires one DB query on dashboard load |
| **`parseJsonArray()` helper** | MariaDB (alwaysdata) returns `JSON` columns as strings; MySQL 8 may return arrays | Small helper keeps local and prod behavior identical |
| **DOM sticky notes + auto-expand** | Fast to build and crisp for small/medium boards | Needs Canvas 2D + viewport culling before 2,000+ objects |
| **REST Undo/Redo (50-step cap)** | Simple, low-RAM, works immediately with MySQL | Single-user until upgraded to Yjs `Y.UndoManager` |
| **Connection pool limit `5`** | Keeps MySQL RAM low on free hosting tiers | Fine for dozens of concurrent REST users; tune upward if scaling |

---

## 6. Security Controls

- **Password hashing:** `scrypt` with random 16-byte salt per user (`161` chars stored in `VARCHAR(255)`) + `crypto.timingSafeEqual`.
- **Session tokens:** 256-bit random token returned once; only its **SHA-256 hash** is stored in `sessions`.
- **SQL injection defense:** Parameterized `?` placeholders on every query.
- **XSS defense:** Safe DOM APIs (`textContent` / `.value`), zero `innerHTML` injection of user data.
- **Server-side RBAC:** Every board/object route checks `board_members` on the server; hiding UI buttons is only for UX.
- **Input clamping:** Dimensions clamped (`w: 140..2000`, `h: 110..2000`), types whitelisted, text capped at 5,000 chars.
- **Secrets hygiene:** `.env` ignored via `.gitignore`; only `.env.example` committed.

---

## 7. Roadmap Beyond Current Release

- **Release 2:** `share_links` table + invite modal + env-gated eval hooks (`ENABLE_EVAL_HOOKS=true`).
- **Release 3:** Realtime WebSocket CRDT sync (`ws` + `yjs`), live cursors, IndexedDB offline merge, snapshot + WAL compaction, version history restore, Canvas 2D renderer for 2,000+ objects.
- **Release 4:** Comments & `@mentions` notifications, async AI facilitator (cluster, text-to-diagram, summary with collaborative undo), PNG/SVG/PDF export.
