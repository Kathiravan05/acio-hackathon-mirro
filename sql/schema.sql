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

-- Seed & update rich templates using frames, shapes, connectors, typography, and layering.
-- Uses ON DUPLICATE KEY UPDATE so re-importing schema.sql refreshes older template rows safely.
INSERT INTO templates (id, name, description, category, objects_json, is_active, sort_order)
VALUES
  (
    'sprint-retro',
    'Sprint Retrospective',
    'Three colour-coded theme frames with starter stickies, flow connector, and action-item cues ready for AI summary.',
    'Agile',
    '[
      {"type":"text","x":60,"y":36,"w":520,"h":44,"text":"Sprint Retrospective","color":"#0F172A","textColor":"#0F172A","fontSize":28,"isBold":true,"textAlign":"left","zIndex":1},
      {"type":"text","x":60,"y":82,"w":760,"h":30,"text":"Add stickies inside each frame · Use @mentions in Comments · Run AI Summary to extract action items","color":"#64748B","textColor":"#64748B","fontSize":14,"isBold":false,"textAlign":"left","zIndex":1},
      {"type":"frame","x":60,"y":156,"w":290,"h":556,"text":"Went Well","color":"#BBF7D0","textColor":"#166534","fontSize":15,"isBold":true,"zIndex":0},
      {"type":"frame","x":400,"y":156,"w":290,"h":556,"text":"Needs Improvement","color":"#FED7AA","textColor":"#9A3412","fontSize":15,"isBold":true,"zIndex":0},
      {"type":"frame","x":740,"y":156,"w":290,"h":556,"text":"Action Items","color":"#BFDBFE","textColor":"#1E40AF","fontSize":15,"isBold":true,"zIndex":0},
      {"type":"sticky","x":80,"y":182,"w":250,"h":148,"text":"Team Collaboration\\nSmooth handoffs between API & UI","color":"#BBF7D0","textColor":"#0F172A","textAlign":"left","textVAlign":"top","zIndex":2},
      {"type":"sticky","x":80,"y":350,"w":250,"h":148,"text":"Clean Delivery\\nShipped auth & realtime CRDT sync","color":"#BBF7D0","textColor":"#0F172A","textAlign":"left","textVAlign":"top","zIndex":2},
      {"type":"sticky","x":80,"y":518,"w":250,"h":148,"text":"Live Testing\\nConcurrent browsers merged with zero conflicts","color":"#D9F99D","textColor":"#0F172A","textAlign":"left","textVAlign":"top","zIndex":2},
      {"type":"sticky","x":420,"y":182,"w":250,"h":148,"text":"QA Feedback Loop\\nSpeed up review cycles before merge","color":"#FED7AA","textColor":"#0F172A","textAlign":"left","textVAlign":"top","zIndex":2},
      {"type":"sticky","x":420,"y":350,"w":250,"h":148,"text":"Mobile Layout\\nKeep toolbar uncluttered on smaller screens","color":"#FED7AA","textColor":"#0F172A","textAlign":"left","textVAlign":"top","zIndex":2},
      {"type":"sticky","x":420,"y":518,"w":250,"h":148,"text":"Onboarding Hints\\nClarify empty board & AI starter prompts","color":"#FEF08A","textColor":"#0F172A","textAlign":"left","textVAlign":"top","zIndex":2},
      {"type":"connector","x":692,"y":424,"w":46,"h":0,"color":"#64748B","zIndex":3},
      {"type":"sticky","x":760,"y":182,"w":250,"h":148,"text":"Automate Smoke Test\\nVerify eval hooks & CRDT sync in CI\\nOwner: @team","color":"#BFDBFE","textColor":"#0F172A","textAlign":"left","textVAlign":"top","zIndex":2},
      {"type":"sticky","x":760,"y":350,"w":250,"h":148,"text":"Run AI Board Summary\\nPin decisions and follow-ups on canvas","color":"#BFDBFE","textColor":"#0F172A","textAlign":"left","textVAlign":"top","zIndex":2},
      {"type":"sticky","x":760,"y":518,"w":250,"h":148,"text":"Audit Board Roles\\nVerify viewer, commenter & editor limits","color":"#BAE6FD","textColor":"#0F172A","textAlign":"left","textVAlign":"top","zIndex":2}
    ]',
    1,
    1
  ),
  (
    'user-journey',
    'User Journey Map',
    'Four connected stage frames mapping user actions, pain points, and opportunities from discovery to collaboration.',
    'Product',
    '[
      {"type":"text","x":60,"y":36,"w":520,"h":44,"text":"User Journey Map","color":"#0F172A","textColor":"#0F172A","fontSize":28,"isBold":true,"textAlign":"left","zIndex":1},
      {"type":"text","x":60,"y":82,"w":780,"h":30,"text":"Top: User Action · Middle: Pain Point · Bottom: Opportunity — double-click any card to edit","color":"#64748B","textColor":"#64748B","fontSize":14,"isBold":false,"textAlign":"left","zIndex":1},
      {"type":"frame","x":60,"y":156,"w":260,"h":536,"text":"1. Discover","color":"#FEF08A","textColor":"#854D0E","fontSize":15,"isBold":true,"zIndex":0},
      {"type":"frame","x":380,"y":156,"w":260,"h":536,"text":"2. Sign Up","color":"#BFDBFE","textColor":"#1E40AF","fontSize":15,"isBold":true,"zIndex":0},
      {"type":"frame","x":700,"y":156,"w":260,"h":536,"text":"3. First Value","color":"#BBF7D0","textColor":"#166534","fontSize":15,"isBold":true,"zIndex":0},
      {"type":"frame","x":1020,"y":156,"w":260,"h":536,"text":"4. Collaborate","color":"#FBCFE8","textColor":"#9D174D","fontSize":15,"isBold":true,"zIndex":0},
      {"type":"rect","x":80,"y":186,"w":220,"h":132,"text":"Action\\nLands on Mirro & explores templates","color":"#FFFFFF","textColor":"#0F172A","fontSize":14,"isBold":true,"textAlign":"center","textVAlign":"middle","zIndex":2},
      {"type":"sticky","x":80,"y":344,"w":220,"h":144,"text":"Pain Point\\nUnclear how realtime sync & AI differ from basic boards","color":"#FED7AA","textColor":"#0F172A","textAlign":"left","textVAlign":"top","zIndex":2},
      {"type":"sticky","x":80,"y":514,"w":220,"h":144,"text":"Opportunity\\nShowcase interactive preview & templates upfront","color":"#BBF7D0","textColor":"#0F172A","textAlign":"left","textVAlign":"top","zIndex":2},
      {"type":"connector","x":302,"y":252,"w":96,"h":0,"color":"#334155","zIndex":3},
      {"type":"rect","x":400,"y":186,"w":220,"h":132,"text":"Action\\nCreates account & chooses a workspace","color":"#FFFFFF","textColor":"#0F172A","fontSize":14,"isBold":true,"textAlign":"center","textVAlign":"middle","zIndex":2},
      {"type":"sticky","x":400,"y":344,"w":220,"h":144,"text":"Pain Point\\nWants to jump into a board with zero setup friction","color":"#FED7AA","textColor":"#0F172A","textAlign":"left","textVAlign":"top","zIndex":2},
      {"type":"sticky","x":400,"y":514,"w":220,"h":144,"text":"Opportunity\\nPre-seed default workspace & quick-start boards","color":"#BBF7D0","textColor":"#0F172A","textAlign":"left","textVAlign":"top","zIndex":2},
      {"type":"connector","x":622,"y":252,"w":96,"h":0,"color":"#334155","zIndex":3},
      {"type":"rect","x":720,"y":186,"w":220,"h":132,"text":"Action\\nAdds stickies, shapes & runs AI cluster","color":"#FFFFFF","textColor":"#0F172A","fontSize":14,"isBold":true,"textAlign":"center","textVAlign":"middle","zIndex":2},
      {"type":"sticky","x":720,"y":344,"w":220,"h":144,"text":"Pain Point\\nCanvas can feel busy when many ideas pile up","color":"#FED7AA","textColor":"#0F172A","textAlign":"left","textVAlign":"top","zIndex":2},
      {"type":"sticky","x":720,"y":514,"w":220,"h":144,"text":"Opportunity\\nOne-click AI clustering with synced Undo","color":"#BBF7D0","textColor":"#0F172A","textAlign":"left","textVAlign":"top","zIndex":2},
      {"type":"connector","x":942,"y":252,"w":96,"h":0,"color":"#334155","zIndex":3},
      {"type":"rect","x":1040,"y":186,"w":220,"h":132,"text":"Action\\nShares link, @mentions peers & restores history","color":"#FFFFFF","textColor":"#0F172A","fontSize":14,"isBold":true,"textAlign":"center","textVAlign":"middle","zIndex":2},
      {"type":"sticky","x":1040,"y":344,"w":220,"h":144,"text":"Pain Point\\nNeeds confidence edits will not be lost","color":"#FED7AA","textColor":"#0F172A","textAlign":"left","textVAlign":"top","zIndex":2},
      {"type":"sticky","x":1040,"y":514,"w":220,"h":144,"text":"Opportunity\\nLive cursors, role enforcement & version restore","color":"#BBF7D0","textColor":"#0F172A","textAlign":"left","textVAlign":"top","zIndex":2}
    ]',
    1,
    2
  ),
  (
    'system-design',
    'System Design Architecture',
    'Layered architecture starter with zone frames, service boxes, data stores, connector arrows, and open-question stickies.',
    'Engineering',
    '[
      {"type":"text","x":60,"y":36,"w":580,"h":44,"text":"System Design Architecture","color":"#0F172A","textColor":"#0F172A","fontSize":28,"isBold":true,"textAlign":"left","zIndex":1},
      {"type":"text","x":60,"y":82,"w":820,"h":30,"text":"Layered starter diagram with connectors & risk notes · Use AI Diagram tab to expand components","color":"#64748B","textColor":"#64748B","fontSize":14,"isBold":false,"textAlign":"left","zIndex":1},
      {"type":"frame","x":60,"y":156,"w":250,"h":380,"text":"Clients & Edge","color":"#BFDBFE","textColor":"#1E40AF","fontSize":15,"isBold":true,"zIndex":0},
      {"type":"frame","x":360,"y":156,"w":320,"h":380,"text":"Core Services","color":"#DDD6FE","textColor":"#5B21B6","fontSize":15,"isBold":true,"zIndex":0},
      {"type":"frame","x":730,"y":156,"w":290,"h":380,"text":"Data & Async","color":"#BBF7D0","textColor":"#166534","fontSize":15,"isBold":true,"zIndex":0},
      {"type":"frame","x":60,"y":582,"w":960,"h":204,"text":"Notes, Trade-offs & Open Questions","color":"#FED7AA","textColor":"#9A3412","fontSize":15,"isBold":true,"zIndex":0},
      {"type":"rect","x":85,"y":210,"w":200,"h":84,"text":"Browser Client\\nCanvas 2D + Yjs","color":"#FFFFFF","textColor":"#0F172A","fontSize":14,"isBold":true,"textAlign":"center","textVAlign":"middle","zIndex":2},
      {"type":"rect","x":85,"y":356,"w":200,"h":84,"text":"Reverse Proxy\\nHTTPS + WebSocket","color":"#E2E8F0","textColor":"#0F172A","fontSize":14,"isBold":true,"textAlign":"center","textVAlign":"middle","zIndex":2},
      {"type":"rect","x":420,"y":210,"w":200,"h":88,"text":"Realtime API\\nExpress + ws Rooms","color":"#BFDBFE","textColor":"#0F172A","fontSize":14,"isBold":true,"textAlign":"center","textVAlign":"middle","zIndex":2},
      {"type":"rect","x":420,"y":356,"w":200,"h":84,"text":"Auth & RBAC\\nRoles + Share Links","color":"#FEF08A","textColor":"#0F172A","fontSize":14,"isBold":true,"textAlign":"center","textVAlign":"middle","zIndex":2},
      {"type":"ellipse","x":775,"y":190,"w":200,"h":88,"text":"Cache / PubSub\\nPresence & Fan-out","color":"#FECACA","textColor":"#7F1D1D","fontSize":13,"isBold":true,"textAlign":"center","textVAlign":"middle","zIndex":2},
      {"type":"ellipse","x":775,"y":308,"w":200,"h":90,"text":"MySQL Primary\\nSnapshots + Updates","color":"#BBF7D0","textColor":"#14532D","fontSize":13,"isBold":true,"textAlign":"center","textVAlign":"middle","zIndex":2},
      {"type":"rect","x":775,"y":428,"w":200,"h":78,"text":"Async AI Worker\\nGemini Facilitator","color":"#DDD6FE","textColor":"#4C1D95","fontSize":13,"isBold":true,"textAlign":"center","textVAlign":"middle","zIndex":2},
      {"type":"connector","x":185,"y":296,"w":0,"h":58,"color":"#334155","zIndex":3},
      {"type":"connector","x":287,"y":398,"w":131,"h":-144,"color":"#2563EB","zIndex":3},
      {"type":"connector","x":520,"y":300,"w":0,"h":54,"color":"#334155","zIndex":3},
      {"type":"connector","x":622,"y":238,"w":151,"h":0,"color":"#DC2626","zIndex":3},
      {"type":"connector","x":622,"y":262,"w":151,"h":90,"color":"#16A34A","zIndex":3},
      {"type":"connector","x":622,"y":284,"w":151,"h":180,"color":"#7C3AED","zIndex":3},
      {"type":"sticky","x":84,"y":608,"w":286,"h":150,"text":"Conflict Resolution\\nCRDT updates merge concurrent & offline edits without lost changes.","color":"#FEF08A","textColor":"#0F172A","textAlign":"left","textVAlign":"top","zIndex":2},
      {"type":"sticky","x":397,"y":608,"w":286,"h":150,"text":"Persistence\\nSnapshots + incremental updates compact cleanly for fast 2,000-object loads.","color":"#BBF7D0","textColor":"#0F172A","textAlign":"left","textVAlign":"top","zIndex":2},
      {"type":"sticky","x":710,"y":608,"w":286,"h":150,"text":"Open Questions\\n- Rate limits per board?\\n- Add comment pins on bottlenecks.","color":"#FED7AA","textColor":"#0F172A","textAlign":"left","textVAlign":"top","zIndex":2}
    ]',
    1,
    3
  ),
  (
    'brainstorm-ai',
    'Brainstorm & AI Cluster',
    'Workshop starter with mixed sticky notes ready for one-click AI clustering, theme frames, and summary action items.',
    'Workshop',
    '[
      {"type":"text","x":60,"y":36,"w":580,"h":44,"text":"Brainstorm & AI Synthesis","color":"#0F172A","textColor":"#0F172A","fontSize":28,"isBold":true,"textAlign":"left","zIndex":1},
      {"type":"text","x":60,"y":82,"w":820,"h":30,"text":"Select all sticky notes below, open AI in the top bar, and run Cluster Selected Stickies","color":"#64748B","textColor":"#64748B","fontSize":14,"isBold":false,"textAlign":"left","zIndex":1},
      {"type":"frame","x":60,"y":156,"w":530,"h":516,"text":"Raw Ideas (Select all to cluster)","color":"#FEF08A","textColor":"#854D0E","fontSize":15,"isBold":true,"zIndex":0},
      {"type":"frame","x":660,"y":156,"w":360,"h":516,"text":"AI Themes & Next Steps","color":"#E2E8F0","textColor":"#334155","fontSize":15,"isBold":true,"zIndex":0},
      {"type":"sticky","x":84,"y":186,"w":228,"h":132,"text":"Speed up initial load for boards with 2,000+ objects","color":"#FEF08A","textColor":"#0F172A","textAlign":"left","textVAlign":"top","zIndex":2},
      {"type":"sticky","x":338,"y":186,"w":228,"h":132,"text":"Export boards to PNG, SVG, and PDF from the menu","color":"#BFDBFE","textColor":"#0F172A","textAlign":"left","textVAlign":"top","zIndex":2},
      {"type":"sticky","x":84,"y":342,"w":228,"h":132,"text":"Keep top menu uncluttered on smaller laptop screens","color":"#FED7AA","textColor":"#0F172A","textAlign":"left","textVAlign":"top","zIndex":2},
      {"type":"sticky","x":338,"y":342,"w":228,"h":132,"text":"Add keyboard shortcut cheat sheet inside board help","color":"#BBF7D0","textColor":"#0F172A","textAlign":"left","textVAlign":"top","zIndex":2},
      {"type":"sticky","x":84,"y":498,"w":228,"h":132,"text":"Show unread @mentions count cleanly on comments icon","color":"#FBCFE8","textColor":"#0F172A","textAlign":"left","textVAlign":"top","zIndex":2},
      {"type":"sticky","x":338,"y":498,"w":228,"h":132,"text":"Save automatic restore point before every AI edit","color":"#DDD6FE","textColor":"#0F172A","textAlign":"left","textVAlign":"top","zIndex":2},
      {"type":"connector","x":596,"y":414,"w":58,"h":0,"color":"#2563EB","zIndex":3},
      {"type":"text","x":692,"y":216,"w":296,"h":240,"text":"Try the AI Facilitator:\\n\\n1. Drag a box to select all 6 stickies.\\n2. Click AI in the top bar.\\n3. Run Cluster Selected Stickies.\\n4. Run Board Summary for action items.\\n5. Press Ctrl+Z to undo for everyone.","color":"#475569","textColor":"#475569","fontSize":14,"isBold":false,"textAlign":"left","textVAlign":"top","zIndex":2}
    ]',
    1,
    4
  )
