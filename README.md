# Mirro — Collaborative Whiteboard (HTML + CSS + JS + Express + MySQL)

A lightweight, production-minded collaborative whiteboard.

For step-by-step installation and troubleshooting, see **[SETUP.md](./SETUP.md)**.  
For diagrams, database models, and trade-offs, see **[ARCHITECTURE.md](./ARCHITECTURE.md)**.

---

## Release Status

| Release | Status | Included Features |
| --- | --- | --- |
| **Release 1.0** | Complete | Auth (`scrypt` + SHA-256 sessions), MySQL schema, basic board & sticky-note CRUD (add, drag, delete) |
| **Release 1.1** | Complete | Boards Hub (`/dashboard`), dynamic MySQL templates (`is_active`), editable/colored/resizable sticky notes, infinite drag-to-pan & zoom (`−` `100%` `+` `Fit`, `Ctrl+Wheel`), delete confirmation popup, 50-step Undo/Redo, anti-flash login redirect |
| **Release 2.0** | Complete | Per-board RBAC (`owner`, `editor`, `commenter`, `viewer`), **Share / Invite modal** (invite/remove by email, expiring `/share/:token` invite links with revoke confirmation), safe `?next=` login redirects, env-gated eval hook (`POST /api/eval/session`) |
| **Release 2.1** | Complete | One-click **+ New Blank Board** creation (no dashboard title input), default `Untitled - <date time>` local name, inline owner rename in the board top bar (`PATCH /api/boards/:boardId`), **Rename** button + modal on dashboard cards |
| **Release 2.2** | Complete | **Board Activity Logs** (`activity_logs`, shared per board for all authorized roles) + private **User Audit Logs** (`user_audit_logs`, account-wide from signup/login/logout to every action, visible only to the signed-in user via **My Activity** on `/dashboard`) |
| **Release 3.0** | Planned | Realtime multi-user CRDT sync (`ws` + `yjs`), live cursors, offline edit merge (`IndexedDB`), snapshot compaction + version history restore, Canvas 2D renderer for 2,000+ objects |
| **Release 4.0** | Planned | Comments & `@mentions` notifications, async AI facilitator (cluster, text-to-diagram, summary with collaborative undo), PNG/SVG/PDF export |

---

## Quick Start

```bash
npm install
cp .env.example .env      # fill in your MySQL credentials
# Import sql/schema.sql into your MySQL database
npm start                 # http://localhost:3000
```

See **[SETUP.md](./SETUP.md)** for full local setup, upgrading an existing database, testing Release 2.0–2.2 features, and deploying to **alwaysdata.net**.

---

## Environment Variables (`.env.example`)

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3000` | HTTP server port |
| `IP` | `::` | Bind host (IPv6 works on both localhost and alwaysdata) |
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
    schema.sql              # 9 MySQL tables + 3 seed templates
  server/
    db.js                   # mysql2 pool (connectionLimit: 5)
    auth.js                 # scrypt, SHA-256 sessions, requireAuth, requireBoardRole
    server.js               # Express 5 routes, REST API, sharing, activity & audit logs, eval hook
  public/
    login.html              # Sign in (supports safe ?next= redirects)
    signup.html             # Register (supports safe ?next= redirects)
    dashboard.html          # Boards Hub (templates, one-click create, search, rename, delete, My Activity)
    board.html              # Sticky-note canvas + inline rename + Activity drawer + Share modal + Undo/Redo
    share.html              # Invite link preview & join page (/share/:token)
    css/
      style.css             # Shared base, auth, anti-flash, confirm modal, log drawer, toast
      dashboard.css         # Boards Hub styles
      board.css             # Infinite pan/zoom canvas, zoom bar, sticky notes, Share modal
    js/
      api.js                # Single browser API helper (sessionStorage Bearer token)
      confirm.js            # Reusable delete/revoke confirmation modal
      undo.js               # Reusable 50-step Undo/Redo manager (Ctrl+Z / Ctrl+Y)
      share.js              # Share modal controller
      logs.js               # Shared Board Activity & private My Activity slide-over drawer
      dashboard.js          # Boards Hub controller
      board.js              # Board canvas controller
```

---

## Security Notes

- Passwords are stored as salted `scrypt` hashes (`161` chars in `VARCHAR(255)`).
- Only SHA-256 hashes of session tokens are saved in MySQL `sessions`.
- All SQL queries use `?` placeholders; all DOM updates use `textContent` / `.value`.
- Board roles are always enforced server-side (`viewer` and `commenter` receive `403` on writes).
- `user_audit_logs` is strictly scoped to the signed-in user (`GET /api/audit-logs`) and never records passwords or raw tokens.
- Never commit `.env` or real session tokens to GitHub.
