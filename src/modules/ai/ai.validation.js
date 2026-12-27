/**
 * Pure input validation and LLM output sanitization helpers for M6 AI Facilitator.
 * Zero database or SDK dependencies so every rule is fast and unit-testable.
 * @module modules/ai/ai.validation
 */
import { ALLOWED_TYPES } from '../../constants/board.constants.js';
import { clampCoord, clampObjectSize, normalizeColor } from '../../utils/validation.js';

export const ALLOWED_AI_TASKS = new Set(['cluster', 'diagram', 'summarize', 'critique', 'voice']);
export const ALLOWED_DIAGRAM_NODE_TYPES = new Set(['rect', 'ellipse', 'halfcircle', 'sticky']);
export const ALLOWED_CRITIQUE_SEVERITIES = new Set(['high', 'medium', 'low']);
export const ALLOWED_AUDIO_MIME_TYPES = new Set([
  'audio/webm',
  'audio/ogg',
  'audio/mp4',
  'audio/mpeg',
  'audio/mp3',
  'audio/wav',
  'audio/x-wav',
  'audio/m4a',
  'audio/aac',
]);
export const MAX_VOICE_AUDIO_BASE64_CHARS = 7 * 1024 * 1024;
export const ALLOWED_AI_THEME_COLORS = [
  '#FEF08A',
  '#BFDBFE',
  '#BBF7D0',
  '#FED7AA',
  '#FBCFE8',
  '#DDD6FE',
  '#99F6E4',
  '#FECACA',
];

const ID_RE = /^[A-Za-z0-9_-]{3,64}$/;

/**
 * Validates a cluster request payload.
 * Requires at least 2 unique valid object IDs so clustering is meaningful.
 *
 * @param {object} body
 * @returns {{ error?: string, objectIds?: string[], instructions?: string }}
 */
export function validateClusterRequest(body) {
  const rawIds = Array.isArray(body?.objectIds) ? body.objectIds : [];
  const seen = new Set();
  const objectIds = [];
  for (const item of rawIds) {
    const id = String(item || '').trim();
    if (!id || !ID_RE.test(id) || seen.has(id)) continue;
    seen.add(id);
    objectIds.push(id);
    if (objectIds.length >= 120) break;
  }
  if (objectIds.length < 2) {
    return { error: 'Select at least 2 sticky notes to cluster.' };
  }
  const instructions = String(body?.instructions || '').trim().slice(0, 400);
  return { objectIds, instructions };
}

/**
 * Validates a text-to-diagram request payload.
 *
 * @param {object} body
 * @returns {{ error?: string, prompt?: string, originX?: number|null, originY?: number|null }}
 */
export function validateDiagramRequest(body) {
  const prompt = String(body?.prompt || '').trim();
  if (prompt.length < 4) {
    return { error: 'Enter a description of at least 4 characters for the diagram.' };
  }
  if (prompt.length > 1000) {
    return { error: 'Diagram prompt must be 1,000 characters or fewer.' };
  }
  const originX = Number.isFinite(Number(body?.originX)) ? clampCoord(body.originX, 80) : null;
  const originY = Number.isFinite(Number(body?.originY)) ? clampCoord(body.originY, 80) : null;
  return { prompt, originX, originY };
}

/**
 * Validates a board summarization request payload.
 *
 * @param {object} body
 * @returns {{ error?: string, addToCanvas?: boolean, focus?: string }}
 */
export function validateSummarizeRequest(body) {
  const addToCanvas = Boolean(body?.addToCanvas);
  const focus = String(body?.focus || '').trim().slice(0, 300);
  return { addToCanvas, focus };
}

/**
 * Sanitizes and guarantees complete partition coverage of Gemini clustering output.
 * Any selected sticky note omitted or duplicated by the model is assigned cleanly once.
 *
 * @param {object} rawResult
 * @param {Array<{id: string}>} sourceStickies
 * @returns {{ themes: Array<{title: string, description: string, color: string, stickyIds: string[]}> }}
 */
