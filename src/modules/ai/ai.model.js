/**
 * Parameterized MySQL persistence helpers for M6 AI facilitator jobs and usage logs (ai_jobs).
 * @module modules/ai/ai.model
 */
import { pool } from '../../database/pool.js';

function parseJsonColumn(val) {
  if (val === null || val === undefined) return null;
  if (typeof val === 'object') return val;
  try {
    return JSON.parse(String(val));
  } catch {
    return null;
  }
}

function normalizeJobRow(row) {
  if (!row) return null;
  const applyMeta = parseJsonColumn(row.applyMetaJson);
  return {
    id: row.id,
    boardId: row.boardId,
    userId: row.userId || null,
    userName: row.userName || 'System',
    taskType: row.taskType,
    status: row.status,
    progress: Number(row.progress || 0),
    stage: row.stage || '',
    input: parseJsonColumn(row.inputJson),
    result: parseJsonColumn(row.resultJson),
    applyMeta,
    usage: {
      model: row.model || '',
      promptTokens: Number(row.promptTokens || 0),
      outputTokens: Number(row.outputTokens || 0),
      totalTokens: Number(row.totalTokens || 0),
      latencyMs: Number(row.latencyMs || 0),
    },
    canUndo: Boolean(applyMeta && applyMeta.applied && !applyMeta.undone && (
      (Array.isArray(applyMeta.createdIds) && applyMeta.createdIds.length > 0)
      || (Array.isArray(applyMeta.undoUpdates) && applyMeta.undoUpdates.length > 0)
      || (Array.isArray(applyMeta.commentIds) && applyMeta.commentIds.length > 0)
    )),
    canRedo: Boolean(applyMeta && applyMeta.undone && (
      (Array.isArray(applyMeta.redoCreates) && applyMeta.redoCreates.length > 0)
      || (Array.isArray(applyMeta.redoUpdates) && applyMeta.redoUpdates.length > 0)
      || (Array.isArray(applyMeta.redoComments) && applyMeta.redoComments.length > 0)
    )),
    errorMessage: row.errorMessage || '',
    createdAt: Number(row.createdAt || 0),
    updatedAt: Number(row.updatedAt || 0),
    completedAt: row.completedAt ? Number(row.completedAt) : null,
  };
}

/**
 * Inserts a new queued AI job row.
 *
 * @param {{ id: string, boardId: string, userId: string, taskType: string, input: object }} job
 */
export async function insertAiJob({ id, boardId, userId, taskType, input }) {
  const now = Date.now();
  await pool.query(
    `INSERT INTO ai_jobs (
       id, board_id, user_id, task_type, status, progress, stage, input_json, created_at, updated_at
     ) VALUES (?, ?, ?, ?, 'queued', 0, 'Queued', ?, ?, ?)`,
    [id, boardId, userId || null, taskType, JSON.stringify(input || {}), now, now],
  );
  return findAiJobById(boardId, id);
}

/**
 * Updates progress/status/result/usage columns for an AI job.
 *
 * @param {string} jobId
 * @param {object} patch
 */
export async function updateAiJob(jobId, patch) {
  const fields = ['updated_at = ?'];
  const values = [Date.now()];

  if (patch.status !== undefined) {
    fields.push('status = ?');
    values.push(patch.status);
  }
  if (patch.progress !== undefined) {
    fields.push('progress = ?');
    values.push(Math.max(0, Math.min(100, Math.round(Number(patch.progress) || 0))));
  }
  if (patch.stage !== undefined) {
    fields.push('stage = ?');
    values.push(String(patch.stage || '').slice(0, 120));
  }
  if (patch.result !== undefined) {
    fields.push('result_json = ?');
    values.push(patch.result === null ? null : JSON.stringify(patch.result));
  }
  if (patch.applyMeta !== undefined) {
    fields.push('apply_meta_json = ?');
    values.push(patch.applyMeta === null ? null : JSON.stringify(patch.applyMeta));
  }
  if (patch.usage && typeof patch.usage === 'object') {
    fields.push('model = ?', 'prompt_tokens = ?', 'output_tokens = ?', 'total_tokens = ?', 'latency_ms = ?');
    values.push(
      String(patch.usage.model || '').slice(0, 80),
      Math.max(0, Math.round(Number(patch.usage.promptTokens || 0))),
      Math.max(0, Math.round(Number(patch.usage.outputTokens || 0))),
      Math.max(0, Math.round(Number(patch.usage.totalTokens || 0))),
      Math.max(0, Math.round(Number(patch.usage.latencyMs || 0))),
    );
  }
  if (patch.errorMessage !== undefined) {
    fields.push('error_message = ?');
    values.push(String(patch.errorMessage || '').slice(0, 500));
  }
  if (patch.completedAt !== undefined) {
    fields.push('completed_at = ?');
    values.push(patch.completedAt === null ? null : Number(patch.completedAt));
  }

  values.push(jobId);
  await pool.query(`UPDATE ai_jobs SET ${fields.join(', ')} WHERE id = ?`, values);
}

