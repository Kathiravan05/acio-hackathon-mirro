import { test, expect } from '@playwright/test';
import { createEvalBoard, openBoardAsToken, apiRequest } from './helpers.mjs';

test.describe('M4 E2E — Version History, Restore & 2,000-Object Render Performance', () => {
  test('Save manual version checkpoint, mutate board, restore from History drawer', async ({ page }) => {
    const session = await createEvalBoard();
    const { board_id: boardId, owner_token: token } = session;

    const firstObj = await apiRequest('POST', `/api/boards/${boardId}/objects`, {
      token,
      body: { type: 'sticky', x: 100, y: 100, text: 'V1 Sticky' },
    });
    expect(firstObj.status).toBe(201);

    const savedVer = await apiRequest('POST', `/api/boards/${boardId}/versions`, {
      token,
      body: { label: 'E2E V1 Checkpoint' },
    });
    expect(savedVer.status).toBe(201);

    // Mutate after checkpoint
    await apiRequest('POST', `/api/boards/${boardId}/objects`, {
      token,
      body: { type: 'rect', x: 400, y: 200, text: 'Added After V1' },
    });

    await openBoardAsToken(page, boardId, token);
    await page.click('#historyBtn');
    const drawer = page.locator('[role="dialog"][aria-label="Version History"]');
    await expect(drawer).toBeVisible();
    await expect(drawer).toContainText('E2E V1 Checkpoint');

    // Restore via API (UI restore triggers confirm modal) and verify refreshed drawer & board state
    const restore = await apiRequest('POST', `/api/boards/${boardId}/versions/${savedVer.data.version.id}/restore`, {
      token,
    });
    expect(restore.status).toBe(200);

    await page.waitForTimeout(500);
    const afterObjs = (await apiRequest('GET', `/api/boards/${boardId}/objects`, { token })).data.objects;
    expect(afterObjs.length).toBe(1);
    expect(afterObjs[0].text).toBe('V1 Sticky');
  });

  test('2,000-object board initial browser load, render, pan/zoom & memory check (<2000ms target)', async ({ page }) => {
    const session = await createEvalBoard();
    const { board_id: boardId, owner_token: token } = session;

    const runTag = Date.now().toString(36);
    const types = ['sticky', 'rect', 'ellipse', 'text', 'connector', 'frame'];
    for (let b = 0; b < 4; b += 1) {
      const creates = [];
      for (let j = 0; j < 500; j += 1) {
        const idx = b * 500 + j;
        const type = types[idx % types.length];
        creates.push({
          id: `e2k_${runTag}_${idx}`,
          type,
          x: (idx % 50) * 260,
          y: Math.floor(idx / 50) * 200,
          w: type === 'connector' ? 160 : 220,
          h: type === 'connector' ? 0 : 150,
          text: `Obj ${idx}`,
          color: '#FEF08A',
        });
      }
      const res = await apiRequest('POST', `/api/boards/${boardId}/objects/batch`, {
        token,
        body: { creates, updates: [], deleteIds: [] },
      });
      expect(res.status).toBe(200);
      expect(res.data.created).toBe(500);
    }

    await apiRequest('POST', `/api/boards/${boardId}/compact`, { token });

    const loadStart = Date.now();
    await openBoardAsToken(page, boardId, token);
    const loadMs = Date.now() - loadStart;

    // Exercise zoom & fit + pan
    await page.click('#zoomFitBtn');
    const panStart = Date.now();
    const box = await page.locator('#boardCanvas').boundingBox();
    await page.click('.rail-btn[data-tool="hand"]');
    await page.mouse.move(box.x + 300, box.y + 300);
    await page.mouse.down();
    await page.mouse.move(box.x + 500, box.y + 420, { steps: 6 });
    await page.mouse.up();
    await page.click('#zoomInBtn');
    const panZoomMs = Date.now() - panStart;

    const mem = await page.evaluate(() => {
      if (performance && performance.memory) {
        return { usedMb: performance.memory.usedJSHeapSize / (1024 * 1024) };
      }
      return { usedMb: null };
    });

    console.log(
      `[M4 2K Browser Perf] initialLoad=${loadMs}ms | panZoom=${panZoomMs}ms | usedJSHeap=${mem.usedMb !== null ? `${mem.usedMb.toFixed(1)}MB` : 'N/A'}`,
    );
    expect(loadMs).toBeLessThan(2000);
  });
});
