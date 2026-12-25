# Application Deployment Architecture Diagram

Runtime deployment layout tuned for low-memory environments (160–256 MB RAM Node process + pooled MySQL connection).

```mermaid
flowchart TD
  Users(["Collaborators<br/>(Browser Tabs)"]) -->|"HTTPS"| Proxy["Reverse Proxy / Platform Ingress<br/>(Port 80 / 443)"]
  Proxy -->|"HTTP Port 3000"| NodeProc["Node.js 22 Process<br/>node --max-old-space-size=160 server.js<br/>Express 5 Static + REST API"]
  NodeProc -->|"Pool max 5 conns<br/>(localhost / private net)"| MySQLHost[("MySQL 8 / MariaDB 10.6<br/>Schema: mirro (11 tables)")]
```

[← Back to Software Architecture](../architecture.md)
