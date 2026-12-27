# M4: Version History Save & Reversible Restore Sequence

Compact 2-part sequence showing manual version checkpoints and reversible restore with live WebSocket sync.

## A. Save Version (Editor+)

```mermaid
sequenceDiagram
  autonumber
  participant UI as History UI
  participant API as History API
  participant R as Rooms
  participant DB as MySQL

  UI->>API: POST /versions
  API->>R: Capture Y.Doc state
  API->>DB: Insert version
  API->>DB: Prune (> 30)
  API-->>UI: 201 Created (version)
```

## B. Safe Reversible Restore (Editor+)

```mermaid
sequenceDiagram
  autonumber
  participant UI as History UI
  participant API as History API
  participant R as Rooms
  participant DB as MySQL

  UI->>API: POST /:id/restore
  API->>DB: Fetch state_blob
  alt Missing or corrupt
    API-->>UI: 404 or 422
  else Valid blob
    API->>DB: Save safety backup
    API->>R: replaceRoomState(no broadcast)
    R-->>API: Post-restore live Y.Doc + delta
    API->>DB: Upsert objs + delete removed + snap
    alt DB write fails
      API->>R: Revert room to backup
      API-->>UI: 500 Error
    else DB committed
      API->>R: markRoomCompacted(seq)
      API->>R: broadcastSyncDelta()
      R-->>UI: WS yjs:update
      API->>R: broadcast comment:reload
      R-->>UI: WS comment:reload (all tabs)
      API-->>UI: 200 OK
    end
  end
```

[← Back to UML & Workflows](../workflows.md)
