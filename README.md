# Mirro — Real-Time Collaborative Whiteboard

A real-time collaborative whiteboard with an AI Facilitator built using **HTML5 + CSS3 + Vanilla JS (HiDPI Canvas 2D)**, **Node.js 22 (Express 5 ESM)**, **Yjs CRDT (`ws`)**, **MySQL 8+ / MariaDB**, optional **Redis Pub/Sub**, and **`@google/genai` (Interactions API)**.

---

## Feature Status

| Module | Status | Summary |
| --- | --- | --- |
| **M1** Auth, Workspaces, Boards & RBAC | **IMPLEMENTED** | Salted `scrypt` auth, hashed 256-bit Bearer tokens, workspaces, templates, expiring share links, server-enforced `owner > editor > commenter > viewer` |
| **M2** Infinite Canvas & Tools | **IMPLEMENTED** | Viewport-culled HiDPI Canvas 2D, 7 object types (`sticky`, `rect`, `ellipse`, `halfcircle`, `text`, signed `connector`, `frame`), pan/zoom, marquee select, resize/rotate, layers, 50-step Undo/Redo |
| **M3** Realtime Sync & Presence | **IMPLEMENTED** | Authenticated `/ws/boards/:boardId`, Yjs CRDT rooms, live cursors/selections/drag previews, `localStorage` offline patch queue & reconnect merge, REST-to-Yjs live propagation |
| **M4** Persistence, Snapshots & History | **IMPLEMENTED** | Debounced `board_updates` delta log, automatic snapshot compaction (`40` updates / `512 KB`), gzipped `board_versions` restore points, live room restore, 2,000-object tuning |
| **M5** Comments, Mentions & Notifications | **IMPLEMENTED** | Object-anchored threaded comments, `@mentions` (`@all` / `@everyone`), duplicate-name disambiguation, pending red `@` badges, live `/ws/notifications` bell & deep-links |
| **M6** AI Facilitator | **IMPLEMENTED** *(unit-tested)* | Async Gemini Interactions API worker with live WS progress: **Cluster Stickies**, **Text to Diagram**, **Board Summary** + action items, automatic pre-AI restore point, shared per-job Undo/Redo, token/latency logs in `ai_jobs` |
| **Bonus** Voice, Critique, Redis & Export | **IMPLEMENTED** *(unit-tested for AI)* | **Voice to Stickies/Diagrams** (auto-intent detection), **AI Critique My System Design**, optional **Redis Pub/Sub** cross-instance relay (`REDIS_URL`), and **PNG / SVG / PDF** export |

> **Honest Test Coverage Note:** M1–M5 have **167/167** passing live remote MySQL integration tests (3 additional regression tests await re-run, totaling 170 integration checks). M6 & Bonus AI flows currently have **10/10** passing unit tests in `tests/unit/ai-facilitator.test.js`, with no dedicated M6 DB integration or Playwright E2E suite yet. See [TEST_REPORT.md](./TEST_REPORT.md).

---

## High-Level Architecture

```mermaid
flowchart LR
    Browser[Browser Client Canvas 2D and Yjs]
    HTTP[Express 5 REST API 13 Routers]
    WS[WebSocket Gateway Board and Notify]
    Rooms[Yjs Room Manager Single-Flight Flush]
    AI[AI Worker Queue Gemini Interactions]
    Redis[Optional Redis Pub/Sub Relay]
    DB[(MySQL 8 or MariaDB 17 Tables)]

    Browser -->|REST Bearer Token| HTTP
    Browser -->|WebSocket Deltas and Presence| WS
    HTTP -->|Apply REST Mutations| Rooms
    HTTP -->|Enqueue Jobs| AI
    HTTP -->|Queries| DB
    WS <--> Rooms
    WS <-->|Cross-Instance Sync| Redis
    Rooms -->|Snapshots and Updates| DB
    AI -->|Atomic Yjs Mutations| Rooms
    AI -->|Usage Logs| DB
```

For the concise architectural summary, read [ARCHITECTURE.md](./ARCHITECTURE.md). For deep dives and all 31 UML sequence diagrams, browse [docs/](./docs/).

---

## Setup

```bash
cd acio-hackathon-mirro
npm install
cp .env.example .env
mysql -u root -p mirro < sql/schema.sql
npm start
```

Server starts at `http://localhost:3000` (default `--max-old-space-size=256`; use `npm run start:lowmem` for 160 MB on tight shared hosting).

