# M3 Sequence Diagram: 10+ Concurrent Editors Without Conflicts

Supports 10+ simultaneous editors (room cap `64`) on a shared `Y.Doc` with additive creates, per-field merges, deterministic same-key resolution, and isolated undo.

## 1. Concurrent Adds (Different IDs)

```mermaid
sequenceDiagram
  autonumber
  actor E1 as Editor 1
  actor E2 as Editor 2
  actor E3 as Editors 3..12
  participant Srv as Shared Y.Doc

  par Simultaneous creates
    E1->>Srv: Add obj_a
  and
    E2->>Srv: Add obj_b
  and
    E3->>Srv: Add obj_c..l
  end
  Srv-->>E1: obj_a..obj_l
  Srv-->>E2: obj_a..obj_l
  Srv-->>E3: obj_a..obj_l
```

## 2. Same Object: Different vs Same Field

```mermaid
sequenceDiagram
  autonumber
  actor E1 as Editor 1
  actor E2 as Editor 2
  participant Srv as Shared Y.Doc

  Note over E1,Srv: Different fields merge both
  E1->>Srv: obj_1.color = yellow
  E2->>Srv: obj_1.x = 420
  Srv-->>E1: yellow + x=420
  Srv-->>E2: yellow + x=420

  Note over E1,Srv: Same field picks LWW winner
  E1->>Srv: obj_1.text = "A"
  E2->>Srv: obj_1.text = "B"
  Srv-->>E1: Winning text (clock/id)
  Srv-->>E2: Winning text (clock/id)
```

## 3. Isolated Per-User Undo & Flush

```mermaid
sequenceDiagram
  autonumber
  actor E1 as Editor 1
  actor E2 as Others (2..12)
  participant Srv as Shared Y.Doc
  participant DB as MySQL

  E1->>E1: Undo (LOCAL_ORIGIN)
  E1->>Srv: Delete only obj_a
  Srv-->>E2: obj_a removed only
  Srv->>DB: Single batch flush (180ms)
```

[← Back to UML & Workflows](../workflows.md)
