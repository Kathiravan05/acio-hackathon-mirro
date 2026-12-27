/**
 * Phase 2 & 6 — k6 Load & Performance Script for Mirro.
 *
 * Measures:
 *   1. Eval session provisioning latency (`POST /api/eval/session`)
 *   2. 10 concurrent virtual editors performing mixed REST CRUD (POST/PATCH/GET)
 *   3. 2,000-object board initial GET latency against the `< 2000ms` p95 threshold
 *
 * Usage:
 *   MIRRO_TEST_URL=http://127.0.0.1:3000 k6 run tests/load/mirro-load.js
 */
import http from 'k6/http';
import { check, sleep } from 'k6';
import { Trend } from 'k6/metrics';

const BASE_URL = (__ENV.MIRRO_TEST_URL || 'http://127.0.0.1:3000').replace(/\/+$/, '');
const load2kDuration = new Trend('mirro_2k_get_objects_ms', true);

export const options = {
  scenarios: {
    concurrent_editors: {
      executor: 'constant-vus',
      vus: 10,
      duration: '30s',
      exec: 'concurrentEditorsFlow',
    },
    board_2000_load: {
      executor: 'per-vu-iterations',
      vus: 1,
      iterations: 3,
      startTime: '32s',
      exec: 'load2000ObjectsFlow',
    },
  },
  thresholds: {
    http_req_failed: ['rate<0.01'],
    http_req_duration: ['p(95)<2000'],
    mirro_2k_get_objects_ms: ['p(95)<2000'],
  },
};

export function setup() {
  const res = http.post(`${BASE_URL}/api/eval/session`, null, {
    headers: { 'Content-Type': 'application/json' },
  });
  check(res, {
    'eval session created (201)': (r) => r.status === 201,
  });
  if (res.status !== 201) {
    throw new Error(`Setup failed: POST /api/eval/session returned ${res.status}. Enable ENABLE_EVAL_HOOKS=true.`);
  }
  const session = res.json();

  // Provision dedicated board with 2,000 objects for the benchmark scenario
  const perfRes = http.post(`${BASE_URL}/api/eval/session`, null, {
    headers: { 'Content-Type': 'application/json' },
  });
  const perfSession = perfRes.json();
  const runTag = Date.now().toString(36);
  const types = ['sticky', 'rect', 'ellipse', 'text', 'connector', 'frame'];
  for (let b = 0; b < 4; b += 1) {
    const creates = [];
    for (let j = 0; j < 500; j += 1) {
      const idx = b * 500 + j;
      const type = types[idx % types.length];
      creates.push({
        id: `k6_${runTag}_${idx}`,
        type,
        x: (idx % 50) * 260,
        y: Math.floor(idx / 50) * 200,
        w: type === 'connector' ? 160 : 220,
        h: type === 'connector' ? 0 : 150,
        text: `Load Item ${idx}`,
        color: '#FEF08A',
      });
    }
    const batch = http.post(
      `${BASE_URL}/api/boards/${perfSession.board_id}/objects/batch`,
      JSON.stringify({ creates, updates: [], deleteIds: [] }),
      {
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${perfSession.owner_token}`,
        },
      },
    );
    check(batch, {
      'batch 500 inserted (200)': (r) => r.status === 200 && r.json('created') === 500,
    });
  }

  return {
    boardId: session.board_id,
    ownerToken: session.owner_token,
    editorToken: session.editor_token,
    viewerToken: session.viewer_token,
    perfBoardId: perfSession.board_id,
    perfViewerToken: perfSession.viewer_token,
  };
}

export function concurrentEditorsFlow(data) {
  const token = __VU % 2 === 0 ? data.ownerToken : data.editorToken;
  const headers = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${token}`,
  };

  const createRes = http.post(
    `${BASE_URL}/api/boards/${data.boardId}/objects`,
    JSON.stringify({
      type: 'sticky',
      x: (__VU * 40 + __ITER * 10) % 1200,
      y: (__VU * 30) % 800,
      text: `k6 VU${__VU}-${__ITER}`,
    }),
    { headers },
  );
  check(createRes, { 'create object 201': (r) => r.status === 201 });

  if (createRes.status === 201) {
    const objId = createRes.json('id');
    const patchRes = http.patch(
      `${BASE_URL}/api/boards/${data.boardId}/objects/${objId}`,
      JSON.stringify({ x: 500, text: `updated-${__VU}-${__ITER}` }),
      { headers },
    );
    check(patchRes, { 'patch object 200': (r) => r.status === 200 });
  }

  const getRes = http.get(`${BASE_URL}/api/boards/${data.boardId}/objects`, {
    headers: { Authorization: `Bearer ${data.viewerToken}` },
  });
  check(getRes, { 'viewer GET objects 200': (r) => r.status === 200 });

  sleep(0.2);
}

export function load2000ObjectsFlow(data) {
  const res = http.get(`${BASE_URL}/api/boards/${data.perfBoardId}/objects`, {
    headers: { Authorization: `Bearer ${data.perfViewerToken}` },
  });
  load2kDuration.add(res.timings.duration);
  check(res, {
    '2k GET status 200': (r) => r.status === 200,
    '2k GET returns 2000 objects': (r) => Array.isArray(r.json('objects')) && r.json('objects').length === 2000,
  });
  sleep(0.5);
}
