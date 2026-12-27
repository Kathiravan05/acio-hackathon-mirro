# 12 — Deployment Guide

## 1. Prerequisites
- **Node.js:** v20+ recommended (verified on `v22.24.0`).
- **Database:** MySQL 8+ or MariaDB 10.6+ / 11.x.
- **Optional — Redis:** Required only if running multiple server instances or testing Redis Pub/Sub (Upstash TLS supported).
- **Optional — Gemini API Key:** Required to run M6 AI Facilitator and Bonus AI features (`cluster`, `diagram`, `summarize`, `critique`, `voice`).

## 2. Repository Setup & Install

```bash
cd acio-hackathon-mirro
npm install
```

No frontend build step is required — `public/` assets are served directly by Express.

## 3. Environment Configuration
Create `.env` inside `acio-hackathon-mirro/` (use `.env.example` as a reference; **never commit real credentials**):

```env
PORT=3000
IP=::

DB_HOST=localhost
DB_PORT=3306
DB_USER=your_db_user
DB_PASSWORD=your_db_password
DB_NAME=mirro

# Set true ONLY when running automated evaluation suites
ENABLE_EVAL_HOOKS=false

# Server-side AI Facilitator (never exposed to browser)
GEMINI_API_KEY=your_gemini_api_key
AI_MODEL=gemini-helium
AI_MAX_OBJECTS=250

# Optional: Redis Pub/Sub for multi-instance realtime scaling
REDIS_URL=
REDIS_CHANNEL_PREFIX=mirro:rt
```

> **Upstash Redis TLS note:** Always use `rediss://...` (TLS) for Upstash cloud URLs. `src/modules/realtime/realtime.pubsub.js` also auto-upgrades `.upstash.io` URLs to `rediss://` and strips accidental `redis-cli` command prefixes.

## 4. Database Setup
Create the database and import `sql/schema.sql` (safe to re-run — uses `CREATE TABLE IF NOT EXISTS` and `ON DUPLICATE KEY UPDATE` for templates):

```bash
mysql -u your_db_user -p mirro < sql/schema.sql
```

## 5. Starting the Server
- **Standard (256 MB V8 heap cap):**
  ```bash
  npm start
  ```
- **Low-memory hosting (160 MB V8 heap cap):**
  ```bash
  npm run start:lowmem
  ```

Expected startup logs:
- `Mirro running on http://localhost:3000 (HTTP + WS bound to ::)`
- `MySQL connected -> db="mirro" host="..."`
- *(If `REDIS_URL` is set)* `Redis pub/sub connected -> channel="mirro:rt:events" instance="..." (TLS)`

## 6. Production Hosting Checklist
1. Terminate HTTPS / WSS (`wss://`) at your reverse proxy or cloud platform (required for microphone access in the Voice tab and secure sessions).
2. Ensure the proxy supports WebSocket upgrades on `/ws/boards/:boardId` and `/ws/notifications`.
3. Configure `GET /api/health` as your health check endpoint.
4. Keep `ENABLE_EVAL_HOOKS=false` unless actively running automated grading.
5. Do not include a `Dockerfile` claim — no `Dockerfile` is currently included in the repository; deploy as a standard Node.js service (`npm start`).

## 7. Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| `EADDRINUSE: address already in use :::3000` | Another `node server.js` process is running | Stop the previous process or change `PORT` |
| `Redis pub error: Socket closed unexpectedly` | Plaintext `redis://` used against a TLS-only host (e.g. Upstash) | Use `rediss://` in `REDIS_URL` and restart |
| `Eval hooks are disabled.` (`403`) | `ENABLE_EVAL_HOOKS` is not `'true'` | Set `ENABLE_EVAL_HOOKS=true` only during evaluation |
| Voice microphone blocked | Non-HTTPS origin (outside `localhost`) or denied permission | Serve over HTTPS or type/paste transcript manually |
| AI jobs fail immediately | Missing or invalid `GEMINI_API_KEY` | Set valid key in server `.env` and restart |

## Related Documentation
- [03-TECHNOLOGY-STACK.md](./03-TECHNOLOGY-STACK.md)
- [10-API-DOCUMENTATION.md](./10-API-DOCUMENTATION.md)
- [14-KNOWN-LIMITATIONS.md](./14-KNOWN-LIMITATIONS.md)
