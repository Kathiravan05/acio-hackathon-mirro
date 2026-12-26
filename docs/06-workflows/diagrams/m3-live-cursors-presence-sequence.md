# M3 Sequence Diagram: Live Cursors & Names (Presence)

Ephemeral in-memory presence (`realtime.presence.js`) — nothing saved to MySQL, no emails/tokens broadcast.

## 1. Join & Cursor Updates (35ms Throttle)

```mermaid
sequenceDiagram
  autonumber
  actor Alice as Alice
  actor Bob as Bob
  participant GW as WS Gateway
  participant Pres as Presence (RAM)

  Alice->>GW: Connected
  GW->>Pres: join(meta)
  GW-->>Alice: presence:state
  GW-->>Bob: presence:join (name)
  loop Every 35ms
    Alice->>GW: presence:cursor
    GW->>Pres: Clamp x,y + tool
    GW-->>Bob: presence:cursor
  end
```

## 2. Selection & Drag Preview (32ms Throttle)

```mermaid
sequenceDiagram
  autonumber
  actor Alice as Alice
  actor Bob as Bob
  participant GW as WS Gateway
  participant Pres as Presence (RAM)

  Alice->>GW: presence:selection
  GW->>Pres: Check editor & IDs
  GW-->>Bob: Show selection box
  Alice->>GW: presence:transform
  GW->>Pres: Clamp patches (32ms)
  GW-->>Bob: Live drag preview
```

## 3. Role Change & Disconnect

```mermaid
sequenceDiagram
  autonumber
  actor Alice as Alice
  actor Bob as Bob
  participant GW as WS Gateway
  participant Pres as Presence (RAM)

  GW->>Pres: updateRole -> viewer
  GW-->>Alice: access:updated
  GW-->>Bob: presence:role
  Alice->>GW: Disconnect / timeout
  GW->>Pres: leave(connectionId)
  GW-->>Bob: presence:leave
```

[← Back to UML & Workflows](../workflows.md)
