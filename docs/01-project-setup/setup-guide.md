# Mirro — Project Setup Guide

Complete instructions for cloning, configuring, running, testing, and deploying **Mirro** (Milestones M1 & M2 Complete).

---

## 1. Project Overview

Mirro is a lightweight collaborative whiteboard built with **plain HTML5, CSS3, Vanilla JavaScript (HiDPI Canvas 2D)**, **Node.js 22 (ESM + Express 5)**, and **MySQL 8+ / MariaDB 10.6+**. It is engineered for **low-memory environments** (2 GB RAM locally, 160–256 MB RAM cloud hosts) with only **3 runtime npm dependencies** (`dotenv`, `express`, `mysql2`) and zero frontend build steps.

---

## 2. Prerequisites & Required Versions

| Requirement | Minimum Version | Verification Command |
| --- | --- | --- |
| **Node.js** | `20+` (`22.x` recommended for `node --test` + coverage) | `node -v` |
| **npm** | `10+` | `npm -v` |
| **MySQL** or **MariaDB** | MySQL `8.0+` or MariaDB `10.6+` | `mysql --version` |
| **Git** | Any modern version | `git --version` |

---

## 3. Clone & Install Dependencies

```bash
git clone <your-repository-url>
cd acio-hackathon-mirro
npm install
```

Production-only installation (on a cloud server):

```bash
npm install --omit=dev
```

---

## 4. Environment Variable Configuration

Copy `.env.example` to `.env` in the repository root and enter your MySQL credentials:

```bash
cp .env.example .env
```

All variables defined in `.env.example` and read by `src/config/env.js`:

| Variable | Default | Required | Description |
| --- | --- | --- | --- |
| `PORT` | `3000` | No | HTTP port Express binds to |
| `IP` | `::` | No | Network interface (`::` supports dual-stack IPv6 + IPv4) |
| `DB_HOST` | `localhost` | Yes | MySQL / MariaDB hostname |
| `DB_PORT` | `3306` | No | MySQL / MariaDB TCP port |
| `DB_USER` | `root` | Yes | Database user |
| `DB_PASSWORD` | `""` | Yes (if set) | Database password |
| `DB_NAME` | `mirro` | Yes | Target database schema name |
| `ENABLE_EVAL_HOOKS` | `false` | No | Must stay `false` in production; set `true` only to enable `POST /api/eval/session` for automated RBAC grading |

> **Security:** `.env` is excluded by `.gitignore`. Never commit `.env` or real session tokens to version control.

---

## 5. Database Setup

1. Create the database (if it does not exist):
   ```sql
   CREATE DATABASE IF NOT EXISTS mirro CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
   ```
2. Import the schema and 3 starter templates from `sql/schema.sql`:
   ```bash
   mysql -u root -p mirro < sql/schema.sql
   ```
   This creates all **11 tables** (`users`, `sessions`, `workspaces`, `workspace_members`, `boards`, `board_members`, `board_objects`, `templates`, `share_links`, `activity_logs`, `user_audit_logs`) and inserts 3 active starter templates (`sprint-retro`, `user-journey`, `system-design`) using idempotent `INSERT IGNORE`.

---

## 6. Running the Application

Start the Express server from the project root (`server.js`):

```bash
npm start
```

Under the hood, `package.json` runs:

```bash
node --max-old-space-size=256 server.js
```

For tighter 256 MB cloud containers:

```bash
npm run start:lowmem
# Runs: node --max-old-space-size=160 server.js
```

Expected startup console output:

```text
Mirro running on http://localhost:3000 (bound to ::)
MySQL connected -> db="mirro" host="localhost"
```

---

## 7. Accessing Frontend Pages & Backend API

### Frontend Entry Points
- `http://localhost:3000/` → redirects to `/login`
- `http://localhost:3000/login` → Sign-in page (`public/login.html`)
- `http://localhost:3000/signup` → Registration page (`public/signup.html`)
- `http://localhost:3000/dashboard` → Workspaces & Boards Hub (`public/dashboard.html`)
- `http://localhost:3000/board/:boardId` → Canvas 2D whiteboard (`public/board.html`)
- `http://localhost:3000/share/:token` → Invite link preview & join page (`public/share.html`)

