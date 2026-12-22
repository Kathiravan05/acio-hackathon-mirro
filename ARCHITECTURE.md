# Mirro — Architecture (Release 2.2)

This document describes **Release 2.2** in `acio-hackathon-mirro/`: a lightweight collaborative whiteboard built with **plain HTML + CSS + JavaScript**, **Node.js (Express 5)**, and **MySQL / MariaDB**.

---

## 1. System Architecture Diagram

```mermaid
flowchart LR
  subgraph Client["Browser Client - public"]
    AuthUI["login and signup pages"]
    ShareUI["share invite join page"]
    DashUI["dashboard page and controller"]
    BoardUI["board page and controller"]
    ShareJS["share.js - Share Modal"]
    LogsJS["logs.js - Activity and Audit Drawer"]
    ApiJS["api.js - Bearer Token"]
    ConfirmJS["confirm.js - Delete Modal"]
    UndoJS["undo.js - Undo and Redo"]
    AuthUI --> ApiJS
    ShareUI --> ApiJS
    DashUI --> ApiJS
    DashUI --> ConfirmJS
    DashUI --> LogsJS
    BoardUI --> ApiJS
    BoardUI --> ConfirmJS
    BoardUI --> UndoJS
    BoardUI --> ShareJS
    BoardUI --> LogsJS
  end

  subgraph Server["Node.js Express 5 - server"]
    Routes["server.js - Routes REST and Eval"]
    AuthMW["auth.js - scrypt and RBAC"]
    DBPool["db.js - mysql2 Pool limit 5"]
    Routes --> AuthMW
    AuthMW --> DBPool
    Routes --> DBPool
  end

  MySQL[("MySQL 8 or MariaDB - 9 tables")]

  ApiJS -->|JSON and Bearer token| Routes
  DBPool -->|Parameterized SQL| MySQL
```

### Runtime Layer Summary

| Layer | Responsibility | Key Files |
| --- | --- | --- |
| **Presentation** | Clean HTML views, shared CSS, `auth-pending` anti-flash guard | `public/*.html`, `public/css/*.css` |
| **Client Helpers** | Unified Bearer API client, confirm modal, Undo/Redo stack, Share modal, shared Activity & Audit drawer | `public/js/api.js`, `confirm.js`, `undo.js`, `share.js`, `logs.js` |
| **Page Controllers** | Boards Hub (templates, one-click create, filter, rename, delete, My Activity) & Board Canvas (inline rename, infinite drag-to-pan, zoom, drag/resize/edit/color notes) | `public/js/dashboard.js`, `board.js` |
| **API & Routing** | Clean page URLs, REST CRUD, sharing/invite routes, board activity & private user audit logs, env-gated eval hook | `server/server.js` |
| **Auth & RBAC** | `scrypt` password hashing, SHA-256 session tokens, per-board role checks | `server/auth.js` |
| **Persistence** | Pooled MySQL connections (`connectionLimit: 5`), MariaDB/MySQL JSON helper | `server/db.js`, `sql/schema.sql` |

---

## 2. Data Model (9 Tables)

```mermaid
erDiagram
  users ||--o{ sessions : has
  users ||--o{ boards : owns
  users ||--o{ board_members : joins
  users ||--o{ share_links : creates
  users ||--o{ activity_logs : performs
  users ||--o{ user_audit_logs : records
  boards ||--o{ board_members : grants
  boards ||--o{ board_objects : contains
  boards ||--o{ share_links : shares
  boards ||--o{ activity_logs : logs
  boards ||--o{ user_audit_logs : relates
  templates ||--o{ boards : clones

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

  share_links {
    string token PK
    string board_id FK
    string role
    string created_by FK
    bigint expires_at
    timestamp created_at
  }

  activity_logs {
    string id PK
    string board_id FK
    string user_id FK
    string action
    string details
    bigint created_at
  }

  user_audit_logs {
    string id PK
    string user_id FK
    string board_id FK
    string action
    string details
    bigint created_at
  }
```

### Why `board_members` holds roles (not `users`)
The same user can be **owner** of one board, **editor** on a teammate's board, and **viewer** on another. Storing `role` on `(board_id, user_id)` supports true per-board permissions (`owner`, `editor`, `commenter`, `viewer`).

---

## 3. Core Flowcharts

### A. Authentication, Redirect Guard & Session Flow

