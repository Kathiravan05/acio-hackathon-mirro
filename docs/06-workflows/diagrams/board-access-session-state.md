# State Diagram — Board Access & Session Lifecycle

Client and RBAC access states when opening a board URL.

```mermaid
stateDiagram-v2
  [*] --> Unauthenticated: Open board URL without token
  Unauthenticated --> LoginRedirect: Redirect to login with next param
  LoginRedirect --> Authenticated: Valid Bearer token stored
  Authenticated --> AccessDenied: GET access returns 403
  Authenticated --> ReadOnlyBoard: Role is viewer or commenter
  Authenticated --> EditableBoard: Role is editor or owner
  ReadOnlyBoard --> CanvasPanZoom: Editing tools and batch saves disabled
  EditableBoard --> CanvasEditing: Seven tools styling mirror layers Undo and Redo
  AccessDenied --> [*]: Click Back to Dashboard
```

[← Back to UML & Workflows](../workflows.md)
