# 06 — Canvas Documentation

## 1. Overview
Mirro renders an infinite 2D collaborative whiteboard on a single HiDPI HTML5 `<canvas>` element (`#boardCanvas` in `public/board.html`) with no third-party canvas framework.

Primary source files:
- `public/board.html`
- `public/js/board/state.js` — in-memory canvas state, tool selection, camera, selection set
- `public/js/board/geometry.js` — world/screen transforms, bounding boxes, connector math, rotation
- `public/js/board/renderer.js` — HiDPI rendering, grid background, viewport culling, fast-pan LOD
- `public/js/board/hit-testing.js` — point/box hit testing, resize & rotate handles, stacked object detection
- `public/js/board/interactions.js` — mouse/wheel/keyboard interactions, pan, zoom, drag, multi-select
- `public/js/board/editor.js` — inline textarea text editor, formatting toolbar, layer ordering
- `public/js/board/layers-stack.js` — layers panel and stacked-object picker
- `public/js/board/export.js` — PNG, SVG, and binary PDF 1.4 export
- `src/constants/board.constants.js` — shared object type defaults & limits

## 2. Coordinate System & Infinite Canvas
- **World coordinates:** Unbounded logical space `(x, y)` clamped server-side for safety (`clampCoord` in `src/utils/validation.js`).
- **Camera transform:** Stores pan offset (`panX`, `panY`) and scale (`zoom`). World-to-screen and screen-to-world helpers live in `public/js/board/geometry.js`.
- **HiDPI scaling:** `renderer.js` resizes the canvas backing store by `window.devicePixelRatio` so lines and text remain crisp on Retina displays.
- **Pan & Zoom:** Hand tool (`H` or hold `Space`), scroll/wheel zoom, zoom controls (`Ctrl+-`, `Ctrl++`, `Ctrl+0` reset), and **Fit** button to frame all objects.

## 3. Supported Object Types (`ALLOWED_TYPES`)

| Type | Shortcut | Default Size (`w x h`) | Default Fill | Notes |
|---|---|---|---|---|
| `sticky` | `S` | `220 x 180` | `#FEF08A` | Rounded sticky note with word-wrapped text |
| `rect` | `R` | `220 x 140` | `#BFDBFE` | Rectangle shape with bold centered label |
| `ellipse` | `O` | `190 x 140` | `#BBF7D0` | Oval/ellipse shape |
| `halfcircle` | `D` | `200 x 120` | `#DDD6FE` | Half-circle/dome shape |
| `text` | `T` | `220 x 48` | `#0F172A` | Borderless editable text box with optional `bgColor` |
| `connector` | `L` | `180 x 0` | `#334155` | Directed arrow using signed `(w, h)` vector from `(x, y)` |
| `frame` | `F` | `520 x 360` | `#E2E8F0` | Translucent dashed container rendered beneath shapes |

## 4. Object Data Structure
Every object stored in `board_objects` and mirrored in Yjs `Y.Map('objects')` follows this shape:

```json
{
  "id": "obj_example",
  "boardId": "b_example",
  "type": "sticky",
  "x": 120,
  "y": 140,
  "w": 220,
  "h": 180,
  "text": "Investigate slow query",
  "color": "#FEF08A",
  "rotation": 0,
  "textColor": "#0F172A",
  "fontFamily": "sans",
  "fontSize": 0,
  "isBold": false,
  "isItalic": false,
  "bgColor": "",
  "flipX": false,
  "flipY": false,
  "textAlign": "",
  "textVAlign": "",
  "zIndex": 1
}
```

## 5. Rendering Pipeline & 2,000-Object Performance
`public/js/board/renderer.js`:
1. Computes the visible world viewport (`cullMinX..cullMaxX`, `cullMinY..cullMaxY`) and skips off-screen objects completely.
2. Separates visible items into three passes: **frames** (bottom), **shapes** (middle, sorted by `zIndex`), and **connectors** (top).
3. Enables a **fast rendering path** during active panning/zooming, when `zoom < 0.55`, or when more than `120` objects are visible; skips tiny text when `zoom < 0.28 && visibleCount > 350`.
4. Draws live selection handles, marquee box, remote collaborator cursors/selections/transforms, and comment pin badges on top.

```mermaid
flowchart TD
    Frame[Animation Frame]
    Cull[Viewport Bounds Culling]
    Split[Split Frames Shapes Connectors]
    LOD[Check Zoom and Fast Pan Mode]
    DrawFrames[Draw Translucent Frames]
    DrawShapes[Draw Shapes and Text]
    DrawConn[Draw Connector Arrows]
    Overlays[Draw Selection Handles Cursors Pins]

    Frame --> Cull
    Cull --> Split
    Split --> LOD
    LOD --> DrawFrames
    DrawFrames --> DrawShapes
    DrawShapes --> DrawConn
    DrawConn --> Overlays
```

## 6. Editing, Selection & Styling
- **Select & Multi-Select (`V`):** Click an object, `Shift+Click` to toggle multiple, or drag a marquee box. Right-click or `Alt+Click` opens the **Stacked Objects** popover when items overlap.
- **Move & Resize:** Drag selected object(s) to move; drag corner/edge handles to resize (connector endpoints drag independently).
- **Transform:** Rotate in `+45°` steps or drag top handle; mirror horizontally (`↔`) or vertically (`↕`).
- **Styling Toolbar (`#selectionBar`):** Fill color palette + custom picker, text color, font family (`sans`, `serif`, `mono`, `rounded`, `hand`), font size (`Auto`, `12`–`40`), bold/italic, horizontal & vertical alignment, and layer ordering (`Ctrl+]`, `Ctrl+[`, `Ctrl+Shift+]`, `Ctrl+Shift+[`).
- **Inline Text Editing:** Double-click or press `Enter` to open `#inlineEditor` positioned over the object.
- **Export (`public/js/board/export.js`):** Exports the board to PNG image, SVG vector, or binary PDF 1.4 directly in the browser from the **⋯** menu.

## 7. Undo and Redo
- **Per-user canvas Undo/Redo:** Uses Yjs `Y.UndoManager` scoped to the local user's transaction origin (`realtime-sync.js`), so `Ctrl+Z` / `Ctrl+Y` undoes **your own edits** without reverting another collaborator's work.
- **Synced AI Undo/Redo:** Integrated with `ai-facilitator.js` (`Ctrl+Z` checks whether the latest un-undone change is an AI job newer than your last local edit, or you can click **Undo** / **Redo** on the job card).

## Related Documentation
- [07-REALTIME-CRDT-DOCUMENTATION.md](./07-REALTIME-CRDT-DOCUMENTATION.md)
- [08-PERSISTENCE-AND-HISTORY.md](./08-PERSISTENCE-AND-HISTORY.md)
- [16-SEQUENCE-DIAGRAMS.md](./16-SEQUENCE-DIAGRAMS.md) (SD-07 to SD-11)
