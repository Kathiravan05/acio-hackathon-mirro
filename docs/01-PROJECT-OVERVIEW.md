# 01 — Project Overview

## 1. Project Title
**Mirro** — A Real-Time Collaborative Whiteboard with an AI Facilitator.

## 2. Introduction
Mirro is a browser-based, multi-user collaborative whiteboard built with plain HTML5, CSS3, Vanilla JavaScript (HiDPI Canvas 2D), Express 5 (ES modules), WebSockets (`ws`), Yjs CRDT, MySQL 8+ / MariaDB, optional Redis Pub/Sub, and Google Gemini via the `@google/genai` Interactions API.

It enables teams to brainstorm with sticky notes, draw system architecture diagrams, collaborate live with zero lost edits, work temporarily offline, restore past board versions, discuss via threaded `@mention` comments, and synthesize ideas with an undoable AI Facilitator.

## 3. Problem Statement
Distributed product and engineering teams often struggle with:
- Static diagrams and documents that fall out of sync during live meetings.
- Overwritten edits when multiple people modify the same board simultaneously.
- Lost work when a user briefly disconnects from the network.
- Unclear access control when sharing boards with editors, reviewers, and read-only guests.
- Cluttered brainstorming boards that take too long to group, summarize, or turn into diagrams.

## 4. Motivation & Objectives
- Provide a fast, dependency-light collaborative canvas without heavy frontend framework overhead.
- Guarantee conflict-free concurrent editing across browsers using Yjs CRDT state synchronization.
- Enforce every permission check strictly on the server (never trusting client UI state alone).
- Support large boards (2,000 objects) with smooth panning and sub-2-second cold loads via compacted snapshots.
- Integrate practical, asynchronous, synced, and undoable AI facilitation directly into the whiteboard workflow.

## 5. Target Audience
- Software engineering teams running system design reviews and architecture sessions.
- Product and UX teams mapping user journeys and brainstorming features.
- Agile teams facilitating sprint retrospectives and action-item tracking.
- Evaluators and reviewers auditing realtime sync, RBAC, and persistence guarantees.

## 6. Scope of the Project
- **In scope:** User accounts, workspaces, boards, role-based sharing and invite links, infinite 2D canvas, 7 object types, Yjs CRDT realtime sync, presence/cursors, offline queueing and merge, MySQL incremental updates + snapshot compaction, version history & restore, threaded comments with `@mentions` and live notifications, export to PNG/SVG/PDF, async AI Facilitator (cluster, diagram, summarize), bonus AI critique and voice-to-board, optional Redis Pub/Sub scaling, and automated evaluation endpoints (`ENABLE_EVAL_HOOKS=true`).
- **Out of scope:** Billing/subscriptions, SSO/OAuth providers, email delivery for invites/notifications, mobile native apps, and multi-region active-active MySQL replication.

## 7. Functional Requirements

| Area | Requirement Summary | Status |
|---|---|---|
| M1 Auth & Permissions | Signup, login, logout, hashed sessions, workspaces, boards, invite links, 4 board roles enforced server-side | IMPLEMENTED |
| M2 Infinite Canvas | Pan, zoom, 7 object types, multi-select, drag, resize, rotate, flip, formatting, layers, undo/redo, templates, PNG/SVG/PDF export | IMPLEMENTED |
| M3 Realtime CRDT | Live Yjs sync over WebSocket, concurrent edits, conflict-free merging, live cursors, presence, offline queue & reconnect | IMPLEMENTED |
| M4 Persistence & History | Incremental updates, snapshot compaction, board recovery across restarts, named/auto version history & restore, 2,000-object perf | IMPLEMENTED |
| M5 Comments & Notifications | Threaded comments, replies, resolve/reopen, `@mentions`, live private notifications | IMPLEMENTED |
| M6 AI Facilitator | Async Cluster Stickies, Text-to-Diagram, Board Summary with live progress, timer, synced Undo/Redo, and usage logging | IMPLEMENTED |
| Bonus Features | AI Critique My System Design (pinned comments), Voice to Sticky Notes/Diagrams (auto-intent), Redis Pub/Sub relay | IMPLEMENTED |
| Automated Eval Hooks | `POST /api/eval/session` gated by `ENABLE_EVAL_HOOKS=true` plus CRDT-backed object REST endpoints | IMPLEMENTED |

## 8. Non-Functional Requirements
- **Consistency:** Eventual consistency via Yjs CRDT with deterministic server-side field sanitization.
- **Security:** Server-side RBAC on every REST route and WebSocket frame, `scrypt` password hashing, SHA-256 hashed session tokens, parameterized MySQL queries, and DOM-safe `textContent` rendering (no `innerHTML` with user or AI text).
- **Performance:** Cold board loads under 2,000 ms for 2,000-object boards; measured `1,071.5 ms` WS cold load against remote MariaDB in `TEST_REPORT.md`.
- **Reliability:** Graceful MySQL reconnection checks, single-flight room flushes, offline client mutation persistence in `localStorage`, and pre-AI version history backups.
- **Low Memory Footprint:** Express server configured with `--max-old-space-size=256`, lazy in-memory Yjs rooms evicted when idle, and a bounded MySQL connection pool (`connectionLimit: 5`).

## 9. Module Implementation Status

| Module | Description | Implementation Status | Automated Test Coverage |
|---|---|---|---|
| **M1** | Auth, workspaces, boards, RBAC, share links | IMPLEMENTED | Integration + Security + E2E |
| **M2** | Infinite canvas, 7 objects, styling, export, templates | IMPLEMENTED | Integration + E2E |
| **M3** | Yjs CRDT, WebSocket gateway, presence, offline sync | IMPLEMENTED | Integration + E2E |
| **M4** | MySQL snapshots, updates, compaction, version history, 2K perf | IMPLEMENTED | Integration + Restart/Perf + E2E + Load script |
| **M5** | Comments, threads, `@mentions`, notifications | IMPLEMENTED | Integration + E2E |
| **M6** | AI Cluster, Diagram, Summary, async jobs, Undo/Redo, usage API | IMPLEMENTED | Unit tests only (`tests/unit/ai-facilitator.test.js`) |
| **Bonus** | AI Design Critique, Voice-to-Board, Redis Pub/Sub | IMPLEMENTED | Unit tests only (`TC_AI_008`, `TC_AI_009`, `TC_RT_PUBSUB_001`) |

> Note: Although initial project planning treated M6 as future work, M6 and three bonus features are implemented in the codebase. See [14-KNOWN-LIMITATIONS.md](./14-KNOWN-LIMITATIONS.md) for current gaps (such as missing M6 DB/E2E test suites).

## 10. Project Benefits & Future Enhancements
- **Benefits:** Instant browser-based collaboration, zero framework build bloat, safe server-enforced access control, resilient offline/restart behavior, and practical undoable AI assistance.
- **Future Enhancements:** Add M6 DB integration and Playwright E2E tests, add an AI usage analytics UI panel, support email notifications, add optional Dockerfile/CI workflows, and evaluate horizontal scaling tests under multi-instance deployments.

## Related Documentation
- [02-SYSTEM-ARCHITECTURE.md](./02-SYSTEM-ARCHITECTURE.md)
- [03-TECHNOLOGY-STACK.md](./03-TECHNOLOGY-STACK.md)
- [14-KNOWN-LIMITATIONS.md](./14-KNOWN-LIMITATIONS.md)
- [../TEST_REPORT.md](../TEST_REPORT.md)
