# ERD — M5 Comments & Notifications

Focused entity-relationship diagram for M5 (`board_comments`, `notifications`) and their linked parent tables.

```mermaid
erDiagram
  users ||--o{ board_comments : authors
  users ||--o{ board_comments : resolves
  boards ||--o{ board_comments : hosts
  board_objects ||--o{ board_comments : anchors
  board_comments ||--o{ board_comments : replies_to
  users ||--o{ notifications : receives
  users ||--o{ notifications : triggers
  boards ||--o{ notifications : links_to
  board_comments ||--o{ notifications : references

  board_comments {
    varchar id PK
    varchar board_id FK
    varchar parent_id FK
    varchar object_id FK
    int anchor_x
    int anchor_y
    varchar body
    json mentions_json
    tinyint is_resolved
    varchar resolved_by FK
    bigint resolved_at
    varchar author_id FK
    bigint created_at
    bigint updated_at
  }

  notifications {
    varchar id PK
    varchar user_id FK
    varchar actor_id FK
    varchar board_id FK
    varchar comment_id FK
    varchar type
    varchar title
    varchar body
    tinyint is_read
    bigint created_at
  }
```

[← Back to Database Design](../database-design.md)
