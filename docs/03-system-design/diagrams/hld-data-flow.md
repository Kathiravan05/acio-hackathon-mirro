# High-Level Design (HLD) & Data Flow Diagram

End-to-end request lifecycle across browser client, Express 5 modular monolith, and MySQL 8 / MariaDB.

```mermaid
flowchart TD
  Client["Browser Client<br/>HTML + Modular CSS/JS + Canvas 2D + Yjs"]
  Express["Express 5 REST API<br/>src/app.js -> 12 HTTP Modules (incl. History, Comments, Notifications)"]
  Realtime["WS + Yjs Room Manager<br/>realtime.gateway + realtime.rooms"]
  MySQL[("MySQL 8 / MariaDB<br/>16 Tables - pool limit 5")]

  Client -->|"HTTPS JSON + Bearer Token"| Express
  Client <-->|"WS /ws/boards/:id & /ws/notifications"| Realtime
  Express -->|"SQL Tx + Room Broadcast / notifyUser / comment:reload"| Realtime
  Express -->|"Parameterized SQL / Versions / Comments / Alerts"| MySQL
  Realtime -->|"Snapshot Seed + Debounced Flush & Delta Log"| MySQL
```

[← Back to System Design](../system-design.md)
