# 08 — Persistence and Version History

## 1. Overview
Mirro combines **incremental Yjs CRDT logs**, **compacted snapshots**, a **queryable MySQL object mirror**, and **gzip-compressed version history** so boards load quickly even at 2,000 objects and survive server restarts without losing edits.

Primary source files:
- `src/modules/realtime/realtime.rooms.js` — debounced single-flight flush loop & compaction triggers
- `src/modules/realtime/realtime.sync.js` — cold board load, snapshot seeding, dirty object mirror sync
- `src/modules/history/history.routes.js`, `history.controller.js`, `history.service.js`, `history.model.js`
- `public/js/components/history.js` — Version history drawer UI
- `sql/schema.sql` — `board_snapshots`, `board_updates`, `board_versions`, `board_objects`

## 2. How Snapshots & Incremental Updates Work Together
1. Every accepted `yjs:update` appends its binary delta into `room.pendingUpdates` and marks dirty object IDs.
2. `flushRoom(boardId)` runs in a **single-flight loop** (`room.flushPromise`) so overlapping flushes never race each other or lose queued updates.
3. Each flush:
   - Appends the merged binary update row to `board_updates` with an incrementing `seq_num`.
   - Upserts/deletes changed objects in `board_objects` (keeping REST queries fast and accurate).
   - Writes grouped human-readable events to `activity_logs`.
4. **Compaction threshold** (`realtime.rooms.js`):
   - Triggered when `updatesSinceCompact >= 40` (`COMPACTION_UPDATE_THRESHOLD`) **or** pending delta bytes reach `512 KB` (`COMPACTION_BYTE_THRESHOLD`).
   - Also triggerable manually by the board **Owner** via `POST /api/boards/:boardId/compact`.
   - Compaction encodes the full `Y.Doc` state into `board_snapshots` (`seq_num`, `state_blob`, `object_count`, `byte_size`) and deletes superseded rows in `board_updates` with `seq_num <= snapshot.seq_num`.

```mermaid
flowchart TD
    Delta[New Yjs Update]
    Flush[Single-Flight flushRoom]
    InsUpd[INSERT into board_updates]
    SyncObj[Upsert or Delete board_objects]
    Check[Updates >= 40 or Bytes >= 512 KB]
    Compact[Encode Full Yjs Snapshot]
    SaveSnap[UPSERT board_snapshots and Prune board_updates]

    Delta --> Flush
    Flush --> InsUpd
    Flush --> SyncObj
    InsUpd --> Check
    Check -->|Yes| Compact
    Compact --> SaveSnap
```

## 3. Cold Board Load & Recovery After Server Restart
When a user opens a board with no active in-memory room (`seedRoomDocFromDb` in `realtime.sync.js`):
1. Runs a single query (`LEFT JOIN board_snapshots` + `EXISTS(board_updates)`) to fetch the latest snapshot and check whether tail deltas exist.
2. If a snapshot exists:
   - Applies the snapshot blob (decompressed transparently if gzip-compressed) into a fresh `Y.Doc`.
   - If tail rows exist in `board_updates` (`seq_num > snapshot.seq_num`), applies them in sequence order.
   - If no tail rows exist, reuses the snapshot directly as `cachedSyncState` to avoid double Yjs decode/encode overhead.
3. If no snapshot exists (for example, a legacy board or brand-new template), seeds the `Y.Doc` from `board_objects` and `boards` metadata.

```mermaid
flowchart TD
    Join[User Opens Board]
    Active[Room Already in Memory]
    Query[Load board_snapshots and Check board_updates]
    HasSnap[Snapshot Exists]
    ApplySnap[Apply Snapshot and Tail Updates]
    SeedObj[Seed Yjs Doc from board_objects]
    Ready[Serve yjs sync to Client]

    Join --> Active
    Active -->|Yes| Ready
    Active -->|No| Query
    Query --> HasSnap
    HasSnap -->|Yes| ApplySnap
    HasSnap -->|No| SeedObj
    ApplySnap --> Ready
    SeedObj --> Ready
```

## 4. Measured 2,000-Object Performance
Recorded in `TEST_REPORT.md` against live remote AlwaysData MariaDB (`TC_M4_BENCH_2000`):
- `wsColdLoad`: **`1,071.5 ms`** (target `< 2,000 ms`)
- `apiGet`: **`797.1 ms`**
- `yjsDeser`: **`201.4 ms`**
- `payloadBytes`: **`340,491 bytes`** (sparse `Y.Map` encoding)
- `heapDelta`: **`15.84 MB`**
- `compact`: **`4,522.5 ms`** (over remote WAN)

## 5. Version History & Restore
- **Listing (`GET /api/boards/:boardId/versions`):** Returns version metadata (`id`, `label`, `source`, `objectCount`, `byteSize`, `createdBy`, `createdAt`) without transferring heavy blobs (`{ includeBlob: false }`).
- **Saving (`POST /api/boards/:boardId/versions`):** Editors/Owners can save a named snapshot (`source = 'manual'`). Automatic snapshots use `source = 'auto'` (including pre-AI backups saved before AI canvas edits). `pruneOldVersions` bounds retention.
- **Compression:** `history.model.js` gzip-compresses new `state_blob` values and transparently reads both raw and gzipped legacy blobs.
- **Restoring (`POST /api/boards/:boardId/versions/:versionId/restore`):**
  1. Flushes any dirty room edits.
  2. Saves a safety restore point (`source = 'restore'` / backup label) of the current board.
  3. Decodes the selected version blob, replaces `board_objects` / `board_snapshots` inside MySQL, resets the in-memory `Y.Doc` via `replaceRoomState(...)`, and broadcasts the new `yjs:sync` / `yjs:update` to every connected client.

```mermaid
sequenceDiagram
    actor Editor
    participant API as History API
    participant Room as Room Manager
    participant DB as MySQL

    Editor->>API: POST /versions/:versionId/restore
    API->>Room: Flush pending edits
    API->>DB: Save current state as safety backup
    API->>DB: Load and gunzip target version blob
    API->>DB: Replace board_objects and board_snapshots
    API->>Room: replaceRoomState with restored Yjs Doc
    Room-->>Editor: Broadcast updated state to all browsers
    API-->>Editor: 200 Restore complete
```

## 6. Graceful Shutdown & Failure Handling
- `server.js` registers `SIGINT` and `SIGTERM` handlers calling `realtimeGateway.close()` before closing the HTTP server so active rooms flush cleanly.
- If a client loses its connection mid-edit, local changes remain safely queued in `localStorage` and merge upon reconnection.

## Related Documentation
- [04-DATABASE-DOCUMENTATION.md](./04-DATABASE-DOCUMENTATION.md)
- [07-REALTIME-CRDT-DOCUMENTATION.md](./07-REALTIME-CRDT-DOCUMENTATION.md)
- [16-SEQUENCE-DIAGRAMS.md](./16-SEQUENCE-DIAGRAMS.md) (SD-19 to SD-24)
