# 10 — API Documentation

## 1. Conventions
- **Base URL:** `http://localhost:3000` (configurable via `PORT`).
- **Authentication:** `Authorization: Bearer <token>` header on all protected routes.
- **Content-Type:** `application/json` (global limit `1mb`; `8mb` specifically on `POST /api/boards/:boardId/ai/voice`).
- **Errors:** Standard HTTP codes (`400`, `401`, `403`, `404`, `409`, `500`) returning `{ "error": "Human-readable message" }`.

## 2. Evaluation API Contracts (CRDT-Backed)
Gated by `ENABLE_EVAL_HOOKS=true` (returns `403` otherwise):

| API ID | Method | Path | Auth / Role | Response |
|---|---|---|---|---|
| API-EVAL-01 | `POST` | `/api/eval/session` | Env flag `ENABLE_EVAL_HOOKS=true` | `201`: `{ board_id, owner_token, editor_token, commenter_token, viewer_token }` |
| API-OBJ-01 | `GET` | `/api/boards/:boardId/objects` | Bearer / `viewer`+ | `200`: `{ objects: [{ id, type, x, y, w, h, text, ... }] }` |
| API-OBJ-02 | `POST` | `/api/boards/:boardId/objects` | Bearer / `editor`+ | `201`: `{ id, object }` |
| API-OBJ-04 | `PATCH` | `/api/boards/:boardId/objects/:id` | Bearer / `editor`+ | `200`: `{ ok: true, object }` |

**CRDT Integration:** `POST`, `PATCH`, `DELETE`, and `POST .../batch` write to MySQL `board_objects` and immediately call `defaultRoomManager.applyRestMutation(boardId, ...)`, applying the change inside the board's live **Yjs CRDT** document (`origin: 'rest-sync'`) and broadcasting `yjs:update` to every connected browser (and Redis Pub/Sub if enabled).

## 3. Complete Endpoint Reference

### 3.1 Health (`src/modules/health/health.routes.js`)
| API ID | Method | Path | Auth | Notes |
|---|---|---|---|---|
| API-HLT-01 | `GET` | `/api/health` | Public | Server health check |

### 3.2 Authentication (`src/modules/authentication/*`)
| API ID | Method | Path | Auth | Body / Response |
|---|---|---|---|---|
| API-AUTH-01 | `POST` | `/api/auth/register` (alias `/api/auth/signup`) | Public | `{ name, email, password }` -> `201 { token, user }` |
| API-AUTH-02 | `POST` | `/api/auth/login` | Public | `{ email, password }` -> `200 { token, user }` |
| API-AUTH-03 | `POST` | `/api/auth/logout` | Bearer | Invalidates session hash in `sessions` |
| API-AUTH-04 | `GET` | `/api/auth/me` | Bearer | Returns `{ user }` |

### 3.3 Workspaces (`src/modules/workspaces/*`)
| API ID | Method | Path | Auth | Body / Notes |
|---|---|---|---|---|
| API-WS-01 | `GET` | `/api/workspaces` | Bearer | Lists user's workspaces |
| API-WS-02 | `POST` | `/api/workspaces` | Bearer | `{ name }` creates workspace + owner membership |
| API-WS-03 | `PATCH` | `/api/workspaces/:workspaceId` | Bearer (owner) | `{ name }` renames workspace |
| API-WS-04 | `DELETE` | `/api/workspaces/:workspaceId` | Bearer (owner) | Deletes workspace (`boards.workspace_id` set to `NULL`) |

