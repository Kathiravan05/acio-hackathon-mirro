import { test, expect } from '@playwright/test';
import { createEvalBoard, openBoardAsToken, apiRequest } from './helpers.mjs';

test.describe('M5 E2E — Comments, Threaded Replies, @Mentions, Notifications & Permissions', () => {
  test('Commenter posts anchored comment with @mention, recipient gets notification & marks read, viewer blocked', async ({ browser }) => {
    const session = await createEvalBoard();
    const { board_id: boardId } = session;

    const objRes = await apiRequest('POST', `/api/boards/${boardId}/objects`, {
      token: session.owner_token,
      body: { type: 'sticky', x: 160, y: 160, text: 'Comment Target' },
    });
    expect(objRes.status).toBe(201);
    const objId = objRes.data.id;

    // Fetch board members to get owner's exact email for strict @mention
    const access = await apiRequest('GET', `/api/boards/${boardId}/access`, { token: session.owner_token });
    const ownerMember = access.data.members.find((m) => m.role === 'owner');
    expect(ownerMember).toBeTruthy();

    // Viewer MUST be rejected on comment creation
    const viewerPost = await apiRequest('POST', `/api/boards/${boardId}/comments`, {
      token: session.viewer_token,
      body: { body: 'Viewer cannot comment', objectId: objId },
    });
    expect(viewerPost.status).toBe(403);

    // Commenter creates anchored comment mentioning owner
    const commentRes = await apiRequest('POST', `/api/boards/${boardId}/comments`, {
      token: session.commenter_token,
      body: { body: `Please review @${ownerMember.email}`, objectId: objId },
    });
    expect(commentRes.status).toBe(201);
    const rootCommentId = commentRes.data.comment.id;

    // Reply in thread
    const replyRes = await apiRequest('POST', `/api/boards/${boardId}/comments`, {
      token: session.owner_token,
      body: { body: 'Looks good to me!', parentId: rootCommentId },
    });
    expect(replyRes.status).toBe(201);

    const ownerCtx = await browser.newContext();
    try {
      const ownerPage = await ownerCtx.newPage();
      await openBoardAsToken(ownerPage, boardId, session.owner_token);

      // Comments badge reflects active comment & drawer displays thread
      await ownerPage.click('#commentsBtn');
      await expect(ownerPage.locator('body')).toContainText('Please review');
      await ownerPage.getByRole('button', { name: /Show 1 reply/i }).click();
      await expect(ownerPage.locator('body')).toContainText('Looks good to me!');

      // Close comments drawer so its overlay doesn't cover the topbar bell button
      await ownerPage.getByRole('button', { name: 'Close comments' }).click();

      // Notification badge shows unread mention & popover loads notifications
      await ownerPage.click('#notifBtn');
      await expect(ownerPage.locator('#notifPopover')).toBeVisible();
      await expect(ownerPage.locator('#notifPopover')).toContainText(/mentioned/i);

      // Mark all read via API and verify unreadCount drops to 0
      const markAll = await apiRequest('POST', '/api/notifications/read-all', { token: session.owner_token });
      expect(markAll.status).toBe(200);
      expect(markAll.data.unreadCount).toBe(0);
    } finally {
      await ownerCtx.close();
    }
  });
});
