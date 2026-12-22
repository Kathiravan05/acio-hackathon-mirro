# Mirro — Architecture (Current Release 1.1)

This document describes the **current release 1.1** in `acio-hackathon-mirro/`: a lightweight collaborative whiteboard built with **plain HTML + CSS + JavaScript**, **Node.js (Express 5)**, and **MySQL / MariaDB** (designed to run comfortably minimum **2 GB RAM** System).

---

## 1. System Architecture Diagram

```mermaid
flowchart LR
  subgraph Client["Browser Client (public/)"]
    AuthUI["login.html / signup.html"]
    DashUI["dashboard.html<br/>+ dashboard.js"]
    BoardUI["board.html<br/>+ board.js"]
    ApiJS["js/api.js<br/>(sessionStorage Bearer token)"]
    ConfirmJS["js/confirm.js<br/>(Delete modal)"]
    UndoJS["js/undo.js<br/>(50-step Undo/Redo)"]
    AuthUI --> ApiJS
    DashUI --> ApiJS
    DashUI --> ConfirmJS
    BoardUI --> ApiJS
    BoardUI --> ConfirmJS
    BoardUI --> UndoJS
  end

  subgraph Server["Node.js / Express 5 Server (server/)"]
    Routes["server.js<br/>Clean HTML routes + REST API"]
    AuthMW["auth.js<br/>requireAuth + requireBoardRole<br/>scrypt + SHA-256 tokens"]
    DBPool["db.js<br/>mysql2 Pool (limit: 5)"]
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

  ApiJS -->|"HTTPS / HTTP JSON<br/>Authorization: Bearer token"| Routes
  DBPool -->|"Parameterized SQL"| DB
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
  users ||--o{ sessions : "has"
  users ||--o{ boards : "owns"
  users ||--o{ board_members : "joins"
  boards ||--o{ board_members : "grants role"
  boards ||--o{ board_objects : "contains"
  templates ||..o{ boards : "clones objects_json on create"

  users {
    VARCHAR_64 id PK "e.g. u_a1b2c3d4e5f6"
    VARCHAR_120 name
    VARCHAR_190 email UK
    VARCHAR_20 color "Avatar accent hex"
    VARCHAR_255 password_hash "salt:scrypt_hex (161 chars)"
    TIMESTAMP created_at
  }

  sessions {
    VARCHAR_64 token_hash PK "SHA-256 hex of raw token"
    VARCHAR_64 user_id FK "-> users.id (CASCADE)"
    BIGINT expires_at "Unix ms (Date.now() + 7d)"
    TIMESTAMP created_at
  }

  boards {
    VARCHAR_64 id PK "e.g. b_9f8e7d6c5b4a"
    VARCHAR_120 name
    VARCHAR_64 owner_id FK "-> users.id (CASCADE)"
    TIMESTAMP created_at
    TIMESTAMP updated_at
  }

  board_members {
    VARCHAR_64 board_id PK, FK "boards.id CASCADE"
    VARCHAR_64 user_id PK, FK "users.id CASCADE"
    ENUM role "owner | editor | commenter | viewer"
  }

  board_objects {
    VARCHAR_64 id PK "e.g. obj_123456abcdef"
    VARCHAR_64 board_id FK "-> boards.id (CASCADE)"
    VARCHAR_24 type "sticky | rect | ellipse | text | connector | frame"
    INT x
    INT y
    INT w "min 140, max 2000"
    INT h "min 110, max 2000"
    TEXT text
    VARCHAR_32 color "default #FEF08A"
    TIMESTAMP created_at
    TIMESTAMP updated_at
  }

  templates {
    VARCHAR_64 id PK "e.g. sprint-retro"
    VARCHAR_120 name
    VARCHAR_255 description
    VARCHAR_80 category
    JSON objects_json "Array of starter objects"
    TINYINT_1 is_active "1=visible, 0=hidden"
    INT sort_order
    TIMESTAMP created_at
  }
```

### Why `board_members` holds roles (not `users`)
The same user can be **owner** of one board, **editor** on a teammate's board, and **viewer** on another. Storing `role` on the `(board_id, user_id)` join table enables true per-board permissions.

---

## 3. Core Flowcharts

### A. Authentication & Session Flow

```mermaid
flowchart TD
  Start(["User submits login or signup"]) --> Validate{"Inputs valid?"}
  Validate -->|"No"| Err400["400 Bad Request"]
  Validate -->|"Yes"| Action{"Register or Login?"}

  Action -->|"Register"| CheckDup{"Email exists?"}
  CheckDup -->|"Yes"| Err409["409 Conflict"]
  CheckDup -->|"No"| HashNew["scrypt hash + random 16-byte salt"]
  HashNew --> InsertUser["INSERT into users"]
  InsertUser --> CreateToken["makeToken: 256-bit random"]

  Action -->|"Login"| FindUser["SELECT user by email"]
  FindUser --> Verify{"scrypt + timingSafeEqual?"}
  Verify -->|"No"| Err401["401 Invalid credentials"]
  Verify -->|"Yes"| CreateToken

  CreateToken --> HashTok["SHA-256 hashToken"]
  HashTok --> SaveSess["INSERT into sessions<br/>expires_at = Date.now + 7d"]
  SaveSess --> ReturnTok["Return raw token + user JSON"]
  ReturnTok --> StoreBrowser["api.js saves token in<br/>sessionStorage mirro_token"]
  StoreBrowser --> Redirect["Redirect to /dashboard"]
```

