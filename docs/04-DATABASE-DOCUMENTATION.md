# 04 — Database Documentation

## 1. Overview
Mirro uses **MySQL 8+ / MariaDB** defined in a single idempotent schema file: `sql/schema.sql`.
Timestamps in most newer tables (`sessions.expires_at`, `share_links.expires_at`, `activity_logs.created_at`, `user_audit_logs.created_at`, `board_snapshots.updated_at`, `board_updates.created_at`, `board_versions.created_at`, `board_comments.created_at/updated_at/resolved_at`, `notifications.created_at`, `ai_jobs.created_at/updated_at/completed_at`) use **Unix epoch milliseconds (`BIGINT`)** to stay timezone-safe across servers.

The schema contains **17 tables** (no unimplemented tables exist).

## 2. Entity Relationship Diagram

```mermaid
erDiagram
    users ||--o{ sessions : has
    users ||--o{ workspaces : owns
    users ||--o{ workspace_members : joins
    workspaces ||--o{ workspace_members : contains
    users ||--o{ boards : owns
    workspaces ||--o{ boards : groups
    boards ||--o{ board_members : has
    users ||--o{ board_members : accesses
    boards ||--o{ board_objects : stores
    boards ||--o{ share_links : shares
    users ||--o{ share_links : creates
    boards ||--o{ activity_logs : records
    users ||--o{ activity_logs : triggers
    users ||--o{ user_audit_logs : audits
    boards ||--o{ user_audit_logs : references
    boards ||--o| board_snapshots : snapshots
    boards ||--o{ board_updates : logs
    boards ||--o{ board_versions : versions
    users ||--o{ board_versions : saves
    boards ||--o{ board_comments : hosts
    board_comments ||--o{ board_comments : replies
    board_objects ||--o{ board_comments : anchors
    users ||--o{ board_comments : writes
    users ||--o{ notifications : receives
    boards ||--o{ notifications : relates
    board_comments ||--o{ notifications : mentions
    boards ||--o{ ai_jobs : runs
    users ||--o{ ai_jobs : requests
```

> `templates` is a standalone lookup table seeded via `INSERT ... ON DUPLICATE KEY UPDATE` inside `sql/schema.sql`.

## 3. Complete Table Reference

### 3.1 `users`
| Column | Type | Constraints | Notes |
|---|---|---|---|
| `id` | `VARCHAR(64)` | PK | Prefixed ID (`u_...`) |
| `name` | `VARCHAR(120)` | NOT NULL | Display name |
| `email` | `VARCHAR(190)` | NOT NULL, UNIQUE | Lowercased login email |
| `color` | `VARCHAR(20)` | NOT NULL, DEFAULT `'#2563EB'` | Avatar/cursor color |
| `password_hash` | `VARCHAR(255)` | NOT NULL | Salted `scrypt` hash |
| `created_at` | `TIMESTAMP` | NOT NULL, DEFAULT CURRENT_TIMESTAMP | Account creation time |

### 3.2 `sessions`
| Column | Type | Constraints | Notes |
|---|---|---|---|
| `token_hash` | `VARCHAR(64)` | PK | SHA-256 hash of raw Bearer token |
| `user_id` | `VARCHAR(64)` | NOT NULL, FK -> `users(id)` ON DELETE CASCADE | Session owner |
| `expires_at` | `BIGINT` | NOT NULL | Unix ms (7 days from creation) |
| `created_at` | `TIMESTAMP` | NOT NULL, DEFAULT CURRENT_TIMESTAMP | Creation time |

### 3.3 `workspaces`
| Column | Type | Constraints | Notes |
|---|---|---|---|
| `id` | `VARCHAR(64)` | PK | Workspace ID |
| `name` | `VARCHAR(120)` | NOT NULL | Workspace name |
| `owner_id` | `VARCHAR(64)` | NOT NULL, FK -> `users(id)` ON DELETE CASCADE | Owner |
| `created_at` | `TIMESTAMP` | NOT NULL, DEFAULT CURRENT_TIMESTAMP | Creation time |

