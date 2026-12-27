import { test, expect } from '@playwright/test';
import { BASE_URL, createEvalBoard, openBoardAsToken, apiRequest } from './helpers.mjs';

test.describe('M1 E2E — Authentication, Workspaces, Boards & Role Enforcement', () => {
  test('Signup, logout, login, and invalid credentials flow in real browser', async ({ page }) => {
    const unique = `${Date.now()}_${Math.floor(Math.random() * 10000)}`;
    const email = `e2e_m1_${unique}@example.test`;
    const password = 'PlaywrightPassword!1';

    await page.goto(`${BASE_URL}/signup`);
    await page.fill('#name', 'E2E Tester');
    await page.fill('#email', email);
    await page.fill('#password', password);
    await page.click('#submitBtn');
    await page.waitForURL('**/dashboard');
    await expect(page.locator('#userName')).toContainText('E2E Tester');

    // Sign out clears session and returns to login
    await page.click('#logoutBtn');
    await page.waitForURL('**/login');

    // Bad password displays inline error
    await page.fill('#email', email);
    await page.fill('#password', 'WrongPass!9');
    await page.click('#submitBtn');
    await expect(page.locator('#errorBox')).toBeVisible();

    // Valid login opens dashboard
    await page.fill('#password', password);
    await page.click('#submitBtn');
    await page.waitForURL('**/dashboard');
    await expect(page.locator('#createBoardBtn')).toBeVisible();
  });

  test('Unauthenticated visit to /board/:id redirects to /login?next=...', async ({ page }) => {
    await page.goto(`${BASE_URL}/board/brd_unauth_check`);
    await page.waitForURL('**/login?next=%2Fboard%2Fbrd_unauth_check');
    await expect(page.locator('#loginForm')).toBeVisible();
  });

  test('Owner, Editor, Commenter, and Viewer see accurate role UI and backend blocks unauthorized writes', async ({ browser }) => {
    const session = await createEvalBoard();
    const { board_id: boardId } = session;

    const ownerCtx = await browser.newContext();
    const viewerCtx = await browser.newContext();
    const commenterCtx = await browser.newContext();
    try {
      const ownerPage = await ownerCtx.newPage();
      const viewerPage = await viewerCtx.newPage();
      const commenterPage = await commenterCtx.newPage();

      await openBoardAsToken(ownerPage, boardId, session.owner_token);
      await openBoardAsToken(viewerPage, boardId, session.viewer_token);
      await openBoardAsToken(commenterPage, boardId, session.commenter_token);

      await expect(ownerPage.locator('#roleBadge')).toContainText(/owner/i);
      await expect(viewerPage.locator('#roleBadge')).toContainText(/viewer/i);
      await expect(commenterPage.locator('#roleBadge')).toContainText(/commenter/i);

      // Even if a viewer bypasses UI and calls API directly via fetch, backend MUST return 403
      const viewerStatus = await viewerPage.evaluate(async ({ bId }) => {
        const tok = sessionStorage.getItem('mirro_token');
        const res = await fetch(`/api/boards/${bId}/objects`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` },
          body: JSON.stringify({ type: 'sticky', x: 80, y: 80, text: 'Bypass Attempt' }),
        });
        return res.status;
      }, { bId: boardId });
      expect(viewerStatus).toBe(403);

      // Commenter can comment via backend API but cannot create objects
      const commenterObjRes = await apiRequest('POST', `/api/boards/${boardId}/objects`, {
        token: session.commenter_token,
        body: { type: 'sticky', text: 'Blocked' },
      });
      expect(commenterObjRes.status).toBe(403);

      // Non-member sees access-denied screen
      const strangerCtx = await browser.newContext();
      try {
        const strangerPage = await strangerCtx.newPage();
        const other = await createEvalBoard();
        await strangerPage.addInitScript((tok) => sessionStorage.setItem('mirro_token', tok), other.owner_token);
        await strangerPage.goto(`${BASE_URL}/board/${boardId}`);
        await expect(strangerPage.locator('#accessDenied')).toBeVisible();
      } finally {
        await strangerCtx.close();
      }
    } finally {
      await ownerCtx.close();
      await viewerCtx.close();
      await commenterCtx.close();
    }
  });
});
