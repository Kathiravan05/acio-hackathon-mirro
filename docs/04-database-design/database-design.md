# Mirro — Database Design Documentation

Complete relational database specification for **Mirro**, derived directly from `sql/schema.sql` and `src/database/pool.js`.

---

## 1. Database Overview

- **Database Engine:** MySQL `8.0+` or MariaDB `10.6+` (`utf8mb4` character set).
- **Driver & Pooling:** `mysql2/promise` connection pool (`src/database/pool.js`) with `connectionLimit: 5`, `waitForConnections: true`, `queueLimit: 0`.
- **Total Tables:** **14 tables**.
- **Schema Management:** `sql/schema.sql` uses `CREATE TABLE IF NOT EXISTS` with zero `ALTER TABLE` statements so fresh installs remain idempotent and complete.
- **Timestamps Strategy:**
  - `created_at` and `updated_at` entity columns use SQL `TIMESTAMP`.
  - Expiration and log ordering columns (`sessions.expires_at`, `share_links.expires_at`, `activity_logs.created_at`, `user_audit_logs.created_at`, `board_snapshots.updated_at`, `board_updates.created_at`, `board_versions.created_at`) store **Unix epoch milliseconds (`BIGINT`)** computed in Node.js (`Date.now()`) to avoid timezone drift between Node and MySQL.

### Key Constraints & Indexes
- **Primary Keys:** Every table defines either a prefixed string primary key (`id VARCHAR(64)`), a board-scoped key (`board_snapshots.board_id`), an auto-increment sequence key (`board_updates.id BIGINT`), a token/hash primary key (`sessions.token_hash`, `share_links.token`), or a composite join key (`workspace_members(workspace_id, user_id)`, `board_members(board_id, user_id)`).
- **Unique Constraints:** `users.email` enforces unique lowercase accounts.
- **Secondary Indexes:**
  - `idx_objects_board_z (board_id, z_index)` on `board_objects` accelerates sorted z-index board loads at scale.
  - `idx_board_updates_seq (board_id, seq_num)` on `board_updates` accelerates incremental CRDT delta replay after a compacted snapshot.
  - `idx_board_versions_time (board_id, created_at)` on `board_versions` accelerates newest-first version history reads and pruning.
  - `idx_activity_board_time (board_id, created_at)` on `activity_logs` accelerates per-board newest-first history reads.
  - `idx_audit_user_time (user_id, created_at)` on `user_audit_logs` accelerates per-user private audit history reads.
- **Data Validation Rules:** Enforced in `src/modules/authentication/auth.validation.js`, `src/modules/objects/object.validation.js`, and `src/utils/validation.js` before SQL writes (e.g., object type allowlist, font allowlist, coordinate clamping `[-100000, 100000]`, dimension clamping per type, text length cap `5000`, batch limit `500`).

---

## 2. Entity Relationship Diagrams (ERD)

| Diagram | Scope | Page |
| --- | --- | --- |
| **Full Overview ERD** | All 14 tables and foreign keys | [View Full ERD](./diagrams/erd.md) |
| **Auth & Workspaces ERD** | Close-up: `users`, `sessions`, `workspaces`, `workspace_members`, `boards` | [View Diagram](./diagrams/erd-accounts-workspaces.md) |
| **Boards, Canvas & Audit ERD** | Close-up: `templates`, `boards`, `board_members`, `board_objects`, `share_links`, logs | [View Diagram](./diagrams/erd-boards-canvas-audit.md) |
| **M4 Persistence & History ERD** | Close-up: `boards`, `board_snapshots`, `board_updates`, `board_versions`, `users` | [View Diagram](./diagrams/erd-persistence-history.md) |


### Relationship & Cardinality Summary

