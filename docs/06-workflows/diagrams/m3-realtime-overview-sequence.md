# M3 Sequence Diagram: Realtime Collaboration Overview

Renamed from `crdt-realtime-sync-sequence.md`. For full step-by-step M3 flows, see the dedicated pages:

- [CRDT Sync](./m3-crdt-sync-sequence.md)
- [Live Cursors & Names](./m3-live-cursors-presence-sequence.md)
- [10+ Concurrent Editors](./m3-concurrent-editors-sequence.md)
- [Reconnect & Offline Edits Merge](./m3-offline-reconnect-merge-sequence.md)

```mermaid
sequenceDiagram
  autonumber
  actor EdA as Editor A
  actor VwB as Viewer B
  participant Srv as WS + Y.Doc
  participant DB as MySQL

  EdA->>Srv: Connect /ws/boards/:id
  Srv->>DB: Check token & role
  DB-->>Srv: role = editor
  Srv-->>EdA: yjs:sync + presence
  Srv-->>VwB: presence:join
  EdA->>Srv: presence:cursor (35ms)
  Srv-->>VwB: Live cursor + name
  EdA->>Srv: yjs:update (delta)
  Srv-->>VwB: Broadcast delta
  Srv->>DB: Flush + logs (180ms)
```

[← Back to UML & Workflows](../workflows.md)