```mermaid
flowchart TD
  Visit(["Open localhost 3000"]) --> Redir["Redirect to login page"]
  Redir --> HasTok{"Token in sessionStorage"}
  HasTok -->|Yes| GoDash["Open dashboard"]
  HasTok -->|No| AuthForm["Submit login or signup"]

  AuthForm --> Valid{"Valid credentials"}
  Valid -->|No| Err["Return 400, 401, or 409"]
  Valid -->|Yes| MakeTok["makeToken 256-bit random"]
  MakeTok --> HashTok["SHA-256 hashToken"]
  HashTok --> SaveSess["Insert session expires_at ms"]
  SaveSess --> SaveClient["Save token in sessionStorage"]
  SaveClient --> NextCheck{"Safe next path"}
  NextCheck -->|Yes| GoNext["Redirect to share page"]
  NextCheck -->|No| GoDash
```

### B. Authorization (RBAC) Middleware Flow

```mermaid
flowchart TD
  Req(["Protected API Request"]) --> Bearer{"Has Bearer token"}
  Bearer -->|Missing| R401a["401 Authentication required"]
  Bearer -->|Present| Hash["Compute SHA-256 token_hash"]
  Hash --> Lookup["JOIN sessions and users"]
  Lookup --> Valid{"Found and not expired"}
  Valid -->|No| R401b["401 Invalid or expired session"]
  Valid -->|Yes| AttachUser["Attach req.user and req.tokenHash"]
  AttachUser --> NeedRole{"Board route"}
  NeedRole -->|No| Handler["Run route handler"]
  NeedRole -->|Yes| CheckMem["SELECT role from board_members"]
  CheckMem --> HasRole{"Role exists"}
  HasRole -->|No| R403a["403 No access"]
  HasRole -->|Yes| Rank{"Role rank sufficient"}
  Rank -->|No| R403b["403 Insufficient role"]
  Rank -->|Yes| Handler
```

Role rank table: `viewer (1) < commenter (2) < editor (3) < owner (4)`.

### C. Board Sharing & Invite Link Flow (Release 2)

```mermaid
flowchart TD
  Owner(["Owner clicks Share"]) --> OpenModal["GET board access list"]
  OpenModal --> Action{"Owner choice"}
  Action -->|Invite email| AddMem["POST members - owner only"]
  Action -->|Create link| MakeLink["POST share-links - 14 day token"]
  Action -->|Revoke or Remove| Confirm["Open confirmDialog popup"]
  Confirm -->|Yes| DelAccess["DELETE link or member"]

  MakeLink --> OpenUrl["Teammate opens share link"]
  OpenUrl --> Preview["GET share preview"]
  Preview --> LoggedIn{"Signed in"}
  LoggedIn -->|No| SignInNext["Redirect to login with next param"]
  SignInNext --> OpenUrl
  LoggedIn -->|Yes| Join["POST share join"]
  Join --> Upsert["Insert or upgrade role never downgrade"]
  Upsert --> OpenBoard["Redirect to board page"]
```

### D. Env-Gated Eval Hook Flow (Release 2)

```mermaid
flowchart TD
  Grader(["POST api eval session"]) --> Flag{"ENABLE_EVAL_HOOKS is true"}
  Flag -->|No| Deny["403 Eval hooks disabled"]
  Flag -->|Yes| Tx["MySQL Transaction BEGIN"]
  Tx --> SeedUsers["Create 4 eval users and sessions"]
  SeedUsers --> SeedBoard["Create eval board and memberships"]
  SeedBoard --> Commit["COMMIT"]
  Commit --> Return["Return board_id and 4 role tokens"]
```

### E. Dynamic Templates & Sticky Note Flow

```mermaid
flowchart TD
  LoadDash(["Open dashboard"]) --> FetchTpl["GET active templates"]
  FetchTpl --> Create["POST board with templateId"]
  Create --> Clone["Transaction clones objects_json"]
  Clone --> Open(["Open board page"])
  Open --> Act{"Editor action"}
  Act -->|Add| PostObj["POST object"]
  Act -->|Drag Resize Edit Color| PatchObj["PATCH object"]
  Act -->|Delete btn| Confirm{"confirmDialog"}
  Confirm -->|Yes| DelObj["DELETE object"]
  PostObj --> Undo["Push to 50-step Undo and Redo stack"]
  PatchObj --> Undo
  DelObj --> Undo
```