| Relationship | Cardinality | Foreign Key & Delete Rule | Purpose |
| --- | --- | --- | --- |
| `users` → `sessions` | `1 : N` | `fk_sessions_user` (`ON DELETE CASCADE`) | One user can hold multiple active browser tab sessions. |
| `users` ↔ `workspaces` | `M : N` (via `workspace_members`) | `fk_wsm_workspace`, `fk_wsm_user` (`ON DELETE CASCADE`) | Tracks workspace ownership and membership (`owner`, `member`). |
| `workspaces` → `boards` | `1 : N` | `fk_boards_workspace` (`ON DELETE SET NULL`) | Organizes owned boards into workspaces without deleting boards if workspace FK clears. |
| `users` ↔ `boards` | `M : N` (via `board_members`) | `fk_members_board`, `fk_members_user` (`ON DELETE CASCADE`), `fk_members_inviter` (`ON DELETE SET NULL`) | Per-board RBAC (`owner`, `editor`, `commenter`, `viewer`) plus inviter attribution (`invited_by`). |
| `boards` → `board_objects` | `1 : N` | `fk_objects_board` (`ON DELETE CASCADE`) | Stores all 7 canvas object types belonging to a board. |
| `boards` → `board_snapshots` | `1 : 1` | `fk_snapshots_board` (`ON DELETE CASCADE`) | Latest compacted binary Yjs snapshot for fast board hydration (M4). |
| `boards` → `board_updates` | `1 : N` | `fk_updates_board` (`ON DELETE CASCADE`) | Append-only incremental Yjs deltas newer than the compacted snapshot (M4). |
| `boards` → `board_versions` | `1 : N` | `fk_versions_board` (`ON DELETE CASCADE`), `fk_versions_user` (`ON DELETE SET NULL`) | Saved manual/auto/pre-restore version restore points (M4). |
| `boards` → `share_links` | `1 : N` | `fk_share_board`, `fk_share_creator` (`ON DELETE CASCADE`) | Expiring invite URLs scoped to `editor`, `commenter`, or `viewer`. |
| `boards` → `activity_logs` | `1 : N` | `fk_activity_board` (`ON DELETE CASCADE`), `fk_activity_user` (`ON DELETE SET NULL`) | Shared collaborator feed tied to board lifecycle. |
| `users` → `user_audit_logs` | `1 : N` | `fk_audit_user` (`ON DELETE SET NULL`), `fk_audit_board` (`ON DELETE SET NULL`) | Private audit history survives even after a board is deleted (`board_id` becomes `NULL`). |

---

## 3. Data Dictionary (All 14 Tables)

### 3.1 `users`
| Field | Type | Null | Default | Constraints | Description |
| --- | --- | --- | --- | --- | --- |
| `id` | `VARCHAR(64)` | NO | — | `PRIMARY KEY` | Prefixed user ID (`u_<hex>`). |
| `name` | `VARCHAR(120)` | NO | — | — | Display name trimmed to 120 chars. |
| `email` | `VARCHAR(190)` | NO | — | `UNIQUE` | Normalized lowercase email address. |
| `color` | `VARCHAR(20)` | NO | `'#2563EB'` | — | Collaborator avatar hex color. |
| `password_hash` | `VARCHAR(255)` | NO | — | — | `<32-hex-salt>:<128-hex-scrypt>` (161 chars). |
| `created_at` | `TIMESTAMP` | NO | `CURRENT_TIMESTAMP` | — | Account creation timestamp. |

### 3.2 `sessions`
| Field | Type | Null | Default | Constraints | Description |
| --- | --- | --- | --- | --- | --- |
| `token_hash` | `VARCHAR(64)` | NO | — | `PRIMARY KEY` | SHA-256 hex digest of Bearer session token. |
| `user_id` | `VARCHAR(64)` | NO | — | `FK → users.id (CASCADE)` | Session owner. |
| `expires_at` | `BIGINT` | NO | — | — | Expiration epoch in milliseconds (`Date.now() + 7d`). |
| `created_at` | `TIMESTAMP` | NO | `CURRENT_TIMESTAMP` | — | Session creation timestamp. |

### 3.3 `workspaces`
| Field | Type | Null | Default | Constraints | Description |
| --- | --- | --- | --- | --- | --- |
| `id` | `VARCHAR(64)` | NO | — | `PRIMARY KEY` | Prefixed workspace ID (`ws_<hex>`). |
| `name` | `VARCHAR(120)` | NO | — | — | Workspace name (default `Personal`). |
| `owner_id` | `VARCHAR(64)` | NO | — | `FK → users.id (CASCADE)` | Creator/owner user ID. |
| `created_at` | `TIMESTAMP` | NO | `CURRENT_TIMESTAMP` | — | Creation timestamp. |