### 3.4 `workspace_members`
| Column | Type | Constraints | Notes |
|---|---|---|---|
| `workspace_id` | `VARCHAR(64)` | PK part 1, FK -> `workspaces(id)` ON DELETE CASCADE | Workspace |
| `user_id` | `VARCHAR(64)` | PK part 2, FK -> `users(id)` ON DELETE CASCADE | Member |
| `role` | `ENUM('owner','member')` | NOT NULL, DEFAULT `'member'` | Workspace role |

### 3.5 `boards`
| Column | Type | Constraints | Notes |
|---|---|---|---|
| `id` | `VARCHAR(64)` | PK | Board ID |
| `name` | `VARCHAR(120)` | NOT NULL | Board title |
| `owner_id` | `VARCHAR(64)` | NOT NULL, FK -> `users(id)` ON DELETE CASCADE | Board owner |
| `workspace_id` | `VARCHAR(64)` | NULL, FK -> `workspaces(id)` ON DELETE SET NULL | Optional workspace |
| `bg_color` | `VARCHAR(32)` | NOT NULL, DEFAULT `'#F8FAFC'` | Canvas background hex |
| `created_at` | `TIMESTAMP` | NOT NULL, DEFAULT CURRENT_TIMESTAMP | Created time |
| `updated_at` | `TIMESTAMP` | NOT NULL, ON UPDATE CURRENT_TIMESTAMP | Last modified time |

### 3.6 `board_members`
| Column | Type | Constraints | Notes |
|---|---|---|---|
| `board_id` | `VARCHAR(64)` | PK part 1, FK -> `boards(id)` ON DELETE CASCADE | Board |
| `user_id` | `VARCHAR(64)` | PK part 2, FK -> `users(id)` ON DELETE CASCADE | Collaborator |
| `role` | `ENUM('owner','editor','commenter','viewer')` | NOT NULL, DEFAULT `'viewer'` | Board RBAC role |
| `invited_by` | `VARCHAR(64)` | NULL, FK -> `users(id)` ON DELETE SET NULL | Inviter |

### 3.7 `board_objects`
Queryable mirror of every canvas object kept in sync with Yjs rooms and REST CRUD.

| Column | Type | Constraints | Notes |
|---|---|---|---|
| `id` | `VARCHAR(64)` | PK | Object ID |
| `board_id` | `VARCHAR(64)` | NOT NULL, FK -> `boards(id)` ON DELETE CASCADE | Parent board |
| `type` | `VARCHAR(24)` | NOT NULL, DEFAULT `'sticky'` | `sticky`, `rect`, `ellipse`, `halfcircle`, `text`, `connector`, `frame` |
| `x`, `y` | `INT` | NOT NULL, DEFAULT `80` | World coordinates |
| `w`, `h` | `INT` | NOT NULL, DEFAULT `220`, `180` | Dimensions (signed for connectors) |
| `text` | `TEXT` | NOT NULL | Object text (max 5000 chars in validation) |
| `color` | `VARCHAR(32)` | NOT NULL, DEFAULT `'#FEF08A'` | Fill/stroke color |
| `rotation` | `INT` | NOT NULL, DEFAULT `0` | Degrees (0 for connectors) |
| `text_color` | `VARCHAR(32)` | NOT NULL, DEFAULT `'#0F172A'` | Text hex |
| `font_family` | `VARCHAR(32)` | NOT NULL, DEFAULT `'sans'` | `sans`, `serif`, `mono`, `rounded`, `hand` |
| `font_size` | `INT` | NOT NULL, DEFAULT `0` | `0` = auto |
| `is_bold`, `is_italic` | `TINYINT(1)` | NOT NULL, DEFAULT `0` | Font style flags |
| `bg_color` | `VARCHAR(32)` | NOT NULL, DEFAULT `''` | Optional text highlight |
| `flip_x`, `flip_y` | `TINYINT(1)` | NOT NULL, DEFAULT `0` | Mirror flags |
| `text_align`, `text_valign` | `VARCHAR(16)` | NOT NULL, DEFAULT `''` | Alignment overrides |
| `z_index` | `INT` | NOT NULL, DEFAULT `0` | Layer order |
| `created_at`, `updated_at` | `TIMESTAMP` | NOT NULL | Audit timestamps |

