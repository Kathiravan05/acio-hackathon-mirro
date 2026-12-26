// Shared QA test helpers (zero external dependencies).
// Used by tests/unit/*.test.js and tests/integration/database.test.js
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const ROOT_DIR = path.resolve(__dirname, '..', '..');

export function reportCase(id, moduleName, scenario, returned) {
  if (process.env.MIRRO_VERBOSE !== '1') return;
  console.log(`\n  [${id}] (${moduleName}) ${scenario}`);
  console.log(`           Returned: ${returned}`);
}

export function createMockRes() {
  return {
    statusCode: 200,
    body: undefined,
    headers: {},
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
    setHeader(k, v) {
      this.headers[k] = v;
      return this;
    },
  };
}

export function createMockNext() {
  const calls = [];
  const next = (err) => calls.push(err ?? null);
  next.calls = calls;
  next.called = () => calls.length > 0;
  return next;
}

// Loads a vanilla browser JS file inside an isolated node:vm sandbox (no jsdom needed).
export function loadBrowserScript(relPath, globals = {}) {
  const absPath = path.join(ROOT_DIR, relPath);
  const code = fs.readFileSync(absPath, 'utf8');
  const context = vm.createContext({
    console,
    Date,
    Math,
    JSON,
    Object,
    Array,
    Number,
    String,
    Boolean,
    Promise,
    Error,
    ...globals,
  });
  vm.runInContext(code, context, { filename: absPath });
  return context;
}

// Registers a Node 22 module hook so src/middleware/auth.middleware.js can be unit-tested against a controllable mock DB pool
// without needing a live MySQL server or installed dotenv/mysql2 packages.
let mockDbInstalled = false;
const mockPoolState = {
  executeImpl: async () => [[], []],
  queryImpl: async () => [[], []],
};

export const mockPoolController = {
  onExecute(fn) {
    mockPoolState.executeImpl = fn;
  },
  onQuery(fn) {
    mockPoolState.queryImpl = fn;
  },
  reset() {
    mockPoolState.executeImpl = async () => [[], []];
    mockPoolState.queryImpl = async () => [[], []];
  },
};

export function registerMockDbHook() {
  if (mockDbInstalled) return;
  mockDbInstalled = true;

  globalThis.__MIRRO_MOCK_POOL__ = {
    execute: (...args) => mockPoolState.executeImpl(...args),
    query: (...args) => mockPoolState.queryImpl(...args),
    getConnection: async () => ({
      ping: async () => {},
      release: () => {},
      beginTransaction: async () => {},
      commit: async () => {},
      rollback: async () => {},
      execute: (...args) => mockPoolState.executeImpl(...args),
      query: (...args) => mockPoolState.queryImpl(...args),
    }),
  };

  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (
        (
          specifier === '../database/pool.js'
          || specifier === '../../database/pool.js'
          || specifier === './database/pool.js'
        )
        && context.parentURL
        && (
          context.parentURL.endsWith('/src/middleware/auth.middleware.js')
          || context.parentURL.includes('/src/')
        )
      ) {
        return { url: 'virtual:mirro-mock-db', shortCircuit: true };
      }
      return nextResolve(specifier, context);
    },
    load(url, context, nextLoad) {
      if (url === 'virtual:mirro-mock-db') {
        return {
          format: 'module',
          shortCircuit: true,
          source: `
            export const pool = globalThis.__MIRRO_MOCK_POOL__;
            export async function verifyDatabaseConnection() { return true; }
          `,
        };
      }
      return nextLoad(url, context);
    },
  });
}
