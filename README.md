# Mirro — Collaborative Whiteboard (HTML + CSS + JS + Express + MySQL)

A lightweight, production-minded collaborative whiteboard built for **low-RAM environments** (**2 GB RAM** locally, **256 MB RAM** cloud hosting), organized by the hackathon milestones (**M1–M6**).

For step-by-step installation and troubleshooting, see **[SETUP.md](./SETUP.md)**.  
For diagrams, database models, and trade-offs, see **[ARCHITECTURE.md](./ARCHITECTURE.md)**.

---

## Milestone Status

| Milestone | Status | Included Features |
| --- | --- | --- |
| **M1 — Workspaces, Auth, Roles & Sharing** | Complete | Auth (`scrypt` + SHA-256 sessions, safe `?next=` redirects, anti-flash guard), **Workspaces** (auto-created `Personal` workspace, create/rename/delete workspaces, **Move** owned boards between workspaces, private workspace name isolation), **Boards Hub** (`/dashboard`, dynamic MySQL templates, one-click **+ New Blank Board** defaulting to `Untitled - <date time>`, inline owner rename + dashboard **Rename** modal, search, **Shared with me** filter), per-board RBAC (`owner`, `editor`, `commenter`, `viewer`), **Access Denied** board state, **Share / Invite modal** (invite/remove by email, expiring `/share/:token` invite links with revoke confirmation), **Shared by** details (`board_members.invited_by` with owner fallback), shared **Board Activity Logs** (`activity_logs`) + private **User Audit Logs** (`user_audit_logs`), env-gated eval hook (`POST /api/eval/session`), built-in `node --test` unit & API suites |
| **M2 — Canvas & 6 Object Types** | In Progress | **Already done:** infinite drag-to-pan & zoom (`−` `100%` `+` `Fit`, `Ctrl+Wheel`), editable/colored/resizable sticky notes, delete confirmation, 50-step Undo/Redo. **Next:** remaining 5 object types (`rect`, `ellipse`, `text`, `connector`, `frame`), Canvas 2D renderer with viewport culling, select/multi-select, move/resize across all object types, per-user undo/redo |
| **M3 — Realtime CRDT Sync & Presence** | Planned | WebSocket (`ws`) + `yjs` CRDT sync on the same Express server (idle-room eviction for 256 MB RAM), server-side RBAC on every update, REST/eval writes routed through `Y.Doc`, live cursors/names, 10+ concurrent editors, reconnect & offline edit merge (`IndexedDB`) |
| **M4 — Snapshots, Compaction & Scale** | Planned | Snapshot compaction + incremental updates in MySQL, version history drawer with restore, 2,000-object board load < 2s |
| **M5 — Comments & `@mentions`** | Planned | Threaded comments anchored to objects, `@mentions` with notifications |
| **M6 — Async AI Facilitator** | Planned | Cluster sticky notes, text-to-diagram, board summary with collaborative undo, plus PNG/SVG/PDF export |

---

## Quick Start

```bash
npm install
cp .env.example .env      # fill in your MySQL credentials
# Import sql/schema.sql into your MySQL database
npm start                 # http://localhost:3000
```

See **[SETUP.md](./SETUP.md)** for full local setup, testing **M1** features, and deploying to production.

---