### 3.4 Templates & Boards (`src/modules/templates/*`, `src/modules/boards/*`)
| API ID | Method | Path | Auth / Role | Body / Notes |
|---|---|---|---|---|
| API-TPL-01 | `GET` | `/api/templates` | Bearer | Lists active templates from MySQL `templates` |
| API-BRD-01 | `GET` | `/api/boards` | Bearer | Lists owned & shared boards with object counts |
| API-BRD-02 | `POST` | `/api/boards` | Bearer | `{ name, workspaceId?, templateId? }` |
| API-BRD-03 | `PATCH` | `/api/boards/:boardId` | `owner` | Rename or move workspace |
| API-BRD-04 | `PATCH` | `/api/boards/:boardId/background` | `editor`+ | `{ bgColor }` (syncs via CRDT `meta.bgColor`) |
| API-BRD-05 | `DELETE` | `/api/boards/:boardId` | `owner` | Cascades board data in MySQL |

### 3.5 Board Objects (`src/modules/objects/*`)
| API ID | Method | Path | Auth / Role | Body / Notes |
|---|---|---|---|---|
| API-OBJ-01 | `GET` | `/api/boards/:boardId/objects` | `viewer`+ | `{ objects: [...] }` |
| API-OBJ-02 | `POST` | `/api/boards/:boardId/objects` | `editor`+ | `{ type, x, y, w, h, text, color, ... }` -> `201 { id, object }` |
| API-OBJ-03 | `POST` | `/api/boards/:boardId/objects/batch` | `editor`+ | `{ creates?, updates?, deleteIds? }` transactional (max 500 creates; `409` on cross-board ID conflict) |
| API-OBJ-04 | `PATCH` | `/api/boards/:boardId/objects/:id` | `editor`+ | Partial field update -> `200 { ok: true, object }` |
| API-OBJ-05 | `DELETE` | `/api/boards/:boardId/objects/:id` | `editor`+ | Deletes object & broadcasts deletion via CRDT |

### 3.6 Sharing & Invite Links (`src/modules/sharing/*`)
| API ID | Method | Path | Auth / Role | Body / Notes |
|---|---|---|---|---|
| API-SHR-01 | `GET` | `/api/boards/:boardId/access` | `viewer`+ | Lists members & share links |
| API-SHR-02 | `POST` | `/api/boards/:boardId/members` | `owner` | `{ email, role }` (`editor`/`commenter`/`viewer`) |
| API-SHR-03 | `DELETE` | `/api/boards/:boardId/members/:userId` | `owner` | Removes member & revokes active WS live |
| API-SHR-04 | `POST` | `/api/boards/:boardId/share-links` | `owner` | Creates expiring link (`shareLink.token`) |
| API-SHR-05 | `PATCH` | `/api/boards/:boardId/share-links/:token` | `owner` | Updates role or expiry |
| API-SHR-06 | `DELETE` | `/api/boards/:boardId/share-links/:token` | `owner` | Revokes share link |
| API-SHR-07 | `GET` | `/api/share/:token` | Public | Safe preview of board name & role |
| API-SHR-08 | `POST` | `/api/share/:token/join` | Bearer | Joins board using valid unexpired link |

### 3.7 History, Logs & Notifications
| API ID | Method | Path | Auth / Role | Notes |
|---|---|---|---|---|
| API-HIS-01 | `GET` | `/api/boards/:boardId/versions` | `viewer`+ | Metadata list (no raw blobs) |
| API-HIS-02 | `POST` | `/api/boards/:boardId/versions` | `editor`+ | Save named snapshot (`label`) |
| API-HIS-03 | `POST` | `/api/boards/:boardId/versions/:versionId/restore` | `editor`+ | Safety backup + atomic restore + live WS sync |
| API-HIS-04 | `POST` | `/api/boards/:boardId/compact` | `owner` | Force snapshot compaction |
| API-LOG-01 | `GET` | `/api/boards/:boardId/logs` | `viewer`+ | Board activity feed |
| API-LOG-02 | `GET` | `/api/audit-logs` | Bearer | Private user audit logs |
| API-NTF-01 | `GET` | `/api/notifications` | Bearer | Private notifications + unread count |
| API-NTF-02 | `POST` | `/api/notifications/read-all` | Bearer | Mark all read |
| API-NTF-03 | `POST` | `/api/notifications/:notificationId/read` | Bearer | Mark one read |

