/**
 * Runs k6 load tests against an isolated Mirro server connected strictly to `.env.test` (`TEST_DB_*`).
 * Pass MIRRO_TEST_URL explicitly if you want to target an already-running staging server instead.
 */
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  assertSafeTestDatabaseName,
  connectTestDatabase,
  ensureTestSchema,
  getTestDbConfig,
} from '../setup/test-db.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..', '..');
const SCRIPT_PATH = path.join(__dirname, 'mirro-load.js');

function findFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

async function waitForHealth(url, child, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline && child.exitCode === null) {
    try {
      const res = await fetch(`${url}/api/health`);
      if (res.ok) {
        const data = await res.json();
        if (data?.evalHooksEnabled === true) return;
      }
    } catch {
      // retry until server is ready
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Isolated load-test server failed to become healthy at ${url}`);
}

function runK6(targetUrl) {
  return new Promise((resolve) => {
    const child = spawn('k6', ['run', SCRIPT_PATH], {
      cwd: ROOT_DIR,
      env: { ...process.env, MIRRO_TEST_URL: targetUrl },
      stdio: 'inherit',
    });
    child.on('error', (err) => {
      console.error(`Failed to launch k6: ${err.message}`);
      resolve(1);
    });
    child.on('exit', (code) => {
      resolve(code ?? 1);
    });
  });
}

async function main() {
  const explicitUrl = process.env.MIRRO_TEST_URL ? process.env.MIRRO_TEST_URL.replace(/\/+$/, '') : '';
  if (explicitUrl) {
    console.log(`Running k6 load test against explicit MIRRO_TEST_URL: ${explicitUrl}`);
    const exitCode = await runK6(explicitUrl);
    process.exit(exitCode);
  }

  const cfg = getTestDbConfig();
  if (!cfg.configured) {
    console.error(
      'Missing .env.test (or TEST_DB_* env vars). Copy .env.test.example to .env.test and point it at your dedicated test database.',
    );
    process.exit(1);
  }
  assertSafeTestDatabaseName(cfg.database, cfg.allowNonTestDb);

  const probe = await connectTestDatabase({ createIfMissing: true });
  if (!probe.available || !probe.pool) {
    console.error(probe.reason);
    process.exit(1);
  }
  try {
    await ensureTestSchema(probe.pool);
  } finally {
    await probe.pool.end().catch(() => {});
  }

  const port = await findFreePort();
  const url = `http://127.0.0.1:${port}`;
  console.log(`Starting isolated load-test server at ${url} using test DB "${cfg.database}"...`);

  const server = spawn(process.execPath, [path.join(ROOT_DIR, 'server.js')], {
    cwd: ROOT_DIR,
    env: {
      ...process.env,
      PORT: String(port),
      IP: '127.0.0.1',
      DB_HOST: cfg.host,
      DB_PORT: String(cfg.port),
      DB_USER: cfg.user,
      DB_PASSWORD: cfg.password,
      DB_NAME: cfg.database,
      ENABLE_EVAL_HOOKS: 'true',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const stopServer = async () => {
    if (server.exitCode !== null) return;
    server.kill('SIGTERM');
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        server.kill('SIGKILL');
        resolve();
      }, 3000);
      server.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
  };

  try {
    await waitForHealth(url, server);
    const exitCode = await runK6(url);
    process.exitCode = exitCode;
  } finally {
    await stopServer();
  }
}

main().catch((err) => {
  console.error(err?.message || err);
  process.exit(1);
});
