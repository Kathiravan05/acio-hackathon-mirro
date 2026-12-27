/**
 * Pure unit tests for M6 AI Facilitator validation, deterministic layout engine,
 * bounded async worker queue, and Yjs CRDT conflict-free AI edit/undo semantics.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import * as Y from 'yjs';
import {
  validateClusterRequest,
  validateDiagramRequest,
  validateSummarizeRequest,
  validateCritiqueRequest,
  validateVoiceRequest,
  sanitizeClusterOutput,
  sanitizeDiagramOutput,
  sanitizeSummaryOutput,
  sanitizeCritiqueOutput,
  sanitizeVoiceOutput,
  isVoiceDiagramRequest,
} from '../../src/modules/ai/ai.validation.js';
import {
  buildClusterMutation,
  buildDiagramMutation,
  buildSummaryMutation,
  buildVoiceStickiesMutation,
} from '../../src/modules/ai/ai.layout.js';
import { enqueueAiJob } from '../../src/modules/ai/ai.worker.js';
import { sanitizeCrdtObject, writeObjectToYMap } from '../../src/modules/realtime/realtime.sync.js';
import {
  createRedisPubSub,
  encodePubSubEnvelope,
  decodePubSubEnvelope,
  normalizeRedisUrl,
} from '../../src/modules/realtime/realtime.pubsub.js';

test('TC_AI_001: validateClusterRequest enforces >= 2 unique valid IDs', () => {
  assert.ok(validateClusterRequest({ objectIds: [] }).error);
  assert.ok(validateClusterRequest({ objectIds: ['obj_1', 'obj_1'] }).error);
  const ok = validateClusterRequest({
    objectIds: ['obj_1', 'obj_2', 'obj_2', 'bad id!'],
    instructions: 'Group by priority',
  });
  assert.equal(ok.error, undefined);
  assert.deepEqual(ok.objectIds, ['obj_1', 'obj_2']);
  assert.equal(ok.instructions, 'Group by priority');
});

test('TC_AI_002: sanitizeClusterOutput guarantees every selected sticky appears exactly once', () => {
  const source = [{ id: 'obj_a' }, { id: 'obj_b' }, { id: 'obj_c' }];
  const res = sanitizeClusterOutput(
    {
      themes: [
        { title: 'Backend', description: 'API items', color: '#BFDBFE', stickyIds: ['obj_a', 'obj_a', 'ghost'] },
        { title: 'Empty', description: 'Ignored', color: '#FEF08A', stickyIds: ['obj_a'] },
      ],
    },
    source,
  );
  assert.equal(res.themes.length, 2);
  assert.deepEqual(res.themes[0].stickyIds, ['obj_a']);
  assert.deepEqual(res.themes[1].stickyIds, ['obj_b', 'obj_c']);
});

test('TC_AI_003: buildClusterMutation produces reversible frames + sticky undoUpdates', () => {
  const selected = [
    { id: 'obj_1', type: 'sticky', x: 100, y: 120, w: 220, h: 180, color: '#FEF08A', text: 'Auth bug', zIndex: 1 },
    { id: 'obj_2', type: 'sticky', x: 350, y: 120, w: 220, h: 180, color: '#FEF08A', text: 'Slow query', zIndex: 2 },
  ];
  const mut = buildClusterMutation({
    boardId: 'brd_1',
    themes: [{ title: 'Reliability', description: 'Stability', color: '#BBF7D0', stickyIds: ['obj_1', 'obj_2'] }],
    selectedStickies: selected,
    allObjects: selected,
  });
  assert.equal(mut.creates.length, 1);
  assert.equal(mut.creates[0].type, 'frame');
  assert.equal(mut.creates[0].text, 'Reliability');
  assert.equal(mut.updates.length, 2);
  assert.equal(mut.undoUpdates.length, 2);
  assert.equal(mut.undoUpdates[0].x, 100);
  assert.equal(mut.undoUpdates[0].color, '#FEF08A');
  assert.ok(mut.creates[0].zIndex < mut.updates[0].zIndex);
  assert.equal(mut.creates[0].color, '#BBF7D0');

  // Subset clustering must move frames aside instead of covering unselected objects
  const unselected = [
    { id: 'obj_u1', type: 'sticky', x: 180, y: 120, w: 220, h: 180, color: '#BFDBFE', text: 'Stay visible', zIndex: 3 },
    { id: 'obj_u2', type: 'sticky', x: 420, y: 120, w: 220, h: 180, color: '#FED7AA', text: 'Also visible', zIndex: 4 },
  ];
  const subsetMut = buildClusterMutation({
    boardId: 'brd_1',
    themes: [{ title: 'Reliability', description: 'Stability', color: '#BBF7D0', stickyIds: ['obj_1', 'obj_2'] }],
    selectedStickies: selected,
    allObjects: [...selected, ...unselected],
  });
  const maxUnselectedX = Math.max(...unselected.map((o) => o.x + o.w));
  assert.ok(subsetMut.creates[0].x > maxUnselectedX);
});

test('TC_AI_004: diagram validation & layout produce editable shapes and signed connectors', () => {
  assert.ok(validateDiagramRequest({ prompt: 'hi' }).error);
  const valid = validateDiagramRequest({ prompt: 'Draw the architecture of a URL shortener' });
  assert.equal(valid.error, undefined);

  const sanitized = sanitizeDiagramOutput({
    title: 'URL Shortener',
    nodes: [
      { key: 'client', label: 'Client', type: 'ellipse', tier: 0, color: '#BFDBFE' },
      { key: 'api', label: 'Shortener API', type: 'rect', tier: 1, color: '#FEF08A' },
      { key: 'db', label: 'SQL DB', type: 'halfcircle', tier: 2, color: '#BBF7D0' },
    ],
    edges: [
      { from: 'client', to: 'api', label: 'HTTP' },
      { from: 'api', to: 'db', label: 'Read/Write' },
      { from: 'api', to: 'missing', label: 'Ignored' },
      { from: 'api', to: 'api', label: 'Self ignored' },
    ],
  });
  assert.equal(sanitized.error, undefined);
  assert.equal(sanitized.edges.length, 2);

  const mut = buildDiagramMutation({
    boardId: 'brd_1',
    title: sanitized.title,
    nodes: sanitized.nodes,
    edges: sanitized.edges,
    allObjects: [],
  });
  // 1 frame + 3 nodes + 2 connectors
  assert.equal(mut.creates.length, 6);
  const connectors = mut.creates.filter((c) => c.type === 'connector');
  assert.equal(connectors.length, 2);
  assert.ok(connectors[0].w > 0);
  assert.equal(mut.undoCreates.length, 6);
});

test('TC_AI_005: summary validation, sanitization & canvas cards', () => {
  const req = validateSummarizeRequest({ addToCanvas: true, focus: 'Risks' });
  assert.equal(req.addToCanvas, true);
  assert.equal(req.focus, 'Risks');

  const clean = sanitizeSummaryOutput({
    overview: 'Team discussed Q4 launch.',
    keyThemes: ['Reliability', 'Onboarding'],
    decisions: ['Use Yjs CRDT'],
    actionItems: [{ task: 'Add rate limits', owner: 'Alice', priority: 'HIGH' }],
    openQuestions: ['Which region?'],
  });
  assert.equal(clean.actionItems[0].priority, 'high');

  const mut = buildSummaryMutation({
    boardId: 'brd_1',
    boardName: 'Retro',
    summary: clean,
    allObjects: [],
  });
  assert.equal(mut.creates[0].type, 'frame');
  assert.ok(mut.creates.length >= 4);
});

test('TC_AI_006: field-level AI Yjs merge preserves concurrent user text edits and supports clean undo', () => {
  const doc = new Y.Doc();
  const objectsMap = doc.getMap('objects');
  const seed = sanitizeCrdtObject('brd_1', 'obj_1', {
    id: 'obj_1',
    type: 'sticky',
    x: 50,
    y: 50,
    w: 220,
    h: 180,
    text: 'Original',
    color: '#FEF08A',
    zIndex: 1,
  });
  const m = new Y.Map();
  objectsMap.set('obj_1', m);
  writeObjectToYMap(m, seed);

  // User edits text while AI computes clustering coordinates
  m.set('text', 'Updated concurrently by user');

  // AI applies field-level update (only x, y, color, zIndex)
  const aiPatch = { id: 'obj_1', x: 300, y: 200, color: '#BBF7D0', zIndex: 5 };
  const merged = sanitizeCrdtObject('brd_1', 'obj_1', { ...m.toJSON(), ...aiPatch });
  writeObjectToYMap(m, merged);

  assert.equal(m.get('text'), 'Updated concurrently by user');
  assert.equal(m.get('x'), 300);
  assert.equal(m.get('color'), '#BBF7D0');

  // Undo AI patch restores coordinates/color without losing the user's concurrent text edit
  const undoPatch = { id: 'obj_1', x: 50, y: 50, color: '#FEF08A', zIndex: 1 };
  const reverted = sanitizeCrdtObject('brd_1', 'obj_1', { ...m.toJSON(), ...undoPatch });
  writeObjectToYMap(m, reverted);

  assert.equal(m.get('text'), 'Updated concurrently by user');
  assert.equal(m.get('x'), 50);
  assert.equal(m.get('color'), '#FEF08A');
});

test('TC_AI_007: bounded async worker runs queued jobs cleanly', async () => {
  const ran = [];
  await new Promise((resolve) => {
    enqueueAiJob('j1', async () => {
      await new Promise((r) => setTimeout(r, 15));
      ran.push('j1');
    });
    enqueueAiJob('j2', async () => {
      ran.push('j2');
    });
    enqueueAiJob('j3', async () => {
      ran.push('j3');
      setTimeout(resolve, 25);
    });
  });
  assert.equal(ran.length, 3);
  assert.ok(ran.includes('j1') && ran.includes('j2') && ran.includes('j3'));
});

test('TC_AI_008: critique validation & sanitization anchor only to valid board objectIds', () => {
  const req = validateCritiqueRequest({ focus: '  Reliability  ' });
  assert.equal(req.focus, 'Reliability');

  const res = sanitizeCritiqueOutput(
    {
      summary: 'Strong base design with one database bottleneck.',
      findings: [
        {
          severity: 'HIGH',
          category: 'Reliability',
          title: 'Single database instance',
          recommendation: 'Add a read replica and automated failover.',
          objectId: 'obj_db',
        },
        {
          severity: 'unknown',
          category: 'Security',
          title: 'Missing rate limiting',
          recommendation: 'Add token-bucket rate limiting at the API gateway.',
          objectId: 'non_existent_id',
        },
      ],
    },
    new Set(['obj_db', 'obj_api']),
  );

  assert.equal(res.findings.length, 2);
  assert.equal(res.findings[0].severity, 'high');
  assert.equal(res.findings[0].objectId, 'obj_db');
  assert.equal(res.findings[1].severity, 'medium');
  assert.equal(res.findings[1].objectId, null);
});

test('TC_AI_009: voice validation, sanitization & sticky grid layout', () => {
  assert.ok(validateVoiceRequest({ transcript: 'hi' }).error);
  assert.ok(validateVoiceRequest({ audioBase64: 'AAA=', mimeType: 'application/pdf' }).error);

  const okAudio = validateVoiceRequest({
    audioBase64: 'data:audio/webm;codecs=opus;base64,UklGRg==',
    mimeType: 'audio/webm;codecs=opus',
  });
  assert.equal(okAudio.error, undefined);
  assert.equal(okAudio.mimeType, 'audio/webm');
  assert.equal(okAudio.audioBase64, 'UklGRg==');

  const okText = validateVoiceRequest({ transcript: 'Add Redis cache and improve onboarding' });
  assert.equal(okText.error, undefined);
  assert.equal(okText.mode, 'auto');
  assert.equal(validateVoiceRequest({ transcript: 'draw auth flow', mode: 'diagram' }).mode, 'diagram');
  assert.equal(validateVoiceRequest({ transcript: 'draw auth flow', mode: 'invalid' }).mode, 'auto');
  assert.equal(isVoiceDiagramRequest('create sequence diagram for whatsapp last seen'), true);
  assert.equal(isVoiceDiagramRequest('draw an architecture diagram of a URL shortener'), true);
  assert.equal(isVoiceDiagramRequest('Add Redis cache and improve onboarding'), false);
  assert.equal(isVoiceDiagramRequest('Add Redis cache', '', 'diagram'), true);
  assert.equal(isVoiceDiagramRequest('create sequence diagram for whatsapp last seen', '', 'sticky'), false);

  const sanitized = sanitizeVoiceOutput({
    title: 'Sprint Ideas',
    items: [
      { text: 'Add Redis cache for reads', category: 'Idea', color: '#BFDBFE' },
      { text: 'Rate limit login endpoint', category: 'Risk', color: '#FECACA' },
    ],
  });
  assert.equal(sanitized.error, undefined);
  assert.equal(sanitized.items.length, 2);

  const mut = buildVoiceStickiesMutation({
    boardId: 'brd_1',
    title: sanitized.title,
    items: sanitized.items,
    allObjects: [{ id: 'obj_0', x: 100, y: 100, w: 200, h: 150 }],
  });
  // 1 frame + 2 stickies, placed cleanly to the right of existing object
  assert.equal(mut.creates.length, 3);
  assert.equal(mut.creates[0].type, 'frame');
  assert.ok(mut.creates[0].x > 300);
  assert.equal(mut.undoCreates.length, 3);
});

test('TC_RT_PUBSUB_001: Redis pub/sub stays no-op without REDIS_URL and filters self-echoes when active', async () => {
  assert.equal(
    normalizeRedisUrl('redis-cli --tls -u redis://default:tok@demo.upstash.io:6379'),
    'rediss://default:tok@demo.upstash.io:6379',
  );
  assert.equal(normalizeRedisUrl('redis://localhost:6379'), 'redis://localhost:6379');
  assert.equal(normalizeRedisUrl('"rediss://host:6379"'), 'rediss://host:6379');

  const single = createRedisPubSub({ redisUrl: '' });
  assert.equal(single.isEnabled(), false);
  assert.equal(single.isConnected(), false);
  assert.equal(single.publish('board:event', { boardId: 'b1' }), false);

  const raw = encodePubSubEnvelope('inst-a', 'board:event', { boardId: 'b1', message: { type: 'ping' } });
  assert.equal(decodePubSubEnvelope(raw, 'inst-a'), null);
  assert.equal(decodePubSubEnvelope(raw, 'inst-b')?.data?.boardId, 'b1');

  // Simulate 2 server instances wired over an in-memory pub/sub channel
  const listeners = new Set();
  const makeFakeClient = () => ({
    on() {},
    async connect() {},
    async subscribe(_ch, fn) { listeners.add(fn); },
    async unsubscribe(_ch) {},
    async publish(_ch, payload) {
      for (const fn of listeners) fn(payload);
    },
    async quit() {},
    duplicate() { return makeFakeClient(); },
  });

  const receivedA = [];
  const receivedB = [];
  const busA = createRedisPubSub({
    redisUrl: 'redis://fake:6379',
    instanceId: 'inst-a',
    createClientFn: makeFakeClient,
    onMessage: (env) => receivedA.push(env),
  });
  const busB = createRedisPubSub({
    redisUrl: 'redis://fake:6379',
    instanceId: 'inst-b',
    createClientFn: makeFakeClient,
    onMessage: (env) => receivedB.push(env),
  });

  assert.equal(await busA.start(), true);
  assert.equal(await busB.start(), true);

  busA.publish('board:event', { boardId: 'brd_42', message: { type: 'yjs:update', update: 'AQ==' } });
  await new Promise((r) => setTimeout(r, 10));

  assert.equal(receivedA.length, 0);
  assert.equal(receivedB.length, 1);
  assert.equal(receivedB[0].data.boardId, 'brd_42');

  await Promise.all([busA.close(), busB.close()]);
});

