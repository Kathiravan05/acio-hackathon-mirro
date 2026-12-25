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

  AppExpress --> AuthMiddleware
  AppExpress --> AuthService
  AppExpress --> BoardService
  AppExpress --> ObjectService
  AppExpress --> ShareService
  ObjectService --> BoardGeometryUtils
```

[← Back to UML & Workflows](../workflows.md)
