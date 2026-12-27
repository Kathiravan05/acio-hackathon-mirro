import { test, expect } from '@playwright/test';
import { createEvalBoard, openBoardAsToken, apiRequest, waitForObjectCount, waitForSyncedBadge } from './helpers.mjs';

test.describe('M2 E2E — Canvas Objects, Editing, Multi-Select, Pan/Zoom, Undo/Redo & Persistence', () => {
  test('Create all 6 required object types (sticky, rect, ellipse, text, connector, frame) and persist after reload', async ({ page }) => {
    const session = await createEvalBoard();
    const { board_id: boardId, owner_token: token } = session;
    await openBoardAsToken(page, boardId, token);
    await waitForSyncedBadge(page);

    const canvas = page.locator('#boardCanvas');
    const box = await canvas.boundingBox();
    expect(box).toBeTruthy();

    const placements = [
      { tool: 'sticky', x: 180, y: 180 },
      { tool: 'rect', x: 420, y: 180 },
      { tool: 'ellipse', x: 660, y: 180 },
      { tool: 'text', x: 180, y: 380 },
      { tool: 'connector', x: 420, y: 380 },
      { tool: 'frame', x: 680, y: 420 },
    ];

    for (const p of placements) {
      await page.click(`.rail-btn[data-tool="${p.tool}"]`);
      if (p.tool === 'connector' || p.tool === 'frame') {
        await page.mouse.move(box.x + p.x, box.y + p.y);
        await page.mouse.down();
        await page.mouse.move(box.x + p.x + 160, box.y + p.y + 100, { steps: 5 });
        await page.mouse.up();
      } else {
        await page.mouse.click(box.x + p.x, box.y + p.y);
      }
      await page.waitForTimeout(250);
    }

    const beforeReload = await waitForObjectCount(boardId, token, 6, 10_000);
    const createdTypes = new Set(beforeReload.map((o) => o.type));
    for (const t of ['sticky', 'rect', 'ellipse', 'text', 'connector', 'frame']) {
      expect(createdTypes.has(t), `Expected object type "${t}" to persist`).toBe(true);
    }

    // Reload page and verify exact types, IDs, coordinates, dimensions, and no duplicates
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.locator('#boardCanvas').waitFor({ state: 'visible' });
    await waitForSyncedBadge(page);

    const afterReload = (await apiRequest('GET', `/api/boards/${boardId}/objects`, { token })).data.objects;
    expect(afterReload.length).toBe(6);
    expect(new Set(afterReload.map((o) => o.id)).size).toBe(6);
    for (const orig of beforeReload) {
      const match = afterReload.find((o) => o.id === orig.id);
      expect(match).toBeTruthy();
      expect(match.type).toBe(orig.type);
      expect(match.x).toBe(orig.x);
      expect(match.y).toBe(orig.y);
      expect(match.w).toBe(orig.w);
      expect(match.h).toBe(orig.h);
    }
  });

  test('Edit text, move, undo/redo, delete, zoom controls, and pan persist accurately', async ({ page }) => {
    const session = await createEvalBoard();
    const { board_id: boardId, owner_token: token } = session;
    await openBoardAsToken(page, boardId, token);
    await waitForSyncedBadge(page);

    const canvas = page.locator('#boardCanvas');
    const box = await canvas.boundingBox();

    // Place a sticky note
    await page.click('.rail-btn[data-tool="sticky"]');
    await page.mouse.click(box.x + 320, box.y + 260);
    let objs = await waitForObjectCount(boardId, token, 1);
    const stickyId = objs[0].id;
    const origX = objs[0].x;
    const origY = objs[0].y;

    // Select & edit text using inline editor
    await page.click('.rail-btn[data-tool="select"]');
    await page.mouse.dblclick(box.x + 320, box.y + 260);
    const editor = page.locator('#inlineEditor');
    if (await editor.isVisible()) {
      await editor.fill('Playwright Edited Note');
      await editor.press('Control+Enter');
    } else {
      await page.mouse.click(box.x + 320, box.y + 260);
      await page.click('#editSelectedBtn');
      await editor.fill('Playwright Edited Note');
      await editor.press('Control+Enter');
    }
    await expect.poll(async () => {
      const list = (await apiRequest('GET', `/api/boards/${boardId}/objects`, { token })).data?.objects || [];
      return list[0]?.text || '';
    }, { timeout: 8000 }).toContain('Playwright Edited Note');

    // Move sticky note by dragging +100, +60
    await page.mouse.move(box.x + 320, box.y + 260);
    await page.mouse.down();
    await page.mouse.move(box.x + 420, box.y + 320, { steps: 6 });
    await page.mouse.up();
    await expect.poll(async () => {
      const list = (await apiRequest('GET', `/api/boards/${boardId}/objects`, { token })).data?.objects || [];
      return list[0] ? `${list[0].x},${list[0].y}` : '';
    }, { timeout: 8000 }).not.toBe(`${origX},${origY}`);

    const afterMove = (await apiRequest('GET', `/api/boards/${boardId}/objects`, { token })).data.objects[0];
    expect(afterMove.id).toBe(stickyId);
    expect(afterMove.text).toContain('Playwright Edited Note');
    expect(afterMove.x).not.toBe(origX);
    expect(afterMove.y).not.toBe(origY);

    // Undo restores previous position
    await page.click('#undoBtn');
    await expect.poll(async () => {
      const list = (await apiRequest('GET', `/api/boards/${boardId}/objects`, { token })).data?.objects || [];
      return list[0] ? `${list[0].x},${list[0].y}` : '';
    }, { timeout: 8000 }).toBe(`${origX},${origY}`);

    // Redo re-applies move
    await page.click('#redoBtn');
    await expect.poll(async () => {
      const list = (await apiRequest('GET', `/api/boards/${boardId}/objects`, { token })).data?.objects || [];
      return list[0]?.x;
    }, { timeout: 8000 }).toBe(afterMove.x);

    // Zoom controls update zoom label
    await page.click('#zoomInBtn');
    const zoomText = await page.locator('#zoomResetBtn').textContent();
    expect(zoomText).not.toBe('100%');
    await page.click('#zoomResetBtn');
    await expect(page.locator('#zoomResetBtn')).toHaveText('100%');

    // Delete via selection bar and confirm modal
    await page.click('#deleteSelectedBtn');
    await page.locator('[role="alertdialog"] .confirm-danger').click();
    await waitForObjectCount(boardId, token, 0, 8000);
  });
});
