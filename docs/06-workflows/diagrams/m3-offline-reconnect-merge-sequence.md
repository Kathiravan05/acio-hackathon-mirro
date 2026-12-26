# M3 Sequence Diagram: Reconnect & Offline Edits Merge

Offline and unacked edits persist in `localStorage` (`mirro_offline_queue:<boardId>`) and merge via Yjs CRDT on reconnect.

## 1. Go Offline & Queue Edits

```mermaid
sequenceDiagram
  autonumber
  actor A as Editor A
  participant LS as localStorage
  actor B as Editor B
  participant Srv as WS + Y.Doc

  A->>A: Offline / drop / 4s timeout
  A->>A: requeueInFlight()
  A->>LS: Save queue bytes
  A->>A: Edit sticky offline
  A->>LS: Merge & save bytes
  B->>Srv: Edit online (yjs:update)
```

## 2. Refresh, Reconnect & Merge

```mermaid
sequenceDiagram
  autonumber
  actor A as Editor A
  participant LS as localStorage
  participant Srv as WS + Y.Doc
  actor B as Editor B

  A->>LS: init() restores queue
  A->>A: Render (canReplaceDoc=false)
  A->>Srv: Reconnect (1s..10s)
  Srv-->>A: yjs:sync (B's state)
  A->>A: Merge (do not replace)
  A->>Srv: yjs:update (clientSeq)
  Srv-->>A: yjs:ack (clientSeq)
  A->>LS: Clear queue key
  Srv-->>B: yjs:update (A's edits)
```

## 3. Access Revoked (Close 4003)

```mermaid
sequenceDiagram
  autonumber
  actor A as Editor A
  participant LS as localStorage
  participant Srv as WS Gateway

  Srv-->>A: access:revoked + 4003
  A->>LS: Clear queue key
  A->>A: Stop reconnect loop
  A->>A: Status: Access removed
```

[← Back to UML & Workflows](../workflows.md)
