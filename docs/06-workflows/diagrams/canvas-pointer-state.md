# State Diagram — Canvas Pointer Interaction (`public/js/board/interactions.js`)

Pointer, selection, handle drag, and inline text editing state transitions on the Canvas 2D board.

```mermaid
stateDiagram-v2
  direction LR
  [*] --> Idle
  Idle --> Panning: Hand tool H or Space drag
  Idle --> CreatingObject: Shape tool S R O D T L F drag
  Idle --> MarqueeSelecting: Select tool drag on empty canvas
  Idle --> MovingSelection: Drag selected objects
  Idle --> ResizingObject: Drag corner resize handle
  Idle --> ReaimingConnector: Drag connector endpoint handle
  Idle --> RotatingObject: Drag rotation handle with Shift snap
  Idle --> InlineTextEdit: Double click object or frame prompt

  CreatingObject --> Idle: POST object and push Undo
  MovingSelection --> Idle: POST batch and push Undo
  ResizingObject --> Idle: PATCH object and push Undo
  ReaimingConnector --> Idle: PATCH object and push Undo
  RotatingObject --> Idle: PATCH object and push Undo
  InlineTextEdit --> Idle: Blur or Enter saves text
  MarqueeSelecting --> Idle: Update selectedIds
  Panning --> Idle: Pointer up
```

[← Back to UML & Workflows](../workflows.md)