const JOB_SELECT_COLUMNS = `
  j.id, j.board_id AS boardId, j.user_id AS userId,
  COALESCE(u.name, 'System') AS userName,
  j.task_type AS taskType, j.status, j.progress, j.stage,
  j.input_json AS inputJson, j.result_json AS resultJson,
  j.apply_meta_json AS applyMetaJson,
  j.model, j.prompt_tokens AS promptTokens, j.output_tokens AS outputTokens,
  j.total_tokens AS totalTokens, j.latency_ms AS latencyMs,
  j.error_message AS errorMessage,
  j.created_at AS createdAt, j.updated_at AS updatedAt, j.completed_at AS completedAt
`;

/**
 * Fetches a single AI job scoped to its board.
 *
 * @param {string} boardId
 * @param {string} jobId
 */
export async function findAiJobById(boardId, jobId) {
  const [rows] = await pool.query(
    `SELECT ${JOB_SELECT_COLUMNS}
     FROM ai_jobs j
     LEFT JOIN users u ON u.id = j.user_id
     WHERE j.board_id = ? AND j.id = ?`,
    [boardId, jobId],
  );
  return normalizeJobRow(rows?.[0] || null);
}

const STALE_AI_JOB_MS = 3 * 60 * 1000;

/**
 * Marks orphaned queued/running AI jobs as failed (e.g., after a restart or stalled request)
 * so boards never remain permanently locked in an "AI in progress" state.
 *
 * @param {{ boardId?: string | null, maxAgeMs?: number, reason?: string }} [options]
 * @returns {Promise<number>} Number of jobs marked failed.
 */
export async function failStaleAiJobs({
  boardId = null,
  maxAgeMs = STALE_AI_JOB_MS,
  reason = 'AI job timed out or the server restarted before completion. Please retry.',
} = {}) {
  const now = Date.now();
  const cutoff = now - Math.max(0, Number(maxAgeMs) || 0);
  const params = [reason.slice(0, 500), now, now, cutoff];
  let where = `status IN ('queued', 'running') AND updated_at <= ?`;
  if (boardId) {
    where = `board_id = ? AND ${where}`;
    params.splice(3, 0, boardId);
  }
  const [result] = await pool.query(
    `UPDATE ai_jobs
     SET status = 'failed',
         stage = 'Timed out',
         error_message = ?,
         updated_at = ?,
         completed_at = ?
     WHERE ${where}`,
    params,
  );
  return Number(result?.affectedRows || 0);
}

/**
 * Lists recent AI jobs for a board (newest first).
 *
 * @param {string} boardId
 * @param {number} [limit=20]
 */
export async function listAiJobsForBoard(boardId, limit = 20) {
  const safeLimit = Math.max(1, Math.min(50, Number(limit || 20)));
  const [rows] = await pool.query(
    `SELECT ${JOB_SELECT_COLUMNS}
     FROM ai_jobs j
     LEFT JOIN users u ON u.id = j.user_id
     WHERE j.board_id = ?
     ORDER BY j.created_at DESC
     LIMIT ?`,
    [boardId, safeLimit],
  );
  return (rows || []).map(normalizeJobRow);
}

/**
 * Returns aggregated AI usage metrics for a board (runs, tokens, latency, breakdown by task).
 *
 * @param {string} boardId
 */
export async function getBoardAiUsageSummary(boardId) {
  const [totalsRows] = await pool.query(
    `SELECT COUNT(*) AS totalJobs,
            SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS completedJobs,
            SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failedJobs,
            COALESCE(SUM(prompt_tokens), 0) AS promptTokens,
            COALESCE(SUM(output_tokens), 0) AS outputTokens,
            COALESCE(SUM(total_tokens), 0) AS totalTokens,
            COALESCE(ROUND(AVG(NULLIF(latency_ms, 0))), 0) AS avgLatencyMs
     FROM ai_jobs
     WHERE board_id = ?`,
    [boardId],
  );
  const [byTaskRows] = await pool.query(
    `SELECT task_type AS taskType,
            COUNT(*) AS runs,
            COALESCE(SUM(total_tokens), 0) AS totalTokens,
            COALESCE(ROUND(AVG(NULLIF(latency_ms, 0))), 0) AS avgLatencyMs
     FROM ai_jobs
     WHERE board_id = ?
     GROUP BY task_type`,
    [boardId],
  );
  const t = totalsRows?.[0] || {};
  return {
    totalJobs: Number(t.totalJobs || 0),
    completedJobs: Number(t.completedJobs || 0),
    failedJobs: Number(t.failedJobs || 0),
    promptTokens: Number(t.promptTokens || 0),
    outputTokens: Number(t.outputTokens || 0),
    totalTokens: Number(t.totalTokens || 0),
    avgLatencyMs: Number(t.avgLatencyMs || 0),
    byTask: (byTaskRows || []).map((r) => ({
      taskType: r.taskType,
      runs: Number(r.runs || 0),
      totalTokens: Number(r.totalTokens || 0),
      avgLatencyMs: Number(r.avgLatencyMs || 0),
    })),
  };
}
