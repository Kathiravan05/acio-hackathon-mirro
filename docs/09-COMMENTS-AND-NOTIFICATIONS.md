# 09 — Comments and Notifications

## 1. Overview
Mirro provides threaded board comments anchored to canvas objects or coordinates, `@mention` parsing and autocomplete, thread resolution/reopening, and private real-time in-app notifications.

Primary source files:
- `src/modules/comments/comment.routes.js`, `comment.controller.js`, `comment.service.js`, `comment.model.js`, `comment.validation.js`
- `src/modules/notifications/notification.routes.js`, `notification.controller.js`, `notification.service.js`, `notification.model.js`
- `public/js/components/comments.js`
- `public/js/components/notifications.js`
- `sql/schema.sql` — `board_comments`, `notifications`

## 2. Comment Threads & Anchors
- **Root comments:** Stored in `board_comments` with `parent_id = NULL`. They can be anchored to:
  - A specific board object (`object_id` FK -> `board_objects(id)` `ON DELETE SET NULL`), or
  - Canvas coordinates (`anchor_x`, `anchor_y`), used for free-floating pins and fallback AI critique pins.
- **Replies:** Stored as rows in `board_comments` whose `parent_id` references the root comment. Deleting a root comment cascades and removes all replies (`ON DELETE CASCADE`).
- **Resolve / Reopen:** Any `commenter`+ can toggle `is_resolved` on a root thread (`PATCH /api/boards/:boardId/comments/:commentId/resolve`), recording `resolved_by` and `resolved_at`.
- **Editing & Deleting:** Authors (and board owners) can edit/delete comments; AI Critique comments can also be removed/restored via AI Undo/Redo.
- **Live Sync:** Every create, edit, resolve, or delete emits `comment:created`, `comment:updated`, or `comment:deleted` to the board WebSocket room (`defaultRoomManager.broadcastBoardEvent`) so pins and drawer timelines update instantly for everyone.

## 3. `@mentions` Handling
- In the **Comments** drawer (`public/js/components/comments.js`), typing `@` suggests board collaborators using readable handles (for example `@Dan.Viewer`).
- Server-side (`comment.service.js` / `comment.validation.js`) resolves mentions strictly against active `board_members` so non-members cannot be spammed or leaked.
- Mentioned user IDs are stored in `board_comments.mentions_json`.
- Threads where the signed-in user was mentioned display a pending-mention badge in the UI until the user replies to that thread.

## 4. Notification Generation & Delivery
Notifications are **private per user** (`notifications.user_id`) and triggered by:
- Being `@mentioned` in a comment or reply.
- Receiving a reply in a thread you participated in (excluding self-notifications).
- Board invites and role updates (`sharing/share.service.js`).

Delivery flow:
1. Insert a row into `notifications` (`is_read = 0`).
2. Emit `notification:new` over the recipient's `/ws/notifications` WebSocket (and relay via Redis Pub/Sub `user:notify` if connected to another server instance).
3. Recipients view and manage unread badges from the topbar bell (`#notifBtn` on both `/dashboard` and `/board/:boardId`) and mark individual or all notifications read (`POST /api/notifications/:notificationId/read`, `POST /api/notifications/read-all`).

```mermaid
flowchart TD
    Post[User Posts Comment or Reply]
    Check[Validate Commenter Role and Body]
    Save[INSERT into board_comments]
    BoardBC[Broadcast comment created to Board WS]
    Mentions[Resolve Mentions and Thread Participants]
    InsNotif[INSERT Private Rows into notifications]
    Push[Push notification new to User WS]

    Post --> Check
    Check --> Save
    Save --> BoardBC
    Save --> Mentions
    Mentions --> InsNotif
    InsNotif --> Push
```

## 5. Permission Validation
| Operation | Viewer | Commenter | Editor | Owner |
|---|:---:|:---:|:---:|:---:|
| List comments (`GET .../comments`) | Yes | Yes | Yes | Yes |
| Create comment or reply (`POST .../comments`) | No | Yes | Yes | Yes |
| Resolve / reopen thread (`PATCH .../resolve`) | No | Yes | Yes | Yes |
| Edit / delete comment (`PATCH`/`DELETE`) | No | Author/Owner | Author/Owner | Yes |
| List / mark own notifications read | Yes | Yes | Yes | Yes |

## Related Documentation
- [04-DATABASE-DOCUMENTATION.md](./04-DATABASE-DOCUMENTATION.md)
- [10-API-DOCUMENTATION.md](./10-API-DOCUMENTATION.md)
- [16-SEQUENCE-DIAGRAMS.md](./16-SEQUENCE-DIAGRAMS.md) (SD-25 to SD-28)
