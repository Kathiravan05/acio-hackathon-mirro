# ERD — M4 Persistence & Version History

Focused close-up view of the M4 binary Yjs persistence tables (`board_snapshots`, `board_updates`, `board_versions`) and their links to `boards` and `users`.

```mermaid
erDiagram
  direction TB
  boards ||--o| board_snapshots : "compacts to"
  boards ||--o{ board_updates : "appends delta"
  boards ||--o{ board_versions : "saves point"
  users ||--o{ board_versions : "created by"

  boards {
    varchar id PK
    varchar name
    varchar bg_color
  }
  board_snapshots {
    varchar board_id PK
    bigint seq_num
    mediumblob state_blob
    int object_count
    int byte_size
    bigint updated_at
  }
  board_updates {
    bigint id PK
    varchar board_id FK
    bigint seq_num
    mediumblob update_blob
    int byte_size
    bigint created_at
  }
  board_versions {
    varchar id PK
    varchar board_id FK
    varchar label
    enum source
    mediumblob state_blob
    int object_count
    int byte_size
    varchar created_by FK
    bigint created_at
  }
  users {
    varchar id PK
    varchar name
  }
```

[← Back to Database Design](../database-design.md) | [Full 14-Table ERD](./erd.md)