### F. Board Activity & Private User Audit Log Flow (Release 2.2)

```mermaid
flowchart TD
  AuthEvt(["Signup, login, failed login, logout"]) --> AuditOnly["Insert into user_audit_logs"]
  BoardEvt(["Board, note, or sharing mutation"]) --> SaveDB["Persist main change in MySQL"]
  SaveDB --> BoardLog["Insert into activity_logs"]
  BoardLog --> AuditOnly
  BoardDel(["Board deleted"]) --> AuditOnly

  Member(["Authorized member clicks Activity"]) --> FetchBoardLogs["GET board logs limit 100"]
  FetchBoardLogs --> CheckRole{"Viewer role or higher"}
  CheckRole -->|No| DenyLog["403 No access"]
  CheckRole -->|Yes| BoardDrawer["Show shared board history"]

  User(["Signed-in user clicks My Activity"]) --> FetchAudit["GET audit-logs for req.user.id"]
  FetchAudit --> UserDrawer["Show private account history"]
```

---

## 4. API Endpoint Map

| Method | Path | Min Role | Purpose |
| --- | --- | --- | --- |
| `GET` | `/`, `/login`, `/signup`, `/dashboard`, `/board/:boardId`, `/share/:token` | Public HTML | Clean URLs (hide `.html` extension) |
| `GET` | `/api/health` | Public | Server liveness + `evalHooksEnabled` |
| `POST` | `/api/auth/register` (alias `/api/auth/signup`) | Public | Create user (`scrypt`), create 7-day session |
| `POST` | `/api/auth/login` | Public | Verify password, issue 7-day session token |
| `POST` | `/api/auth/logout` | Authenticated | Delete session row from `sessions` |
| `GET` | `/api/auth/me` | Authenticated | Current user + boards (`role`, `objectCount`) |
| `GET` | `/api/templates` | Authenticated | Active MySQL templates (`is_active = 1`) |
| `GET` | `/api/boards` | Authenticated | List accessible boards |
| `POST` | `/api/boards` | Authenticated | Create blank board (defaults to `Untitled - <date time>`) or clone MySQL template |
| `PATCH` | `/api/boards/:boardId` | `owner` | Rename board (empty name falls back to `Untitled - <date time>`) |
| `DELETE` | `/api/boards/:boardId` | `owner` | Delete board, members, share links, and objects |
| `GET` | `/api/boards/:boardId/objects` | `viewer` | Fetch all objects for a board |
| `POST` | `/api/boards/:boardId/objects` | `editor` | Create object (bounds clamped server-side) |
| `PATCH` | `/api/boards/:boardId/objects/:id` | `editor` | Partial update (`x`, `y`, `w`, `h`, `text`, `color`, `type`) |
| `DELETE` | `/api/boards/:boardId/objects/:id` | `editor` | Delete object from board |
| `GET` | `/api/boards/:boardId/access` | `viewer` | List members (and active share links for owner) |
| `POST` | `/api/boards/:boardId/members` | `owner` | Invite or update registered user role by email |
| `DELETE` | `/api/boards/:boardId/members/:userId` | `owner` | Remove a non-owner collaborator |
| `POST` | `/api/boards/:boardId/share-links` | `owner` | Create expiring invite link (`editor`/`commenter`/`viewer`) |
| `DELETE` | `/api/boards/:boardId/share-links/:token` | `owner` | Revoke an invite link |
| `GET` | `/api/share/:token` | Public | Preview board name and invited role |
| `POST` | `/api/share/:token/join` | Authenticated | Join board without downgrading existing role |
| `GET` | `/api/boards/:boardId/logs` | `viewer` | Fetch newest shared board activity logs (`?limit=1..200`, default `50`) |
| `GET` | `/api/audit-logs` | Authenticated | Fetch only the signed-in user's private audit logs (`?limit=1..200`, default `50`) |
| `POST` | `/api/eval/session` | Env-gated | Create fresh eval board + 4 role tokens (`ENABLE_EVAL_HOOKS=true`) |

---

## 5. Key Design Decisions & Trade-offs