export function sanitizeClusterOutput(rawResult, sourceStickies) {
  const allowedIds = new Set(sourceStickies.map((s) => s.id));
  const assigned = new Set();
  const themes = [];

  const rawThemes = Array.isArray(rawResult?.themes) ? rawResult.themes : [];
  rawThemes.forEach((rawTheme, idx) => {
    const rawStickyIds = Array.isArray(rawTheme?.stickyIds) ? rawTheme.stickyIds : [];
    const stickyIds = [];
    for (const rawId of rawStickyIds) {
      const id = String(rawId || '').trim();
      if (!allowedIds.has(id) || assigned.has(id)) continue;
      assigned.add(id);
      stickyIds.push(id);
    }
    if (stickyIds.length === 0) return;
    const title = String(rawTheme?.title || `Theme ${themes.length + 1}`).trim().slice(0, 60) || `Theme ${themes.length + 1}`;
    const description = String(rawTheme?.description || '').trim().slice(0, 180);
    const fallbackColor = ALLOWED_AI_THEME_COLORS[idx % ALLOWED_AI_THEME_COLORS.length];
    const color = normalizeColor(rawTheme?.color, fallbackColor);
    themes.push({ title, description, color, stickyIds });
  });

  // Never drop any selected sticky note if the model skipped an ID
  const unassigned = sourceStickies.map((s) => s.id).filter((id) => !assigned.has(id));
  if (unassigned.length > 0) {
    themes.push({
      title: themes.length > 0 ? 'Other Notes' : 'Clustered Notes',
      description: 'Additional selected sticky notes.',
      color: ALLOWED_AI_THEME_COLORS[themes.length % ALLOWED_AI_THEME_COLORS.length],
      stickyIds: unassigned,
    });
  }

  return { themes };
}

/**
 * Sanitizes Gemini text-to-diagram output before deterministic layout calculation.
 * Caps node/edge counts and filters dangling edge references.
 *
 * @param {object} rawResult
 * @param {string} fallbackPrompt
 * @returns {{ error?: string, title?: string, nodes?: Array<object>, edges?: Array<object> }}
 */
export function sanitizeDiagramOutput(rawResult, fallbackPrompt = 'Diagram') {
  const rawNodes = Array.isArray(rawResult?.nodes) ? rawResult.nodes : [];
  const keyMap = new Map();
  const nodes = [];

  for (let i = 0; i < rawNodes.length && nodes.length < 18; i += 1) {
    const raw = rawNodes[i];
    const rawKey = String(raw?.key || raw?.id || `n${i + 1}`).trim().slice(0, 48);
    if (!rawKey || keyMap.has(rawKey)) continue;
    const label = String(raw?.label || raw?.text || `Node ${i + 1}`).trim().slice(0, 120);
    const rawType = String(raw?.type || 'rect').trim().toLowerCase();
    const type = ALLOWED_DIAGRAM_NODE_TYPES.has(rawType) ? rawType : 'rect';
    const tierNum = Number(raw?.tier);
    const tier = Number.isFinite(tierNum) ? Math.max(0, Math.min(6, Math.round(tierNum))) : i % 4;
    const fallbackColor = ALLOWED_AI_THEME_COLORS[i % ALLOWED_AI_THEME_COLORS.length];
    const color = normalizeColor(raw?.color, type === 'sticky' ? '#FEF08A' : fallbackColor);

    const node = { key: rawKey, label, type, tier, color };
    keyMap.set(rawKey, node);
    nodes.push(node);
  }

  if (nodes.length === 0) {
    return { error: 'AI did not produce any diagram components for that prompt.' };
  }

  const rawEdges = Array.isArray(rawResult?.edges) ? rawResult.edges : [];
  const edgeSeen = new Set();
  const edges = [];
  for (let i = 0; i < rawEdges.length && edges.length < 32; i += 1) {
    const raw = rawEdges[i];
    const from = String(raw?.from || '').trim();
    const to = String(raw?.to || '').trim();
    if (!keyMap.has(from) || !keyMap.has(to) || from === to) continue;
    const sig = `${from}->${to}`;
    if (edgeSeen.has(sig)) continue;
    edgeSeen.add(sig);
    edges.push({
      from,
      to,
      label: String(raw?.label || '').trim().slice(0, 60),
    });
  }

  const title = String(rawResult?.title || fallbackPrompt.slice(0, 60)).trim().slice(0, 80) || 'AI Diagram';
  return { title, nodes, edges };
}

/**
 * Sanitizes Gemini board summary output into safe bounded text structures.
 *
 * @param {object} rawResult
 * @returns {{ overview: string, keyThemes: string[], decisions: string[], actionItems: Array<{task: string, owner: string, priority: string}>, openQuestions: string[] }}
 */
