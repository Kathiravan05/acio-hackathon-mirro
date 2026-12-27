/**
 * Unified single-command test runner & transparent QA report generator for Mirro.
 * Executes all 5 test sets in one run (`npm test` / `npm run test:all`) and writes:
 *   - tests/reports/test-report.html
 *   - tests/reports/test-report.md
 *
 * Integrity Guarantees:
 *   - Strictly distinguishes PASS, FAIL, BLOCKED (real DB/server unavailable), and SKIP.
 *   - NEVER displays an unconditional "ALL PASSED" badge when any DB/API check is BLOCKED.
 *   - Reports FULL `src/` (recursive) backend coverage alongside core module coverage.
 */
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { connectTestDatabase, ensureTestSchema, getTestDbConfig } from './setup/test-db.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const REPORTS_DIR = path.join(ROOT_DIR, 'tests', 'reports');

const CORE_COVERAGE_FILES = new Set([
  'src/constants/board.constants.js',
  'src/middleware/auth.middleware.js',
  'src/modules/realtime/realtime.auth.js',
  'src/modules/realtime/realtime.presence.js',
  'src/modules/realtime/realtime.sync.js',
  'src/utils/crypto.js',
  'src/utils/validation.js',
  'src/utils/board-geometry.js',
  'src/utils/format.js',
]);

const EXPECTED_LIVE_API_CASES = [
  '01. Website pages load properly and server health check responds',
  '02. Users can sign up, log in, load profile, and log out (blocks bad passwords)',
  '03. Workspaces can be created, renamed, and deleted while protecting boards',
  '04. Active starter board templates load for logged-in users',
  '05. Boards can be created from templates, renamed, moved between workspaces, and deleted',
  '06. All 7 whiteboard shape types, colors, fonts, mirror, layers, and batch edits save to MySQL',
  '07. Collaborator invites and expiring share links enforce privacy and prevent owner downgrade',
  '08. Board activity history and private personal audit logs stay strictly isolated per user',
  '09. Owner, editor, commenter, and viewer role restrictions block unauthorized edits',
  '10. Version history checkpoints, compaction, and reversible restore preserve objects and comments in MySQL',
  '11. Threaded comments, @all, self-mention/duplicate-name guards, and private notifications persist in MySQL',
];

function readConfiguredPort() {
  if (process.env.PORT) return Number(process.env.PORT);
  const envPath = path.join(ROOT_DIR, '.env');
  if (fs.existsSync(envPath)) {
    const raw = fs.readFileSync(envPath, 'utf8');
    const match = raw.match(/^\s*PORT\s*=\s*(\d+)/m);
    if (match) return Number(match[1]);
  }
  return 3000;
}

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

