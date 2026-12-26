# M4: Snapshot Hydration & Incremental Compaction Sequence

Compact 2-part sequence showing fast snapshot hydration, delta logging, and auto/manual compaction.

## A. Room Load (Fast Snapshot Path)

```mermaid
sequenceDiagram
  autonumber
  participant R as Rooms
  participant S as Sync
  participant DB as MySQL

  R->>S: seedRoomDocFromDb()
  S->>DB: Get snapshot + board
  alt Valid snapshot
    S->>DB: Get deltas (seq > snap)
    S->>S: Merge into temp Y.Doc
    alt Decode & clock check OK
      S->>S: Apply to room Y.Doc
    else Corrupt or missing clocks
      S->>DB: Fallback board_objects
    end
  else Missing snapshot
    S->>DB: Load board_objects
  end
  S-->>R: { name, bg, seqNum }
```

## B. Flush, Auto-Compact & Manual Compact

```mermaid
sequenceDiagram
  autonumber
  participant H as History API
  participant R as Rooms
  participant DB as MySQL

  Note over R,DB: Auto-compact on flush
  R->>DB: Flush objects + board
  R->>DB: Append delta (seq+1)
  alt >= 40 updates or 512 KB
    R->>DB: Save snapshot + prune
    R->>R: Reset counters
  end

  Note over H,DB: Manual compact (Owner+)
  H->>DB: Save snapshot + prune
  H->>R: markRoomCompacted(seq)
```

[← Back to UML & Workflows](../workflows.md)
