# Entity Relationship Diagram (ERD) — Full 16-Table Overview

Top-to-bottom overview of all 16 tables in `sql/schema.sql`. For even larger close-up views by domain, see:
- [Accounts, Sessions & Workspaces ERD](./erd-accounts-workspaces.md)
- [Boards, Canvas Objects, Sharing & Audit ERD](./erd-boards-canvas-audit.md)
- [M4 Persistence & Version History ERD](./erd-persistence-history.md)
- [M5 Comments & Notifications ERD](./erd-comments-notifications.md)

```mermaid
erDiagram
  direction TB
  users ||--o{ sessions : "has"
  users ||--o{ workspaces : "owns"
  users ||--o{ workspace_members : "joins"
  users ||--o{ boards : "owns"
  users ||--o{ board_members : "member"
  users ||--o{ share_links : "creates"
  users ||--o{ activity_logs : "acts"
  users ||--o{ user_audit_logs : "audits"
  users ||--o{ board_versions : "saves"
  users ||--o{ board_comments : "comments"
  users ||--o{ notifications : "receives"

  workspaces ||--o{ workspace_members : "has"
  workspaces ||--o{ boards : "groups"

  boards ||--o{ board_members : "grants"
  boards ||--o{ board_objects : "contains"
  boards ||--o| board_snapshots : "compacts"
  boards ||--o{ board_updates : "deltas"
  boards ||--o{ board_versions : "versions"
  boards ||--o{ board_comments : "threads"
  boards ||--o{ notifications : "notifies"
  boards ||--o{ share_links : "shares"
  boards ||--o{ activity_logs : "logs"
  boards ||--o{ user_audit_logs : "refs"
  board_objects ||--o{ board_comments : "anchors"

  templates ||--o{ boards : "seeds"

  users {
    varchar id PK
    varchar email UK
  }
  sessions {
    varchar token_hash PK
    varchar user_id FK
  }
  workspaces {
    varchar id PK
    varchar owner_id FK
  }
  workspace_members {
    varchar workspace_id PK
    varchar user_id PK
  }
  boards {
    varchar id PK
    varchar owner_id FK
    varchar workspace_id FK
  }
  board_members {
    varchar board_id PK
    varchar user_id PK
    varchar invited_by FK
  }
  board_objects {
    varchar id PK
    varchar board_id FK
    varchar type
  }
  board_snapshots {
    varchar board_id PK
    bigint seq_num
  }
  board_updates {
    bigint id PK
    varchar board_id FK
    bigint seq_num
  }
  board_versions {
    varchar id PK
    varchar board_id FK
    varchar created_by FK
  }
  templates {
    varchar id PK
    tinyint is_active
  }
  share_links {
    varchar token PK
    varchar board_id FK
  }
  activity_logs {
    varchar id PK
    varchar board_id FK
  }
  user_audit_logs {
    varchar id PK
    varchar user_id FK
    varchar board_id FK
  }
  board_comments {
    varchar id PK
    varchar board_id FK
    varchar parent_id FK
    varchar object_id FK
    varchar author_id FK
  }
  notifications {
    varchar id PK
    varchar user_id FK
    varchar board_id FK
    varchar comment_id FK
    varchar type
  }
```

[← Back to Database Design](../database-design.md)