## Environment Variables (`.env.example`)

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3000` | HTTP server port |
| `IP` | `::` | Bind host (supports IPv6 and IPv4) |
| `DB_HOST` | `localhost` | MySQL / MariaDB host |
| `DB_PORT` | `3306` | MySQL / MariaDB port |
| `DB_USER` | `root` | Database username |
| `DB_PASSWORD` | *(empty)* | Database password (never commit `.env`) |
| `DB_NAME` | `mirro` | Database name |
| `ENABLE_EVAL_HOOKS` | `false` | Set to `true` only when running automated grading tests on `POST /api/eval/session` |

---

## Managing Templates (Zero Redeploy)

Templates live in the MySQL `templates` table:

- **Add a template:** run `INSERT INTO templates (id, name, description, category, objects_json, is_active, sort_order) VALUES (...);`
- **Hide a template:** `UPDATE templates SET is_active = 0 WHERE id = 'sprint-retro';`
- **Show it again:** `UPDATE templates SET is_active = 1 WHERE id = 'sprint-retro';`

Refresh `/dashboard` — changes appear immediately without restarting Node or redeploying.

---

## Automated Eval Endpoints

When `ENABLE_EVAL_HOOKS=true`:

- `POST /api/eval/session` → returns `{ board_id, owner_token, editor_token, commenter_token, viewer_token }`
- `GET /api/boards/:boardId/objects` → returns `{ objects: [...] }` (`viewer+`)
- `POST /api/boards/:boardId/objects` → accepts `{ type, x, y, w, h, text, color }`, returns `201 { id, object }` (`editor+`)
- `PATCH /api/boards/:boardId/objects/:id` → partial update (`editor+`)

When `ENABLE_EVAL_HOOKS=false` (default), `POST /api/eval/session` returns `403 Forbidden`.

---

## Automated Tests (Zero Extra Packages)

Mirro uses Node's built-in test runner (`node --test`):

```bash
npm test          # 11 unit tests for auth/crypto/helpers (no database needed)
npm run test:api  # Live API & RBAC test suite (success + fail cases for every M1 endpoint)
```

For `npm run test:api`, start the server first with `ENABLE_EVAL_HOOKS=true` in `.env`, run the tests in a second terminal, then set `ENABLE_EVAL_HOOKS=false` back when done.

---

## Folder Structure

```text
acio-hackathon-mirro/
  .env.example
  .gitignore
  package.json
  README.md
  SETUP.md
  ARCHITECTURE.md
  sql/
    schema.sql              # 11 MySQL tables + 3 seed templates
  server/
    db.js                   # mysql2 pool (connectionLimit: 5)
    helpers.js              # Pure zero-dependency helpers (crypto, roles, clamping, formatting)
    auth.js                 # requireAuth & requireBoardRole middleware (reuses helpers.js)
    server.js               # Express 5 routes, workspaces, boards, sharing, logs, eval hook
  tests/
    unit.test.js            # Zero-dependency unit tests (npm test)
    api-rbac.test.js        # Live API & RBAC smoke tests, success + fail cases (npm run test:api)
  public/
    login.html              # Sign in (supports safe ?next= redirects)
    signup.html             # Register (supports safe ?next= redirects)
    dashboard.html          # Boards Hub (workspaces, Shared with me, templates, search, rename/move/delete, My Activity)
    board.html              # Sticky-note canvas + Access Denied card + inline rename + Activity + Share + Undo/Redo
    share.html              # Invite link preview & join page (/share/:token, shows inviter name)
    css/
      style.css             # Shared base, auth, anti-flash, confirm modal, log drawer, toast
      dashboard.css         # Boards Hub & workspace tab styles
      board.css             # Infinite pan/zoom canvas, zoom bar, sticky notes, Share modal, Access Denied card
    js/
      api.js                # Single browser API helper (sessionStorage Bearer token)
      confirm.js            # Reusable delete/revoke confirmation modal
      undo.js               # Reusable 50-step Undo/Redo manager (Ctrl+Z / Ctrl+Y)
      share.js              # Share modal controller
      logs.js               # Shared Board Activity & private My Activity slide-over drawer
      dashboard.js          # Boards Hub & Workspace controller
      board.js              # Board canvas controller
```

---

## Security Notes

- Passwords are stored as salted `scrypt` hashes (`161` chars in `VARCHAR(255)`).
- Only SHA-256 hashes of session tokens are saved in MySQL `sessions`.
- All SQL queries use `?` placeholders; all DOM updates use `textContent` / `.value`.
- Board roles are always enforced server-side (`viewer` and `commenter` receive `403` on writes).
- Non-members never see another user's private workspace name on shared boards.
- `user_audit_logs` is strictly scoped to the signed-in user (`GET /api/audit-logs`) and never records passwords or raw tokens.
- Never commit `.env` or real session tokens to GitHub.
