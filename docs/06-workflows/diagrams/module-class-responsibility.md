# Module & Class Responsibility Diagram

Core backend entrypoints, middleware, feature services, and geometry utilities.

```mermaid
classDiagram
  direction LR
  class AppExpress {
    +jsonParserMiddleware()
    +staticAssetsMiddleware()
    +htmlRoutes()
    +featureRouters()
    +errorMiddleware()
  }
  class AuthMiddleware {
    +requireAuth()
    +requireBoardRole()
  }
  class AuthService {
    +signupUser()
    +loginUser()
    +logoutUser()
    +getCurrentSessionProfile()
  }
  class BoardService {
    +createBoard()
    +updateBoard()
    +updateBoardBackground()
    +deleteBoard()
  }
  class ObjectService {
    +getBoardObjects()
    +createBoardObject()
    +updateBoardObject()
    +batchMutateBoardObjects()
    +deleteBoardObject()
  }
  class ShareService {
    +getBoardAccess()
    +inviteOrUpdateMember()
    +removeBoardMember()
    +createShareLink()
    +joinBoardViaShareLink()
  }
  class BoardGeometryUtils {
    +getObjectBounds()
    +getLayerTier()
    +computeLayerOrder()
    +computeMirrorUpdates()
    +findHiddenObjectIds()
  }
  class RealtimeGateway {
    +attachRealtimeGateway()
    +broadcastToBoard()
    +handleAccessChange()
    +getRoomStats()
  }
  class RoomManager {
    +acquireRoom()
    +applyClientUpdate()
    +applyRestMutation()
    +notifyAccessChange()
    +flushRoom()
  }
  class RealtimeSync {
    +sanitizeCrdtObject()
    +seedRoomDocFromDb()
    +flushDirtyRoomToDb()
  }
  class PresenceTracker {
    +join()
    +leave()
    +updateCursor()
    +updateSelection()
    +updateTransform()
    +updateRole()
  }

  AppExpress --> AuthMiddleware
  AppExpress --> AuthService
  AppExpress --> BoardService
  AppExpress --> ObjectService
  AppExpress --> ShareService
  ObjectService --> BoardGeometryUtils
  ObjectService --> RoomManager
  BoardService --> RoomManager
  ShareService --> RoomManager
  RealtimeGateway --> RoomManager
  RealtimeGateway --> PresenceTracker
  RoomManager --> RealtimeSync
```

[← Back to UML & Workflows](../workflows.md)
