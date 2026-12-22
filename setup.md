# Mirro — Step-by-Step Setup Guide

Follow this guide to run **Mirro (Release 2.2)** locally on your computer.

---

## 1. Prerequisites

- **Node.js 20+** (check with `node -v`)
- **MySQL 8+** or **MariaDB 10.6+**
- **Git**

---

## 2. Local Setup (Fresh Install)

### Step 1: Install packages
Inside your `acio-hackathon-mirro` folder:
```bash
npm install
```

### Step 2: Create your `.env` file
Copy `.env.example` to `.env` and fill in your real MySQL login:
```env
PORT=3000
IP=::

DB_HOST=localhost
DB_PORT=3306
DB_USER=root
DB_PASSWORD=your_mysql_password
DB_NAME=mirro

ENABLE_EVAL_HOOKS=false
```
> Keep `.env` private — it is listed in `.gitignore` and must **never** be committed to GitHub.

### Step 3: Import the database schema
Run **`sql/schema.sql`** in MySQL Workbench, phpMyAdmin, or the terminal:
```bash
mysql -u root -p mirro < sql/schema.sql
```
This creates all **9 tables** (`users`, `sessions`, `boards`, `board_members`, `board_objects`, `templates`, `share_links`, `activity_logs`, `user_audit_logs`) and inserts **3 starter templates**.

### Step 4: Start the server
```bash
npm start
```
*(Runs `node --max-old-space-size=256 server/server.js`.)*

Expected terminal output:
```text
Mirro running on http://localhost:3000 (bound to ::)
MySQL connected -> db="mirro" host="localhost"
```

Open **`http://localhost:3000`** in your browser. It opens `/login` cleanly with no dashboard flash.

---

## 3. Upgrading an Existing Release 1.0 Database

If you already ran the old Release 1.0 schema, run these SQL statements once:

```sql
-- 1. Ensure password_hash can hold 161-char scrypt hashes
ALTER TABLE users MODIFY COLUMN password_hash VARCHAR(255) NOT NULL;

-- 2. Add created_at on board_objects (if missing)
ALTER TABLE board_objects ADD COLUMN created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- 3. Create templates, share_links, activity_logs & user_audit_logs tables (safe to re-run from sql/schema.sql)
CREATE TABLE IF NOT EXISTS activity_logs (
  id VARCHAR(64) PRIMARY KEY,
  board_id VARCHAR(64) NOT NULL,
  user_id VARCHAR(64) NULL,
  action VARCHAR(64) NOT NULL,
  details VARCHAR(255) NOT NULL DEFAULT '',
  created_at BIGINT NOT NULL,
  INDEX idx_activity_board_time (board_id, created_at),
  CONSTRAINT fk_activity_board FOREIGN KEY (board_id) REFERENCES boards(id) ON DELETE CASCADE,
  CONSTRAINT fk_activity_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS user_audit_logs (
  id VARCHAR(64) PRIMARY KEY,
  user_id VARCHAR(64) NULL,
  board_id VARCHAR(64) NULL,
  action VARCHAR(64) NOT NULL,
  details VARCHAR(255) NOT NULL DEFAULT '',
  created_at BIGINT NOT NULL,
  INDEX idx_audit_user_time (user_id, created_at),
  CONSTRAINT fk_audit_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT fk_audit_board FOREIGN KEY (board_id) REFERENCES boards(id) ON DELETE SET NULL
);
```
Then re-run the `templates` and `share_links` sections of `sql/schema.sql` if missing (they use `CREATE TABLE IF NOT EXISTS` and `INSERT IGNORE`, so existing data stays safe).

---

## 4. Testing Release 2.0 – 2.2 Locally

