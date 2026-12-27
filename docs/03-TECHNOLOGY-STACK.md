# 03 — Technology Stack

Every entry below is verified directly against `package.json`, `server.js`, `src/`, and `public/`.

## 1. Core Stack Summary

| Layer | Technology | Version | Where Used | Why It Is Used |
|---|---|---|---|---|
| Runtime | Node.js (ES Modules) | v22.x (tested on `v22.24.0`) | Backend server & test runner | Native ESM, fast async I/O, built-in `node:test` and `crypto` |
| Backend Framework | Express | `^5.1.0` | `src/app.js`, `src/modules/*/*.routes.js` | Minimal routing, middleware chaining, static file serving |
| Database | MySQL 8+ / MariaDB (`mysql2`) | `^3.14.0` | `src/database/pool.js`, `sql/schema.sql`, `*.model.js` | Relational integrity for RBAC, queryable objects, snapshots, logs, AI jobs |
| Realtime Transport | `ws` (WebSocket) | `^8.18.0` | `src/modules/realtime/realtime.gateway.js` | Low-overhead duplex messaging on the shared HTTP port |
| CRDT Engine | Yjs | `^13.6.27` | `realtime.rooms.js`, `realtime.sync.js`, `public/js/vendor/yjs.min.js` | Conflict-free concurrent editing and binary delta/snapshot encoding |
| Multi-Instance Relay | Redis (`redis` client) | `^5.11.0` | `src/modules/realtime/realtime.pubsub.js` | Optional Pub/Sub relay for cross-instance events & Yjs sync (TLS-ready for Upstash) |
| AI Integration | `@google/genai` | `^2.4.0` | `src/modules/ai/ai.gemini.js` | Interactions API (`ai.interactions.create`) for structured JSON and audio transcription |
| Env Config | `dotenv` | `^17.0.0` | `src/config/env.js` | Loads `.env` variables centrally |
| Frontend Core | Plain HTML5 + CSS3 + Vanilla JS | Native | `public/*.html`, `public/css/*`, `public/js/*` | Fast loading, zero frontend build step, full control over Canvas 2D |
| Canvas Rendering | HTML5 Canvas 2D API (HiDPI) | Native | `public/js/board/renderer.js`, `export.js` | Smooth rendering and viewport culling for 2,000+ objects plus PNG/SVG/PDF export |
| Password & Token Crypto | Node built-in `crypto` | Native | `src/utils/crypto.js` | `scryptSync` salted password hashing, `randomBytes` tokens, SHA-256 token hashing |
| Snapshot Compression | Node built-in `zlib` | Native | `src/modules/history/history.model.js` | Backward-compatible gzip compression for `board_versions` / snapshot blobs |

## 2. Detailed Component Responsibilities

### Frontend
- **No frontend framework (no React/Vue/Angular).** All state lives in plain JS modules under `public/js/board/` and `public/js/components/`.
- **DOM Safety:** All dynamic UI rendering uses `document.createElement` and `textContent` rather than injecting untrusted HTML strings.
- **State Persistence (Client):** `sessionStorage` stores the active session token (`mirro_token`) and dashboard tab selection; `localStorage` stores offline CRDT queues/patches (`mirro_offline_queue:<boardId>`, `mirro_offline_patches:<boardId>`) and dashboard grid/list layout preference.

### Backend
- **Express 5:** Handles page routes, REST API endpoints, JSON parsing (`8mb` limit specifically on `POST /api/boards/:boardId/ai/voice` and `1mb` globally), and centralized error handling (`src/middleware/error.middleware.js`).
- **Low-Memory Configuration:** `package.json` runs `node --max-old-space-size=256 server.js` (`start:lowmem` uses `160`), and `pool.js` caps MySQL connections at `connectionLimit: 5`.
- **SQL Strict Mode:** `src/database/pool.js` enables `STRICT_TRANS_TABLES` per connection so invalid ENUM or truncated values fail loudly even on lenient MariaDB defaults.

### Realtime & Scaling
- **`ws` Gateway:** Shares the Node HTTP server via `noServer: true` upgrade handling for `/ws/boards/:boardId` and `/ws/notifications`.
- **Yjs:** Stores board objects in `Y.Map('objects')` (each object is a nested `Y.Map`) and board metadata (name, background color) in `Y.Map('meta')`.
- **Redis (`redis`):** Completely optional. When `REDIS_URL` is unset, the gateway operates cleanly in single-instance mode. When set, `normalizeRedisUrl` auto-upgrades `.upstash.io` URLs to TLS (`rediss://`), enables TCP keepalive and 30s pings, and caps reconnection backoff.

### AI Facilitator
- **`@google/genai`:** Server-side only (`GEMINI_API_KEY` is never exposed to clients). Default text/structured model is `AI_MODEL` (`gemini-helium`). Voice audio transcription uses a dedicated `v1beta` client with `gemini-3.5-transcribe` when raw audio is uploaded without a browser `SpeechRecognition` transcript.

## 3. Testing Stack

| Tool | Purpose | Relevant Files |
|---|---|---|
| Node built-in `node:test` + `assert/strict` | Unit, integration, security, eval API, and restart/perf tests | `tests/unit/`, `tests/integration/`, `tests/api-rbac.test.js`, `tests/run-all.mjs` |
| Playwright (config present) | Browser E2E tests for M1–M5 | `playwright.config.mjs`, `tests/e2e/*.spec.js` |
| k6 (script present) | Load and concurrency scenarios | `tests/load/mirro-load.js`, `tests/load/run-load.mjs` |

> Note: `playwright` and `k6` are configured as external tools (not listed in `package.json` `dependencies`).

## 4. Source Structure Overview

```text
acio-hackathon-mirro/
├── server.js
├── package.json
├── sql/schema.sql
├── src/
│   ├── app.js
│   ├── config/env.js
│   ├── constants/board.constants.js
│   ├── database/pool.js
│   ├── middleware/
│   ├── utils/
│   └── modules/
│       ├── ai/
│       ├── authentication/
│       ├── boards/
│       ├── comments/
│       ├── eval/
│       ├── health/
│       ├── history/
│       ├── logs/
│       ├── notifications/
│       ├── objects/
│       ├── realtime/
│       ├── sharing/
│       ├── templates/
│       └── workspaces/
├── public/
│   ├── *.html
│   ├── css/
│   └── js/
└── tests/
```

## Related Documentation
- [02-SYSTEM-ARCHITECTURE.md](./02-SYSTEM-ARCHITECTURE.md)
- [04-DATABASE-DOCUMENTATION.md](./04-DATABASE-DOCUMENTATION.md)
- [11-TESTING-DOCUMENTATION.md](./11-TESTING-DOCUMENTATION.md)
- [12-DEPLOYMENT-GUIDE.md](./12-DEPLOYMENT-GUIDE.md)
