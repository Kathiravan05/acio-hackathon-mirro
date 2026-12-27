# Mirro — UML Diagrams & Feature Workflows

Every topic below has its own dedicated page with compact, focused diagrams (each split into 1–3 narrow views, 3–5 participants max) so GitHub renders every flow clearly at full readable width.

| # | Category | Diagram Title | Page |
| --- | --- | --- | --- |
| 1 | Use Case | System Actors & Core Capabilities | [View Diagram](./diagrams/use-case.md) |
| 2.1 | Activity | User Registration & Auto-Workspace Flow | [View Diagram](./diagrams/registration-flow.md) |
| 2.2 | Activity | Login & Safe Redirect Flow | [View Diagram](./diagrams/login-redirect-flow.md) |
| 3.1 | Sequence | M1: Auth, Workspaces, Boards & RBAC | [View Diagram](./diagrams/m1-auth-workspaces-boards-sequence.md) |
| 3.2 | Sequence | M1: Share Links & Collaborator Join | [View Diagram](./diagrams/m1-share-link-join-sequence.md) |
| 3.3 | Sequence | M2: Canvas Object Creation & Rendering | [View Diagram](./diagrams/m2-canvas-object-creation-sequence.md) |
| 3.4 | Sequence | M2: Pan/Zoom, Select/Move/Resize & Undo/Redo | [View Diagram](./diagrams/m2-canvas-interact-undo-sequence.md) |
| 3.5 | Sequence | M3: Realtime Collaboration Overview | [View Diagram](./diagrams/m3-realtime-overview-sequence.md) |
| 3.6 | Sequence | M3: CRDT Sync, RBAC Guard & Debounced Persistence | [View Diagram](./diagrams/m3-crdt-sync-sequence.md) |
| 3.7 | Sequence | M3: Live Cursors & Names (Ephemeral Presence) | [View Diagram](./diagrams/m3-live-cursors-presence-sequence.md) |
| 3.8 | Sequence | M3: 10+ Concurrent Editors Without Conflicts | [View Diagram](./diagrams/m3-concurrent-editors-sequence.md) |
| 3.9 | Sequence | M3: Reconnect & Offline Edits Merge | [View Diagram](./diagrams/m3-offline-reconnect-merge-sequence.md) |
| 3.10 | Sequence | M4: Snapshot Hydration & Incremental Compaction | [View Diagram](./diagrams/m4-snapshot-compaction-sequence.md) |
| 3.11 | Sequence | M4: Version History Save & Reversible Restore | [View Diagram](./diagrams/m4-version-history-restore-sequence.md) |
| 3.12 | Sequence | M5: Threaded Comments & `@mentions` Live Sync | [View Diagram](./diagrams/m5-comments-mentions-sequence.md) |
| 3.13 | Sequence | M5: In-App Notifications & Board Invite Alerts | [View Diagram](./diagrams/m5-notifications-invites-sequence.md) |
| 4 | Class / Module | Module & Class Responsibility Diagram | [View Diagram](./diagrams/module-class-responsibility.md) |
| 5 | Component | Frontend Canvas Module Interaction | [View Diagram](./diagrams/frontend-canvas-interaction.md) |
| 6.1 | State | Board Access & Session Lifecycle | [View Diagram](./diagrams/board-access-session-state.md) |
| 6.2 | State | Canvas Pointer Interaction (`public/js/board/interactions.js`) | [View Diagram](./diagrams/canvas-pointer-state.md) |
| 7.1 | Journey | Workspace & Template Board Creation Journey | [View Diagram](./diagrams/workspace-template-journey.md) |
| 7.2 | Backend Flow | API Request & Centralized Error Flow | [View Diagram](./diagrams/api-request-error-flow.md) |
| 7.3 | Flow | M4: Snapshot Hydration, Compaction & Scale Flow | [View Diagram](./diagrams/m4-persistence-flow.md) |
| 7.4 | Flow | M5: Comments, `@mentions` & Role Access Flow | [View Diagram](./diagrams/m5-comments-flow.md) |