### Environment Configuration ([`.env.example`](./.env.example))

Copy [`.env.example`](./.env.example) to `.env` and fill in your values (never commit `.env` or `.env.test` with real secrets):

| Variable | Purpose |
| --- | --- |
| `IP`, `PORT` | Bind host and port (default `3000`) |
| `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME` | MySQL 8+ / MariaDB connection |
| `ENABLE_EVAL_HOOKS` | Set `true` to enable `POST /api/eval/session` automated evaluation hook |
| `GEMINI_API_KEY` | Server-side key enabling M6 AI Facilitator jobs |
| `AI_MODEL`, `AI_MAX_OBJECTS` | Optional Gemini model override (`gemini-helium`) and object safety cap |
| `REDIS_URL`, `REDIS_CHANNEL_PREFIX` | Optional Redis Pub/Sub relay (`rediss://` for TLS providers such as Upstash) |

---

## Test Logins

No live passwords are committed to this repository. Reviewers can test all roles in either of two ways:

1. **Manual Review (Browser):** Open `/signup` to register freely, create a board, and invite additional accounts from the **Share** modal with any role (`owner`, `editor`, `commenter`, `viewer`).
2. **Automated Evaluation (All 4 Roles in One Call):** Enable `ENABLE_EVAL_HOOKS=true` and call `POST /api/eval/session` to spin up a fresh board and receive `{ board_id, owner_token, editor_token, commenter_token, viewer_token }` for `Authorization: Bearer <token>` requests (documented in [docs/10-API-DOCUMENTATION.md](./docs/10-API-DOCUMENTATION.md)).

*(Optional reviewer template — create these on your live deployment via `/signup` and share credentials only in your private submission notes, not in Git:)*

| Role | Email | Password |
| --- | --- | --- |
| Owner | `test-owner@gmail.com` | `1234567890` |
| Editor | `test-editor@gmail.com` | `1234567890` |
| Commenter | `test-commenter@gmail.com` | `1234567890` |
| Viewer | `test-viewer@gmail.com` | `1234567890` |

---

## AI Usage Log

### In-App Runtime Logging (Per AI Job)
Every M6 and bonus AI job persists usage metadata in MySQL (`ai_jobs`):
- **Logged fields:** `task_type` (`cluster` / `diagram` / `summarize` / `critique` / `voice`), `user_id`, `status`, `model`, `prompt_tokens`, `output_tokens`, `total_tokens`, `latency_ms`, `error_message`, `created_at`, and `completed_at`.
- **Audit trail:** Applied, undone, and redone AI runs are also logged in `activity_logs` and shown with an `AI` badge in the board **Activity Log** drawer.
- **API summary:** `GET /api/boards/:boardId/ai/usage` returns total runs, completed/failed counts, summed tokens, average latency, and per-task breakdown.

### Development AI Assistance Log

| Area | How AI Was Used | Review / Verification |
| --- | --- | --- |
| **M6 Backend (`src/modules/ai/*`)** | Built validation, overlap-aware cluster layout, Gemini Interactions API adapter, async worker queue, and service/controller/routes | Reviewed manually; verified with `node --check` and `tests/unit/ai-facilitator.test.js` (`10/10` passing) |
| **M6 Realtime CRDT & Global Undo** | Added `applyAiMutation` in `realtime.rooms.js` and inverse-op Undo/Redo endpoints so AI edits merge cleanly without overwriting peer edits | Verified field-level merge and revert logic via unit tests |
| **Voice, Critique & AI Drawer** | Built `public/js/components/ai-facilitator.js`, `ai-facilitator.css`, contextual job titles, `By You` / `By <Name>` attribution, requester-only **Cancel**, per-user button locking with live timer, animated progress bar, 3s polling fallback, startup orphan cleanup, instant error/429 surfacing (no artificial timeouts, concurrency `10`), and voice diagram auto-intent detection | Checked syntax with `node --check` and verified with `10/10` unit tests |
| **Documentation Suite (`docs/`, `README.md`, `ARCHITECTURE.md`)** | Generated 16 technical docs, 31 UML sequence diagrams, ERD, and GitHub-safe Mermaid diagrams from actual source files | Validated 51 Mermaid blocks, 17 SQL table names, internal links, and secret scan (0 errors, 0 warnings) |

---

## Testing