### 3.4 `workspace_members`
| Field | Type | Null | Default | Constraints | Description |
| --- | --- | --- | --- | --- | --- |
| `workspace_id` | `VARCHAR(64)` | NO | — | `PK, FK → workspaces.id (CASCADE)` | Target workspace. |
| `user_id` | `VARCHAR(64)` | NO | — | `PK, FK → users.id (CASCADE)` | Member user. |
| `role` | `ENUM('owner','member')` | NO | `'member'` | — | Workspace role (`owner` required to rename/delete). |

### 3.5 `boards`
| Field | Type | Null | Default | Constraints | Description |
| --- | --- | --- | --- | --- | --- |
| `id` | `VARCHAR(64)` | NO | — | `PRIMARY KEY` | Prefixed board ID (`b_<hex>`). |
| `name` | `VARCHAR(120)` | NO | — | — | Board title (defaults to `Untitled - <date time>`). |
| `owner_id` | `VARCHAR(64)` | NO | — | `FK → users.id (CASCADE)` | Owner user ID. |
| `workspace_id` | `VARCHAR(64)` | YES | `NULL` | `FK → workspaces.id (SET NULL)` | Private organizing workspace of the owner. |
| `bg_color` | `VARCHAR(32)` | NO | `'#F8FAFC'` | — | Canvas background hex color. |
| `created_at` | `TIMESTAMP` | NO | `CURRENT_TIMESTAMP` | — | Creation timestamp. |
| `updated_at` | `TIMESTAMP` | NO | `CURRENT_TIMESTAMP` | `ON UPDATE CURRENT_TIMESTAMP` | Last board/object modification time. |

### 3.6 `board_members`
| Field | Type | Null | Default | Constraints | Description |
| --- | --- | --- | --- | --- | --- |
| `board_id` | `VARCHAR(64)` | NO | — | `PK, FK → boards.id (CASCADE)` | Target board. |
| `user_id` | `VARCHAR(64)` | NO | — | `PK, FK → users.id (CASCADE)` | Collaborator user ID. |
| `role` | `ENUM('owner','editor','commenter','viewer')` | NO | `'viewer'` | — | Per-board RBAC role. |
| `invited_by` | `VARCHAR(64)` | YES | `NULL` | `FK → users.id (SET NULL)` | User who invited this member (`Shared by`). |

