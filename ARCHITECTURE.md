# Mirro — Architecture (M1 Complete)

This document describes **Mirro** in `acio-hackathon-mirro/` at **Milestone 1 (M1) Complete** (plus the sticky-note canvas base for **M2**): a lightweight collaborative whiteboard built with **plain HTML + CSS + JavaScript**, **Node.js (Express 5)**, and **MySQL / MariaDB** (sized for **2 GB RAM** locally and **256 MB RAM** cloud hosting).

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
    AuthMW["auth.js - Auth and RBAC Middleware"]
    Helpers["helpers.js - Pure Crypto and Utils"]
    DBPool["db.js - mysql2 Pool limit 5"]
    Routes --> AuthMW
    Routes --> Helpers
    AuthMW --> Helpers
    AuthMW --> DBPool
    Routes --> DBPool
  end

  subgraph Tests["Built-in Node Tests - tests"]
    UnitT["unit.test.js - Pure Helpers"]
    ApiT["api-rbac.test.js - Live API RBAC"]
    UnitT --> Helpers
  end

  MySQL[("MySQL 8 or MariaDB - 11 tables")]

  ApiJS -->|JSON and Bearer token| Routes
  ApiT -->|HTTP smoke checks| Routes
  DBPool -->|Parameterized SQL| MySQL
