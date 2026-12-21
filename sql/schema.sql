CREATE DATABASE IF NOT EXISTS mirro
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

USE mirro;

CREATE TABLE IF NOT EXISTS users (
  id            VARCHAR(64) PRIMARY KEY,
  name          VARCHAR(80) NOT NULL,
  email         VARCHAR(160) NOT NULL UNIQUE,
  password_hash VARCHAR(255) NOT NULL,
  color         VARCHAR(20) NOT NULL DEFAULT '#2563EB',
  created_at    BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash VARCHAR(64) PRIMARY KEY,
  user_id    VARCHAR(64) NOT NULL,
  created_at BIGINT NOT NULL,
  expires_at BIGINT NOT NULL,
  INDEX idx_sessions_user (user_id),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS boards (
  id         VARCHAR(64) PRIMARY KEY,
  name       VARCHAR(100) NOT NULL,
  owner_id   VARCHAR(64) NOT NULL,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL,
  INDEX idx_boards_owner (owner_id),
  FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS board_members (
  board_id VARCHAR(64) NOT NULL,
  user_id  VARCHAR(64) NOT NULL,
  role     ENUM('owner', 'editor', 'commenter', 'viewer') NOT NULL,
  added_at BIGINT NOT NULL,
  PRIMARY KEY (board_id, user_id),
  FOREIGN KEY (board_id) REFERENCES boards(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id)  REFERENCES users(id)  ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS board_objects (
  id         VARCHAR(64) PRIMARY KEY,
  board_id   VARCHAR(64) NOT NULL,
  type       ENUM('sticky', 'rect', 'ellipse', 'text', 'connector', 'frame') NOT NULL,
  x          DOUBLE NOT NULL DEFAULT 100,
  y          DOUBLE NOT NULL DEFAULT 100,
  w          DOUBLE NOT NULL DEFAULT 180,
  h          DOUBLE NOT NULL DEFAULT 140,
  text       TEXT NOT NULL,
  color      VARCHAR(20) NOT NULL DEFAULT '#FEF08A',
  z_index    INT NOT NULL DEFAULT 10,
  author_id  VARCHAR(64) NULL,
  updated_at BIGINT NOT NULL,
  INDEX idx_objects_board (board_id),
  FOREIGN KEY (board_id) REFERENCES boards(id) ON DELETE CASCADE
);