### B. Authorization (RBAC) Middleware Flow

```mermaid
flowchart TD
  Req(["Protected API Request"]) --> Bearer{"Has Bearer token?"}
  Bearer -->|"Missing"| R401a["401 Authentication required"]
  Bearer -->|"Present"| Hash["Compute SHA-256 token_hash"]
  Hash --> Lookup["JOIN sessions + users"]
  Lookup --> Valid{"Found and not expired?"}
  Valid -->|"No"| R401b["401 Invalid or expired session"]
  Valid -->|"Yes"| AttachUser["Attach req.user and req.tokenHash"]
  AttachUser --> NeedRole{"Board route?"}
  NeedRole -->|"No"| Handler["Run route handler"]
  NeedRole -->|"Yes"| CheckMem["SELECT role FROM board_members<br/>by board_id and user_id"]
  CheckMem --> HasRole{"Role exists?"}
  HasRole -->|"No"| R403a["403 No access"]
  HasRole -->|"Yes"| Rank{"User rank >= required rank?"}
  Rank -->|"No"| R403b["403 Insufficient role"]
  Rank -->|"Yes"| Handler
```

Role rank table: `viewer (1) < commenter (2) < editor (3) < owner (4)`.

### C. Dynamic Templates & Board Creation Flow

```mermaid
flowchart TD
  LoadDash(["Open /dashboard"]) --> FetchMe["GET /api/auth/me"]
  FetchMe --> RenderBoards["Render My Boards grid"]
  FetchMe --> FetchTpl["GET /api/templates<br/>WHERE is_active = 1"]
  FetchTpl --> RenderTpl["Render template cards"]

  RenderTpl --> ClickTpl["User clicks template or<br/>New Blank Board"]
  ClickTpl --> PostBoard["POST /api/boards<br/>name + optional templateId"]
  PostBoard --> BeginTx["MySQL Transaction BEGIN"]
  BeginTx --> LoadTpl{"templateId set?"}
  LoadTpl -->|"Yes"| ParseJSON["Read objects_json<br/>parseJsonArray handles MariaDB"]
  LoadTpl -->|"No"| Blank["Empty objects array"]
  ParseJSON --> InsertBoard["INSERT into boards"]
  Blank --> InsertBoard
  InsertBoard --> InsertOwner["INSERT into board_members<br/>role = owner"]
  InsertOwner --> CloneObjs["INSERT each template object<br/>into board_objects"]
  CloneObjs --> CommitTx["COMMIT"]
  CommitTx --> OpenBoard["Redirect to /board/:boardId"]
```

> Adding or removing templates requires **zero code changes or redeploys** — run `INSERT INTO templates ...` or `UPDATE templates SET is_active = 0 WHERE id = '...'` directly in MySQL.

### D. Sticky Note Edit, Resize, Delete-Confirm & Undo/Redo Flow

```mermaid
flowchart TD
  Open(["Open /board/:boardId"]) --> CheckAuth["GET /api/auth/me"]
  CheckAuth --> Match{"Board in me.boards?"}
  Match -->|"No"| BackDash["Redirect to /dashboard"]
  Match -->|"Yes"| RoleUI["Set canEdit = owner or editor"]
  RoleUI --> LoadObjs["GET /api/boards/:id/objects"]
  LoadObjs --> Draw["Render sticky notes +<br/>expandBoardIfNeeded"]

  Draw --> Act{"User action"}
  Act -->|"Add"| PostObj["POST /objects"]
  Act -->|"Drag / Resize / Blur / Color"| PatchObj["PATCH /objects/:id"]
  Act -->|"Click Delete"| Confirm{"confirmDialog<br/>confirmed?"}
  Confirm -->|"Cancel / Esc"| NoOp["No API call"]
  Confirm -->|"Delete"| DelObj["DELETE /objects/:id"]

  PostObj --> PushUndo["Push undo/redo pair<br/>into 50-step stack"]
  PatchObj --> PushUndo
  DelObj --> PushUndo

  PushUndo --> UndoKey{"Ctrl+Z / Undo btn?"}
  UndoKey -->|"Yes"| RunUndo["Execute undo API call<br/>refreshBoard from MySQL"]
  RunUndo --> PushRedo["Move action to redoStack"]
  PushRedo --> RedoKey{"Ctrl+Y / Redo btn?"}
  RedoKey -->|"Yes"| RunRedo["Execute redo API call<br/>refreshBoard from MySQL"]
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
