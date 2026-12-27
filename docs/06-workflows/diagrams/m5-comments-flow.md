# M5: Comments, `@mentions` & Role Access Flow

Split into two vertical (`TB`) flowcharts so both render large and legible on GitHub.

## A. Pin, Mention Check & Live Broadcast Flow

```mermaid
flowchart TB
  Start(["Click Object / Selection<br/>'Comment' / Badge"]) --> Anchor{"Object-scoped or<br/>canvas-pinned?"}
  Anchor -->|Object| ObjPin["Anchor to object_id<br/>('This object' tab)"]
  Anchor -->|Canvas| CoordPin["Anchor to (anchor_x, anchor_y)"]
  ObjPin --> Compose["Write text + @autocomplete<br/>(@all or email on dup names)"]
  CoordPin --> Compose
  Compose --> Send["POST /api/boards/:id/comments"]
  Send --> MemberCheck{"Valid @mentions?<br/>(no self, dup name, non-member)"}
  MemberCheck -->|No| Warn["400: non-member / self /<br/>ambiguous duplicate name"]
  MemberCheck -->|Yes| Expand["Expand @all/@everyone<br/>(excluding author)"]
  Expand --> Save["Save row in board_comments<br/>(replies collapsed by default)"]
  Save --> Broadcast["WS broadcast comment:created<br/>(red pending @ badge until reply)"]
  Broadcast --> Alert["Save + push private bell alert<br/>to @mentioned & replied users"]
```

## B. Role Access Decision Flow

```mermaid
flowchart TB
  Req(["Request on /comments"]) --> Auth{"Valid Bearer<br/>token?"}
  Auth -->|No| R401["401 Unauthorized"]
  Auth -->|Yes| Mem{"Board member?"}
  Mem -->|No| R403A["403 Forbidden"]
  Mem -->|Yes| Action{"Read or Write?"}
  Action -->|Read| R200["200 OK (All 4 roles<br/>see comments & @mentions)"]
  Action -->|Write| Role{"commenter / editor<br/>/ owner?"}
  Role -->|No (viewer)| R403B["403 Forbidden"]
  Role -->|Yes| Own{"Edit or Delete?"}
  Own -->|Create / Resolve| Allow["Allowed"]
  Own -->|Edit / Delete| OwnerCheck{"Author or Owner?"}
  OwnerCheck -->|Yes| Allow
  OwnerCheck -->|No| R403C["403 Forbidden"]
```

[← Back to UML & Workflows](../workflows.md)