- **Index:** `idx_objects_board_z (board_id, z_index)` for fast ordered board loading.

### 3.8 `templates`
Seeded with 4 active templates (`sprint-retro`, `user-journey`, `system-design`, `brainstorm-ai`).

| Column | Type | Constraints | Notes |
|---|---|---|---|
| `id` | `VARCHAR(64)` | PK | Template slug |
| `name` | `VARCHAR(120)` | NOT NULL | Display title |
| `description` | `VARCHAR(255)` | NOT NULL, DEFAULT `''` | Gallery summary |
| `category` | `VARCHAR(80)` | NOT NULL, DEFAULT `'General'` | `Agile`, `Product`, `Engineering`, `Workshop` |
| `objects_json` | `JSON` | NOT NULL | Array of starter objects |
| `is_active` | `TINYINT(1)` | NOT NULL, DEFAULT `1` | Toggle visibility without redeploy |
| `sort_order` | `INT` | NOT NULL, DEFAULT `0` | Display order |
| `created_at` | `TIMESTAMP` | NOT NULL, DEFAULT CURRENT_TIMESTAMP | Created time |

### 3.9 `share_links`
| Column | Type | Constraints | Notes |
|---|---|---|---|
| `token` | `VARCHAR(64)` | PK | Invite link token |
| `board_id` | `VARCHAR(64)` | NOT NULL, FK -> `boards(id)` ON DELETE CASCADE | Target board |
| `role` | `ENUM('editor','commenter','viewer')` | NOT NULL, DEFAULT `'viewer'` | Cannot escalate to `owner` |
| `created_by` | `VARCHAR(64)` | NOT NULL, FK -> `users(id)` ON DELETE CASCADE | Creator |
| `expires_at` | `BIGINT` | NOT NULL | Unix ms expiration |
| `created_at` | `TIMESTAMP` | NOT NULL, DEFAULT CURRENT_TIMESTAMP | Created time |

### 3.10 `activity_logs` & `user_audit_logs`
- **`activity_logs`:** Board-scoped feed (`id` PK, `board_id` FK CASCADE, `user_id` FK SET NULL, `action`, `details`, `created_at BIGINT`). Index: `idx_activity_board_time (board_id, created_at)`.
- **`user_audit_logs`:** Private per-user app-wide audit trail (`id` PK, `user_id` FK SET NULL, `board_id` FK SET NULL so deleted boards remain visible, `action`, `details`, `created_at BIGINT`). Index: `idx_audit_user_time (user_id, created_at)`. Never stores passwords or raw tokens.

### 3.11 `board_snapshots`, `board_updates`, `board_versions` (M4)
- **`board_snapshots`:** One compacted baseline per board (`board_id` PK & FK CASCADE, `seq_num BIGINT`, `state_blob MEDIUMBLOB`, `object_count INT`, `byte_size INT`, `updated_at BIGINT`).
- **`board_updates`:** Incremental Yjs binary deltas between compactions (`id BIGINT AUTO_INCREMENT` PK, `board_id` FK CASCADE, `seq_num BIGINT`, `update_blob MEDIUMBLOB`, `byte_size INT`, `created_at BIGINT`). Index: `idx_board_updates_seq (board_id, seq_num)`.
- **`board_versions`:** Named, auto, restore, and pre-AI snapshots (`id` PK, `board_id` FK CASCADE, `label`, `source ENUM('auto','manual','restore')`, `state_blob MEDIUMBLOB` gzip-compressed when written by current code, `object_count`, `byte_size`, `created_by` FK SET NULL, `created_at BIGINT`). Index: `idx_board_versions_time (board_id, created_at)`.