ON DUPLICATE KEY UPDATE
  name = VALUES(name),
  description = VALUES(description),
  category = VALUES(category),
  objects_json = VALUES(objects_json),
  is_active = VALUES(is_active),
  sort_order = VALUES(sort_order);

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

-- M6: Async AI facilitator jobs (cluster, diagram, summarize, critique, voice) with progress and CRDT undo metadata
CREATE TABLE IF NOT EXISTS ai_jobs (
  id VARCHAR(64) PRIMARY KEY,
  board_id VARCHAR(64) NOT NULL,
  user_id VARCHAR(64) NULL,
  task_type ENUM('cluster', 'diagram', 'summarize', 'critique', 'voice') NOT NULL,
  status ENUM('queued', 'running', 'completed', 'failed', 'cancelled') NOT NULL DEFAULT 'queued',
  progress INT NOT NULL DEFAULT 0,
  stage VARCHAR(120) NOT NULL DEFAULT 'Queued',
  input_json JSON NULL,
  result_json JSON NULL,
  apply_meta_json JSON NULL,
  model VARCHAR(80) NOT NULL DEFAULT '',
  prompt_tokens INT NOT NULL DEFAULT 0,
  output_tokens INT NOT NULL DEFAULT 0,
  total_tokens INT NOT NULL DEFAULT 0,
  latency_ms INT NOT NULL DEFAULT 0,
  error_message VARCHAR(500) NOT NULL DEFAULT '',
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL,
  completed_at BIGINT NULL,
  INDEX idx_ai_jobs_board_time (board_id, created_at),
  INDEX idx_ai_jobs_status (status, updated_at),
  CONSTRAINT fk_ai_jobs_board FOREIGN KEY (board_id) REFERENCES boards(id) ON DELETE CASCADE,
  CONSTRAINT fk_ai_jobs_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
);