```bash
cd acio-hackathon-mirro

# Pure M6 AI unit tests (no DB required; 10/10 passing)
node --test --test-reporter=spec tests/unit/ai-facilitator.test.js

# Full MySQL integration suite + api-rbac.test.js + coverage report
cp .env.test.example .env.test
npm test

# Separate suites (require running server with ENABLE_EVAL_HOOKS=true)
# Install Playwright once (auto-detects local Chrome/Edge, or run: npx playwright install chromium)
npm install -D @playwright/test
npm run test:e2e    # Playwright (10 specs across 5 files)

# Install k6 once (Windows: winget install k6 --source winget | macOS: brew install k6 | https://grafana.com/docs/k6/latest/set-up/install-k6/)
npm run test:load   # k6 load benchmark (2 scenarios)
```

Exact suite counts, historical metrics, and benchmark numbers are documented in [TEST_REPORT.md](./TEST_REPORT.md) and [docs/11-TESTING-DOCUMENTATION.md](./docs/11-TESTING-DOCUMENTATION.md).

---

## Repository Layout

```text
acio-hackathon-mirro/
├── server.js                 # Express + WS + MySQL startup entrypoint
├── sql/schema.sql            # 17 MySQL tables + 4 seeded templates
├── src/                      # Config, constants, database, middleware, utils, 14 modules
├── public/                   # HTML pages, CSS, Canvas 2D + Yjs client, vendor bundle
├── tests/                    # Unit, 20 integration suites, RBAC, Playwright E2E, k6 load
├── docs/                     # Complete 16-document technical suite
├── ARCHITECTURE.md           # Concise system architecture summary
├── TEST_REPORT.md            # Live MySQL test report & M6 unit-test addendum
└── README.md                 # Project overview & quick start
```

---

## Complete Documentation

| # | Document | Focus |
| --- | --- | --- |
| — | [ARCHITECTURE.md](./ARCHITECTURE.md) | Concise architecture summary & diagram |
| — | [TEST_REPORT.md](./TEST_REPORT.md) | Verified test results, metrics & commands |
| 01 | [Project Overview](./docs/01-PROJECT-OVERVIEW.md) | Scope, requirements, M1–M6 & Bonus status |
| 02 | [System Architecture](./docs/02-SYSTEM-ARCHITECTURE.md) | Full service topology & 6 Mermaid flowcharts |
| 03 | [Technology Stack](./docs/03-TECHNOLOGY-STACK.md) | Verified dependencies & source mappings |
| 04 | [Database Documentation](./docs/04-DATABASE-DOCUMENTATION.md) | All 17 MySQL tables & Mermaid ERD |
| 05 | [Authentication & Permissions](./docs/05-AUTHENTICATION-AND-PERMISSIONS.md) | Auth, sessions, RBAC matrix & share links |
| 06 | [Canvas Documentation](./docs/06-CANVAS-DOCUMENTATION.md) | Canvas 2D engine, 7 shapes, culling & export |
| 07 | [Realtime CRDT Documentation](./docs/07-REALTIME-CRDT-DOCUMENTATION.md) | Yjs schema, WS protocol, offline sync & Redis |
| 08 | [Persistence & History](./docs/08-PERSISTENCE-AND-HISTORY.md) | Delta log, compaction, restore & 2K metrics |
| 09 | [Comments & Notifications](./docs/09-COMMENTS-AND-NOTIFICATIONS.md) | Threads, `@mentions` & live notifications |
| 10 | [API Documentation](./docs/10-API-DOCUMENTATION.md) | REST, WebSocket & exact Eval API contracts |
| 11 | [Testing Documentation](./docs/11-TESTING-DOCUMENTATION.md) | 191 test cases across 27 files & commands |
| 12 | [Deployment Guide](./docs/12-DEPLOYMENT-GUIDE.md) | Env vars, MySQL setup, TLS Redis & troubleshooting |
| 13 | [User Guide](./docs/13-USER-GUIDE.md) | Dashboard, canvas, comments, history & AI tabs |
| 14 | [Known Limitations](./docs/14-KNOWN-LIMITATIONS.md) | Verified limits, test gaps & roadmap |
| 15 | [Changelog](./docs/15-CHANGELOG.md) | Milestone summary (no git history in workspace) |
| 16 | [Sequence Diagrams](./docs/16-SEQUENCE-DIAGRAMS.md) | Master lifecycle + all 31 UML sequence diagrams |
