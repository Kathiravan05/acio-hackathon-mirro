# Application Deployment Architecture Diagram

Runtime deployment layout tuned for low-memory environments (160–256 MB RAM Node process + pooled MySQL connection).

```mermaid
flowchart TD
  Users(["Collaborators<br/>(Browser Tabs)"]) -->|"HTTPS + WSS"| Proxy["Reverse Proxy / Platform Ingress<br/>(Port 80 / 443, WS Upgrade)"]
  Proxy -->|"HTTP + WS Port 3000"| NodeProc["Node.js 22 Process<br/>node --max-old-space-size=160 server.js<br/>Express 5 + ws Gateway + Y.Doc Rooms + Presence"]
  NodeProc -->|"Pool max 5 conns<br/>(180ms flush + M5 comments/alerts)"| MySQLHost[("MySQL 8 / MariaDB 10.6<br/>Schema: mirro (16 tables)")]
```

[← Back to Software Architecture](../architecture.md)
