import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { defineConfig } from '@playwright/test';
import { assertSafeTestDatabaseName, getTestDbConfig } from './tests/setup/test-db.js';

function detectInstalledBrowserChannel() {
  if (process.platform === 'win32') {
    const roots = [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA].filter(Boolean);
    if (roots.some((r) => fs.existsSync(path.join(r, 'Google', 'Chrome', 'Application', 'chrome.exe')))) {
      return 'chrome';
    }
    if (roots.some((r) => fs.existsSync(path.join(r, 'Microsoft', 'Edge', 'Application', 'msedge.exe')))) {
      return 'msedge';
    }
    return undefined;
  }
  if (process.platform === 'darwin') {
    if (fs.existsSync('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')) return 'chrome';
    if (fs.existsSync('/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge')) return 'msedge';
    return undefined;
  }
  for (const [bin, channel] of [
    ['google-chrome', 'chrome'],
    ['google-chrome-stable', 'chrome'],
    ['microsoft-edge', 'msedge'],
  ]) {
    try {
      execSync(`command -v ${bin}`, { stdio: 'ignore' });
      return channel;
    } catch {
      // try next installed browser
    }
  }
  return undefined;
}

const explicitUrl = process.env.MIRRO_TEST_URL ? process.env.MIRRO_TEST_URL.replace(/\/+$/, '') : '';
const e2ePort = String(process.env.MIRRO_E2E_PORT || '3101');
const baseURL = explicitUrl || `http://127.0.0.1:${e2ePort}`;
const detectedChannel = detectInstalledBrowserChannel();

let webServer;
if (!explicitUrl) {
  const testDb = getTestDbConfig();
  if (!testDb.configured) {
    throw new Error(
      'Missing .env.test (or TEST_DB_* env vars). Copy .env.test.example to .env.test to run E2E tests against your dedicated test database, or set MIRRO_TEST_URL explicitly.',
    );
  }
  assertSafeTestDatabaseName(testDb.database, testDb.allowNonTestDb);
  webServer = {
    command: 'node server.js',
    url: `${baseURL}/api/health`,
    reuseExistingServer: false,
    timeout: 30_000,
    env: {
      ...process.env,
      PORT: e2ePort,
      IP: '127.0.0.1',
      DB_HOST: testDb.host,
      DB_PORT: String(testDb.port),
      DB_USER: testDb.user,
      DB_PASSWORD: testDb.password,
      DB_NAME: testDb.database,
      ENABLE_EVAL_HOOKS: 'true',
    },
  };
}

export default defineConfig({
  testDir: './tests/e2e',
  timeout: 45_000,
  expect: {
    timeout: 10_000,
  },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: [
    ['list'],
    ['html', { outputFolder: 'tests/reports/playwright-html', open: 'never' }],
  ],
  outputDir: 'test-results',
  ...(webServer ? { webServer } : {}),
  use: {
    baseURL,
    ...(detectedChannel ? { channel: detectedChannel } : {}),
    viewport: { width: 1280, height: 800 },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'off',
    actionTimeout: 10_000,
  },
});
