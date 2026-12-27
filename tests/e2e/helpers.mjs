/**
 * Shared Playwright E2E helpers for Mirro (M1-M5).
 * Provisions real boards & role tokens via POST /api/eval/session (requires ENABLE_EVAL_HOOKS=true).
 * Never logs raw tokens.
 */
const e2ePort = String(process.env.MIRRO_E2E_PORT || '3101');
export const BASE_URL = (process.env.MIRRO_TEST_URL || `http://127.0.0.1:${e2ePort}`).replace(/\/+$/, '');

export async function apiRequest(method, route, { token = null, body = undefined } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${BASE_URL}${route}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { raw: text };
  }
  return { status: res.status, data };
}

export async function createEvalBoard() {
  const res = await apiRequest('POST', '/api/eval/session');
  if (res.status !== 201 || !res.data?.board_id) {
    throw new Error(
      `POST /api/eval/session failed (HTTP ${res.status}). Start Mirro with MySQL and ENABLE_EVAL_HOOKS=true.`,
    );
  }
  return res.data;
}

/**
 * Seeds `sessionStorage.mirro_token` cleanly before navigating directly to `/board/:boardId`.
 */
export async function openBoardAsToken(page, boardId, token) {
  await page.addInitScript((tok) => {
    window.sessionStorage.setItem('mirro_token', tok);
  }, token);
  await page.goto(`${BASE_URL}/board/${encodeURIComponent(boardId)}`, { waitUntil: 'domcontentloaded' });
  await page.locator('#boardCanvas').waitFor({ state: 'visible' });
  await page.waitForFunction(() => {
    const badge = document.getElementById('roleBadge');
    return badge && badge.textContent && badge.textContent.trim().length > 0;
  }, { timeout: 10_000 });
}

export async function waitForObjectCount(boardId, token, expectedCount, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await apiRequest('GET', `/api/boards/${boardId}/objects`, { token });
    if (res.status === 200 && Array.isArray(res.data?.objects) && res.data.objects.length === expectedCount) {
      return res.data.objects;
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  const latest = await apiRequest('GET', `/api/boards/${boardId}/objects`, { token });
  throw new Error(
    `Expected ${expectedCount} objects on board ${boardId}, got ${latest.data?.objects?.length ?? 'unknown'}`,
  );
}

export async function waitForSyncedBadge(page, timeoutMs = 10_000) {
  await page.waitForFunction(() => {
    const el = document.getElementById('syncStatusBadge');
    if (!el || el.hidden) return false;
    return /synced|live|online|connected/i.test(el.textContent || '') && !el.classList.contains('sync-connecting');
  }, { timeout: timeoutMs }).catch(() => {});
}