### 3.8 Comments (`src/modules/comments/*`)
| API ID | Method | Path | Auth / Role | Notes |
|---|---|---|---|---|
| API-CMT-01 | `GET` | `/api/boards/:boardId/comments` | `viewer`+ | Lists threads and replies |
| API-CMT-02 | `POST` | `/api/boards/:boardId/comments` | `commenter`+ | `{ body, parentId?, objectId?, anchorX?, anchorY? }` |
| API-CMT-03 | `PATCH` | `/api/boards/:boardId/comments/:commentId` | `commenter`+ | Author/owner edits comment text |
| API-CMT-04 | `PATCH` | `/api/boards/:boardId/comments/:commentId/resolve` | `commenter`+ | `{ isResolved }` toggles thread resolution |
| API-CMT-05 | `DELETE` | `/api/boards/:boardId/comments/:commentId` | `commenter`+ | Deletes reply or cascades root thread |

### 3.9 AI Facilitator & Bonus AI (`src/modules/ai/*`)
| API ID | Method | Path | Auth / Role | Notes |
|---|---|---|---|---|
| API-AI-01 | `GET` | `/api/boards/:boardId/ai/jobs` | `viewer`+ | Lists recent AI runs for board |
| API-AI-02 | `GET` | `/api/boards/:boardId/ai/usage` | `viewer`+ | Aggregated token, run, and latency metrics |
| API-AI-03 | `GET` | `/api/boards/:boardId/ai/jobs/:jobId` | `viewer`+ | Single job status & result |
| API-AI-04 | `POST` | `/api/boards/:boardId/ai/cluster` | `editor`+ | `202` async; `{ objectIds, instructions? }` (min 2 unique stickies; overlap-safe placement) |
| API-AI-05 | `POST` | `/api/boards/:boardId/ai/diagram` | `editor`+ | `202` async; `{ prompt, originX?, originY? }` |
| API-AI-06 | `POST` | `/api/boards/:boardId/ai/summarize` | `viewer`+ | `202` async; `{ focus?, addToCanvas? }` (`addToCanvas` requires `editor`+) |
| API-AI-07 | `POST` | `/api/boards/:boardId/ai/critique` | `commenter`+ | `202` async; `{ focus? }`; pins critique comments |
| API-AI-08 | `POST` | `/api/boards/:boardId/ai/voice` | `editor`+ | `202` async (`8mb` JSON limit); `{ transcript?, audioBase64?, mimeType?, instructions?, mode? }` (`auto`/`diagram`/`sticky`) |
| API-AI-09 | `POST` | `/api/boards/:boardId/ai/jobs/:jobId/undo` | `commenter`+ | Service enforces `editor`+ for canvas edits, `commenter`+ for critique; `409` if already undone |
| API-AI-10 | `POST` | `/api/boards/:boardId/ai/jobs/:jobId/redo` | `commenter`+ | Re-applies previously undone AI edit; `409` if not undone |
| API-AI-11 | `POST` | `/api/boards/:boardId/ai/jobs/:jobId/cancel` | `viewer`+ | Cancels a `queued` or `running` job; strictly requester-only (`403` for other users, `404` if missing, `409` if already finished) |

## 4. WebSocket Endpoints
- `/ws/boards/:boardId` — Realtime Yjs sync, presence, cursors, comment events, AI progress, access updates.
- `/ws/notifications` — Private per-user live notification stream.

## Related Documentation
- [05-AUTHENTICATION-AND-PERMISSIONS.md](./05-AUTHENTICATION-AND-PERMISSIONS.md)
- [07-REALTIME-CRDT-DOCUMENTATION.md](./07-REALTIME-CRDT-DOCUMENTATION.md)
- [16-SEQUENCE-DIAGRAMS.md](./16-SEQUENCE-DIAGRAMS.md) (SD-29 to SD-31)