| Decision | Why | Trade-off |
| --- | --- | --- |
| **Express clean routes** | Single process hides `.html` | Slightly more route boilerplate in `server.js` |
| **`sessionStorage` + anti-flash guard** | Lets you test different users/roles in separate tabs simultaneously | Closing a tab clears that tab's login |
| **`expires_at` & log `created_at` as `BIGINT` ms** | Avoids MySQL/Node timezone mismatches | Less human-readable in phpMyAdmin than `DATETIME` |
| **Separate `activity_logs` & `user_audit_logs`** | Collaborators see board history without ever exposing private login or cross-board history | Two lightweight tables instead of one |
| **`ON DELETE SET NULL` on `user_audit_logs.board_id`** | Deleted boards remain visible in a user's personal audit trail | `boardName` becomes `null` after deletion (`details` keeps the name) |
| **Best-effort `logActivity()` / `logUserAudit()`** | A logging error never breaks auth, board, or sticky-note requests | Small extra `INSERT` per action |
| **Templates in MySQL (`is_active`)** | Add, edit, or hide templates live with SQL — no redeploy needed | One extra query on dashboard load |
| **`parseJsonArray()` helper** | MariaDB returns `JSON` columns as strings; MySQL 8 may return arrays | Keeps local and alwaysdata behavior identical |
| **Share links never assign `owner`** | Prevents privilege escalation via leaked URL | Ownership stays explicit in `boards.owner_id` |
| **Eval hook disabled by default** | Prevents strangers from minting eval accounts in production | Must set `ENABLE_EVAL_HOOKS=true` during grading |
| **Connection pool limit `5`** | Keeps MySQL RAM low on free hosting tiers | Tune upward if traffic grows |

---

## 6. Security Controls

- **Password hashing:** `scrypt` + random 16-byte salt per user (`161` chars stored in `VARCHAR(255)`) + `crypto.timingSafeEqual`.
- **Session tokens:** 256-bit random token returned once; only its **SHA-256 hash** is stored in `sessions`.
- **SQL injection defense:** Parameterized `?` placeholders on every query.
- **XSS defense:** Safe DOM APIs (`textContent` / `.value`), zero `innerHTML` injection of user data.
- **Open-redirect defense:** `?next=` redirects accept only relative paths starting with `/` (and not `//`).
- **Server-side RBAC:** Every board, object, sharing, and log route checks `board_members` server-side.
- **Private audit isolation:** `GET /api/audit-logs` queries strictly `WHERE user_id = req.user.id` and never logs passwords or raw tokens.
- **Input clamping:** Dimensions clamped (`w: 140..2000`, `h: 110..2000`), types whitelisted, text capped at 5,000 chars.
- **Secrets hygiene:** `.env` ignored via `.gitignore`; only `.env.example` committed.

---

## 7. Release Status & Roadmap

- **Release 1.0 (Done):** Auth, MySQL schema, basic board & sticky-note CRUD (add, drag, delete).
- **Release 1.1 (Done):** Boards Hub, dynamic MySQL templates, editable/colored/resizable sticky notes, infinite drag-to-pan & zoom (`−`/`100%`/`+`/`Fit`, `Ctrl+Wheel`), delete confirmation, Undo/Redo, anti-flash redirect guard.
- **Release 2.0 (Done):** `share_links` table, Share/Invite modal, `/share/:token` join flow, server-side RBAC enforcement, env-gated `POST /api/eval/session`.
- **Release 2.1 (Done):** Added rename feature for boards in board and dashboard, local `Untitled - <date time>` default, owner-only `PATCH /api/boards/:boardId`, inline board top-bar rename (`Enter`/blur save, `Esc` cancel), and dashboard **Rename** modal.
- **Release 2.2 (Done):** Shared **Board Activity Logs** (`activity_logs`, `GET /api/boards/:boardId/logs` for all authorized board roles) + private **User Audit Logs** (`user_audit_logs`, `GET /api/audit-logs`, capturing signup/login/failed login/logout/board deletes and mirroring all board actions) using one shared slide-over drawer (`logs.js`).
- **Release 3.0 (Planned):** Realtime multi-user sync (`ws` + `yjs`), live cursors/names, IndexedDB offline edit merge, snapshot + WAL compaction, version history restore, Canvas 2D renderer for 2,000+ objects.
- **Release 4.0 (Planned):** Comments & `@mentions` notifications, async AI facilitator (cluster, text-to-diagram, summary with collaborative undo), PNG/SVG/PDF export.