### 3.7 `board_objects`
| Field | Type | Null | Default | Constraints | Description |
| --- | --- | --- | --- | --- | --- |
| `id` | `VARCHAR(64)` | NO | — | `PRIMARY KEY` | Prefixed object ID (`obj_<hex>`). |
| `board_id` | `VARCHAR(64)` | NO | — | `FK → boards.id (CASCADE)` | Parent board. |
| `type` | `VARCHAR(24)` | NO | `'sticky'` | `sticky\|rect\|ellipse\|halfcircle\|text\|connector\|frame` | Canvas shape/item type. |
| `x` | `INT` | NO | `80` | Clamped `[-100000, 100000]` | World X origin (or connector start X). |
| `y` | `INT` | NO | `80` | Clamped `[-100000, 100000]` | World Y origin (or connector start Y). |
| `w` | `INT` | NO | `220` | Type-clamped width / connector delta X | Width or signed connector `dx`. |
| `h` | `INT` | NO | `180` | Type-clamped height / connector delta Y | Height or signed connector `dy`. |
| `text` | `TEXT` | NO | — | Max 5000 chars | Note/shape/frame label text. |
| `color` | `VARCHAR(32)` | NO | `'#FEF08A'` | Hex `#RGB` / `#RRGGBB` | Fill or stroke color. |
| `rotation` | `INT` | NO | `0` | Normalized `0..359` | Clockwise rotation angle (`0` for connectors). |
| `text_color` | `VARCHAR(32)` | NO | `'#0F172A'` | Hex color | Text foreground color. |
| `font_family` | `VARCHAR(32)` | NO | `'sans'` | `sans\|serif\|mono\|rounded\|hand` | Font family key. |
| `font_size` | `INT` | NO | `0` | `0` (auto) or `10..96` | Font size in canvas px. |
| `is_bold` | `TINYINT(1)` | NO | `0` | `0` or `1` | Bold flag. |
| `is_italic` | `TINYINT(1)` | NO | `0` | `0` or `1` | Italic flag. |
| `bg_color` | `VARCHAR(32)` | NO | `''` | `''` or hex color | Optional text highlight background. |
| `flip_x` | `TINYINT(1)` | NO | `0` | `0` or `1` | Horizontal mirror flag. |
| `flip_y` | `TINYINT(1)` | NO | `0` | `0` or `1` | Vertical mirror flag. |
| `text_align` | `VARCHAR(16)` | NO | `''` | `''\|left\|center\|right` | Horizontal text alignment. |
| `text_valign` | `VARCHAR(16)` | NO | `''` | `''\|top\|middle\|bottom` | Vertical text alignment. |
| `z_index` | `INT` | NO | `0` | Clamped `[-1000000, 1000000]` | Persistent layer stacking order. |
| `created_at` | `TIMESTAMP` | NO | `CURRENT_TIMESTAMP` | — | Creation timestamp. |
| `updated_at` | `TIMESTAMP` | NO | `CURRENT_TIMESTAMP` | `ON UPDATE CURRENT_TIMESTAMP` | Last edit timestamp. |

### 3.8 `templates`
| Field | Type | Null | Default | Constraints | Description |
| --- | --- | --- | --- | --- | --- |
| `id` | `VARCHAR(64)` | NO | — | `PRIMARY KEY` | Template slug (e.g., `sprint-retro`). |
| `name` | `VARCHAR(120)` | NO | — | — | Display title. |
| `description` | `VARCHAR(255)` | NO | `''` | — | Card summary. |
| `category` | `VARCHAR(80)` | NO | `'General'` | — | Template group (`Agile`, `Product`, `Engineering`). |
| `objects_json` | `JSON` | NO | — | Valid JSON array | Starter objects cloned on board creation. |
| `is_active` | `TINYINT(1)` | NO | `1` | `0` or `1` | Live SQL toggle (no redeploy needed). |
| `sort_order` | `INT` | NO | `0` | — | Ascending display order. |
| `created_at` | `TIMESTAMP` | NO | `CURRENT_TIMESTAMP` | — | Creation timestamp. |

### 3.9 `share_links`
| Field | Type | Null | Default | Constraints | Description |
| --- | --- | --- | --- | --- | --- |
| `token` | `VARCHAR(64)` | NO | — | `PRIMARY KEY` | Random URL-safe invite token (`makeToken()`). |
| `board_id` | `VARCHAR(64)` | NO | — | `FK → boards.id (CASCADE)` | Target board. |
| `role` | `ENUM('editor','commenter','viewer')` | NO | `'viewer'` | — | Role granted upon join (`owner` excluded). |
| `created_by` | `VARCHAR(64)` | NO | — | `FK → users.id (CASCADE)` | Creator (`sharedByName` on preview). |
| `expires_at` | `BIGINT` | NO | — | — | Expiration epoch ms (1–90 days, default 14). |
| `created_at` | `TIMESTAMP` | NO | `CURRENT_TIMESTAMP` | — | Creation timestamp. |

### 3.10 `activity_logs`
| Field | Type | Null | Default | Constraints | Description |
| --- | --- | --- | --- | --- | --- |
| `id` | `VARCHAR(64)` | NO | — | `PRIMARY KEY` | Prefixed log ID (`log_<hex>`). |
| `board_id` | `VARCHAR(64)` | NO | — | `FK → boards.id (CASCADE), IDX(board_id, created_at)` | Target board. |
| `user_id` | `VARCHAR(64)` | YES | `NULL` | `FK → users.id (SET NULL)` | Actor user ID. |
| `action` | `VARCHAR(64)` | NO | — | — | Action key (e.g., `board.created`, `object.updated`). |
| `details` | `VARCHAR(255)` | NO | `''` | — | Human-readable summary capped at 255 chars. |
| `created_at` | `BIGINT` | NO | — | `IDX(board_id, created_at)` | Unix epoch milliseconds. |