### 3.12 `board_comments` & `notifications` (M5)
- **`board_comments`:** Threaded comments (`id` PK, `board_id` FK CASCADE, `parent_id` self-FK CASCADE for replies, `object_id` FK SET NULL, `anchor_x`, `anchor_y`, `body VARCHAR(2000)`, `mentions_json JSON`, `is_resolved TINYINT(1)`, `resolved_by` FK SET NULL, `resolved_at BIGINT`, `author_id` FK SET NULL, `created_at BIGINT`, `updated_at BIGINT`). Indexes: `idx_comments_board_time`, `idx_comments_object`, `idx_comments_parent`.
- **`notifications`:** Private per-user alerts (`id` PK, `user_id` FK CASCADE, `actor_id` FK SET NULL, `board_id` FK SET NULL, `comment_id` FK SET NULL, `type`, `title`, `body`, `is_read TINYINT(1)`, `created_at BIGINT`). Index: `idx_notifications_user_time (user_id, is_read, created_at)`.

### 3.13 `ai_jobs` (M6 & Bonus)
| Column | Type | Constraints | Notes |
|---|---|---|---|
| `id` | `VARCHAR(64)` | PK | Job ID (`aij_...`) |
| `board_id` | `VARCHAR(64)` | NOT NULL, FK -> `boards(id)` ON DELETE CASCADE | Board |
| `user_id` | `VARCHAR(64)` | NULL, FK -> `users(id)` ON DELETE SET NULL | Requester |
| `task_type` | `ENUM('cluster','diagram','summarize','critique','voice')` | NOT NULL | AI task type |
| `status` | `ENUM('queued','running','completed','failed','cancelled')` | NOT NULL, DEFAULT `'queued'` | Job lifecycle |
| `progress` | `INT` | NOT NULL, DEFAULT `0` | 0–100 |
| `stage` | `VARCHAR(120)` | NOT NULL, DEFAULT `'Queued'` | User-facing status line |
| `input_json`, `result_json`, `apply_meta_json` | `JSON` | NULL | Input context, output, and CRDT/comment Undo/Redo patch |
| `model` | `VARCHAR(80)` | NOT NULL, DEFAULT `''` | Gemini model used |
| `prompt_tokens`, `output_tokens`, `total_tokens`, `latency_ms` | `INT` | NOT NULL, DEFAULT `0` | Operational usage logs |
| `error_message` | `VARCHAR(500)` | NOT NULL, DEFAULT `''` | Failure message |
| `created_at`, `updated_at`, `completed_at` | `BIGINT` | NOT NULL / NULL | Unix ms timestamps |

- **Indexes:** `idx_ai_jobs_board_time (board_id, created_at)`, `idx_ai_jobs_status (status, updated_at)`.

## 4. Storage & Retrieval Strategy
- **Reads:** Cold board loads fetch `board_snapshots` + tail `board_updates` with a single `LEFT JOIN` and `EXISTS` check (`realtime.sync.js`), falling back to `board_objects` if no snapshot exists.
- **Writes:** All SQL statements use parameterized `?` placeholders via `mysql2/promise`. Multi-row writes (batch object creation, board restore, eval session setup) run inside explicit MySQL transactions with rollback on error.
- **Strict Mode:** `src/database/pool.js` appends `STRICT_TRANS_TABLES` to every connection's `sql_mode`.
- **Deletions:** Deleting a board cascades cleanly across `board_members`, `board_objects`, `share_links`, `activity_logs`, `board_snapshots`, `board_updates`, `board_versions`, `board_comments`, and `ai_jobs`, while preserving `user_audit_logs` and `notifications` with `board_id = NULL`.

## Related Documentation
- [07-REALTIME-CRDT-DOCUMENTATION.md](./07-REALTIME-CRDT-DOCUMENTATION.md)
- [08-PERSISTENCE-AND-HISTORY.md](./08-PERSISTENCE-AND-HISTORY.md)
- [09-COMMENTS-AND-NOTIFICATIONS.md](./09-COMMENTS-AND-NOTIFICATIONS.md)
