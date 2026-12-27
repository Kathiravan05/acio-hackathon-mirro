# 15 — Changelog

> **Note:** Git history (`.git`) is not present in this workspace environment. No commit hashes or unverified dates are fabricated below. Entries summarize actual milestones and verifiable changes present in the repository (`TEST_REPORT.md` records `2026-12-26`).

## Milestone History

### M1 — Authentication, Workspaces, Boards & RBAC
- Implemented user signup/login/logout with salted `scrypt` password hashing and SHA-256 hashed session tokens in MySQL `sessions`.
- Added workspaces (`workspaces`, `workspace_members`), board CRUD (`boards`, `board_members`), and expiring invite links (`share_links`) blocking `owner` escalation.
- Added server-side RBAC middleware (`requireAuth`, `requireBoardRole`, `requireBoardAccess`) using numeric `ROLE_RANK`.
- Added private `user_audit_logs` and board-scoped `activity_logs`.

### M2 — Infinite Canvas & Whiteboard Features
- Implemented HiDPI HTML5 Canvas 2D renderer with pan, zoom, marquee multi-select, drag, resize, rotate, flip, inline text editor, styling toolbar, layers panel, and stacked-object picker.
- Added 7 object types (`sticky`, `rect`, `ellipse`, `halfcircle`, `text`, `connector`, `frame`).
- Added 4 dynamic MySQL-seeded templates (`sprint-retro`, `user-journey`, `system-design`, `brainstorm-ai`).
- Added client-side PNG, SVG, and binary PDF 1.4 export (`public/js/board/export.js`).

### M3 — Realtime Collaboration (Yjs CRDT)
- Added shared `ws` WebSocket gateway (`/ws/boards/:boardId`, `/ws/notifications`) with single-query upgrade auth.
- Implemented lazy per-board `Y.Doc` rooms with field-level `Y.Map` merging, `yjs:ack`, and RBAC checks on every update.
- Added live collaborator presence, cursors, selections, drag/resize transform previews, and live access change/revocation events.
- Added client-side offline queueing/patch persistence in `localStorage` that replays cleanly after fresh `yjs:sync` on reconnect.

### M4 — Persistence, Snapshots, Version History & Performance
- Added incremental `board_updates`, compacted `board_snapshots` (thresholds: `40` updates or `512 KB`), and gzip-compressed `board_versions`.
- Added single-flight `flushRoom` loop to eliminate concurrent flush races.
- Added board restore with automatic pre-restore safety backup and live WS broadcast.
- Optimized 2,000-object cold loads (measured `1,071.5 ms` WS cold load against remote MariaDB in `TEST_REPORT.md`) via sparse `Y.Map` encoding, `cachedSyncState` reuse, merged WS auth query, pool pre-warming, and Canvas viewport culling / fast-pan LOD.

### M5 — Comments, Threads, `@mentions` & Notifications
- Added threaded `board_comments` (root comments, nested replies, cascade delete, resolve/reopen) anchored to objects or canvas coordinates.
- Added `@mention` autocomplete and server-side member validation.
- Added private `notifications` with live `/ws/notifications` delivery, read/read-all endpoints, and topbar bell badges.

### M6 — AI Facilitator & Bonus Features
- Added async Gemini AI Facilitator (`@google/genai` Interactions API) with `ai_jobs` persistence, bounded worker queue, and live WS progress events.
- Implemented core features: **Cluster Stickies** (overlap-safe placement + theme-tinted frames), **Text to Diagram**, and **Board Summary** (optional canvas cards).
- Added token/latency usage tracking and `GET /api/boards/:boardId/ai/usage`.
- Added field-level, synced, multi-user **Undo/Redo** with pre-AI version history backups.
- Added bonus features: **AI Critique My System Design** (pinned comments), **Voice to Sticky Notes / Diagrams** (auto-detects diagram intent + explicit Output type selector + `gemini-3.5-transcribe`), and optional **Redis Pub/Sub** cross-instance relay (with Upstash TLS auto-upgrade & keepalive pings).

### UI & Testing Refinements
- Simplified `/dashboard` into **My Boards** and **Templates** tabs with combined workspace/search toolbar, Grid/List toggle, and clickable cards with **⋯** menu.
- Simplified `/board/:boardId` topbar with **⋯** More menu.
- Added **per-user** AI button locking with live elapsed timer (`AI in progress... (Xs)`) so only the active requester's AI buttons lock while other users stay unlocked; added specific contextual titles and `By You` / `By <Name>` attribution in **Recent AI Runs**, animated progress bar, 3-second polling fallback, and blue **AI** badges in the Activity log.
- Added requester-only AI job cancellation (`POST /api/boards/:boardId/ai/jobs/:jobId/cancel`; `403` for other users), cancellation guards before canvas/comment mutations, and `ai.cancel` activity logging.
- Raised AI worker concurrency (`MAX_CONCURRENCY = 10`), added startup orphan-job cleanup (`failStaleAiJobs`), logged failures server-side via `console.error`, and disabled hidden SDK retries (`retry_codes: []`) with no artificial request timeouts so real API errors (such as `429` quota limits) surface immediately.
- Enabled `STRICT_TRANS_TABLES` per connection in `src/database/pool.js` and `tests/setup/test-db.js`.
- Added bulk `creates` support to `POST /api/boards/:boardId/objects/batch`.
- Added automated evaluation fixture endpoint (`POST /api/eval/session`) gated by `ENABLE_EVAL_HOOKS=true`.

## Related Documentation
- [01-PROJECT-OVERVIEW.md](./01-PROJECT-OVERVIEW.md)
- [11-TESTING-DOCUMENTATION.md](./11-TESTING-DOCUMENTATION.md)
- [../TEST_REPORT.md](../TEST_REPORT.md)