### 3.11 `user_audit_logs`
| Field | Type | Null | Default | Constraints | Description |
| --- | --- | --- | --- | --- | --- |
| `id` | `VARCHAR(64)` | NO | — | `PRIMARY KEY` | Prefixed audit ID (`aud_<hex>`). |
| `user_id` | `VARCHAR(64)` | YES | `NULL` | `FK → users.id (SET NULL), IDX(user_id, created_at)` | Strictly scoped account owner. |
| `board_id` | `VARCHAR(64)` | YES | `NULL` | `FK → boards.id (SET NULL)` | Related board if applicable (survives board deletion). |
| `action` | `VARCHAR(64)` | NO | — | — | Action key (`auth.login`, `workspace.deleted`, `board.deleted`, etc.). |
| `details` | `VARCHAR(255)` | NO | `''` | — | Private audit summary (no passwords or tokens). |
| `created_at` | `BIGINT` | NO | — | `IDX(user_id, created_at)` | Unix epoch milliseconds. |

### 3.12 `board_snapshots` (M4)
| Field | Type | Null | Default | Constraints | Description |
| --- | --- | --- | --- | --- | --- |
| `board_id` | `VARCHAR(64)` | NO | — | `PRIMARY KEY, FK → boards.id (CASCADE)` | Target board. |
| `seq_num` | `BIGINT` | NO | `0` | — | Highest incremental delta sequence included in this snapshot. |
| `state_blob` | `MEDIUMBLOB` | NO | — | — | Compacted binary Yjs document state. |
| `object_count` | `INT` | NO | `0` | — | Object count at compaction time. |
| `byte_size` | `INT` | NO | `0` | — | Compressed snapshot blob byte length. |
| `updated_at` | `BIGINT` | NO | — | — | Unix epoch milliseconds. |

### 3.13 `board_updates` (M4)
| Field | Type | Null | Default | Constraints | Description |
| --- | --- | --- | --- | --- | --- |
| `id` | `BIGINT` | NO | `AUTO_INCREMENT` | `PRIMARY KEY` | Monotonic insert order ID. |
| `board_id` | `VARCHAR(64)` | NO | — | `FK → boards.id (CASCADE), IDX(board_id, seq_num)` | Target board. |
| `seq_num` | `BIGINT` | NO | — | `IDX(board_id, seq_num)` | Per-board incremental update sequence number. |
| `update_blob` | `MEDIUMBLOB` | NO | — | — | Merged binary Yjs delta update. |
| `byte_size` | `INT` | NO | `0` | — | Delta byte length. |
| `created_at` | `BIGINT` | NO | — | — | Unix epoch milliseconds. |

### 3.14 `board_versions` (M4)
| Field | Type | Null | Default | Constraints | Description |
| --- | --- | --- | --- | --- | --- |
| `id` | `VARCHAR(64)` | NO | — | `PRIMARY KEY` | Prefixed version ID (`ver_<hex>`). |
| `board_id` | `VARCHAR(64)` | NO | — | `FK → boards.id (CASCADE), IDX(board_id, created_at)` | Target board. |
| `label` | `VARCHAR(120)` | NO | — | — | User-facing checkpoint label. |
| `source` | `ENUM('auto','manual','restore')` | NO | `'manual'` | — | Origin of restore point (`restore` = safety backup). |
| `state_blob` | `MEDIUMBLOB` | NO | — | — | Binary Yjs document state for full restore. |
| `object_count` | `INT` | NO | `0` | — | Object count stored in version. |
| `byte_size` | `INT` | NO | `0` | — | Binary blob byte length. |
| `created_by` | `VARCHAR(64)` | YES | `NULL` | `FK → users.id (SET NULL)` | User who saved/triggered the version. |
| `created_at` | `BIGINT` | NO | — | `IDX(board_id, created_at)` | Unix epoch milliseconds. |