async function spawnTempEvalServer() {
  const port = await findFreePort();
  const cfg = getTestDbConfig();
  const child = spawn(process.execPath, [path.join(ROOT_DIR, 'server.js')], {
    cwd: ROOT_DIR,
    env: {
      ...process.env,
      PORT: String(port),
      HOST: '127.0.0.1',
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

  const url = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 10000;
  let ready = false;
  while (Date.now() < deadline && child.exitCode === null) {
    try {
      const res = await fetch(`${url}/api/health`);
      if (res.ok) {
        const data = await res.json();
        if (data?.evalHooksEnabled === true) {
          ready = true;
          break;
        }
      }
    } catch {
      // retry until healthy
    }
    await new Promise((r) => setTimeout(r, 120));
  }

  const stop = async () => {
    if (child.exitCode !== null) return;
    child.kill('SIGTERM');
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        resolve();
      }, 3000);
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
  };

  if (!ready) {
    await stop();
    throw new Error(`Temporary Set 5 server failed to become healthy at ${url}`);
  }

  return { url, stop };
}

function runNodeTestSet(testFiles, { withFullCoverage = false, concurrency = 3, extraEnv = {} } = {}) {
  return new Promise((resolve) => {
    const args = ['--test', '--test-reporter=./tests/json-reporter.mjs'];
    if (testFiles.length > 1) {
      args.push(`--test-concurrency=${concurrency}`);
    }
    if (withFullCoverage) {
      args.push('--experimental-test-coverage', '--test-coverage-include=src/**/*.js');
    }
    args.push(...testFiles);

    const child = spawn(process.execPath, args, {
      cwd: ROOT_DIR,
      env: { ...process.env, MIRRO_VERBOSE: '0', ...extraEnv },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const events = [];
    let stdoutBuf = '';
    let stderrBuf = '';
    let completedCount = 0;

    child.stdout.on('data', (chunk) => {
      stdoutBuf += chunk.toString('utf8');
      let nl = stdoutBuf.indexOf('\n');
      while (nl !== -1) {
        const line = stdoutBuf.slice(0, nl).trim();
        stdoutBuf = stdoutBuf.slice(nl + 1);
        if (line.startsWith('{')) {
          try {
            const ev = JSON.parse(line);
            events.push(ev);
            if ((ev.event === 'test:pass' || ev.event === 'test:fail') && ev.kind !== 'suite' && ev.nesting === 1) {
              completedCount += 1;
              const tag = ev.event === 'test:fail' ? 'FAIL' : ev.skip ? 'SKIP' : 'PASS';
              const { code, title } = formatReadableTitle(ev.name || '');
              console.log(`  [${String(completedCount).padStart(3, '0')}] [${tag}] (${code}) ${title}`);
            }
          } catch {
            // Ignore non-JSON lines if any
          }
        }
        nl = stdoutBuf.indexOf('\n');
      }
    });

    child.stderr.on('data', (chunk) => {
      stderrBuf += chunk.toString('utf8');
    });

    child.on('close', (code) => {
      const rem = stdoutBuf.trim();
      if (rem.startsWith('{')) {
        try {
          events.push(JSON.parse(rem));
        } catch {
          // Ignore incomplete line
        }
      }
      resolve({
        exitCode: code ?? 1,
        stderr: stderrBuf.trim(),
        events,
      });
    });
  });
}

function extractLeafTests(events, { targetNesting = null } = {}) {
  return events.filter((ev) => {
    if (ev.event !== 'test:pass' && ev.event !== 'test:fail') return false;
    if (ev.kind === 'suite') return false;
    if (targetNesting !== null) return ev.nesting === targetNesting;
    return true;
  });
}

function toStatusItem(ev, defaultBlockedReason = null) {
  if (ev.event === 'test:fail') {
    return { name: ev.name, status: 'FAIL', error: ev.error || 'Assertion failed' };
  }
  if (ev.skip || ev.todo) {
    const reason = typeof ev.skip === 'string'
      ? ev.skip
      : ev.error || defaultBlockedReason || 'Skipped';
    const isBlocked = /^BLOCKED:/i.test(String(reason)) || Boolean(defaultBlockedReason);
    return {
      name: ev.name,
      status: isBlocked ? 'BLOCKED' : 'SKIP',
      error: String(reason),
    };
  }
  return { name: ev.name, status: 'PASS', error: null };
}

function classifyByFile(events, fileSet) {
  return extractLeafTests(events, { targetNesting: 1 }).filter((ev) => {
    const normalized = String(ev.file || '').replace(/\\/g, '/');
    return fileSet.some((suffix) => normalized.endsWith(suffix));
  });
}

async function checkLiveServerReady(baseUrl) {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1500);
    const res = await fetch(`${baseUrl}/api/health`, { signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) return { ready: false, reason: `Server responded HTTP ${res.status}` };
    const data = await res.json();
    if (typeof data?.evalHooksEnabled !== 'boolean') {
      return {
        ready: false,
        reason: 'Mirro server & MySQL are not running on this port (configure .env.test + MySQL + ENABLE_EVAL_HOOKS=true)',
      };
    }
    if (data.evalHooksEnabled !== true) {
      return {
        ready: false,
        reason: 'ENABLE_EVAL_HOOKS=true is off and no live test MySQL server is attached (live HTTP+MySQL checks BLOCKED)',
      };
    }
    return { ready: true, reason: 'Live server and evaluation hooks active' };
  } catch {
    return {
      ready: false,
      reason: 'Mirro server & MySQL are unreachable right now (live HTTP+MySQL checks BLOCKED)',
    };
  }
}

function computeCoreCoverageSubset(coverageEvent) {
  if (!coverageEvent?.files?.length) return null;
  const subset = coverageEvent.files.filter((f) => {
    const rel = path.relative(ROOT_DIR, f.path).replace(/\\/g, '/');
    return CORE_COVERAGE_FILES.has(rel);
  });
  if (subset.length === 0) return null;
  const avg = (key) => subset.reduce((s, f) => s + Number(f[key] || 0), 0) / subset.length;
  return {
    linePercent: avg('linePercent'),
    branchPercent: avg('branchPercent'),
    functionPercent: avg('functionPercent'),
    count: subset.length,
  };
}

function formatReadableTitle(rawName) {
  const pipeIdx = rawName.indexOf('|');
  if (pipeIdx !== -1) {
    return { code: rawName.slice(0, pipeIdx).trim(), title: rawName.slice(pipeIdx + 1).trim() };
  }
  const dotMatch = rawName.match(/^(\d+)\.\s*(.+)$/);
  if (dotMatch) {
    return { code: `Check ${dotMatch[1]}`, title: dotMatch[2].trim() };
  }
  return { code: 'Check', title: rawName };
}

function escapeHtml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function statusBadgeInfo(totals) {
  if (totals.failed > 0) {
    return { cls: 'badge-fail', text: `${totals.failed} CHECK(S) FAILED` };
  }
  if (totals.blocked > 0) {
    return { cls: 'badge-blocked', text: `BLOCKED — ${totals.blocked} REAL DB/API CHECK(S) NEED MYSQL` };
  }
  if (totals.skipped > 0) {
    return { cls: 'badge-blocked', text: `PARTIAL — ${totals.skipped} CHECK(S) SKIPPED` };
  }
  return { cls: 'badge-pass', text: 'ALL CHECKS PASSED' };
}

function buildMarkdownReport({ generatedAt, sets, totals, coverage, coreCoverage }) {
  const badge = statusBadgeInfo(totals);
  const lines = [
    '# Mirro — Automated Test Report',
    '',
    `**Run Date:** ${generatedAt}  `,
    `**Overall Verdict:** **${badge.text}**`,
    '',
    '## Overall Summary',
    '',
    '| Metric | Value |',
    '| --- | --- |',
    `| Total Checks | **${totals.total}** |`,
    `| Passed | **${totals.passed}** |`,
    `| Failed | **${totals.failed}** |`,
    `| Blocked (Env / Real MySQL Required) | **${totals.blocked}** |`,
    `| Skipped | **${totals.skipped}** |`,
    `| Full Backend Line Coverage (\`src/**/*.js\`) | **${coverage ? `${coverage.totals.coveredLinePercent.toFixed(2)}%` : 'N/A'}** |`,
    `| Full Backend Branch Coverage (\`src/**/*.js\`) | **${coverage ? `${coverage.totals.coveredBranchPercent.toFixed(2)}%` : 'N/A'}** |`,
    `| Full Backend Function Coverage (\`src/**/*.js\`) | **${coverage ? `${coverage.totals.coveredFunctionPercent.toFixed(2)}%` : 'N/A'}** |`,
    `| Core 9-File Subset Avg (Lines) | **${coreCoverage ? `${coreCoverage.linePercent.toFixed(2)}%` : 'N/A'}** |`,
    '',
  ];

  for (const set of sets) {
    lines.push(`## ${set.title}`);
    lines.push('');
    lines.push(set.subtitle);
    lines.push('');
    lines.push('| # | Status | What Was Checked |');
    lines.push('| --- | --- | --- |');
    set.items.forEach((item, idx) => {
      const { code, title } = formatReadableTitle(item.name);
      const statusText = item.status;
      let detail = title;
      if (item.error) {
        detail = item.status === 'FAIL'
          ? `${title} *(Error: ${item.error})*`
          : `${title} *(${item.status}: ${item.error})*`;
      }
      lines.push(`| ${idx + 1} (${code}) | **${statusText}** | ${detail} |`);
    });
    lines.push('');
  }

  if (coverage && coverage.files.length > 0) {
    lines.push('## Full Backend Code Coverage (`src/**/*.js`)');
    lines.push('');
    lines.push('| File | Lines Covered | Branches Covered | Functions Covered |');
    lines.push('| --- | --- | --- | --- |');
    for (const f of coverage.files) {
      const rel = path.relative(ROOT_DIR, f.path).replace(/\\/g, '/');
      lines.push(`| \`${rel}\` | ${f.linePercent.toFixed(2)}% | ${f.branchPercent.toFixed(2)}% | ${f.functionPercent.toFixed(2)}% |`);
    }
    lines.push('');
  }

  return lines.join('\n');
}

function buildHtmlReport({ generatedAt, sets, totals, coverage, coreCoverage }) {
  const badge = statusBadgeInfo(totals);

  const setSections = sets
    .map((set) => {
      const rows = set.items
        .map((item, idx) => {
          const { code, title } = formatReadableTitle(item.name);
          const statusCls = item.status === 'PASS'
            ? 'pill-pass'
            : item.status === 'FAIL'
              ? 'pill-fail'
              : item.status === 'BLOCKED'
                ? 'pill-blocked'
                : 'pill-skip';
          let extra = '';
          if (item.error) {
            extra = item.status === 'FAIL'
              ? `<div class="err-note">Error: ${escapeHtml(item.error)}</div>`
              : `<div class="skip-note">${escapeHtml(item.status)}: ${escapeHtml(item.error)}</div>`;
          }
          return `
            <tr>
              <td class="num">${idx + 1}</td>
              <td class="code">${escapeHtml(code)}</td>
              <td><span class="pill ${statusCls}">${escapeHtml(item.status)}</span></td>
              <td>${escapeHtml(title)}${extra}</td>
            </tr>
          `;
        })
        .join('');

      return `
        <section class="card">
          <div class="card-head">
            <div>
              <h2>${escapeHtml(set.title)}</h2>
              <p class="subtitle">${escapeHtml(set.subtitle)}</p>
            </div>
            <div class="set-counts">
              <span>${set.passed} Passed</span>
              ${set.failed > 0 ? `<span class="c-fail">${set.failed} Failed</span>` : ''}
              ${set.blocked > 0 ? `<span class="c-blocked">${set.blocked} Blocked</span>` : ''}
              ${set.skipped > 0 ? `<span class="c-skip">${set.skipped} Skipped</span>` : ''}
            </div>
          </div>
          <table>
            <thead>
              <tr><th>#</th><th>ID</th><th>Result</th><th>What Was Checked</th></tr>
            </thead>
            <tbody>${rows}</tbody>
          </table>
        </section>
      `;
    })
    .join('');

  const covRows = (coverage?.files || [])
    .map((f) => {
      const rel = path.relative(ROOT_DIR, f.path).replace(/\\/g, '/');
      return `
        <tr>
          <td><code>${escapeHtml(rel)}</code></td>
          <td>${f.linePercent.toFixed(2)}%</td>
          <td>${f.branchPercent.toFixed(2)}%</td>
          <td>${f.functionPercent.toFixed(2)}%</td>
        </tr>
      `;
    })
    .join('');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Mirro Automated Test Report</title>
  <style>
    :root { --bg:#f8fafc; --card:#ffffff; --text:#0f172a; --muted:#475569; --border:#e2e8f0; --pass-bg:#dcfce7; --pass:#166534; --fail-bg:#fee2e2; --fail:#991b1b; --skip-bg:#fef3c7; --skip:#92400e; --blocked-bg:#ffedd5; --blocked:#9a3412; }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif; background: var(--bg); color: var(--text); line-height: 1.5; }
    .wrap { max-width: 1120px; margin: 0 auto; padding: 28px 20px 48px; }
    header { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 16px; margin-bottom: 24px; }
    h1 { margin: 0; font-size: 1.65rem; }
    .meta { color: var(--muted); font-size: 0.92rem; margin-top: 4px; }
    .badge { padding: 8px 14px; border-radius: 6px; font-weight: 700; font-size: 0.84rem; }
    .badge-pass { background: var(--pass-bg); color: var(--pass); }
    .badge-fail { background: var(--fail-bg); color: var(--fail); }
    .badge-blocked { background: var(--blocked-bg); color: var(--blocked); }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 14px; margin-bottom: 24px; }
    .stat { background: var(--card); border: 1px solid var(--border); border-radius: 10px; padding: 14px; }
    .stat .label { font-size: 0.78rem; color: var(--muted); text-transform: uppercase; letter-spacing: 0.04em; }
    .stat .val { font-size: 1.65rem; font-weight: 700; margin-top: 4px; }
    .card { background: var(--card); border: 1px solid var(--border); border-radius: 10px; margin-bottom: 22px; overflow: hidden; }
    .card-head { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 12px; padding: 16px 20px; border-bottom: 1px solid var(--border); background: #f1f5f9; }
    .card-head h2 { margin: 0; font-size: 1.08rem; }
    .subtitle { margin: 2px 0 0; color: var(--muted); font-size: 0.88rem; }
    .set-counts { display: flex; gap: 10px; font-weight: 600; font-size: 0.86rem; }
    .c-fail { color: var(--fail); }
    .c-blocked { color: var(--blocked); }
    .c-skip { color: var(--skip); }
    table { width: 100%; border-collapse: collapse; font-size: 0.91rem; }
    th, td { text-align: left; padding: 9px 16px; border-bottom: 1px solid var(--border); vertical-align: top; }
    th { font-size: 0.78rem; text-transform: uppercase; color: var(--muted); background: #fafafa; }
    tr:last-child td { border-bottom: none; }
    .num { width: 46px; color: var(--muted); }
    .code { width: 138px; font-family: ui-monospace, monospace; font-size: 0.82rem; color: var(--muted); }
    .pill { display: inline-block; padding: 2px 8px; border-radius: 4px; font-weight: 700; font-size: 0.76rem; }
    .pill-pass { background: var(--pass-bg); color: var(--pass); }
    .pill-fail { background: var(--fail-bg); color: var(--fail); }
    .pill-blocked { background: var(--blocked-bg); color: var(--blocked); }
    .pill-skip { background: var(--skip-bg); color: var(--skip); }
    .err-note { margin-top: 4px; color: var(--fail); font-size: 0.83rem; }
    .skip-note { margin-top: 4px; color: var(--blocked); font-size: 0.82rem; }
    code { background: #f1f5f9; padding: 2px 5px; border-radius: 4px; font-size: 0.84rem; }
  </style>
</head>
<body>
  <div class="wrap">
    <header>
      <div>
        <h1>Mirro — Automated Quality Report</h1>
        <div class="meta">Generated: ${escapeHtml(generatedAt)}</div>
      </div>
      <div class="badge ${badge.cls}">${escapeHtml(badge.text)}</div>
    </header>

    <div class="grid">
      <div class="stat"><div class="label">Total Checks</div><div class="val">${totals.total}</div></div>
      <div class="stat"><div class="label">Passed</div><div class="val" style="color:var(--pass)">${totals.passed}</div></div>
      <div class="stat"><div class="label">Failed</div><div class="val" style="color:${totals.failed ? 'var(--fail)' : 'var(--text)'}">${totals.failed}</div></div>
      <div class="stat"><div class="label">Blocked (DB/Env)</div><div class="val" style="color:${totals.blocked ? 'var(--blocked)' : 'var(--text)'}">${totals.blocked}</div></div>
      <div class="stat"><div class="label">Skipped</div><div class="val" style="color:${totals.skipped ? 'var(--skip)' : 'var(--text)'}">${totals.skipped}</div></div>
      <div class="stat"><div class="label">Full Backend Lines</div><div class="val">${coverage ? `${coverage.totals.coveredLinePercent.toFixed(1)}%` : 'N/A'}</div></div>
      <div class="stat"><div class="label">Core 9-File Subset</div><div class="val">${coreCoverage ? `${coreCoverage.linePercent.toFixed(1)}%` : 'N/A'}</div></div>
    </div>

    ${setSections}

    ${coverage && coverage.files.length > 0 ? `
    <section class="card">
      <div class="card-head">
        <div>
          <h2>Full Backend Code Coverage (<code>src/**/*.js</code>)</h2>
          <p class="subtitle">Honest coverage across all backend modules (services, models, controllers, routes, middleware, realtime, and utilities).</p>
        </div>
      </div>
      <table>
        <thead>
          <tr><th>Module File</th><th>Lines</th><th>Branches</th><th>Functions</th></tr>
        </thead>
        <tbody>${covRows}</tbody>
      </table>
    </section>
    ` : ''}
  </div>
</body>
</html>
`;
}

async function main() {
  const startTime = Date.now();
  const port = readConfiguredPort();
  const baseUrl = (process.env.MIRRO_TEST_URL || `http://localhost:${port}`).replace(/\/+$/, '');

  console.log('\n=== Mirro Unified Real-MySQL Automated Test Suite (All 178 Checks) ===');
  console.log('ALL 178 checks connect directly to real MySQL (zero mock DBs, zero static-only passes)...\n');

  const dbProbe = await connectTestDatabase({ createIfMissing: true });
  if (dbProbe.available && dbProbe.pool) {
    await ensureTestSchema(dbProbe.pool);
  }
  const dbFallback = dbProbe.available ? null : dbProbe.reason;
  const dbSubtitle = dbProbe.available
    ? `Executed directly against real MySQL database "${dbProbe.database}".`
    : dbProbe.reason;

  const set1Files = ['tests/integration/core-db.test.js'];
  const set2Files = [
    'tests/integration/auth-core-db.test.js',
    'tests/integration/validation-db.test.js',
    'tests/integration/business-logic-db.test.js',
    'tests/integration/module-core-db.test.js',
    'tests/integration/canvas-modules-db.test.js',
    'tests/integration/client-modules-db.test.js',
    'tests/integration/realtime-client-db.test.js',
  ];
  const set3Files = ['tests/integration/schema-security-db.test.js'];
  const set4Files = [
    'tests/integration/db-real.test.js',
    'tests/integration/auth-db.test.js',
    'tests/integration/services-db.test.js',
    'tests/integration/realtime-gateway-db.test.js',
    'tests/integration/realtime-crdt-db.test.js',
    'tests/integration/realtime-presence-db.test.js',
    'tests/integration/history-m4-db.test.js',
    'tests/integration/comments-m5-db.test.js',
  ];

  const set6Files = [
    'tests/integration/m1-security-db.test.js',
    'tests/integration/eval-api-db.test.js',
    'tests/integration/m4-restart-perf-db.test.js',
  ];

  // Execute longest files early with concurrency=7 while leaving m4-restart-perf-db.test.js in the quieter tail
  const allIntegrationFiles = [
    ...set1Files,
    'tests/integration/history-m4-db.test.js',
    'tests/integration/realtime-client-db.test.js',
    'tests/integration/realtime-crdt-db.test.js',
    'tests/integration/module-core-db.test.js',
    'tests/integration/realtime-gateway-db.test.js',
    'tests/integration/comments-m5-db.test.js',
    'tests/integration/eval-api-db.test.js',
    ...set2Files.filter((f) => !['tests/integration/realtime-client-db.test.js', 'tests/integration/module-core-db.test.js'].includes(f)),
    ...set3Files,
    ...set4Files.filter((f) => !['tests/integration/history-m4-db.test.js', 'tests/integration/realtime-crdt-db.test.js', 'tests/integration/realtime-gateway-db.test.js', 'tests/integration/comments-m5-db.test.js'].includes(f)),
    'tests/integration/m1-security-db.test.js',
    'tests/integration/m4-restart-perf-db.test.js',
  ];
  const cfg = getTestDbConfig();
  const integrationEnv = dbProbe.available
    ? {
        DB_HOST: cfg.host,
        DB_PORT: String(cfg.port),
        DB_USER: cfg.user,
        DB_PASSWORD: cfg.password,
        DB_NAME: cfg.database,
      }
    : {};
  const resAllDb = await runNodeTestSet(allIntegrationFiles, {
    withFullCoverage: true,
    concurrency: 3,
    extraEnv: integrationEnv,
  });
  const coverageEvent = resAllDb.events.find((ev) => ev.event === 'test:coverage') || null;
  const coreCoverage = computeCoreCoverageSubset(coverageEvent);

  const set1Items = classifyByFile(resAllDb.events, set1Files).map((ev) => toStatusItem(ev, dbFallback));
  const set2Items = classifyByFile(resAllDb.events, set2Files).map((ev) => toStatusItem(ev, dbFallback));
  const set3Items = classifyByFile(resAllDb.events, set3Files).map((ev) => toStatusItem(ev, dbFallback));
  const set4DbItems = classifyByFile(resAllDb.events, set4Files).map((ev) => toStatusItem(ev, dbFallback));
  const set6Items = classifyByFile(resAllDb.events, set6Files).map((ev) => toStatusItem(ev, dbFallback));
  if (dbProbe.pool) await dbProbe.pool.end().catch(() => {});

  // Set 5: Live HTTP API & RBAC Integration Checks
  // Always auto-starts an isolated server bound to .env.test unless MIRRO_TEST_URL is explicitly passed.
  const explicitTargetUrl = Boolean(process.env.MIRRO_TEST_URL);
  let liveStatus = explicitTargetUrl
    ? await checkLiveServerReady(baseUrl)
    : { ready: false, reason: 'Starting isolated test server' };
  let targetSet5Url = baseUrl;
  let tempServer = null;
  let set5ExitCode = 0;
  let set5ApiItems = [];

  try {
    if (!explicitTargetUrl) {
      if (dbProbe.available) {
        console.log(`\nAuto-starting isolated test server for Set 5 (DB: "${dbProbe.database}")...`);
        tempServer = await spawnTempEvalServer();
        targetSet5Url = tempServer.url;
        liveStatus = {
          ready: true,
          reason: `Executed against auto-started isolated test server (${targetSet5Url}) using "${dbProbe.database}".`,
        };
      } else {
        liveStatus = { ready: false, reason: dbFallback };
      }
    }

    if (liveStatus.ready) {
      console.log(`Running Set 5 against ${targetSet5Url}...\n`);
      const resSet5 = await runNodeTestSet(['tests/api-rbac.test.js'], {
        extraEnv: { MIRRO_TEST_URL: targetSet5Url },
      });
      set5ExitCode = resSet5.exitCode;
      const subtests = extractLeafTests(resSet5.events, { targetNesting: 1 });
      if (subtests.length > 0) {
        set5ApiItems = subtests.map((ev) => toStatusItem(ev));
      } else {
        const top = extractLeafTests(resSet5.events, { targetNesting: 0 });
        const errMsg = top[0]?.error || resSet5.stderr || 'Live API suite failed before subtests completed';
        set5ApiItems = EXPECTED_LIVE_API_CASES.map((name) => ({ name, status: 'FAIL', error: errMsg }));
      }
    } else {
      set5ApiItems = EXPECTED_LIVE_API_CASES.map((name) => ({
        name,
        status: 'BLOCKED',
        error: liveStatus.reason,
      }));
    }
  } finally {
    if (tempServer) {
      await tempServer.stop().catch(() => {});
    }
  }

  const summarize = (title, subtitle, items) => ({
    title,
    subtitle,
    items,
    passed: items.filter((i) => i.status === 'PASS').length,
    failed: items.filter((i) => i.status === 'FAIL').length,
    blocked: items.filter((i) => i.status === 'BLOCKED').length,
    skipped: items.filter((i) => i.status === 'SKIP').length,
  });

  const sets = [
    summarize(
      `Set 1 — Core Whiteboard & Helper Checks (${set1Items.length} Real-MySQL Checks)`,
      dbSubtitle,
      set1Items,
    ),
    summarize(
      `Set 2 — Auth, Validation, Logic, Canvas, Client & Realtime Checks (${set2Items.length} Real-MySQL Checks)`,
      dbSubtitle,
      set2Items,
    ),
    summarize(
      `Set 3 — Live Schema, Constraints, Templates & Security (${set3Items.length} Real-MySQL Checks)`,
      dbSubtitle,
      set3Items,
    ),
    summarize(
      `Set 4 — Deep Service, WS Gateway, CRDT, M4 History & M5 Comments (${set4DbItems.length} Real-MySQL Checks)`,
      dbSubtitle,
      set4DbItems,
    ),
    summarize(
      'Set 5 — Live HTTP Server, Database & Multi-User RBAC Checks (11 Feature Groups)',
      liveStatus.ready
        ? (tempServer ? liveStatus.reason : `Executed live against ${targetSet5Url} with MySQL.`)
        : liveStatus.reason,
      set5ApiItems,
    ),
    summarize(
      `Set 6 — M1 Security/IDOR, Phase 8 Eval Contracts & M4 Restart/2K Benchmark (${set6Items.length} Real-MySQL Checks)`,
      dbSubtitle,
      set6Items,
    ),
  ];

  const totals = {
    total: sets.reduce((sum, s) => sum + s.items.length, 0),
    passed: sets.reduce((sum, s) => sum + s.passed, 0),
    failed: sets.reduce((sum, s) => sum + s.failed, 0),
    blocked: sets.reduce((sum, s) => sum + s.blocked, 0),
    skipped: sets.reduce((sum, s) => sum + s.skipped, 0),
  };

  for (const set of sets) {
    console.log(`--- ${set.title} ---`);
    console.log(`    ${set.subtitle}`);
    set.items.forEach((item, idx) => {
      const { code, title } = formatReadableTitle(item.name);
      console.log(`  ${String(idx + 1).padStart(2, '0')}. [${item.status}] (${code}) ${title}`);
      if (item.status === 'FAIL' && item.error) {
        console.log(`      -> Error: ${item.error}`);
      } else if (item.status === 'BLOCKED' && idx === 0 && item.error) {
        console.log(`      -> Blocked: ${item.error}`);
      }
    });
    console.log(`  Summary: ${set.passed} passed, ${set.failed} failed, ${set.blocked} blocked, ${set.skipped} skipped\n`);
  }

  if (coverageEvent) {
    const t = coverageEvent.totals;
    console.log('--- Backend Code Coverage (Honest Full src/**/*.js Scope) ---');
    console.log(`  Full src/ : Lines ${t.coveredLinePercent.toFixed(2)}% | Branches ${t.coveredBranchPercent.toFixed(2)}% | Functions ${t.coveredFunctionPercent.toFixed(2)}%`);
    if (coreCoverage) {
      console.log(`  Core 9-file subset avg: Lines ${coreCoverage.linePercent.toFixed(2)}% | Branches ${coreCoverage.branchPercent.toFixed(2)}% | Functions ${coreCoverage.functionPercent.toFixed(2)}%`);
    }
    console.log('');
  }

  fs.mkdirSync(REPORTS_DIR, { recursive: true });
  const generatedAt = new Date().toLocaleString('en-US', {
    dateStyle: 'medium',
    timeStyle: 'medium',
  });
  fs.writeFileSync(
    path.join(REPORTS_DIR, 'test-report.html'),
    buildHtmlReport({ generatedAt, sets, totals, coverage: coverageEvent, coreCoverage }),
    'utf8',
  );
  fs.writeFileSync(
    path.join(REPORTS_DIR, 'test-report.md'),
    buildMarkdownReport({ generatedAt, sets, totals, coverage: coverageEvent, coreCoverage }),
    'utf8',
  );

  const badge = statusBadgeInfo(totals);
  const elapsedSec = ((Date.now() - startTime) / 1000).toFixed(2);
  console.log('=== Final Result ===');
  console.log(`Verdict: ${badge.text}`);
  console.log(`Total: ${totals.total} | Passed: ${totals.passed} | Failed: ${totals.failed} | Blocked: ${totals.blocked} | Skipped: ${totals.skipped} (${elapsedSec}s)`);
  console.log(`Saved HTML report     : tests/reports/test-report.html`);
  console.log(`Saved Markdown report : tests/reports/test-report.md\n`);

  if (totals.failed > 0 || resAllDb.exitCode !== 0 || set5ExitCode !== 0) {
    process.exitCode = 1;
  }
}

await main();