```

### Runtime Layer Summary

| Layer | Responsibility | Key Files |
| --- | --- | --- |
| **Presentation** | Clean HTML views, shared CSS, `auth-pending` anti-flash guard, Access Denied board state | `public/*.html`, `public/css/*.css` |
| **Client Helpers** | Unified Bearer API client, confirm modal, Undo/Redo stack, Share modal, shared Activity & Audit drawer | `public/js/api.js`, `confirm.js`, `undo.js`, `share.js`, `logs.js` |
| **Page Controllers** | Boards Hub (workspaces, Shared with me, templates, one-click create, search, rename/move/delete, My Activity) & Board Canvas (inline rename, Access Denied card, infinite drag-to-pan, zoom, drag/resize/edit/color notes) | `public/js/dashboard.js`, `board.js` |
| **API & Routing** | Clean page URLs, workspaces CRUD, boards/objects REST CRUD, sharing/invite routes, board activity & private user audit logs, env-gated eval hook | `server/server.js` |
| **Auth & RBAC** | `requireAuth` and `requireBoardRole` middleware enforcing per-board roles server-side | `server/auth.js` |
| **Pure Helpers** | Zero-dependency crypto (`scrypt`, SHA-256), role rank math, coordinate clamping, JSON/snippet helpers | `server/helpers.js` |
| **Persistence** | Pooled MySQL connections (`connectionLimit: 5`), parameterized SQL schema | `server/db.js`, `sql/schema.sql` |
| **Tests** | Built-in `node --test` unit tests (no DB) and full M1 live API RBAC tests (success + fail cases) | `tests/unit.test.js`, `tests/api-rbac.test.js` |

---

## 2. Data Model (11 Tables)

```mermaid
erDiagram
  users ||--o{ sessions : has
  users ||--o{ workspaces : owns
  users ||--o{ workspace_members : joins
  users ||--o{ boards : owns
  users ||--o{ board_members : joins
  users ||--o{ board_members : invites
  users ||--o{ share_links : creates
  users ||--o{ activity_logs : performs
  users ||--o{ user_audit_logs : records
  workspaces ||--o{ workspace_members : grants
  workspaces ||--o{ boards : organizes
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

  workspaces {
    string id PK
    string name
    string owner_id FK
    timestamp created_at
  }

  workspace_members {
    string workspace_id PK
    string user_id FK
    string role
  }

  boards {
    string id PK
    string name
    string owner_id FK
    string workspace_id FK
    timestamp created_at
    timestamp updated_at
  }

  board_members {
    string board_id PK
    string user_id FK
    string role
    string invited_by FK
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

### Why `board_members` holds `role` and `invited_by`
The same user can be **owner** of one board, **editor** on a teammate's board, and **viewer** on another. Storing `role` on `(board_id, user_id)` supports true per-board permissions (`owner`, `editor`, `commenter`, `viewer`). Storing nullable `invited_by` records who shared the board (falling back to the board owner for older rows via `COALESCE`).

---

## 3. Core Flowcharts

### A. Authentication, Redirect Guard & Session Flow (M1)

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
  SaveSess --> EnsureWs["Ensure Personal workspace"]
  EnsureWs --> SaveClient["Save token in sessionStorage"]
  SaveClient --> NextCheck{"Safe next path"}
  NextCheck -->|Yes| GoNext["Redirect to share page"]
  NextCheck -->|No| GoDash
```

### B. Authorization (RBAC) Middleware Flow (M1)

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

### C. Board Sharing, Invite Link & Shared-by Flow (M1)

```mermaid
flowchart TD
  Owner(["Owner clicks Share"]) --> OpenModal["GET board access list"]
  OpenModal --> Action{"Owner choice"}
  Action -->|Invite email| AddMem["POST members sets invited_by"]
  Action -->|Create link| MakeLink["POST share-links - 14 day token"]
  Action -->|Revoke or Remove| Confirm["Open confirmDialog popup"]
  Confirm -->|Yes| DelAccess["DELETE link or member"]

  MakeLink --> OpenUrl["Teammate opens share link"]
  OpenUrl --> Preview["GET share preview with inviter name"]
  Preview --> LoggedIn{"Signed in"}
  LoggedIn -->|No| SignInNext["Redirect to login with next param"]
  SignInNext --> OpenUrl
  LoggedIn -->|Yes| Join["POST share join"]
  Join --> Upsert["Insert or upgrade role and invited_by"]
  Upsert --> OpenBoard["Redirect to board page"]
```

### D. Workspaces & Move Board Flow (M1)

```mermaid
flowchart TD
  LoadDash(["Load dashboard auth me"]) --> AutoWs["Ensure Personal workspace and backfill"]
  AutoWs --> ListBoards["List boards with workspace privacy guard"]
  ListBoards --> Choice{"User action"}
  Choice -->|Create workspace| PostWs["POST workspaces and owner membership"]
  Choice -->|Rename workspace| PatchWs["PATCH workspace owner only"]
  Choice -->|Delete workspace| DelWs["Move boards to fallback then delete"]
  Choice -->|Move board| PatchBoard["PATCH board workspaceId owner only"]
  DelWs --> AuditWs["Log event in user_audit_logs"]
  PatchBoard --> LogMove["Log move in activity_logs and audit"]
```

### E. Env-Gated Eval Hook Flow (M1)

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

### F. Dynamic Templates & Sticky Note Flow (M1 and M2 Base)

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

### G. Board Activity & Private User Audit Log Flow (M1)

```mermaid
flowchart TD
  AuthEvt(["Signup, login, failed login, logout"]) --> AuditOnly["Insert into user_audit_logs"]
  WsEvt(["Workspace create, rename, delete"]) --> AuditOnly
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
| `GET` | `/api/auth/me` | Authenticated | Current user + workspaces + boards (`role`, `objectCount`, `sharedByName`, `sharedByEmail`, privacy-guarded `workspaceName`) |
| `GET` | `/api/workspaces` | Authenticated | List user's workspaces (auto-creates `Personal` if missing) |
| `POST` | `/api/workspaces` | Authenticated | Create a new workspace owned by the signed-in user |
| `PATCH` | `/api/workspaces/:workspaceId` | Workspace `owner` | Rename workspace |
| `DELETE` | `/api/workspaces/:workspaceId` | Workspace `owner` | Safely move boards to another owned workspace, then delete (keeps at least 1 workspace) |
| `GET` | `/api/templates` | Authenticated | Active MySQL templates (`is_active = 1`) |
| `GET` | `/api/boards` | Authenticated | List accessible boards with workspace privacy guard & shared-by details |
| `POST` | `/api/boards` | Authenticated | Create blank board (defaults to `Untitled - <date time>`) or clone MySQL template in a workspace |
| `PATCH` | `/api/boards/:boardId` | `owner` | Rename board and/or move board to another owned `workspaceId` |
| `DELETE` | `/api/boards/:boardId` | `owner` | Delete board, members, share links, and objects |
| `GET` | `/api/boards/:boardId/objects` | `viewer` | Fetch all objects for a board |
| `POST` | `/api/boards/:boardId/objects` | `editor` | Create object (bounds clamped server-side) |
| `PATCH` | `/api/boards/:boardId/objects/:id` | `editor` | Partial update (`x`, `y`, `w`, `h`, `text`, `color`, `type`) |
| `DELETE` | `/api/boards/:boardId/objects/:id` | `editor` | Delete object from board |
| `GET` | `/api/boards/:boardId/access` | `viewer` | List members (and active share links for owner) |
| `POST` | `/api/boards/:boardId/members` | `owner` | Invite or update registered user role by email (records `invited_by`) |
| `DELETE` | `/api/boards/:boardId/members/:userId` | `owner` | Remove a non-owner collaborator |
| `POST` | `/api/boards/:boardId/share-links` | `owner` | Create expiring invite link (`editor`/`commenter`/`viewer`) |
| `DELETE` | `/api/boards/:boardId/share-links/:token` | `owner` | Revoke an invite link |
| `GET` | `/api/share/:token` | Public | Preview board name, invited role, and inviter name (`sharedByName`) |
| `POST` | `/api/share/:token/join` | Authenticated | Join board without downgrading existing role (records `invited_by`) |
| `GET` | `/api/boards/:boardId/logs` | `viewer` | Fetch newest shared board activity logs (`?limit=1..200`, default `50`) |
| `GET` | `/api/audit-logs` | Authenticated | Fetch only the signed-in user's private audit logs (`?limit=1..200`, default `50`) |
| `POST` | `/api/eval/session` | Env-gated | Create fresh eval board + 4 role tokens (`ENABLE_EVAL_HOOKS=true`) |

---

## 5. Key Design Decisions & Trade-offs

| Decision | Why | Trade-off |
| --- | --- | --- |
| **Express clean routes** | Single process hides `.html`, saves RAM on 2 GB / 256 MB hosts | Slightly more route boilerplate in `server.js` |
| **`sessionStorage` + anti-flash guard** | Lets you test different users/roles in separate tabs simultaneously | Closing a tab clears that tab's login |
| **Privacy guard on `workspaceName`** | `LEFT JOIN workspace_members` hides private workspace names on shared boards | Shared boards show `Shared by <name>` instead of the owner's workspace |
| **Safe workspace deletion** | Moves boards to a fallback owned workspace inside a transaction | Prevents deleting the user's last remaining workspace |
| **`invited_by` + `COALESCE` fallback** | New invites record the exact sender; older shared boards still show the board owner | Preserves original inviter on role updates |
| **`expires_at` & log `created_at` as `BIGINT` ms** | Avoids MySQL/Node timezone mismatches | Less human-readable in MySQL tables than `DATETIME` |
| **Separate `activity_logs` & `user_audit_logs`** | Collaborators see board history without exposing private login or cross-board history | Two lightweight tables instead of one |
| **`ON DELETE SET NULL` on `user_audit_logs.board_id`** | Deleted boards remain visible in a user's personal audit trail | `boardName` becomes `null` after deletion (`details` keeps the name) |
| **Best-effort `logActivity()` / `logUserAudit()`** | A logging error never breaks auth, workspace, board, or sticky-note requests | Small extra `INSERT` per action |
| **Templates in MySQL (`is_active`)** | Add, edit, or hide templates live with SQL — no redeploy needed | One extra query on dashboard load |
| **`parseJsonArray()` helper** | MariaDB returns `JSON` columns as strings; MySQL 8 may return arrays | Keeps local and production behavior identical |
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
- **Server-side RBAC:** Every workspace, board, object, sharing, and log route checks ownership/membership server-side.
- **Cross-user privacy:** Private workspace names are masked on shared boards; `/api/share/:token` never exposes emails before login; `/board/:boardId` shows a generic Access Denied card without leaking board title or contents; `GET /api/audit-logs` queries strictly `WHERE user_id = req.user.id`.
- **Input clamping:** Dimensions clamped (`w: 140..2000`, `h: 110..2000`), types whitelisted, text capped at 5,000 chars.
- **Secrets hygiene:** `.env` ignored via `.gitignore`; only `.env.example` committed.

---

## 7. Hackathon Milestone Roadmap

- **M1 — Workspaces, Auth, Roles & Sharing (Complete):** Auth (`scrypt` + SHA-256 sessions, safe `?next=` redirects, anti-flash guard), **Workspaces** (auto-created `Personal` workspace, create/rename/delete, move owned boards, private workspace masking), **Boards Hub** (dynamic MySQL templates, one-click `+ New Blank Board`, `Untitled - <date time>` default, inline & modal owner rename, search, **Shared with me** filter), per-board RBAC (`owner`, `editor`, `commenter`, `viewer`), Share/Invite modal, `/share/:token` join flow, **Shared by** details (`invited_by` + owner fallback), shared **Board Activity Logs** (`activity_logs`) + private **User Audit Logs** (`user_audit_logs`), env-gated `POST /api/eval/session`.
- **M2 — Canvas & 6 Object Types (In Progress):** *Done:* infinite drag-to-pan & zoom (`−`/`100%`/`+`/`Fit`, `Ctrl+Wheel`), editable/colored/resizable sticky notes, delete confirmation, 50-step Undo/Redo. *Next:* `rect`, `ellipse`, `text`, `connector`, `frame`, Canvas 2D renderer with viewport culling, select/move/resize across all object types, per-user undo/redo.
- **M3 — Realtime CRDT Sync & Presence (Planned):** WebSocket (`ws`) + `yjs` CRDT sync on the same Express server (idle-room eviction for 256 MB RAM), server-side RBAC on updates, REST/eval writes routed through `Y.Doc`, live cursors/names, 10+ concurrent editors, reconnect & offline edit merge (`IndexedDB`).
- **M4 — Snapshots, Compaction & Scale (Planned):** Snapshot compaction + incremental updates in MySQL, version history drawer with restore, 2,000-object board load < 2s.
- **M5 — Comments & `@mentions` (Planned):** Threaded comments anchored to objects, `@mentions` with notifications.
- **M6 — Async AI Facilitator (Planned):** Cluster sticky notes, text-to-diagram, board summary with collaborative undo, plus PNG/SVG/PDF export.
