import { test, expect } from '@playwright/test';
import { createEvalBoard, openBoardAsToken, apiRequest, waitForObjectCount, waitForSyncedBadge } from './helpers.mjs';

test.describe('M3 E2E — Multi-User Realtime CRDT, Presence, Offline Reconnect & Eval API Sync', () => {
  test('Two concurrent browser users see live presence, concurrent edits converge, and offline edits sync on reconnect', async ({ browser }) => {
    const session = await createEvalBoard();
    const { board_id: boardId } = session;

    const ownerCtx = await browser.newContext();
    const editorCtx = await browser.newContext();
    try {
      const ownerPage = await ownerCtx.newPage();
      const editorPage = await editorCtx.newPage();

      await openBoardAsToken(ownerPage, boardId, session.owner_token);
      await openBoardAsToken(editorPage, boardId, session.editor_token);
      await waitForSyncedBadge(ownerPage);
      await waitForSyncedBadge(editorPage);

      // Presence stack becomes visible with >= 2 active collaborators
      await expect(ownerPage.locator('#presenceStack')).toBeVisible();

      const ownerBox = await ownerPage.locator('#boardCanvas').boundingBox();
      const editorBox = await editorPage.locator('#boardCanvas').boundingBox();

      // Owner creates sticky; Editor creates rect simultaneously
      await Promise.all([
        (async () => {
          await ownerPage.click('.rail-btn[data-tool="sticky"]');
          await ownerPage.mouse.click(ownerBox.x + 220, ownerBox.y + 220);
        })(),
        (async () => {
          await editorPage.click('.rail-btn[data-tool="rect"]');
          await editorPage.mouse.click(editorBox.x + 520, editorBox.y + 220);
        })(),
      ]);

      await waitForObjectCount(boardId, session.owner_token, 2, 10_000);

      // Move cursor across owner canvas (exercises live cursor broadcast)
      await ownerPage.mouse.move(ownerBox.x + 300, ownerBox.y + 300, { steps: 5 });

      // Simulate Editor going offline, creating an ellipse, then reconnecting
      await editorCtx.setOffline(true);
      await editorPage.waitForTimeout(300);
      await editorPage.click('.rail-btn[data-tool="ellipse"]');
      await editorPage.mouse.click(editorBox.x + 380, editorBox.y + 420);
      await editorPage.waitForTimeout(300);

      await editorCtx.setOffline(false);
      await waitForObjectCount(boardId, session.owner_token, 3, 12_000);

      const finalObjs = (await apiRequest('GET', `/api/boards/${boardId}/objects`, { token: session.owner_token })).data.objects;
      expect(finalObjs.length).toBe(3);
      expect(new Set(finalObjs.map((o) => o.type))).toEqual(new Set(['sticky', 'rect', 'ellipse']));
    } finally {
      await ownerCtx.close();
      await editorCtx.close();
    }
  });

  test('REST API POST/PATCH mutations sync live into a connected browser canvas', async ({ page }) => {
    const session = await createEvalBoard();
    const { board_id: boardId } = session;
    await openBoardAsToken(page, boardId, session.viewer_token);
    await waitForSyncedBadge(page);

    const beforeShot = await page.locator('#boardCanvas').screenshot();

    const created = await apiRequest('POST', `/api/boards/${boardId}/objects`, {
      token: session.editor_token,
      body: { type: 'sticky', x: 260, y: 200, w: 240, h: 180, text: 'Synced from REST', color: '#FEF08A' },
    });
    expect(created.status).toBe(201);

    await page.waitForTimeout(800);
    const afterCreateShot = await page.locator('#boardCanvas').screenshot();
    expect(Buffer.compare(beforeShot, afterCreateShot)).not.toBe(0);

    // Move & recolor via REST PATCH and confirm canvas updates visually
    const patched = await apiRequest('PATCH', `/api/boards/${boardId}/objects/${created.data.id}`, {
      token: session.owner_token,
      body: { x: 560, y: 320, color: '#BBF7D0', text: 'Patched live!' },
    });
    expect(patched.status).toBe(200);

    await page.waitForTimeout(800);
    const afterPatchShot = await page.locator('#boardCanvas').screenshot();
    expect(Buffer.compare(afterCreateShot, afterPatchShot)).not.toBe(0);
  });
});
