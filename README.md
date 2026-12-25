# Mirro — Realtime Collaborative Whiteboard with AI Facilitator

Mirro is an infinite collaborative whiteboard built for retrospectives, brainstorms, and system design sessions. It combines a viewport-culled HTML5 Canvas 2D engine, a server-authoritative **Yjs CRDT** WebSocket sync server, snapshot + WAL persistence, server-enforced RBAC, offline IndexedDB merging, and an asynchronous **Gemini AI Facilitator**.

## Quick Setup

1. Install dependencies:
   ```bash
   npm install
   ```
2. Copy environment variables (never commit `.env`):
   ```bash
   cp .env.example .env
   ```
   Fill in `GEMINI_API_KEY` (and set `ENABLE_EVAL_HOOKS=true` when running automated tests).
3. Start development server (serves client + REST API + WebSocket `/ws` on port `3000`):
   ```bash
   npm run dev
   ```
4. Build and run production server:
   ```bash
   npm run build
   npm start
   ```

## Environment Variables (`.env.example`)

| Variable | Required | Default | Purpose |
| --- | --- | --- | --- |
| `GEMINI_API_KEY` | Yes (for AI) | — | Server-side Gemini API key (never exposed to browser) |
| `APP_URL` | No | `http://localhost:3000` | Public deployment URL |
| `ENABLE_EVAL_HOOKS` | No | `false` | Set `"true"` to enable `POST /api/eval/session` |
| `REDIS_URL` | No | `""` | Optional Redis connection URL for multi-instance pub/sub scaling |
| `DATA_DIR` | No | `./data` | Directory for persistent metadata, `snapshot.yjs`, and `updates.wal` |

## Test Logins & Incognito Access

- **Browser / Incognito:** Open the live app URL and click **Create Account** (any email + 6+ char password). New accounts immediately receive starter **Sprint Retrospective** and **Distributed System Architecture** boards so the canvas is ready to test right away. No pre-seeded hardcoded passwords are stored in the repository.
- **Automated Evaluation Hook (`ENABLE_EVAL_HOOKS=true`):**
  Call `POST /api/eval/session` to dynamically create a fresh board with 4 scoped test users and receive:
  ```json
  {
    "board_id": "brd_...",
    "owner_token": "...",
    "editor_token": "...",
    "commenter_token": "...",
    "viewer_token": "..."
  }
  ```

## Required Endpoints (Exact Contract)

All board object routes require `Authorization: Bearer <token>` and flow through the live Yjs CRDT room so open browsers receive updates immediately:

| Method & Path | Minimum Role | Request / Response |
| --- | --- | --- |
| `POST /api/eval/session` | Env flag (`ENABLE_EVAL_HOOKS=true`) | Returns `{ board_id, owner_token, editor_token, commenter_token, viewer_token }` |
| `GET /api/boards/{board_id}/objects` | `viewer` | Returns `{ objects: [{ id, type, x, y, w, h, text, ... }], loadMs }` |
| `POST /api/boards/{board_id}/objects` | `editor` | Body: `{ type: "sticky\|rect\|ellipse\|text\|connector\|frame", x, y, w, h, text }`. Returns `{ id, object }` |
| `PATCH /api/boards/{board_id}/objects/{id}` | `editor` | Body: partial fields to update. Returns `{ id, object }` |
| `DELETE /api/boards/{board_id}/objects/{id}` | `editor` | Deletes object inside the CRDT. Returns `{ ok: true, id }` |

Additional routes: `/api/auth/*`, `/api/workspaces`, `/api/boards/*`, `/api/share/:token`, `/api/boards/:boardId/versions/*`, `/api/boards/:boardId/compact`, `/api/boards/:boardId/comments/*`, `/api/notifications/*`, `/api/boards/:boardId/ai/*`, `/api/boards/:boardId/benchmark`, and `/api/health`.

## Feature Status

| Req | Feature | Status | Notes |
| --- | --- | --- | --- |
| M1 | Workspaces, auth, 4 roles (`owner`, `editor`, `commenter`, `viewer`), share links | Done | Enforced server-side on REST and WebSocket Yjs writes |
| M2 | Infinite pan/zoom canvas; sticky, rect, ellipse, text, connector, frame; move, resize, per-user undo/redo | Done | HTML5 Canvas 2D + `Y.UndoManager` |
| M3 | Realtime CRDT sync, live cursors/names, 10+ concurrent editors, offline reconnect merge | Done | Yjs over `/ws` + browser IndexedDB offline cache |
| M4 | Snapshot compaction, version history with live restore, 2,000-object load < 2s | Done | `snapshot.yjs` + `updates.wal` + `+2,000 Benchmark` button |
| M5 | Threaded comments, `@mentions`, live notifications | Done | Inline `@` autocomplete + WS notification push |
| M6 | AI Facilitator: (a) cluster stickies, (b) text-to-diagram, (c) summary + action items | Done | Async `202` jobs with progress, CRDT-synced, collaborative undo |
| G1 | Export PNG, SVG, PDF + templates (Retro, User Journey, Architecture) | Done | Client-side exporters via Canvas 2D & `jspdf` |
| G2 | Smooth panning at 2,000 objects | Done | Viewport culling + zoom level-of-detail text skipping |
| Bonus | Voice to sticky notes | Done | Web Speech API + Gemini note structuring |
| Bonus | AI "critique my system design" leaving comments | Done | Posts threaded review comments attached to canvas nodes |
| Bonus | Multi-instance scaling via Redis pub/sub | Done | Enabled automatically when `REDIS_URL` is configured |

## Security Hygiene

- No API keys, passwords, or session tokens are hardcoded or committed (`.gitignore` excludes `.env*` and `data/`).
- Passwords use per-user salted `scrypt` hashing (`server/auth.ts`); Bearer tokens are SHA-256 hashed at rest.
- File paths for board snapshots and versions are validated with strict ID allowlists and `path.resolve` boundary checks (`server/storage.ts`).
- `GEMINI_API_KEY` is used strictly server-side (`server/aiWorker.ts`).

## AI Usage Log

| Feature / Endpoint | Model & API | How Output Is Used | Undoable? |
| --- | --- | --- | --- |
| Cluster Sticky Notes (`POST /api/boards/:id/ai/cluster`) | `gemini-helium` (`ai.interactions.create`, structured JSON) | Groups sticky IDs into 2–6 theme frames and arranges stickies in one atomic CRDT transaction | Yes (`undoSnapshot` reverts created frames & prior positions/colors) |
| Text to Diagram (`POST /api/boards/:id/ai/diagram`) | `gemini-helium` (`ai.interactions.create`, structured JSON) | Generates layered editable shapes + connectors in one atomic CRDT transaction | Yes (`undoSnapshot` deletes created nodes/connectors/frame) |
| Board Summary (`POST /api/boards/:id/ai/summary`) | `gemini-helium` (`ai.interactions.create`, structured JSON) | Produces headline, overview, themes, decisions, and prioritized action items; optionally adds canvas card | Yes (canvas card removed on undo) |
| Design Critique (`POST /api/boards/:id/ai/critique`) | `gemini-helium` (`ai.interactions.create`, structured JSON) | Attaches targeted architecture critique comment threads to existing canvas object IDs | Yes (`createdCommentIds` removed on undo) |
| Voice to Stickies (`POST /api/boards/:id/ai/voice`) | `gemini-helium` (`ai.interactions.create`, structured JSON) | Splits voice transcript into concise categorized sticky notes in one CRDT transaction | Yes (`undoSnapshot` deletes created stickies) |

All AI calls use `store: false` and propagate real upstream errors without mock fallbacks.