### Backend API Health Check
Verify Express is up:

```bash
curl http://localhost:3000/api/health
```

Expected response:

```json
{ "ok": true, "evalHooksEnabled": false }
```

---

## 8. Running Tests

Mirro uses **Node 22's built-in test runner (`node:test`)** with zero external test dependencies.

Run **all 4 test sets + code coverage + plain-English reports** with one command:

```bash
npm test
```

This prints a plain-English summary in the terminal and automatically saves readable reports to:
- `tests/reports/test-report.html` (open in any browser)
- `tests/reports/test-report.md`

Set 4 (Live Server & MySQL checks) is detected automatically: if the server + MySQL + `ENABLE_EVAL_HOOKS=true` are not active, Sets 1–3 (`76` checks) still run and pass while Set 4 (`9` live feature groups) is cleanly marked `Skipped`.

Individual scripts are also available:

| Command | Scope | Requires MySQL? |
| --- | --- | --- |
| `npm test` / `npm run test:all` | All 4 test sets + coverage + HTML/Markdown report generation | Auto-detects live server (runs Sets 1–3 offline) |
| `npm run test:smoke` | 21 core helper unit tests (`tests/unit.test.js`) | No |
| `npm run test:qa` | Full 55-test unit + `node:vm` client + mocked middleware + DB contract suite | No |
| `npm run test:coverage` | Same 55 QA tests with `--experimental-test-coverage` line/branch/function report | No |
| `npm run test:api` | Live end-to-end HTTP + 4-role RBAC test suite (`tests/api-rbac.test.js`) | **Yes** (`ENABLE_EVAL_HOOKS=true`) |

To include the live MySQL/API suite (Set 4) inside `npm test` (or `npm run test:api`):
1. Temporarily set `ENABLE_EVAL_HOOKS=true` in `.env`.
2. Terminal 1: `npm start`
3. Terminal 2: `npm test` (or `npm run test:api`)
4. Stop the server (`Ctrl + C`) and set `ENABLE_EVAL_HOOKS=false` back in `.env`.

See [Unit Testing Guide](../07-testing/unit-testing-guide.md) and [Testing Strategy](../07-testing/testing-strategy.md) for details.

---

## 9. Production Setup

1. Install production dependencies only:
   ```bash
   npm install --omit=dev
   ```
2. Configure `.env` with production MySQL credentials and keep `ENABLE_EVAL_HOOKS=false`.
3. Import `sql/schema.sql` into your production MySQL database.
4. Launch with `npm run start:lowmem` (160 MB heap cap) or `npm start` (256 MB heap cap) behind your reverse proxy or process manager.

---

## 10. Troubleshooting Common Errors

| Symptom | Likely Cause | Resolution |
| --- | --- | --- |
| `Cannot find package 'dotenv'` or `'express'` | `node_modules` missing | Run `npm install` (or `npm install --omit=dev` in production) |
| `MySQL connection check failed: ECONNREFUSED` | MySQL service stopped or wrong `DB_HOST`/`DB_PORT` | Start MySQL/MariaDB and verify `.env` host/port/user/password |
| `ER_NO_SUCH_TABLE` on query | Schema not imported into `DB_NAME` | Run `mysql -u root -p mirro < sql/schema.sql` |
| `401 Invalid or expired session` | Missing/expired token or old DB session | Sign in again at `/login`; confirm system clock is accurate |
| `403 Eval hooks are disabled.` | `ENABLE_EVAL_HOOKS` is not `true` | Expected in production; set `ENABLE_EVAL_HOOKS=true` in `.env` only while running `npm run test:api` |
| `node --test` fails with unrecognized flag | Node.js < 20 | Upgrade to Node.js `20+` (`22+` recommended for `--experimental-test-coverage`) |