1. **Boards Hub, One-Click Create, Rename & Dynamic Templates:**
   - Sign up on `/signup` → creates a user and opens `/dashboard`.
   - Click **+ New Blank Board** → opens a new board immediately with a default name like `Untitled - Dec 22, 2026 06:39 AM` and auto-selects the top title for typing.
   - Type a new name and press **Enter** (or click outside) to save; clear it and press **Enter** to fall back to `Untitled - <date time>`. Press **Esc** to cancel.
   - Go back to `/dashboard` → click **Rename** on a board you own to rename it from the card popup (leaving it blank also defaults to `Untitled - <date time>`).
   - Confirm non-owners cannot rename (`read-only` input on board, no Rename button on dashboard, `403` from `PATCH /api/boards/:boardId`).
   - Click a template card → clones starter sticky notes inside a MySQL transaction and opens `/board/<id>`.
   - Test hiding a template without restarting:
     ```sql
     UPDATE templates SET is_active = 0 WHERE id = 'sprint-retro';
     ```
     Refresh `/dashboard` (template disappears). Run with `= 1` to show it again.

2. **Sticky Notes, Pan/Zoom, Delete Confirm & Undo/Redo:**
   - Add a note, type text, click outside (saves on `blur`), change color, drag top bar, resize from bottom-right corner.
   - Drag empty canvas (or scroll mouse wheel) to pan in any direction; use **`−` `100%` `+` `Fit`** or **`Ctrl + Mouse Wheel`** to zoom (notes stay accurately aligned under your cursor).
   - Click `×` → **Cancel** (no `DELETE` request) → click `×` → **Delete Note**.
   - Click **↩ Undo** (or `Ctrl+Z`) and **↪ Redo** (or `Ctrl+Y`).

3. **Share Modal & Multi-Role Check (2 Browser Tabs):**
   - Because tokens live in `sessionStorage`, each tab can be a **different user**!
   - In **Tab 1 (Owner)**: click **Share** → create a **Viewer** invite link → copy it.
   - In **Tab 2**: open the copied `/share/<token>` link → sign up/sign in as a second user → click **Join Board**.
   - Confirm Tab 2 sees the board in **read-only mode** (`+ Add Sticky`, Undo/Redo, drag, resize, delete are hidden) and the server returns **`403`** if Tab 2 tries to write directly.
   - Back in **Tab 1**: revoke the link or remove the member (confirmation modal appears).

4. **Optional: Testing the Eval Hook:**
   - Temporarily set `ENABLE_EVAL_HOOKS=true` in local `.env` and restart `npm start`.
   - Run:
     ```bash
     curl -X POST http://localhost:3000/api/eval/session
     ```
   - Confirm it returns `board_id`, `owner_token`, `editor_token`, `commenter_token`, and `viewer_token`.
   - Set `ENABLE_EVAL_HOOKS=false` back when done!

5. **Board Activity Log & Private User Audit Log (Release 2.2):**
   - Open any board → make a few changes (rename board, add/edit/move/delete a note, create a share link).
   - Click **Activity** in the board top bar → confirm the slide-over drawer lists **who**, **what**, and **when** (newest first) with a working **Refresh** button.
   - Sign in as a **viewer** (or **commenter** / **editor**) on that board → confirm they can also click **Activity** and see the same board's logs.
   - Confirm a user who is **not** a member of that board gets **`403`** from `GET /api/boards/<id>/logs`.
   - Go to `/dashboard` → click **My Activity** → confirm your private log captures **signup, login, failed login, logout, deleted boards**, and all board/note/sharing actions, and never shows another user's events.

---

## 6. Common Errors & Quick Fixes

| Error | Cause | Fix |
| --- | --- | --- |
| `Invalid or expired session` right after login | Old `server.js` saved a `Date` instead of ms number | Use `Date.now() + SESSION_MS` (already fixed in `server/server.js`) |
| `401 Unauthorized` opening `/board/<id>` | Missing `Authorization: Bearer` header | Use the single `public/js/api.js` helper on all pages |
| `403 Eval hooks disabled` | `ENABLE_EVAL_HOOKS` is `false` | Expected on live site; set `true` in `.env` only during eval tests |
| `Cannot find package 'dotenv'` on alwaysdata | Empty `node_modules` | Run `npm install --omit=dev` inside `~/www/acio-hackathon-mirro` |
| `bash: !': event not found` | `!` inside double quotes in Bash | Avoid `!` inside `"..."` in inline `node -e` commands |