export function sanitizeSummaryOutput(rawResult) {
  const overview = String(rawResult?.overview || '').trim().slice(0, 1200)
    || 'No concise summary could be generated from the current board contents.';

  const toStringList = (arr, maxItems = 10, maxLen = 220) => {
    if (!Array.isArray(arr)) return [];
    const out = [];
    for (const item of arr) {
      const s = String(item || '').trim().slice(0, maxLen);
      if (s) out.push(s);
      if (out.length >= maxItems) break;
    }
    return out;
  };

  const allowedPriorities = new Set(['high', 'medium', 'low']);
  const actionItems = [];
  if (Array.isArray(rawResult?.actionItems)) {
    for (const item of rawResult.actionItems) {
      const task = String(item?.task || item?.text || '').trim().slice(0, 240);
      if (!task) continue;
      const owner = String(item?.owner || 'Unassigned').trim().slice(0, 80) || 'Unassigned';
      const prioRaw = String(item?.priority || 'medium').trim().toLowerCase();
      const priority = allowedPriorities.has(prioRaw) ? prioRaw : 'medium';
      actionItems.push({ task, owner, priority });
      if (actionItems.length >= 12) break;
    }
  }

  return {
    overview,
    keyThemes: toStringList(rawResult?.keyThemes, 8, 120),
    decisions: toStringList(rawResult?.decisions, 8, 220),
    actionItems,
    openQuestions: toStringList(rawResult?.openQuestions, 8, 220),
  };
}

/**
 * Sanitizes a generated board object before writing to MySQL or Y.Doc.
 *
 * @param {string} boardId
 * @param {object} raw
 * @returns {object|null}
 */
export function sanitizeAiCanvasObject(boardId, raw) {
  const id = String(raw?.id || '').trim();
  const type = String(raw?.type || '').trim();
  if (!ID_RE.test(id) || !ALLOWED_TYPES.has(type)) return null;
  const { w, h } = clampObjectSize(type, raw?.w, raw?.h);
  return {
    ...raw,
    id,
    boardId,
    type,
    x: clampCoord(raw?.x, 80),
    y: clampCoord(raw?.y, 80),
    w,
    h,
    text: String(raw?.text ?? '').slice(0, 5000),
  };
}

/**
 * Validates a system design critique request payload.
 *
 * @param {object} body
 * @returns {{ focus: string }}
 */
export function validateCritiqueRequest(body) {
  const focus = String(body?.focus || '').trim().slice(0, 300);
  return { focus };
}

/**
 * Sanitizes Gemini system design critique output and guarantees referenced objectIds exist.
 *
 * @param {object} rawResult
 * @param {Set<string>} validObjectIds
 * @returns {{ summary: string, findings: Array<{severity: string, category: string, title: string, recommendation: string, objectId: string|null}> }}
 */
export function sanitizeCritiqueOutput(rawResult, validObjectIds = new Set()) {
  const summary = String(rawResult?.summary || '').trim().slice(0, 600)
    || 'Reviewed architecture diagram for scalability, reliability, and security risks.';

  const rawFindings = Array.isArray(rawResult?.findings) ? rawResult.findings : [];
  const findings = [];
  for (const item of rawFindings) {
    const title = String(item?.title || '').trim().slice(0, 120);
    const recommendation = String(item?.recommendation || item?.body || '').trim().slice(0, 800);
    if (!title || !recommendation) continue;
    const rawSeverity = String(item?.severity || 'medium').trim().toLowerCase();
    const severity = ALLOWED_CRITIQUE_SEVERITIES.has(rawSeverity) ? rawSeverity : 'medium';
    const category = String(item?.category || 'Architecture').trim().slice(0, 40) || 'Architecture';
    const rawObjectId = String(item?.objectId || '').trim();
    const objectId = rawObjectId && validObjectIds.has(rawObjectId) ? rawObjectId : null;
    findings.push({ severity, category, title, recommendation, objectId });
    if (findings.length >= 10) break;
  }

  return { summary, findings };
}

const ALLOWED_VOICE_MODES = new Set(['auto', 'sticky', 'diagram']);

const EXPLICIT_DIAGRAM_PHRASE_RE = /\b(sequence|architecture|flow|er|entity[- ]relationship|uml|class|state|block|system|component|deployment|network|data[- ]?flow)\s+(diagram|chart)\b|\bflowchart\b|\bstate\s+machine\b/i;
const ACTION_DIAGRAM_INTENT_RE = /\b(create|draw|build|make|generate|sketch|design|show|add|map|illustrate)\b[\s\S]{0,50}\b(diagram|sequence|architecture|workflow|pipeline|schema|flowchart|flow\s+chart|uml|er\s+diagram|state\s+machine)\b/i;

