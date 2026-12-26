# M4: Snapshot Hydration, Compaction & Scale Flow

Split into two vertical flows so neither graph shrinks sideways on GitHub.

## A. Hydration & Auto-Compaction Flow

```mermaid
flowchart TB
  Start(["Open Board"]) --> Snap{"Valid snapshot?"}
  Snap -->|Yes| Replay["Apply snap + deltas"]
  Snap -->|No| SqlLoad["Load board_objects"]
  Replay --> Check{"Decode OK &<br/>no missing clocks?"}
  Check -->|Yes| Ready["Y.Doc ready<br/>(429ms @ 2k objs)"]
  Check -->|No| SqlLoad
  SqlLoad --> Ready

  Ready --> Edit["WS / REST edit"]
  Edit --> Flush["180ms flush + delta"]
  Flush --> Limit{">= 40 updates<br/>or 512 KB?"}
  Limit -->|Yes| Compact["Save snap + prune"]
  Limit -->|No| Ready
  Compact --> Ready
```

## B. 2,000-Object Render Guard

```mermaid
flowchart TB
  Frame(["render() frame"]) --> Guard{"objects > 250<br/>OR panning?"}
  Guard -->|Yes| Skip["Skip O(N^2) occlusion<br/>(smooth pan)"]
  Guard -->|No| Run["Draw hidden badges"]
```

[← Back to UML & Workflows](../workflows.md)
