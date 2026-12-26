# M3 Sequence Diagram: CRDT Sync

Split into compact diagrams (3–4 participants, short labels) so every step renders large and readable.

## 1. Room Join & Initial Sync

```mermaid
sequenceDiagram
  autonumber
  actor EdA as Editor A
  participant GW as Server (WS)
  participant Room as Y.Doc Room
  participant DB as MySQL

  EdA->>GW: Connect /ws/boards/:id
  GW->>DB: Auth token + role
  DB-->>GW: role = editor
  GW->>Room: acquireRoom()
  Room->>DB: Load board & objects
  DB-->>Room: Rows
  GW-->>EdA: ws:connected
  GW-->>EdA: yjs:sync (state)
```

## 2. Live Delta Sync & Save

```mermaid
sequenceDiagram
  autonumber
  actor EdA as Editor A
  actor VwB as Viewer B
  participant Srv as WS + Y.Doc
  participant DB as MySQL

  EdA->>EdA: Local edit + queue
  EdA->>Srv: yjs:update (clientSeq)
  Srv->>Srv: Check role >= editor
  Srv->>Srv: Y.applyUpdate()
  Srv-->>EdA: yjs:ack (clientSeq)
  Srv-->>VwB: yjs:update (delta)
  Srv->>DB: Flush + logs (180ms)
```

## 3. RBAC Guard & REST Parity

```mermaid
sequenceDiagram
  autonumber
  actor EdA as Editor A
  actor VwB as Viewer B
  participant Srv as WS + Y.Doc
  participant API as REST API

  EdA->>Srv: Rename meta.name
  Srv->>Srv: Guard reverts name
  Srv-->>EdA: Revert + FORBIDDEN
  VwB->>Srv: Attempt edit
  Srv-->>VwB: ws:error FORBIDDEN
  API->>Srv: applyRestMutation()
  Srv-->>EdA: yjs:update
  Srv-->>VwB: yjs:update
```

[← Back to UML & Workflows](../workflows.md)
