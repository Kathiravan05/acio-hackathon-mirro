// Static integration & security audit tests for sql/schema.sql and src/**/*.js.
// Verifies schema integrity, foreign keys, zero ALTER TABLE statements, parameterized SQL, and safe config defaults.
// Run via: npm run test:qa
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ALLOWED_TYPES } from '../../src/constants/board.constants.js';
import { parseJsonArray } from '../../src/utils/validation.js';
import { ROOT_DIR, reportCase } from '../setup/test-setup.js';

function collectJsFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...collectJsFiles(full));
    else if (entry.name.endsWith('.js')) out.push(full);
  }
  return out;
}

const schemaSql = fs.readFileSync(path.join(ROOT_DIR, 'sql', 'schema.sql'), 'utf8');
const envJs = fs.readFileSync(path.join(ROOT_DIR, 'src', 'config', 'env.js'), 'utf8');
const poolJs = fs.readFileSync(path.join(ROOT_DIR, 'src', 'database', 'pool.js'), 'utf8');
const authMwJs = fs.readFileSync(path.join(ROOT_DIR, 'src', 'middleware', 'auth.middleware.js'), 'utf8');
const evalRoutesJs = fs.readFileSync(path.join(ROOT_DIR, 'src', 'modules', 'eval', 'eval.routes.js'), 'utf8');
const evalServiceJs = fs.readFileSync(path.join(ROOT_DIR, 'src', 'modules', 'eval', 'eval.service.js'), 'utf8');
const allSrcJs = collectJsFiles(path.join(ROOT_DIR, 'src'))
  .map((f) => fs.readFileSync(f, 'utf8'))
  .join('\n');

describe('Database Schema & Security Audit Checks', () => {
  test('TC_DB_001 | All 14 required database tables are declared in schema.sql', () => {
    const requiredTables = [
      'users',
      'sessions',
      'workspaces',
      'workspace_members',
      'boards',
      'board_members',
      'board_objects',
      'board_snapshots',
      'board_updates',
      'board_versions',
      'templates',
      'share_links',
      'activity_logs',
      'user_audit_logs',
    ];
    for (const tbl of requiredTables) {
      assert.match(schemaSql, new RegExp(`CREATE TABLE IF NOT EXISTS ${tbl}\\b`, 'i'), `Missing table ${tbl}`);
    }
    assert.match(schemaSql, /idx_objects_board_z/i, 'Missing idx_objects_board_z index on board_objects');
    reportCase('TC_DB_001', 'Database', 'All required tables declared in sql/schema.sql', `tables=${requiredTables.length}/${requiredTables.length}`);
  });

  test('TC_DB_002 | Database setup script is clean for fresh installs (zero ALTER TABLE statements)', () => {
    const hasAlter = /\bALTER\s+TABLE\b/i.test(schemaSql);
    assert.equal(hasAlter, false);
    reportCase('TC_DB_002', 'Database', 'No ALTER TABLE statements in schema.sql', `hasAlter=${hasAlter}`);
  });

  test('TC_DB_003 | Board background and all 12 object styling/layer columns exist in schema.sql', () => {
    const boardsCols = ['bg_color'];
    const objectCols = [
      'rotation',
      'text_color',
      'font_family',
      'font_size',
      'is_bold',
      'is_italic',
      'bg_color',
      'flip_x',
      'flip_y',
      'text_align',
      'text_valign',
      'z_index',
    ];
    for (const col of boardsCols) assert.match(schemaSql, new RegExp(`\\b${col}\\b`), `Missing ${col}`);
    for (const col of objectCols) assert.match(schemaSql, new RegExp(`\\b${col}\\b`), `Missing ${col}`);
    reportCase('TC_DB_003', 'Database', 'All M2 columns defined inside CREATE TABLE statements', `boards=${boardsCols.length}, board_objects=${objectCols.length}`);
  });

  test('TC_DB_004 | Foreign keys protect linked boards, members, objects, and audit history', () => {
    const fkMatches = schemaSql.match(/FOREIGN KEY\s*\(/gi) || [];
    assert.ok(fkMatches.length >= 12, `Expected >=12 foreign keys, found ${fkMatches.length}`);
    assert.match(schemaSql, /fk_objects_board[\s\S]*ON DELETE CASCADE/i);
    assert.match(schemaSql, /fk_audit_board[\s\S]*ON DELETE SET NULL/i);
    assert.match(schemaSql, /fk_boards_workspace[\s\S]*ON DELETE SET NULL/i);
    reportCase('TC_DB_004', 'Database', 'Foreign keys & delete policies verified', `foreignKeys=${fkMatches.length}`);
  });

  test('TC_DB_005 | All 3 starter board templates contain valid JSON and allowed whiteboard shapes', () => {
    const jsonMatches = [...schemaSql.matchAll(/'(\[\{[\s\S]*?\}\])'/g)];
    assert.equal(jsonMatches.length, 3, 'Expected 3 seeded templates');
    let objTotal = 0;
    for (const m of jsonMatches) {
      const unescaped = m[1].replace(/\\\\n/g, '\\n');
      const arr = parseJsonArray(unescaped);
      assert.ok(arr.length >= 3, 'Each template should have >=3 starter objects');
      for (const obj of arr) {
        assert.equal(ALLOWED_TYPES.has(obj.type), true, `Invalid template object type: ${obj.type}`);
        objTotal += 1;
      }
    }
    reportCase('TC_DB_005', 'Database', 'Seeded templates parse as valid JSON with valid object types', `templates=${jsonMatches.length}, totalObjects=${objTotal}`);
  });

  test('TC_DB_006 | Database credentials load from environment variables with low-memory pool limit (5)', () => {
    assert.match(envJs, /process\.env\.DB_PASSWORD\s*\|\|\s*''/);
    assert.match(envJs, /connectionLimit:\s*5/);
    assert.match(envJs, /charset:\s*'utf8mb4'/);
    assert.match(poolJs, /createPool\(DB_CONFIG\)/);
    reportCase('TC_DB_006', 'Security', 'DB pool config uses env vars, UTF8MB4, and low-memory limit', 'connectionLimit=5, hardcodedSecret=false');
  });

  test('TC_DB_007 | Automated grading endpoint stays locked (403) unless ENABLE_EVAL_HOOKS is enabled', () => {
    assert.match(evalRoutesJs, /'\/api\/eval\/session'/);
    assert.match(envJs, /process\.env\.ENABLE_EVAL_HOOKS\s*===\s*'true'/);
    assert.match(evalServiceJs, /if\s*\(!isEvalHooksEnabled\(\)\)/);
    assert.match(evalServiceJs, /status:\s*403/);
    reportCase('TC_DB_007', 'Security', 'Eval session endpoint returns 403 unless env flag is true', 'envGated=true');
  });

  test('TC_DB_008 | All SQL queries use safe parameters to prevent SQL injection attacks', () => {
    assert.equal(/\$\{req\.(body|params|query)/.test(allSrcJs), false);
    assert.match(authMwJs, /pool\.execute\(/);
    assert.match(allSrcJs, /pool\.query\(/);
    reportCase('TC_DB_008', 'Security', 'No direct req.body/params/query interpolation in SQL', 'directSqlInterpolation=false');
  });
});
