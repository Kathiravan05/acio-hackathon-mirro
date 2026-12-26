# Real-Time CRDT Sync, Persistence & Presence Sequence Diagram

Live room join, presence cursors, RBAC-checked Yjs delta sync, and debounced MySQL flush.

```mermaid
sequenceDiagram
  autonumber
  actor EdA as Editor A
  actor VwB as Viewer B
  participant Srv as Server (WS + Y.Doc)
  participant DB as MySQL

  EdA->>Srv: Connect /ws/boards/:id
  Srv->>DB: Check token & role
  DB-->>Srv: role = editor
  Srv-->>EdA: Connected + presence + board state
  Srv-->>VwB: presence:join

  EdA->>Srv: Move cursor (35ms)
  Srv-->>VwB: Live cursor + name

  EdA->>Srv: Edit board (yjs:update)
  Srv->>Srv: Check role >= editor & merge Y.Doc
  Srv-->>VwB: Broadcast delta live
  Srv->>DB: Save batch (180ms debounce)

  VwB->>Srv: Unauthorized edit
  Srv-->>VwB: Error: FORBIDDEN

  EdA->>Srv: Disconnect
  Srv-->>VwB: presence:leave
```

[← Back to UML & Workflows](../workflows.md)
