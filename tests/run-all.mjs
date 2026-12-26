/**
 * Unified single-command test runner & plain-English report generator for Mirro.
 * Executes all 4 test sets in one run (`npm test` / `npm run test:all`) and writes:
 *   - tests/reports/test-report.html
 *   - tests/reports/test-report.md
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const REPORTS_DIR = path.join(ROOT_DIR, 'tests', 'reports');

const COVERAGE_INCLUDES = [
  'src/constants/board.constants.js',
  'src/middleware/auth.middleware.js',
  'src/modules/realtime/realtime.auth.js',
  'src/modules/realtime/realtime.presence.js',
  'src/modules/realtime/realtime.sync.js',
  'src/utils/crypto.js',
  'src/utils/validation.js',
  'src/utils/board-geometry.js',
  'src/utils/format.js',
];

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

function runNodeTestSet(testFiles, { withCoverage = false } = {}) {
  const args = ['--test', '--test-reporter=./tests/json-reporter.mjs'];
  if (withCoverage) {
    args.push('--experimental-test-coverage');
    for (const glob of COVERAGE_INCLUDES) {
      args.push(`--test-coverage-include=${glob}`);
    }
  }
  args.push(...testFiles);

  const result = spawnSync(process.execPath, args, {
    cwd: ROOT_DIR,
    encoding: 'utf8',
    env: { ...process.env, MIRRO_VERBOSE: '0' },
  });

  const events = [];
  for (const line of String(result.stdout || '').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{')) continue;
    try {
      events.push(JSON.parse(trimmed));
    } catch {
      // Ignore non-JSON lines if any
    }
  }

  return {
    exitCode: result.status ?? 1,
    stderr: String(result.stderr || '').trim(),
    events,
  };
}

function extractLeafTests(events, { targetNesting = null } = {}) {
  return events.filter((ev) => {
    if (ev.event !== 'test:pass' && ev.event !== 'test:fail') return false;
    if (ev.kind === 'suite') return false;
    if (targetNesting !== null) return ev.nesting === targetNesting;
    // Top-level describe blocks appear as nesting=0 test:pass; leaf tests inside describe are nesting=1.
    // Top-level standalone tests (unit.test.js) have nesting=0 and no children.
    return true;
  });
}

function classifySet2And3(events) {
  const all = extractLeafTests(events).filter((ev) => ev.nesting === 1);
  const set2 = [];
  const set3 = [];
  for (const item of all) {
    const normalizedFile = String(item.file || '').replace(/\\/g, '/');
    if (normalizedFile.includes('/tests/integration/database.test.js')) {
      set3.push(item);
    } else {
      set2.push(item);
    }
  }
  return { set2, set3 };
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
        reason: 'Mirro server & MySQL are not running on this port right now (start MySQL + ENABLE_EVAL_HOOKS=true + npm start to include live checks)',
      };
    }
    if (data.evalHooksEnabled !== true) {
      return {
        ready: false,
        reason: 'Mirro server is running, but ENABLE_EVAL_HOOKS=true is off in .env (live DB check skipped safely)',
      };
    }
    return { ready: true, reason: 'Live server and evaluation hooks active' };
  } catch {
    return {
      ready: false,
      reason: 'Mirro server & MySQL are not running right now (start MySQL + ENABLE_EVAL_HOOKS=true + npm start to include live checks)',
    };
  }
}

function formatReadableTitle(rawName) {
  // Turn "TC_AUTH_001 | Message" or "01. Message" into cleaner display with badge + plain English
  const pipeIdx = rawName.indexOf('|');
  if (pipeIdx !== -1) {
    const code = rawName.slice(0, pipeIdx).trim();
    const title = rawName.slice(pipeIdx + 1).trim();
    return { code, title };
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

function buildMarkdownReport({ generatedAt, sets, totals, coverage }) {
  const lines = [
    '# Mirro — Automated Test Report',
    '',
    `**Run Date:** ${generatedAt}`,
    '',
    '## Overall Summary',
    '',
    '| Metric | Value |',
    '| --- | --- |',
    `| Total Checks | **${totals.total}** |`,
    `| Passed | **${totals.passed}** |`,
    `| Failed | **${totals.failed}** |`,
    `| Skipped | **${totals.skipped}** |`,
    `| Line Coverage (Core Backend Modules) | **${coverage ? `${coverage.totals.coveredLinePercent.toFixed(2)}%` : 'N/A'}** |`,
    `| Function Coverage (Core Backend Modules) | **${coverage ? `${coverage.totals.coveredFunctionPercent.toFixed(2)}%` : 'N/A'}** |`,
    `| Branch Coverage (Core Backend Modules) | **${coverage ? `${coverage.totals.coveredBranchPercent.toFixed(2)}%` : 'N/A'}** |`,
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
      const statusText = item.status === 'PASS' ? 'PASS' : item.status === 'FAIL' ? 'FAIL' : 'SKIPPED';
      let detail = title;
      if (item.error) {
        detail = item.status === 'FAIL'
          ? `${title} *(Error: ${item.error})*`
          : `${title} *(Skipped: ${item.error})*`;
      }
      lines.push(`| ${idx + 1} (${code}) | **${statusText}** | ${detail} |`);
    });
    lines.push('');
  }

  if (coverage && coverage.files.length > 0) {
    lines.push('## Core Module Code Coverage');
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

function buildHtmlReport({ generatedAt, sets, totals, coverage }) {
  const overallPass = totals.failed === 0;
  const badgeClass = overallPass ? 'badge-pass' : 'badge-fail';
  const badgeText = overallPass ? 'ALL EXECUTED CHECKS PASSED' : `${totals.failed} CHECK(S) FAILED`;

  const setSections = sets
    .map((set) => {
      const rows = set.items
        .map((item, idx) => {
          const { code, title } = formatReadableTitle(item.name);
          const statusCls = item.status === 'PASS' ? 'pill-pass' : item.status === 'FAIL' ? 'pill-fail' : 'pill-skip';
          const statusLabel = item.status === 'PASS' ? 'Passed' : item.status === 'FAIL' ? 'Failed' : 'Skipped';
          let extra = '';
          if (item.error) {
            extra = item.status === 'FAIL'
              ? `<div class="err-note">Error: ${escapeHtml(item.error)}</div>`
              : `<div class="skip-note">Reason: ${escapeHtml(item.error)}</div>`;
          }
          return `
            <tr>
              <td class="num">${idx + 1}</td>
              <td class="code">${escapeHtml(code)}</td>
              <td><span class="pill ${statusCls}">${statusLabel}</span></td>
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
              ${set.skipped > 0 ? `<span class="c-skip">${set.skipped} Skipped</span>` : ''}
            </div>
          </div>
          <table>
            <thead>
              <tr>
                <th>#</th>
                <th>ID</th>
                <th>Result</th>
                <th>What Was Checked (Plain English)</th>
              </tr>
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
    :root { --bg:#f8fafc; --card:#ffffff; --text:#0f172a; --muted:#475569; --border:#e2e8f0; --pass-bg:#dcfce7; --pass:#166534; --fail-bg:#fee2e2; --fail:#991b1b; --skip-bg:#fef3c7; --skip:#92400e; }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif; background: var(--bg); color: var(--text); line-height: 1.5; }
    .wrap { max-width: 1060px; margin: 0 auto; padding: 28px 20px 48px; }
    header { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 16px; margin-bottom: 24px; }
    h1 { margin: 0; font-size: 1.65rem; }
    .meta { color: var(--muted); font-size: 0.92rem; margin-top: 4px; }
    .badge { padding: 8px 14px; border-radius: 999px; font-weight: 700; font-size: 0.85rem; }
    .badge-pass { background: var(--pass-bg); color: var(--pass); }
    .badge-fail { background: var(--fail-bg); color: var(--fail); }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: 14px; margin-bottom: 24px; }
    .stat { background: var(--card); border: 1px solid var(--border); border-radius: 12px; padding: 16px; }
    .stat .label { font-size: 0.82rem; color: var(--muted); text-transform: uppercase; letter-spacing: 0.04em; }
    .stat .val { font-size: 1.75rem; font-weight: 700; margin-top: 4px; }
    .card { background: var(--card); border: 1px solid var(--border); border-radius: 12px; margin-bottom: 22px; overflow: hidden; }
    .card-head { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 12px; padding: 16px 20px; border-bottom: 1px solid var(--border); background: #f1f5f9; }
    .card-head h2 { margin: 0; font-size: 1.1rem; }
    .subtitle { margin: 2px 0 0; color: var(--muted); font-size: 0.9rem; }
    .set-counts { display: flex; gap: 10px; font-weight: 600; font-size: 0.88rem; }
    .c-fail { color: var(--fail); }
    .c-skip { color: var(--skip); }
    table { width: 100%; border-collapse: collapse; font-size: 0.93rem; }
    th, td { text-align: left; padding: 10px 16px; border-bottom: 1px solid var(--border); vertical-align: top; }
    th { font-size: 0.8rem; text-transform: uppercase; color: var(--muted); background: #fafafa; }
    tr:last-child td { border-bottom: none; }
    .num { width: 48px; color: var(--muted); }
    .code { width: 128px; font-family: ui-monospace, monospace; font-size: 0.84rem; color: var(--muted); }
    .pill { display: inline-block; padding: 2px 10px; border-radius: 999px; font-weight: 600; font-size: 0.8rem; }
    .pill-pass { background: var(--pass-bg); color: var(--pass); }
    .pill-fail { background: var(--fail-bg); color: var(--fail); }
    .pill-skip { background: var(--skip-bg); color: var(--skip); }
    .err-note { margin-top: 4px; color: var(--fail); font-size: 0.85rem; }
    .skip-note { margin-top: 4px; color: var(--skip); font-size: 0.84rem; }
    code { background: #f1f5f9; padding: 2px 6px; border-radius: 4px; font-size: 0.86rem; }
  </style>
</head>
<body>
  <div class="wrap">
    <header>
      <div>
        <h1>Mirro — Automated Quality Report</h1>
        <div class="meta">Generated: ${escapeHtml(generatedAt)}</div>
      </div>
      <div class="badge ${badgeClass}">${escapeHtml(badgeText)}</div>
    </header>

    <div class="grid">
      <div class="stat"><div class="label">Total Checks</div><div class="val">${totals.total}</div></div>
      <div class="stat"><div class="label">Passed</div><div class="val" style="color:var(--pass)">${totals.passed}</div></div>
      <div class="stat"><div class="label">Failed</div><div class="val" style="color:${totals.failed ? 'var(--fail)' : 'var(--text)'}">${totals.failed}</div></div>
      <div class="stat"><div class="label">Skipped</div><div class="val" style="color:${totals.skipped ? 'var(--skip)' : 'var(--text)'}">${totals.skipped}</div></div>
      <div class="stat"><div class="label">Core Code Coverage</div><div class="val">${coverage ? `${coverage.totals.coveredLinePercent.toFixed(1)}%` : 'N/A'}</div></div>
    </div>

    ${setSections}

    ${coverage && coverage.files.length > 0 ? `
    <section class="card">
      <div class="card-head">
        <div>
          <h2>Core Backend Test Coverage</h2>
          <p class="subtitle">Percentage of lines, decision branches, and functions verified across core backend utilities and permission checks.</p>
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

  console.log('\n=== Mirro Unified Automated Test Suite (All 4 Sets) ===');
  console.log('Running offline checks, security audits, browser tests, and coverage...\n');

  // Set 1: Legacy 21-check Core Helper Suite
  const resSet1 = runNodeTestSet(['tests/unit.test.js']);
  const set1Items = extractLeafTests(resSet1.events, { targetNesting: 0 }).map((ev) => ({
    name: ev.name,
    status: ev.event === 'test:pass' ? 'PASS' : 'FAIL',
    error: ev.error,
  }));

  // Sets 2 & 3: 47 Unit/Client/Middleware Checks + 8 Database/Security Checks (with coverage)
  const resSet23 = runNodeTestSet(
    [
      'tests/unit/auth.test.js',
      'tests/unit/validation.test.js',
      'tests/unit/business-logic.test.js',
      'tests/unit/client-modules.test.js',
      'tests/unit/realtime-gateway.test.js',
      'tests/unit/realtime-crdt.test.js',
      'tests/unit/realtime-client.test.js',
      'tests/unit/realtime-presence.test.js',
      'tests/unit/services.test.js',
      'tests/unit/canvas-modules.test.js',
      'tests/unit/history-m4.test.js',
      'tests/integration/database.test.js',
    ],
    { withCoverage: true },
  );
  const { set2, set3 } = classifySet2And3(resSet23.events);
  const set2Items = set2.map((ev) => ({
    name: ev.name,
    status: ev.event === 'test:pass' ? 'PASS' : 'FAIL',
    error: ev.error,
  }));
  const set3Items = set3.map((ev) => ({
    name: ev.name,
    status: ev.event === 'test:pass' ? 'PASS' : 'FAIL',
    error: ev.error,
  }));
  const coverageEvent = resSet23.events.find((ev) => ev.event === 'test:coverage') || null;

  // Set 4: Live API & RBAC checks (auto-detected if local server + MySQL + ENABLE_EVAL_HOOKS=true)
  const liveStatus = await checkLiveServerReady(baseUrl);
  let set4Items = [];
  if (liveStatus.ready) {
    console.log(`Live server detected at ${baseUrl} -> running Set 4 (Live Database & API checks)...\n`);
    const resSet4 = runNodeTestSet(['tests/api-rbac.test.js']);
    const subtests = extractLeafTests(resSet4.events, { targetNesting: 1 });
    if (subtests.length > 0) {
      set4Items = subtests.map((ev) => ({
        name: ev.name,
        status: ev.event === 'test:pass' ? 'PASS' : 'FAIL',
        error: ev.error,
      }));
    } else {
      const top = extractLeafTests(resSet4.events, { targetNesting: 0 });
      const errMsg = top[0]?.error || resSet4.stderr || 'Live API suite failed before subtests completed';
      set4Items = EXPECTED_LIVE_API_CASES.map((name) => ({ name, status: 'FAIL', error: errMsg }));
    }
  } else {
    set4Items = EXPECTED_LIVE_API_CASES.map((name) => ({
      name,
      status: 'SKIP',
      error: liveStatus.reason,
    }));
  }

  const summarize = (title, subtitle, items) => ({
    title,
    subtitle,
    items,
    passed: items.filter((i) => i.status === 'PASS').length,
    failed: items.filter((i) => i.status === 'FAIL').length,
    skipped: items.filter((i) => i.status === 'SKIP').length,
  });

  const sets = [
    summarize(
      'Set 1 — Core Whiteboard & Helper Checks (21 Checks)',
      'Verifies core roles, 7 shape types, 5 fonts, password encryption, bounds, mirrors, and hidden layers.',
      set1Items,
    ),
    summarize(
      `Set 2 — Accounts, Input Safety, Geometry, Realtime CRDT & Presence Checks (${set2Items.length} Checks)`,
      'Verifies login security, permission middleware, input sanitization, layer ordering, Yjs CRDT sync, browser Undo/Redo, and live presence avatars/cursors.',
      set2Items,
    ),
    summarize(
      'Set 3 — Database Schema & Security Audits (8 Checks)',
      'Verifies all 14 MySQL tables, foreign keys, starter templates, safe env configuration, and SQL injection protection.',
      set3Items,
    ),
    summarize(
      'Set 4 — Live Server, Database & Multi-User Role Checks (9 Feature Groups)',
      liveStatus.ready
        ? `Executed live against ${baseUrl} with MySQL.`
        : liveStatus.reason,
      set4Items,
    ),
  ];

  const totals = {
    total: sets.reduce((sum, s) => sum + s.items.length, 0),
    passed: sets.reduce((sum, s) => sum + s.passed, 0),
    failed: sets.reduce((sum, s) => sum + s.failed, 0),
    skipped: sets.reduce((sum, s) => sum + s.skipped, 0),
  };

  // Print clean, readable plain-English terminal summary
  for (const set of sets) {
    console.log(`--- ${set.title} ---`);
    console.log(`    ${set.subtitle}`);
    set.items.forEach((item, idx) => {
      const { code, title } = formatReadableTitle(item.name);
      const tag = item.status === 'PASS' ? '[PASS]' : item.status === 'FAIL' ? '[FAIL]' : '[SKIP]';
      console.log(`  ${String(idx + 1).padStart(2, '0')}. ${tag} (${code}) ${title}`);
      if (item.status === 'FAIL' && item.error) {
        console.log(`      -> Error: ${item.error}`);
      }
    });
    console.log(`  Summary: ${set.passed} passed, ${set.failed} failed, ${set.skipped} skipped\n`);
  }

  if (coverageEvent) {
    const t = coverageEvent.totals;
    console.log('--- Core Backend Code Coverage ---');
    console.log(`  Lines: ${t.coveredLinePercent.toFixed(2)}% | Branches: ${t.coveredBranchPercent.toFixed(2)}% | Functions: ${t.coveredFunctionPercent.toFixed(2)}%\n`);
  }

  // Save HTML & Markdown reports for non-technical readers
  fs.mkdirSync(REPORTS_DIR, { recursive: true });
  const generatedAt = new Date().toLocaleString('en-US', {
    dateStyle: 'medium',
    timeStyle: 'medium',
  });
  const htmlPath = path.join(REPORTS_DIR, 'test-report.html');
  const mdPath = path.join(REPORTS_DIR, 'test-report.md');
  fs.writeFileSync(htmlPath, buildHtmlReport({ generatedAt, sets, totals, coverage: coverageEvent }), 'utf8');
  fs.writeFileSync(mdPath, buildMarkdownReport({ generatedAt, sets, totals, coverage: coverageEvent }), 'utf8');

  const elapsedSec = ((Date.now() - startTime) / 1000).toFixed(2);
  console.log('=== Final Result ===');
  console.log(`Total: ${totals.total} | Passed: ${totals.passed} | Failed: ${totals.failed} | Skipped: ${totals.skipped} (${elapsedSec}s)`);
  console.log(`Saved readable HTML report : tests/reports/test-report.html`);
  console.log(`Saved Markdown report      : tests/reports/test-report.md\n`);

  if (totals.failed > 0 || resSet1.exitCode !== 0 || resSet23.exitCode !== 0) {
    process.exitCode = 1;
  }
}

await main();
