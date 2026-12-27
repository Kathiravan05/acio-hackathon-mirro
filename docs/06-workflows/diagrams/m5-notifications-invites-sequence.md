# M5: In-App Notifications & Board Invite Alert Sequence

Split into two compact sequences so alerts render cleanly without shrinking sideways.

## A. Board Invite / Role Change Notification

```mermaid
sequenceDiagram
  autonumber
  participant O as Owner UI
  participant S as Share API
  participant DB as MySQL
  participant WS as WS Gateway
  participant R as Recipient Tab

  O->>S: POST /members or DELETE /members
  S->>DB: Upsert or remove board_members
  alt Invite or role change
    S->>DB: Insert notification (invite/role)
    S->>WS: notifyUser(targetUserId)
    WS-->>R: WS /ws/notifications: notification:new
    Note over R: Updates bell + refreshes Shared with me
  else Member removed
    S->>WS: notifyUser(boards:changed)
    WS-->>R: WS /ws/notifications: boards:changed
    Note over R: Removes board from Dashboard live
  end
  S-->>O: 200 OK (members)
```

## B. Notification Bell Inbox & Deep Link

```mermaid
sequenceDiagram
  autonumber
  participant U as User UI
  participant N as Notif API
  participant DB as MySQL

  U->>N: GET /api/notifications
  N->>DB: Load WHERE user_id = me
  N-->>U: 200 OK (notifications, unreadCount)

  U->>N: POST /:id/read
  N->>DB: Mark read (user_id = me)
  N-->>U: 200 OK (unreadCount)
  U->>U: Open /board/:id?comment=:cid
```

[← Back to UML & Workflows](../workflows.md)
