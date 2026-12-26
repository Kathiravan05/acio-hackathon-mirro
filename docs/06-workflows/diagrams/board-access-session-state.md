# State Diagram — Board Access & Session Lifecycle

Client, RBAC, and live WebSocket access states when opening or collaborating on a board URL.

```mermaid
stateDiagram-v2
  [*] --> Unauthenticated: Open board URL without token
  Unauthenticated --> LoginRedirect: Redirect to login with next param
  LoginRedirect --> Authenticated: Valid Bearer token stored
  Authenticated --> AccessDenied: Access check or WS returns 403
  Authenticated --> ReadOnlyBoard: Role is viewer or commenter
  Authenticated --> EditableBoard: Role is editor or owner
  ReadOnlyBoard --> CanvasPanZoom: Editing tools and CRDT writes disabled
  EditableBoard --> CanvasEditing: Seven tools, styling, layers, live Yjs sync &amp; Undo
  CanvasPanZoom --> CanvasEditing: access:updated (upgraded to editor)
  CanvasEditing --> CanvasPanZoom: access:updated (downgraded to viewer/commenter)
  CanvasPanZoom --> AccessDenied: access:revoked (WS close 4003, halt reconnect)
  CanvasEditing --> AccessDenied: access:revoked (WS close 4003, clear queue)
  AccessDenied --> [*]: Click Back to Dashboard
```

[← Back to UML & Workflows](../workflows.md)