/**
 * Determines whether a voice request should generate an editable diagram instead of sticky notes.
 *
 * @param {string} transcript
 * @param {string} [instructions='']
 * @param {string} [mode='auto']
 * @returns {boolean}
 */
export function isVoiceDiagramRequest(transcript, instructions = '', mode = 'auto') {
  const normalizedMode = String(mode || 'auto').trim().toLowerCase();
  if (normalizedMode === 'diagram') return true;
  if (normalizedMode === 'sticky') return false;
  const combined = `${String(transcript || '').trim()} ${String(instructions || '').trim()}`.trim();
  if (!combined) return false;
  return EXPLICIT_DIAGRAM_PHRASE_RE.test(combined) || ACTION_DIAGRAM_INTENT_RE.test(combined);
}

/**
 * Validates a voice-to-board payload (supports sticky notes, diagrams, or auto-detect).
 * Accepts either a pre-transcribed text `transcript` or base64-encoded `audioBase64` + `mimeType`.
 *
 * @param {object} body
 * @returns {{ error?: string, transcript?: string, audioBase64?: string, mimeType?: string, instructions?: string, mode?: string }}
 */
export function validateVoiceRequest(body) {
  const transcript = String(body?.transcript || '').trim().slice(0, 6000);
  const instructions = String(body?.instructions || '').trim().slice(0, 300);
  const rawMode = String(body?.mode || 'auto').trim().toLowerCase();
  const mode = ALLOWED_VOICE_MODES.has(rawMode) ? rawMode : 'auto';

  let audioBase64 = String(body?.audioBase64 || '').trim();
  if (audioBase64.startsWith('data:')) {
    const commaIdx = audioBase64.indexOf(',');
    if (commaIdx >= 0) {
      audioBase64 = audioBase64.slice(commaIdx + 1).trim();
    }
  }
  const rawMime = String(body?.mimeType || 'audio/webm').split(';')[0].trim().toLowerCase();
  const mimeType = rawMime === 'audio/x-wav' ? 'audio/wav' : rawMime;

  if (audioBase64) {
    if (audioBase64.length > MAX_VOICE_AUDIO_BASE64_CHARS) {
      return { error: 'Audio clip is too large. Keep recordings under ~5 MB.' };
    }
    if (!/^[A-Za-z0-9+/=\s]+$/.test(audioBase64)) {
      return { error: 'Malformed base64 audio payload.' };
    }
    if (!ALLOWED_AUDIO_MIME_TYPES.has(mimeType)) {
      return { error: `Unsupported audio format (${mimeType}). Use webm, mp4, mp3, wav, or ogg.` };
    }
    return {
      transcript,
      audioBase64: audioBase64.replace(/\s+/g, ''),
      mimeType,
      instructions,
      mode,
    };
  }

  if (transcript.length < 3) {
    return { error: 'Record audio or provide a transcript of at least 3 characters.' };
  }
  return {
    transcript,
    audioBase64: '',
    mimeType: '',
    instructions,
    mode,
  };
}

/**
 * Sanitizes Gemini voice-to-sticky-notes output into bounded pastel sticky notes.
 *
 * @param {object} rawResult
 * @param {string} [fallbackTranscript='']
 * @returns {{ error?: string, title?: string, items?: Array<{text: string, color: string, category: string}> }}
 */
export function sanitizeVoiceOutput(rawResult, fallbackTranscript = '') {
  const rawItems = Array.isArray(rawResult?.items) ? rawResult.items : [];
  const items = [];
  for (let i = 0; i < rawItems.length && items.length < 16; i += 1) {
    const raw = rawItems[i];
    const text = String(raw?.text || '').trim().slice(0, 320);
    if (!text) continue;
    const category = String(raw?.category || 'Idea').trim().slice(0, 40) || 'Idea';
    const fallbackColor = ALLOWED_AI_THEME_COLORS[i % ALLOWED_AI_THEME_COLORS.length];
    const color = normalizeColor(raw?.color, fallbackColor);
    items.push({ text, color, category });
  }

  if (items.length === 0) {
    const fallback = String(fallbackTranscript || '').trim().slice(0, 320);
    if (!fallback) {
      return { error: 'AI could not extract any sticky notes from that audio.' };
    }
    items.push({ text: fallback, color: '#FEF08A', category: 'Note' });
  }

  const title = String(rawResult?.title || 'Voice Notes').trim().slice(0, 80) || 'Voice Notes';
  return { title, items };
}

