/**
 * Thin HTTP controllers for M6 AI Facilitator endpoints.
 * Delegates validation, job enqueueing, CRDT mutations, and undo/redo to ai.service.js.
 * @module modules/ai/ai.controller
 */
import {
  startClusterJob,
  startDiagramJob,
  startSummarizeJob,
  startCritiqueJob,
  startVoiceStickiesJob,
  getAiJob,
  listAiJobs,
  undoAiJob,
  redoAiJob,
  cancelAiJob,
  getAiUsage,
} from './ai.service.js';

export async function clusterController(req, res) {
  const result = await startClusterJob(String(req.params.boardId), req.user.id, req.body);
  return res.status(result.status).json(result.body);
}

export async function diagramController(req, res) {
  const result = await startDiagramJob(String(req.params.boardId), req.user.id, req.body);
  return res.status(result.status).json(result.body);
}

export async function summarizeController(req, res) {
  const result = await startSummarizeJob(
    String(req.params.boardId),
    req.user.id,
    req.boardRole,
    req.body,
  );
  return res.status(result.status).json(result.body);
}

export async function critiqueController(req, res) {
  const result = await startCritiqueJob(
    String(req.params.boardId),
    req.user.id,
    req.boardRole,
    req.body,
  );
  return res.status(result.status).json(result.body);
}

export async function voiceController(req, res) {
  const result = await startVoiceStickiesJob(
    String(req.params.boardId),
    req.user.id,
    req.body,
  );
  return res.status(result.status).json(result.body);
}

export async function listAiJobsController(req, res) {
  const result = await listAiJobs(String(req.params.boardId));
  return res.status(result.status).json(result.body);
}

export async function getAiJobController(req, res) {
  const result = await getAiJob(String(req.params.boardId), String(req.params.jobId));
  return res.status(result.status).json(result.body);
}

export async function undoAiJobController(req, res) {
  const result = await undoAiJob(
    String(req.params.boardId),
    String(req.params.jobId),
    req.user.id,
    req.boardRole,
  );
  return res.status(result.status).json(result.body);
}

export async function redoAiJobController(req, res) {
  const result = await redoAiJob(
    String(req.params.boardId),
    String(req.params.jobId),
    req.user.id,
    req.boardRole,
  );
  return res.status(result.status).json(result.body);
}

export async function cancelAiJobController(req, res) {
  const result = await cancelAiJob(
    String(req.params.boardId),
    String(req.params.jobId),
    req.user.id,
  );
  return res.status(result.status).json(result.body);
}

export async function getAiUsageController(req, res) {
  const result = await getAiUsage(String(req.params.boardId));
  return res.status(result.status).json(result.body);
}
