# ERD — Boards, Canvas Objects, Sharing & Audit

Focused close-up view of templates, boards, per-board RBAC members, canvas objects, expiring share links, and activity/audit logs.

```mermaid
erDiagram
  direction LR
  templates ||--o{ boards : "seeds"
  boards ||--o{ board_members : "grants RBAC"
  boards ||--o{ board_objects : "contains"
  boards ||--o{ share_links : "exposes"
  boards ||--o{ activity_logs : "records"
  boards ||--o{ user_audit_logs : "refs"

  templates {
    varchar id PK
    varchar name
    json objects_json
    tinyint is_active
  }
  boards {
    varchar id PK
    varchar name
    varchar owner_id FK
    varchar workspace_id FK
    varchar bg_color
  }
  board_members {
    varchar board_id PK
    varchar user_id PK
    enum role
    varchar invited_by FK
  }
  board_objects {
    varchar id PK
    varchar board_id FK
    varchar type
    int x
    int y
    int w
    int h
    int z_index
  }
  share_links {
    varchar token PK
    varchar board_id FK
    enum role
    bigint expires_at
  }
  activity_logs {
    varchar id PK
    varchar board_id FK
    varchar user_id FK
    varchar action
  }
  user_audit_logs {
    varchar id PK
    varchar user_id FK
    varchar board_id FK
    varchar action
  }
```

[← Back to Database Design](../database-design.md) | [Full 14-Table ERD](./erd.md) | [M4 Persistence & Version History ERD](./erd-persistence-history.md)
