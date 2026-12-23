# Mirro — Step-by-Step Setup Guide

Follow this guide to run **Mirro (M1 Complete + M2 Sticky-Note Base)** locally on your computer and deploy updates to production.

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
Run **`sql/schema.sql`** in MySQL Workbench or the terminal:
```bash
mysql -u root -p mirro < sql/schema.sql
```
This creates all **11 tables** (`users`, `sessions`, `workspaces`, `workspace_members`, `boards`, `board_members`, `board_objects`, `templates`, `share_links`, `activity_logs`, `user_audit_logs`) and inserts **3 starter templates**.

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

## 3. Testing M1 (and Current M2 Base) Locally

1. **Workspaces & Move Board (M1):**
   - Sign in → confirm **`Personal`** workspace appears automatically in the Workspaces bar on `/dashboard`.
   - Click **+ New Workspace** (e.g., `Product`), create a board inside it, then switch between **All Boards**, **Personal**, **Product**, and **Shared with me**.
   - Click **Move** on an owned board card (visible when you have 2+ workspaces) → move it to another workspace → confirm the board count updates and the move is logged.
   - Click **Rename** or **Delete** on a workspace (deleting safely moves its boards into another owned workspace instead of deleting them; your last remaining workspace cannot be deleted).

2. **Boards Hub, One-Click Create, Rename & Dynamic Templates (M1):**
   - Click **+ New Blank Board** → opens immediately with a default name like `Untitled - Dec 22, 2026 06:39 AM` and auto-selects the top title for typing.
   - Type a new name and press **Enter** (or click outside) to save; clear it and press **Enter** to fall back to `Untitled - <date time>`. Press **Esc** to cancel.
   - Back on `/dashboard`, click **Rename** on an owned board card. Confirm non-owners cannot rename (`403` from `PATCH /api/boards/:boardId`).
   - Click a template card → clones starter sticky notes inside a MySQL transaction.
   - Test hiding a template without restarting:
     ```sql
     UPDATE templates SET is_active = 0 WHERE id = 'sprint-retro';
     ```
     Refresh `/dashboard` (template disappears). Run with `= 1` to show it again.

3. **Share Modal, Multi-Role Check & "Shared by" Details (M1):**
   - Because tokens live in `sessionStorage`, each browser tab can be a **different user**.
   - In **Tab 1 (Owner)**: click **Share** → create a **Viewer** invite link → copy it.
   - In **Tab 2**: open `/share/<token>` → confirm it shows **`<Owner Name> invited you as a viewer.`** → sign in as a second user → click **Join Board**.
   - Confirm Tab 2 sees the board in **read-only mode** (`+ Add Sticky`, Undo/Redo, drag, resize, delete are hidden) and gets **`403`** on direct write requests.
   - Hover the role badge in the board top bar → shows `Shared by <name> (<email>)`.
   - Open `/dashboard` → **Shared with me** tab → confirms **`Shared by <name>`** appears on the card (hover for email) and never exposes the owner's private workspace name.
   - Back in **Tab 1**: revoke the link or remove the member (confirmation modal appears).

4. **Board Activity Log & Private User Audit Log (M1):**
   - Open any board → make a few changes (rename/move board, add/edit/move/delete a note, create a share link).
   - Click **Activity** in the board top bar → confirms **who**, **what**, and **when** (newest first) for all authorized roles (`viewer+`), while non-members get **`403`**.
   - Go to `/dashboard` → click **My Activity** → confirms your private log captures **signup, login, failed login, logout, workspace changes, deleted boards**, and all board/note/sharing actions — strictly for your account only.

5. **Sticky Notes, Pan/Zoom, Delete Confirm & Undo/Redo (M2 In Progress):**
   - Add a note, edit text (saves on `blur`), change color, drag top bar, resize from bottom-right corner.
   - Drag empty canvas (or scroll mouse wheel) to pan; use **`−` `100%` `+` `Fit`** or **`Ctrl + Mouse Wheel`** to zoom.
   - Click `×` → **Cancel** (no `DELETE`) → click `×` → **Delete Note**.
   - Click **↩ Undo** (`Ctrl+Z`) and **↪ Redo** (`Ctrl+Y`).

6. **Board Access Denied Check (M1):**
   - Sign in as a second user and open a board URL you do **not** have access to (`/board/<other_board_id>`).
   - Confirm a clean **"You don't have access to this board"** card appears with a **Back to Dashboard** button (canvas, Share, Activity, and board title stay hidden).
   - Sign out and open `/board/<id>` → confirms redirect to `/login?next=/board/<id>`.

7. **Automated Tests (Zero Extra Packages):**
   - Run the unit tests (no database or server required):
     ```bash
     npm test
     ```
     *(Runs all 11 tests in `tests/unit.test.js`.)*
   - Run the full live API & RBAC test suite (success + fail/error cases for every M1 endpoint):
     1. Temporarily set `ENABLE_EVAL_HOOKS=true` in local `.env`.
     2. In **Terminal 1**, start the server: `npm start`
     3. In **Terminal 2**, run:
        ```bash
        npm run test:api
        ```
     4. Stop the server (`Ctrl + C`) and set `ENABLE_EVAL_HOOKS=false` back when done!

---

## 4. Deploying Updates to Production

1. On your computer, check `git status` (confirm `.env` is **not** listed), then commit and push:
   ```bash
   git add .
   git commit -m "M1 complete: workspaces, shared-by, access denied state, automated tests, docs"
   git push
   ```
2. On your server, pull the latest code and install production dependencies:
   ```bash
   git pull
   npm install --omit=dev
   ```
3. Import **`sql/schema.sql`** into your production **MySQL** database.
4. For low-RAM hosting (256 MB), start the server with:
   ```text
   node --max-old-space-size=160 server/server.js
   ```
5. Restart the Node.js process and test in an **incognito window**.

---

## 5. Common Errors & Quick Fixes

| Error | Cause | Fix |
| --- | --- | --- |
| `Invalid or expired session` right after login | Old `server.js` saved a `Date` instead of ms number | Use `Date.now() + SESSION_MS` (already fixed in `server/server.js`) |
| `401 Unauthorized` opening `/board/<id>` | Missing `Authorization: Bearer` header | Use the single `public/js/api.js` helper on all pages |
| `403 Eval hooks disabled` | `ENABLE_EVAL_HOOKS` is `false` | Expected on live site; set `true` in `.env` only during eval tests |
| `Cannot find package 'dotenv'` on server | Empty `node_modules` | Run `npm install --omit=dev` inside the project folder |
| `bash: !': event not found` | `!` inside double quotes in Bash | Avoid `!` inside `"..."` in inline `node -e` commands |
