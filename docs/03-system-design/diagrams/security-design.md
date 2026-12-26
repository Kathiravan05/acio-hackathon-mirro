# Security Design Diagram

Shows implemented M1–M3 security controls across the browser client, HTTP REST endpoints, WebSocket/CRDT gateway, and MySQL database.

```mermaid
flowchart TD
  Client["Browser Client<br/>textContent XSS safety + safe ?next= redirect"]

  Client -->|"HTTP REST + Bearer token"| HttpAuth["requireAuth()<br/>SHA-256 token lookup in sessions"]
  HttpAuth -->|"valid"| HttpRbac["requireBoardRole(minRole)<br/>viewer &lt; commenter &lt; editor &lt; owner"]
  HttpRbac -->|"allowed"| HttpVal["Validation &amp; Allowlists<br/>types, fonts, hex colors, batch max 500"]

  Client -->|"WS /ws/boards/:id (header or ?token=)"| WsAuth["authenticateBoardSocket()<br/>path + SHA-256 session + board_members"]
  WsAuth -->|"allowed"| WsGuard["CRDT &amp; Presence Guards<br/>role &gt;= editor, owner-only meta.name,<br/>sanitizeCrdtObject, sanitizeCursor/Tool,<br/>no emails/tokens in presence"]

  HttpAuth -.->|"401"| Reject(["Rejected"])
  HttpRbac -.->|"403"| Reject
  WsAuth -.->|"401 / 403 / 404 / 503"| Reject

  HttpVal --> DB[("MySQL 8 / MariaDB<br/>100% parameterized ? SQL<br/>scrypt + timingSafeEqual passwords<br/>private workspaceName &amp; audit_logs scoping")]
  WsGuard --> DB
```

[← Back to System Design](../system-design.md)
