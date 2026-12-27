# 14 — Known Limitations

This document distinguishes verified limitations, untested items, and planned improvements honestly.

## 1. Verified Limitations
- **M6 AI Test Coverage Gap:** M1–M5 have full integration and Playwright E2E test suites, whereas M6 AI Facilitator and Bonus features currently have **unit tests only** (`tests/unit/ai-facilitator.test.js`: 10/10 passing). No dedicated M6 DB integration or Playwright E2E spec exists yet.
- **Single-Process AI Worker:** `src/modules/ai/ai.worker.js` runs an in-process bounded async queue (`MAX_CONCURRENCY = 10`). If the Node process crashes mid-job, an in-flight `running` row in `ai_jobs` is not automatically re-queued — it is automatically marked `failed` on server startup (`failStaleAiJobs`) so it does not stay stuck as `running`.
- **Per-Node Presence State:** When running multiple server instances with Redis Pub/Sub, CRDT updates, board events, access changes, and notifications relay across instances, but live cursor/selection presence (`realtime.presence.js`) remains in-memory per gateway node.
- **No Aggregate AI Usage UI Panel:** Per-job latency/tokens appear in the **Recent AI Runs** footer and totals are served by `GET /api/boards/:boardId/ai/usage`, but there is no chart/table screen in the UI for aggregate usage yet.
- **No Native Dockerfile / CI Pipeline:** Deployment is documented as a Node.js service (`npm start`); no `Dockerfile` or `.github/workflows` files exist in the repository.
- **Browser `SpeechRecognition` Compatibility:** Live browser speech-to-text varies by browser (Chromium supports it best). Non-supporting browsers fall back to `MediaRecorder` + server-side `gemini-3.5-transcribe` when HTTPS and `GEMINI_API_KEY` are configured.
- **Connector Semantics:** Connectors store signed `(x, y, w, h)` vectors rather than persistent object-ID endpoint bindings, so moving a connected shape does not auto-reroute existing arrows.
- **Voice Diagram Layout:** Voice-requested sequence diagrams currently render using the tiered left-to-right diagram layout (`buildDiagramMutation`), not a dedicated vertical UML lifeline renderer.
- **Canvas Size Limits:** Very large boards (>2,000 objects) rely on viewport culling and fast-pan LOD; initial full-board JSON export or cold load over slow WAN still scales linearly with object count.

## 2. Untested in Container / Pending Re-Run
- **`tests/api-rbac.test.js` (11 groups):** Requires a separately running `server.js` with `ENABLE_EVAL_HOOKS=true`.
- **Playwright E2E (`tests/e2e/*.spec.js`, 10 specs):** Not executed in container (no browser binary installed).
- **k6 Load Scenarios (`tests/load/mirro-load.js`):** Not executed in container (no `k6` binary installed).
- **3 New Integration Regression Tests (`TEST_REPORT.md`):** `TC_M5_012`, `TC_CLIENT_RT_011`, and `TC_CRDT_012` await a live MySQL re-run after fixes were applied.
- **Multi-Instance Redis E2E:** Redis Pub/Sub TLS connection and unit self-echo filtering were verified, but automated 2-process failover tests are not yet scripted.

## 3. Security Considerations
- Always rotate any API keys, database passwords, or Redis tokens if ever pasted into logs or chat.
- Keep `ENABLE_EVAL_HOOKS=false` outside automated grading runs.
- Serve over HTTPS/WSS in production.
- No server-side rate limiter middleware is currently mounted on auth/AI endpoints beyond the bounded AI worker queue and payload size limits.

## 4. Planned Improvements
- Add `tests/integration/ai-m6-db.test.js` and `tests/e2e/m6-ai.spec.js` for parity with M1–M5.
- Add optional rate limiting on `/api/auth/*` and `/api/boards/:boardId/ai/*`.
- Move ephemeral presence to Redis when scaling horizontally across multiple nodes.
- Add a UI usage breakdown modal backed by `GET /api/boards/:boardId/ai/usage`.
- Add dedicated UML lifeline layout for sequence diagrams.
- Add optional `Dockerfile` and CI test workflow.

## Related Documentation
- [11-TESTING-DOCUMENTATION.md](./11-TESTING-DOCUMENTATION.md)
- [../TEST_REPORT.md](../TEST_REPORT.md)
