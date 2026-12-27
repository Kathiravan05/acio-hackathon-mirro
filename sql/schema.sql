-- Mirro MySQL Schema (Compatible with MySQL 8+ and MariaDB)
-- Every column here matches src/modules/authentication/* and server.js exactly.

CREATE TABLE IF NOT EXISTS users (
  id VARCHAR(64) PRIMARY KEY,
  name VARCHAR(120) NOT NULL,
  email VARCHAR(190) NOT NULL UNIQUE,
  color VARCHAR(20) NOT NULL DEFAULT '#2563EB',
  password_hash VARCHAR(255) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- expires_at stores Unix timestamp in milliseconds (Date.now() + ...) to match src/modules/authentication/*
CREATE TABLE IF NOT EXISTS sessions (
  token_hash VARCHAR(64) PRIMARY KEY,
  user_id VARCHAR(64) NOT NULL,
  expires_at BIGINT NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_sessions_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS workspaces (
  id VARCHAR(64) PRIMARY KEY,
  name VARCHAR(120) NOT NULL,
  owner_id VARCHAR(64) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_workspaces_owner FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS workspace_members (
  workspace_id VARCHAR(64) NOT NULL,
  user_id VARCHAR(64) NOT NULL,
  role ENUM('owner', 'member') NOT NULL DEFAULT 'member',
  PRIMARY KEY (workspace_id, user_id),
  CONSTRAINT fk_wsm_workspace FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE,
  CONSTRAINT fk_wsm_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS boards (
  id VARCHAR(64) PRIMARY KEY,
  name VARCHAR(120) NOT NULL,
  owner_id VARCHAR(64) NOT NULL,
  workspace_id VARCHAR(64) NULL,
  bg_color VARCHAR(32) NOT NULL DEFAULT '#F8FAFC',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_boards_owner FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_boards_workspace FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS board_members (
  board_id VARCHAR(64) NOT NULL,
  user_id VARCHAR(64) NOT NULL,
  role ENUM('owner', 'editor', 'commenter', 'viewer') NOT NULL DEFAULT 'viewer',
  invited_by VARCHAR(64) NULL,
  PRIMARY KEY (board_id, user_id),
  CONSTRAINT fk_members_board FOREIGN KEY (board_id) REFERENCES boards(id) ON DELETE CASCADE,
  CONSTRAINT fk_members_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_members_inviter FOREIGN KEY (invited_by) REFERENCES users(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS board_objects (
  id VARCHAR(64) PRIMARY KEY,
  board_id VARCHAR(64) NOT NULL,
  type VARCHAR(24) NOT NULL DEFAULT 'sticky',
  x INT NOT NULL DEFAULT 80,
  y INT NOT NULL DEFAULT 80,
  w INT NOT NULL DEFAULT 220,
  h INT NOT NULL DEFAULT 180,
  text TEXT NOT NULL,
  color VARCHAR(32) NOT NULL DEFAULT '#FEF08A',
  rotation INT NOT NULL DEFAULT 0,
  text_color VARCHAR(32) NOT NULL DEFAULT '#0F172A',
  font_family VARCHAR(32) NOT NULL DEFAULT 'sans',
  font_size INT NOT NULL DEFAULT 0,
  is_bold TINYINT(1) NOT NULL DEFAULT 0,
  is_italic TINYINT(1) NOT NULL DEFAULT 0,
  bg_color VARCHAR(32) NOT NULL DEFAULT '',
  flip_x TINYINT(1) NOT NULL DEFAULT 0,
  flip_y TINYINT(1) NOT NULL DEFAULT 0,
  text_align VARCHAR(16) NOT NULL DEFAULT '',
  text_valign VARCHAR(16) NOT NULL DEFAULT '',
  z_index INT NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_objects_board_z (board_id, z_index),
  CONSTRAINT fk_objects_board FOREIGN KEY (board_id) REFERENCES boards(id) ON DELETE CASCADE
);

-- Dynamic templates stored in MySQL so you can add/hide templates without redeploying
CREATE TABLE IF NOT EXISTS templates (
  id VARCHAR(64) PRIMARY KEY,
  name VARCHAR(120) NOT NULL,
  description VARCHAR(255) NOT NULL DEFAULT '',
  category VARCHAR(80) NOT NULL DEFAULT 'General',
  objects_json JSON NOT NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  sort_order INT NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Seed sample templates (safe to re-run because of INSERT IGNORE)
INSERT IGNORE INTO templates (id, name, description, category, objects_json, is_active, sort_order)
VALUES
  (
    'sprint-retro',
    'Sprint Retrospective',
    'Capture what went well, what needs improvement, and clear action items.',
    'Agile',
    '[{"type":"sticky","x":80,"y":80,"w":240,"h":190,"text":"Went Well\\n- Shipped auth cleanly","color":"#BBF7D0"},{"type":"sticky","x":360,"y":80,"w":240,"h":190,"text":"Needs Improvement\\n- Faster QA feedback","color":"#FED7AA"},{"type":"sticky","x":640,"y":80,"w":240,"h":190,"text":"Action Items\\n- Add automated smoke test","color":"#BFDBFE"}]',
    1,
    1
  ),
  (
    'user-journey',
    'User Journey Map',
    'Walk through discovery, onboarding, core usage, and retention steps.',
    'Product',
    '[{"type":"sticky","x":80,"y":80,"w":220,"h":180,"text":"1. Discover\\nLands on home page","color":"#FEF08A"},{"type":"sticky","x":340,"y":80,"w":220,"h":180,"text":"2. Sign Up\\nCreates first account","color":"#BFDBFE"},{"type":"sticky","x":600,"y":80,"w":220,"h":180,"text":"3. First Board\\nAdds sticky notes","color":"#BBF7D0"},{"type":"sticky","x":860,"y":80,"w":220,"h":180,"text":"4. Collaborate\\nInvites teammates","color":"#FBCFE8"}]',
    1,
    2
  ),
  (
    'system-design',
    'System Design Starter',
    'Sketch client, API gateway, database, and caching blocks for architecture reviews.',
    'Engineering',
    '[{"type":"sticky","x":80,"y":120,"w":220,"h":160,"text":"Browser Client\\nHTML / CSS / JS","color":"#BFDBFE"},{"type":"sticky","x":360,"y":120,"w":220,"h":160,"text":"Express API\\nAuth + RBAC + REST","color":"#FEF08A"},{"type":"sticky","x":640,"y":120,"w":220,"h":160,"text":"MySQL Database\\nUsers, Boards, Notes","color":"#BBF7D0"},{"type":"sticky","x":360,"y":330,"w":220,"h":150,"text":"Open Questions\\n- Caching strategy?","color":"#FED7AA"}]',
    1,
    3
  );

-- Shareable invite links for boards (expires_at stored in Unix ms like sessions)
CREATE TABLE IF NOT EXISTS share_links (
  token VARCHAR(64) PRIMARY KEY,
  board_id VARCHAR(64) NOT NULL,
  role ENUM('editor', 'commenter', 'viewer') NOT NULL DEFAULT 'viewer',
  created_by VARCHAR(64) NOT NULL,
  expires_at BIGINT NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_share_board FOREIGN KEY (board_id) REFERENCES boards(id) ON DELETE CASCADE,
  CONSTRAINT fk_share_creator FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE CASCADE
);

-- Activity logs per board (who did what, and when)
-- created_at stores Unix timestamp in milliseconds to match sessions / share_links (timezone-safe)
CREATE TABLE IF NOT EXISTS activity_logs (
  id VARCHAR(64) PRIMARY KEY,
  board_id VARCHAR(64) NOT NULL,
  user_id VARCHAR(64) NULL,
  action VARCHAR(64) NOT NULL,
  details VARCHAR(255) NOT NULL DEFAULT '',
  created_at BIGINT NOT NULL,
  INDEX idx_activity_board_time (board_id, created_at),
  CONSTRAINT fk_activity_board FOREIGN KEY (board_id) REFERENCES boards(id) ON DELETE CASCADE,
  CONSTRAINT fk_activity_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
);

-- Private per-user app-wide audit logs (signup, login, failed login, logout, and every action)
-- board_id uses ON DELETE SET NULL so deleted boards remain visible in the user's own history.
-- Never store passwords or raw session/invite tokens here.
CREATE TABLE IF NOT EXISTS user_audit_logs (
  id VARCHAR(64) PRIMARY KEY,
  user_id VARCHAR(64) NULL,
  board_id VARCHAR(64) NULL,
  action VARCHAR(64) NOT NULL,
  details VARCHAR(255) NOT NULL DEFAULT '',
  created_at BIGINT NOT NULL,
  INDEX idx_audit_user_time (user_id, created_at),
  CONSTRAINT fk_audit_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT fk_audit_board FOREIGN KEY (board_id) REFERENCES boards(id) ON DELETE SET NULL
);

-- M4: Compacted Yjs CRDT snapshots (one latest baseline per board for fast <2s loads)
CREATE TABLE IF NOT EXISTS board_snapshots (
  board_id VARCHAR(64) PRIMARY KEY,
  seq_num BIGINT NOT NULL DEFAULT 0,
  state_blob MEDIUMBLOB NOT NULL,
  object_count INT NOT NULL DEFAULT 0,
  byte_size INT NOT NULL DEFAULT 0,
  updated_at BIGINT NOT NULL,
  CONSTRAINT fk_snapshots_board FOREIGN KEY (board_id) REFERENCES boards(id) ON DELETE CASCADE
);

-- M4: Incremental Yjs CRDT updates written between snapshot compactions
CREATE TABLE IF NOT EXISTS board_updates (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  board_id VARCHAR(64) NOT NULL,
  seq_num BIGINT NOT NULL,
  update_blob MEDIUMBLOB NOT NULL,
  byte_size INT NOT NULL DEFAULT 0,
  created_at BIGINT NOT NULL,
  INDEX idx_board_updates_seq (board_id, seq_num),
  CONSTRAINT fk_updates_board FOREIGN KEY (board_id) REFERENCES boards(id) ON DELETE CASCADE
);

-- M4: Named and automatic version history restore points per board
CREATE TABLE IF NOT EXISTS board_versions (
  id VARCHAR(64) PRIMARY KEY,
  board_id VARCHAR(64) NOT NULL,
  label VARCHAR(120) NOT NULL DEFAULT 'Saved version',
  source ENUM('auto', 'manual', 'restore') NOT NULL DEFAULT 'manual',
  state_blob MEDIUMBLOB NOT NULL,
  object_count INT NOT NULL DEFAULT 0,
  byte_size INT NOT NULL DEFAULT 0,
  created_by VARCHAR(64) NULL,
  created_at BIGINT NOT NULL,
  INDEX idx_board_versions_time (board_id, created_at),
  CONSTRAINT fk_versions_board FOREIGN KEY (board_id) REFERENCES boards(id) ON DELETE CASCADE,
  CONSTRAINT fk_versions_user FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
);

-- M5: Threaded comments anchored to board objects or canvas coordinates
CREATE TABLE IF NOT EXISTS board_comments (
  id VARCHAR(64) PRIMARY KEY,
  board_id VARCHAR(64) NOT NULL,
  parent_id VARCHAR(64) NULL,
  object_id VARCHAR(64) NULL,
  anchor_x INT NULL,
  anchor_y INT NULL,
  body VARCHAR(2000) NOT NULL,
  mentions_json JSON NULL,
  is_resolved TINYINT(1) NOT NULL DEFAULT 0,
  resolved_by VARCHAR(64) NULL,
  resolved_at BIGINT NULL,
  author_id VARCHAR(64) NULL,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL,
  INDEX idx_comments_board_time (board_id, created_at),
  INDEX idx_comments_object (board_id, object_id),
  INDEX idx_comments_parent (parent_id),
  CONSTRAINT fk_comments_board FOREIGN KEY (board_id) REFERENCES boards(id) ON DELETE CASCADE,
  CONSTRAINT fk_comments_parent FOREIGN KEY (parent_id) REFERENCES board_comments(id) ON DELETE CASCADE,
  CONSTRAINT fk_comments_object FOREIGN KEY (object_id) REFERENCES board_objects(id) ON DELETE SET NULL,
  CONSTRAINT fk_comments_resolved_by FOREIGN KEY (resolved_by) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT fk_comments_author FOREIGN KEY (author_id) REFERENCES users(id) ON DELETE SET NULL
);

-- M5: Private per-user in-app notifications (@mentions, replies, board invites, role updates)
CREATE TABLE IF NOT EXISTS notifications (
  id VARCHAR(64) PRIMARY KEY,
  user_id VARCHAR(64) NOT NULL,
  actor_id VARCHAR(64) NULL,
  board_id VARCHAR(64) NULL,
  comment_id VARCHAR(64) NULL,
  type VARCHAR(32) NOT NULL,
  title VARCHAR(160) NOT NULL,
  body VARCHAR(255) NOT NULL DEFAULT '',
  is_read TINYINT(1) NOT NULL DEFAULT 0,
  created_at BIGINT NOT NULL,
  INDEX idx_notifications_user_time (user_id, is_read, created_at),
  CONSTRAINT fk_notifications_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_notifications_actor FOREIGN KEY (actor_id) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT fk_notifications_board FOREIGN KEY (board_id) REFERENCES boards(id) ON DELETE SET NULL,
  CONSTRAINT fk_notifications_comment FOREIGN KEY (comment_id) REFERENCES board_comments(id) ON DELETE SET NULL
);
