/**
 * Orchestration service for M6 AI Facilitator (cluster, diagram, summarize).
 * Runs Gemini calls asynchronously, reports live progress over WebSocket,
 * saves a reversible pre-AI auto version, commits results as normal atomic Yjs CRDT edits,
 * and supports conflict-safe Undo/Redo for every collaborator on the board.
 * @module modules/ai/ai.service
 */
import * as Y from 'yjs';
import { pool } from '../../database/pool.js';
import { makeId, hasBoardRole } from '../../utils/crypto.js';
import { logActivity } from '../../utils/logger.js';
import { defaultRoomManager } from '../realtime/realtime.rooms.js';
import { listBoardObjects } from '../objects/object.model.js';
import { insertBoardVersion, pruneOldVersions } from '../history/history.model.js';
import {
  insertComment,
  findCommentById,
  deleteCommentById,
  boardObjectExists,
} from '../comments/comment.model.js';
import { enqueueAiJob, markJobCancelled, isJobCancelled } from './ai.worker.js';
import {
  insertAiJob,
  updateAiJob,
  findAiJobById,
  listAiJobsForBoard,
  getBoardAiUsageSummary,
} from './ai.model.js';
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
} from './ai.validation.js';
import {
  buildClusterMutation,
  buildDiagramMutation,
  buildSummaryMutation,
  buildVoiceStickiesMutation,
  computeObjectsBounds,
} from './ai.layout.js';
import {
  generateClusters,
  generateDiagram,
  generateBoardSummary,
  generateSystemDesignCritique,
  transcribeAudioWithGemini,
  generateStickiesFromTranscript,
} from './ai.gemini.js';

function emitAiEvent(boardId, type, job) {
  defaultRoomManager.broadcastBoardEvent(boardId, {
    type,
    boardId,
    job,
  });
}

async function getBoardName(boardId) {
  const [rows] = await pool.query('SELECT name FROM boards WHERE id = ?', [boardId]);
  return String(rows?.[0]?.name || 'Board');
}

/**
 * Reads the freshest board objects from the active Y.Doc room (falling back to MySQL if cold).
 * Ensures AI never operates on stale pre-debounce state while collaborators are actively editing.
 *
 * @param {string} boardId
 * @returns {Promise<Array<object>>}
 */
async function readLiveBoardObjects(boardId) {
  const room = await defaultRoomManager.acquireRoom(boardId);
  const liveObjs = defaultRoomManager.getRoomObjectsSnapshot(boardId);
  if (liveObjs.length > 0) return liveObjs;
  // Fallback when room doc is empty (e.g., fresh board or legacy seed)
  const dbRows = await listBoardObjects(boardId);
  if (dbRows.length === 0 && room) return [];
  return dbRows;
}

/**
 * Captures a lightweight automatic restore point before destructive/layout AI edits.
 * Non-fatal so version pruning or legacy schemas never block an AI action.
 */
async function savePreAiBackup(boardId, userId, label) {
  try {
    const room = await defaultRoomManager.acquireRoom(boardId);
    const stateBlob = Y.encodeStateAsUpdate(room.ydoc);
    const objectCount = room.ydoc.getMap('objects').size;
    await insertBoardVersion({
      id: makeId('ver'),
      boardId,
      label: `Before AI: ${label}`.slice(0, 120),
      source: 'auto',
      stateBlob,
      objectCount,
      createdBy: userId || null,
    });
    await pruneOldVersions(boardId, 30);
  } catch (err) {
    console.error(`Pre-AI version backup skipped for ${boardId}:`, err?.message || err);
  }
}

function throwIfCancelled(jobId) {
  if (isJobCancelled(jobId)) {
    const err = new Error('AI task cancelled by user.');
    err.cancelled = true;
    throw err;
  }
}

async function reportProgress(boardId, jobId, progress, stage, extra = {}) {
  throwIfCancelled(jobId);
  await updateAiJob(jobId, {
    status: 'running',
    progress,
    stage,
    ...extra,
  });
  const latest = await findAiJobById(boardId, jobId);
  if (latest && latest.status !== 'cancelled') {
    emitAiEvent(boardId, 'ai:progress', latest);
  }
  return latest;
}

async function failJob(boardId, jobId, err) {
  if (err?.cancelled || isJobCancelled(jobId)) {
    return;
  }
  const message = String(err?.message || 'AI task failed').slice(0, 500);
  console.error(`AI job ${jobId} failed on board ${boardId}: ${message}`);
  await updateAiJob(jobId, {
    status: 'failed',
    stage: 'Failed',
    errorMessage: message,
    usage: err?.usage || undefined,
    completedAt: Date.now(),
  });
  const latest = await findAiJobById(boardId, jobId);
  if (latest) {
    emitAiEvent(boardId, 'ai:failed', latest);
  }
}

/**
 * Enqueues an async AI clustering job for the selected sticky notes.
 *
 * @param {string} boardId
 * @param {string} userId
 * @param {object} body
 */
export async function startClusterJob(boardId, userId, body) {
  const validated = validateClusterRequest(body);
  if (validated.error) {
    return { status: 400, body: { error: validated.error } };
  }

  const allObjects = await readLiveBoardObjects(boardId);
  const idSet = new Set(validated.objectIds);
  const selectedStickies = allObjects.filter((o) => idSet.has(o.id) && o.type === 'sticky');
  if (selectedStickies.length < 2) {
    return {
      status: 400,
      body: { error: 'Select at least 2 sticky notes on the board to cluster.' },
    };
  }

  const jobId = makeId('aij');
  const job = await insertAiJob({
    id: jobId,
    boardId,
    userId,
    taskType: 'cluster',
    input: {
      objectIds: selectedStickies.map((s) => s.id),
      stickyCount: selectedStickies.length,
      instructions: validated.instructions,
    },
  });
  emitAiEvent(boardId, 'ai:progress', job);

  enqueueAiJob(jobId, async () => {
    try {
      await reportProgress(boardId, jobId, 18, `Analyzing ${selectedStickies.length} sticky notes...`);
      const { data: raw, usage } = await generateClusters(selectedStickies, validated.instructions);
      throwIfCancelled(jobId);

      await reportProgress(boardId, jobId, 62, 'Grouping notes into labelled themes...');
      const sanitized = sanitizeClusterOutput(raw, selectedStickies);

      await reportProgress(boardId, jobId, 82, 'Arranging theme frames on canvas...');
      const freshObjects = await readLiveBoardObjects(boardId);
      const freshStickyMap = new Map(
        freshObjects.filter((o) => idSet.has(o.id) && o.type === 'sticky').map((o) => [o.id, o]),
      );
      const liveSelected = [...freshStickyMap.values()];
      if (liveSelected.length === 0) {
        throw new Error('Selected sticky notes were removed before clustering completed.');
      }

      const mutation = buildClusterMutation({
        boardId,
        themes: sanitized.themes,
        selectedStickies: liveSelected,
        allObjects: freshObjects,
      });

      throwIfCancelled(jobId);
      await savePreAiBackup(boardId, userId, `Cluster ${liveSelected.length} notes`);

      const applyMeta = {
        applied: true,
        undone: false,
        label: `Cluster ${liveSelected.length} notes into ${sanitized.themes.length} themes`,
        createdIds: mutation.undoCreates,
        redoCreates: mutation.creates,
        undoUpdates: mutation.undoUpdates,
        redoUpdates: mutation.updates,
      };

      await defaultRoomManager.applyAiMutation(boardId, {
        creates: mutation.creates,
        updates: mutation.updates,
        deleteIds: [],
        userId,
        jobId,
      });
      await defaultRoomManager.flushRoom(boardId);

      await logActivity(
        boardId,
        userId,
        'ai.cluster',
        `AI clustered ${liveSelected.length} sticky notes into ${sanitized.themes.length} themes`,
      );

      await updateAiJob(jobId, {
        status: 'completed',
        progress: 100,
        stage: `Clustered into ${sanitized.themes.length} themes`,
        result: { themes: sanitized.themes, stickyCount: liveSelected.length },
        applyMeta,
        usage,
        completedAt: Date.now(),
      });
      const finalJob = await findAiJobById(boardId, jobId);
      emitAiEvent(boardId, 'ai:completed', finalJob);
    } catch (err) {
      await failJob(boardId, jobId, err);
    }
  });

  return { status: 202, body: { jobId, job } };
}

/**
 * Enqueues an async AI text-to-diagram job producing editable shapes and connectors.
 *
 * @param {string} boardId
 * @param {string} userId
 * @param {object} body
 */
export async function startDiagramJob(boardId, userId, body) {
  const validated = validateDiagramRequest(body);
  if (validated.error) {
    return { status: 400, body: { error: validated.error } };
  }

  const jobId = makeId('aij');
  const job = await insertAiJob({
    id: jobId,
    boardId,
    userId,
    taskType: 'diagram',
    input: {
      prompt: validated.prompt,
      originX: validated.originX,
      originY: validated.originY,
    },
  });
  emitAiEvent(boardId, 'ai:progress', job);

  enqueueAiJob(jobId, async () => {
    try {
      await reportProgress(boardId, jobId, 20, 'Designing diagram components...');
      const { data: raw, usage } = await generateDiagram(validated.prompt);
      throwIfCancelled(jobId);

      await reportProgress(boardId, jobId, 60, 'Validating nodes and connections...');
      const sanitized = sanitizeDiagramOutput(raw, validated.prompt);
      if (sanitized.error) {
        throw new Error(sanitized.error);
      }

      await reportProgress(boardId, jobId, 82, 'Placing editable shapes & connectors...');
      const freshObjects = await readLiveBoardObjects(boardId);
      const mutation = buildDiagramMutation({
        boardId,
        title: sanitized.title,
        nodes: sanitized.nodes,
        edges: sanitized.edges,
        allObjects: freshObjects,
        originX: validated.originX,
        originY: validated.originY,
      });

      throwIfCancelled(jobId);
      await savePreAiBackup(boardId, userId, `Diagram "${sanitized.title}"`);

      const applyMeta = {
        applied: true,
        undone: false,
        label: `Diagram: ${sanitized.title}`,
        createdIds: mutation.undoCreates,
        redoCreates: mutation.creates,
        undoUpdates: [],
        redoUpdates: [],
      };

      await defaultRoomManager.applyAiMutation(boardId, {
        creates: mutation.creates,
        updates: [],
        deleteIds: [],
        userId,
        jobId,
      });
      await defaultRoomManager.flushRoom(boardId);

      await logActivity(
        boardId,
        userId,
        'ai.diagram',
        `AI created diagram "${sanitized.title}" (${sanitized.nodes.length} nodes, ${sanitized.edges.length} connectors)`,
      );

      await updateAiJob(jobId, {
        status: 'completed',
        progress: 100,
        stage: `Added ${sanitized.nodes.length} nodes & ${sanitized.edges.length} connectors`,
        result: {
          title: sanitized.title,
          nodeCount: sanitized.nodes.length,
          edgeCount: sanitized.edges.length,
          nodes: sanitized.nodes,
          edges: sanitized.edges,
        },
        applyMeta,
        usage,
        completedAt: Date.now(),
      });
      const finalJob = await findAiJobById(boardId, jobId);
      emitAiEvent(boardId, 'ai:completed', finalJob);
    } catch (err) {
      await failJob(boardId, jobId, err);
    }
  });

  return { status: 202, body: { jobId, job } };
}

/**
 * Enqueues an async AI board summary & action-items job.
 * Viewers/commenters may run read-only summaries; placing cards on canvas requires editor role.
 *
 * @param {string} boardId
 * @param {string} userId
 * @param {string} role
 * @param {object} body
 */
export async function startSummarizeJob(boardId, userId, role, body) {
  const validated = validateSummarizeRequest(body);
  if (validated.error) {
    return { status: 400, body: { error: validated.error } };
  }
  if (validated.addToCanvas && !hasBoardRole(role, 'editor')) {
    return {
      status: 403,
      body: { error: 'Editor role is required to add summary cards onto the canvas.' },
    };
  }

  const allObjects = await readLiveBoardObjects(boardId);
  const meaningfulCount = allObjects.filter((o) => String(o.text || '').trim().length > 0).length;
  if (meaningfulCount === 0) {
    return {
      status: 400,
      body: { error: 'Add some sticky notes or text to the board before summarizing.' },
    };
  }

  const jobId = makeId('aij');
  const job = await insertAiJob({
    id: jobId,
    boardId,
    userId,
    taskType: 'summarize',
    input: {
      addToCanvas: validated.addToCanvas,
      focus: validated.focus,
      objectCount: allObjects.length,
    },
  });
  emitAiEvent(boardId, 'ai:progress', job);

  enqueueAiJob(jobId, async () => {
    try {
      await reportProgress(boardId, jobId, 22, `Reading ${allObjects.length} board objects...`);
      const [boardName, freshObjects] = await Promise.all([
        getBoardName(boardId),
        readLiveBoardObjects(boardId),
      ]);

      await reportProgress(boardId, jobId, 52, 'Synthesizing summary & action items...');
      const { data: raw, usage } = await generateBoardSummary(boardName, freshObjects, validated.focus);
      throwIfCancelled(jobId);
      const summary = sanitizeSummaryOutput(raw);

      let applyMeta = {
        applied: false,
        undone: false,
        label: 'Board summary',
        createdIds: [],
        redoCreates: [],
        undoUpdates: [],
        redoUpdates: [],
      };

      if (validated.addToCanvas) {
        await reportProgress(boardId, jobId, 82, 'Placing summary cards on canvas...');
        const mutation = buildSummaryMutation({
          boardId,
          boardName,
          summary,
          allObjects: freshObjects,
        });
        throwIfCancelled(jobId);
        await savePreAiBackup(boardId, userId, 'Board summary');
        applyMeta = {
          applied: true,
          undone: false,
          label: 'Summary & action items',
          createdIds: mutation.undoCreates,
          redoCreates: mutation.creates,
          undoUpdates: [],
          redoUpdates: [],
        };
        await defaultRoomManager.applyAiMutation(boardId, {
          creates: mutation.creates,
          updates: [],
          deleteIds: [],
          userId,
          jobId,
        });
        await defaultRoomManager.flushRoom(boardId);
      }

      await logActivity(
        boardId,
        userId,
        'ai.summarize',
        `AI summarized board (${summary.actionItems.length} action items)${validated.addToCanvas ? ' and added cards to canvas' : ''}`,
      );

      await updateAiJob(jobId, {
        status: 'completed',
        progress: 100,
        stage: `Summary ready (${summary.actionItems.length} action items)`,
        result: summary,
        applyMeta,
        usage,
        completedAt: Date.now(),
      });
      const finalJob = await findAiJobById(boardId, jobId);
      emitAiEvent(boardId, 'ai:completed', finalJob);
    } catch (err) {
      await failJob(boardId, jobId, err);
    }
  });

  return { status: 202, body: { jobId, job } };
}

/**
 * Enqueues an async AI "Critique My System Design" job that pins structured review comments on the board.
 * Commenters, editors, and owners may run critiques; all comments sync live and are undoable.
 *
 * @param {string} boardId
 * @param {string} userId
 * @param {string} role
 * @param {object} body
 */
export async function startCritiqueJob(boardId, userId, role, body) {
  if (!hasBoardRole(role, 'commenter')) {
    return {
      status: 403,
      body: { error: 'Commenter role or higher is required to post AI critique comments.' },
    };
  }
  const validated = validateCritiqueRequest(body);
  const allObjects = await readLiveBoardObjects(boardId);
  const meaningful = allObjects.filter((o) => String(o.text || '').trim().length > 0 || o.type === 'connector');
  if (meaningful.length === 0) {
    return {
      status: 400,
      body: { error: 'Add some architecture shapes or notes to the board before requesting a critique.' },
    };
  }

  const jobId = makeId('aij');
  const job = await insertAiJob({
    id: jobId,
    boardId,
    userId,
    taskType: 'critique',
    input: { focus: validated.focus, objectCount: allObjects.length },
  });
  emitAiEvent(boardId, 'ai:progress', job);

  enqueueAiJob(jobId, async () => {
    try {
      await reportProgress(boardId, jobId, 20, `Inspecting ${allObjects.length} design elements...`);
      const [boardName, freshObjects] = await Promise.all([
        getBoardName(boardId),
        readLiveBoardObjects(boardId),
      ]);

      await reportProgress(boardId, jobId, 52, 'Running principal architect review...');
      const { data: raw, usage } = await generateSystemDesignCritique(boardName, freshObjects, validated.focus);
      throwIfCancelled(jobId);
      const validIds = new Set(freshObjects.map((o) => o.id));
      const critique = sanitizeCritiqueOutput(raw, validIds);
      if (critique.findings.length === 0) {
        throw new Error('AI did not return any critique findings for this board.');
      }

      await reportProgress(boardId, jobId, 80, `Pinning ${critique.findings.length} critique comments...`);
      throwIfCancelled(jobId);
      await defaultRoomManager.flushRoom(boardId).catch(() => null);

      const bounds = computeObjectsBounds(freshObjects);
      const createdCommentIds = [];
      const redoComments = [];
      let generalPinIdx = 0;

      for (const finding of critique.findings) {
        let targetObjectId = finding.objectId || null;
        if (targetObjectId) {
          const existsInDb = await boardObjectExists(boardId, targetObjectId).catch(() => false);
          if (!existsInDb) targetObjectId = null;
        }

        const anchorX = targetObjectId ? null : Math.round(bounds.minX + 40 + (generalPinIdx % 4) * 260);
        const anchorY = targetObjectId ? null : Math.round(Math.max(40, bounds.minY - 40));
        if (!targetObjectId) generalPinIdx += 1;

        const sevLabel = finding.severity.toUpperCase();
        const commentBody = `[AI Critique · ${sevLabel} · ${finding.category}] ${finding.title}\n${finding.recommendation}`.slice(0, 2000);
        const commentId = makeId('cmt');
        const now = Date.now();

        await insertComment({
          id: commentId,
          boardId,
          parentId: null,
          objectId: targetObjectId,
          anchorX,
          anchorY,
          body: commentBody,
          mentions: [],
          authorId: userId,
          now,
        });

        createdCommentIds.push(commentId);
        redoComments.push({
          id: commentId,
          objectId: targetObjectId,
          anchorX,
          anchorY,
          body: commentBody,
          authorId: userId,
          now,
        });

        const saved = await findCommentById(boardId, commentId);
        if (saved) {
          defaultRoomManager.broadcastBoardEvent(boardId, {
            type: 'comment:created',
            boardId,
            comment: saved,
          });
        }
      }

      const applyMeta = {
        applied: true,
        undone: false,
        label: `AI Critique (${createdCommentIds.length} comments)`,
        createdIds: [],
        redoCreates: [],
        undoUpdates: [],
        redoUpdates: [],
        commentIds: createdCommentIds,
        redoComments,
      };

      await logActivity(
        boardId,
        userId,
        'ai.critique',
        `AI posted ${createdCommentIds.length} system design critique comments`,
      );

      await updateAiJob(jobId, {
        status: 'completed',
        progress: 100,
        stage: `Pinned ${createdCommentIds.length} critique comments`,
        result: {
          summary: critique.summary,
          findings: critique.findings,
          commentIds: createdCommentIds,
        },
        applyMeta,
        usage,
        completedAt: Date.now(),
      });
      const finalJob = await findAiJobById(boardId, jobId);
      emitAiEvent(boardId, 'ai:completed', finalJob);
    } catch (err) {
      await failJob(boardId, jobId, err);
    }
  });

  return { status: 202, body: { jobId, job } };
}

/**
 * Enqueues an async Voice-to-Sticky-Notes job accepting either live transcript text
 * or recorded audio (transcribed server-side via `gemini-3.5-transcribe`).
 *
 * @param {string} boardId
 * @param {string} userId
 * @param {object} body
 */
export async function startVoiceStickiesJob(boardId, userId, body) {
  const validated = validateVoiceRequest(body);
  if (validated.error) {
    return { status: 400, body: { error: validated.error } };
  }

  const jobId = makeId('aij');
  const job = await insertAiJob({
    id: jobId,
    boardId,
    userId,
    taskType: 'voice',
    input: {
      hasAudio: Boolean(validated.audioBase64),
      transcriptLength: validated.transcript.length,
      instructions: validated.instructions,
      mode: validated.mode,
    },
  });
  emitAiEvent(boardId, 'ai:progress', job);

  enqueueAiJob(jobId, async () => {
    try {
      let transcriptText = validated.transcript;
      let totalUsage = { model: '', promptTokens: 0, outputTokens: 0, totalTokens: 0, latencyMs: 0 };

      if (!transcriptText && validated.audioBase64) {
        await reportProgress(boardId, jobId, 24, 'Transcribing voice recording...');
        const transcribed = await transcribeAudioWithGemini(validated.audioBase64, validated.mimeType);
        throwIfCancelled(jobId);
        transcriptText = transcribed.transcript;
        totalUsage = { ...transcribed.usage };
      } else {
        await reportProgress(boardId, jobId, 24, 'Processing spoken transcript...');
      }

      const shouldDrawDiagram = isVoiceDiagramRequest(
        transcriptText,
        validated.instructions,
        validated.mode,
      );

      if (shouldDrawDiagram) {
        await reportProgress(boardId, jobId, 58, 'Generating editable diagram from voice...');
        const diagramPrompt = validated.instructions
          ? `${transcriptText}\n\nAdditional guidance: ${validated.instructions}`
          : transcriptText;
        const { data: raw, usage: diagUsage } = await generateDiagram(diagramPrompt);
        throwIfCancelled(jobId);
        totalUsage = {
          model: diagUsage.model || totalUsage.model,
          promptTokens: totalUsage.promptTokens + (diagUsage.promptTokens || 0),
          outputTokens: totalUsage.outputTokens + (diagUsage.outputTokens || 0),
          totalTokens: totalUsage.totalTokens + (diagUsage.totalTokens || 0),
          latencyMs: totalUsage.latencyMs + (diagUsage.latencyMs || 0),
        };

        const sanitized = sanitizeDiagramOutput(raw);
        if (sanitized.error) {
          throw new Error(sanitized.error);
        }

        await reportProgress(boardId, jobId, 84, `Drawing ${sanitized.nodes.length} nodes & ${sanitized.edges.length} connectors...`);
        const freshObjects = await readLiveBoardObjects(boardId);
        const mutation = buildDiagramMutation({
          boardId,
          title: sanitized.title,
          nodes: sanitized.nodes,
          edges: sanitized.edges,
          allObjects: freshObjects,
        });

        throwIfCancelled(jobId);
        await savePreAiBackup(boardId, userId, `Voice diagram (${sanitized.title})`);

        const applyMeta = {
          applied: true,
          undone: false,
          label: `Voice diagram: ${sanitized.title}`,
          createdIds: mutation.undoCreates,
          redoCreates: mutation.creates,
          undoUpdates: [],
          redoUpdates: [],
        };

        await defaultRoomManager.applyAiMutation(boardId, {
          creates: mutation.creates,
          updates: [],
          deleteIds: [],
          userId,
          jobId,
        });
        await defaultRoomManager.flushRoom(boardId);

        await logActivity(
          boardId,
          userId,
          'ai.voice',
          `AI created diagram "${sanitized.title}" from voice (${sanitized.nodes.length} nodes, ${sanitized.edges.length} connectors)`,
        );

        await updateAiJob(jobId, {
          status: 'completed',
          progress: 100,
          stage: `Added ${sanitized.nodes.length} nodes & ${sanitized.edges.length} connectors`,
          result: {
            mode: 'diagram',
            title: sanitized.title,
            transcript: transcriptText.slice(0, 2000),
            nodeCount: sanitized.nodes.length,
            edgeCount: sanitized.edges.length,
            nodes: sanitized.nodes,
            edges: sanitized.edges,
          },
          applyMeta,
          usage: totalUsage,
          completedAt: Date.now(),
        });
        const finalJob = await findAiJobById(boardId, jobId);
        emitAiEvent(boardId, 'ai:completed', finalJob);
        return;
      }

      await reportProgress(boardId, jobId, 58, 'Creating concise sticky notes...');
      const { data: raw, usage: splitUsage } = await generateStickiesFromTranscript(
        transcriptText,
        validated.instructions,
      );
      throwIfCancelled(jobId);
      totalUsage = {
        model: splitUsage.model || totalUsage.model,
        promptTokens: totalUsage.promptTokens + (splitUsage.promptTokens || 0),
        outputTokens: totalUsage.outputTokens + (splitUsage.outputTokens || 0),
        totalTokens: totalUsage.totalTokens + (splitUsage.totalTokens || 0),
        latencyMs: totalUsage.latencyMs + (splitUsage.latencyMs || 0),
      };

      const sanitized = sanitizeVoiceOutput(raw, transcriptText);
      if (sanitized.error) {
        throw new Error(sanitized.error);
      }

      await reportProgress(boardId, jobId, 84, `Adding ${sanitized.items.length} sticky notes to canvas...`);
      const freshObjects = await readLiveBoardObjects(boardId);
      const mutation = buildVoiceStickiesMutation({
        boardId,
        title: sanitized.title,
        items: sanitized.items,
        allObjects: freshObjects,
      });

      throwIfCancelled(jobId);
      await savePreAiBackup(boardId, userId, `Voice notes (${sanitized.items.length})`);

      const applyMeta = {
        applied: true,
        undone: false,
        label: `Voice notes: ${sanitized.title}`,
        createdIds: mutation.undoCreates,
        redoCreates: mutation.creates,
        undoUpdates: [],
        redoUpdates: [],
      };

      await defaultRoomManager.applyAiMutation(boardId, {
        creates: mutation.creates,
        updates: [],
        deleteIds: [],
        userId,
        jobId,
      });
      await defaultRoomManager.flushRoom(boardId);

      await logActivity(
        boardId,
        userId,
        'ai.voice',
        `AI created ${sanitized.items.length} sticky notes from voice ("${sanitized.title}")`,
      );

      await updateAiJob(jobId, {
        status: 'completed',
        progress: 100,
        stage: `Added ${sanitized.items.length} sticky notes`,
        result: {
          mode: 'sticky',
          title: sanitized.title,
          transcript: transcriptText.slice(0, 2000),
          items: sanitized.items,
          noteCount: sanitized.items.length,
        },
        applyMeta,
        usage: totalUsage,
        completedAt: Date.now(),
      });
      const finalJob = await findAiJobById(boardId, jobId);
      emitAiEvent(boardId, 'ai:completed', finalJob);
    } catch (err) {
      await failJob(boardId, jobId, err);
    }
  });

  return { status: 202, body: { jobId, job } };
}

/**
 * Undoes a completed AI job's CRDT changes or pinned critique comments atomically so every collaborator sees the revert live.
 * Leaves any unrelated concurrent edits made to other objects completely untouched.
 *
 * @param {string} boardId
 * @param {string} jobId
 * @param {string} userId
 * @param {string} [role='editor']
 */
export async function undoAiJob(boardId, jobId, userId, role = 'editor') {
  const job = await findAiJobById(boardId, jobId);
  if (!job) {
    return { status: 404, body: { error: 'AI job not found.' } };
  }
  if (job.taskType !== 'critique' && !hasBoardRole(role, 'editor')) {
    return { status: 403, body: { error: 'Editor role is required to undo this AI edit.' } };
  }
  const meta = job.applyMeta;
  if (!meta || !meta.applied) {
    return { status: 400, body: { error: 'This AI job has no canvas edits or comments to undo.' } };
  }
  if (meta.undone) {
    return { status: 409, body: { error: 'This AI edit has already been undone.' } };
  }

  if (Array.isArray(meta.commentIds) && meta.commentIds.length > 0) {
    for (const commentId of meta.commentIds) {
      await deleteCommentById(boardId, commentId).catch(() => 0);
      defaultRoomManager.broadcastBoardEvent(boardId, {
        type: 'comment:deleted',
        boardId,
        commentId,
        parentId: null,
      });
    }
  } else {
    await defaultRoomManager.applyAiMutation(boardId, {
      creates: [],
      updates: Array.isArray(meta.undoUpdates) ? meta.undoUpdates : [],
      deleteIds: Array.isArray(meta.createdIds) ? meta.createdIds : [],
      userId,
      jobId,
    });
    await defaultRoomManager.flushRoom(boardId);
  }

  const nextMeta = { ...meta, undone: true, undoneBy: userId, undoneAt: Date.now() };
  await updateAiJob(jobId, { applyMeta: nextMeta, stage: 'Undone' });
  await logActivity(boardId, userId, 'ai.undo', `Undid AI edit: ${meta.label || job.taskType}`);

  const updatedJob = await findAiJobById(boardId, jobId);
  emitAiEvent(boardId, 'ai:updated', updatedJob);
  return { status: 200, body: { ok: true, job: updatedJob } };
}

/**
 * Re-applies a previously undone AI job's CRDT changes or critique comments atomically and syncs to everyone.
 *
 * @param {string} boardId
 * @param {string} jobId
 * @param {string} userId
 * @param {string} [role='editor']
 */
export async function redoAiJob(boardId, jobId, userId, role = 'editor') {
  const job = await findAiJobById(boardId, jobId);
  if (!job) {
    return { status: 404, body: { error: 'AI job not found.' } };
  }
  if (job.taskType !== 'critique' && !hasBoardRole(role, 'editor')) {
    return { status: 403, body: { error: 'Editor role is required to redo this AI edit.' } };
  }
  const meta = job.applyMeta;
  if (!meta || !meta.applied || !meta.undone) {
    return { status: 400, body: { error: 'This AI job is not currently undone.' } };
  }

  if (Array.isArray(meta.redoComments) && meta.redoComments.length > 0) {
    for (const c of meta.redoComments) {
      let targetObjectId = c.objectId || null;
      if (targetObjectId) {
        const exists = await boardObjectExists(boardId, targetObjectId).catch(() => false);
        if (!exists) targetObjectId = null;
      }
      await insertComment({
        id: c.id,
        boardId,
        parentId: null,
        objectId: targetObjectId,
        anchorX: c.anchorX ?? null,
        anchorY: c.anchorY ?? null,
        body: c.body,
        mentions: [],
        authorId: c.authorId || userId,
        now: c.now || Date.now(),
      }).catch(() => null);
      const saved = await findCommentById(boardId, c.id);
      if (saved) {
        defaultRoomManager.broadcastBoardEvent(boardId, {
          type: 'comment:created',
          boardId,
          comment: saved,
        });
      }
    }
  } else {
    await defaultRoomManager.applyAiMutation(boardId, {
      creates: Array.isArray(meta.redoCreates) ? meta.redoCreates : [],
      updates: Array.isArray(meta.redoUpdates) ? meta.redoUpdates : [],
      deleteIds: [],
      userId,
      jobId,
    });
    await defaultRoomManager.flushRoom(boardId);
  }

  const nextMeta = { ...meta, undone: false, redoneBy: userId, redoneAt: Date.now() };
  await updateAiJob(jobId, { applyMeta: nextMeta, stage: 'Completed' });
  await logActivity(boardId, userId, 'ai.redo', `Redid AI edit: ${meta.label || job.taskType}`);

  const updatedJob = await findAiJobById(boardId, jobId);
  emitAiEvent(boardId, 'ai:updated', updatedJob);
  return { status: 200, body: { ok: true, job: updatedJob } };
}

export async function getAiJob(boardId, jobId) {
  const job = await findAiJobById(boardId, jobId);
  if (!job) {
    return { status: 404, body: { error: 'AI job not found.' } };
  }
  return { status: 200, body: { job } };
}

export async function listAiJobs(boardId) {
  const jobs = await listAiJobsForBoard(boardId, 20);
  return { status: 200, body: { jobs } };
}

/**
 * Cancels a queued or running AI job.
 * Only the user who started the job may cancel it.
 *
 * @param {string} boardId
 * @param {string} jobId
 * @param {string} userId
 */
export async function cancelAiJob(boardId, jobId, userId) {
  const job = await findAiJobById(boardId, jobId);
  if (!job) {
    return { status: 404, body: { error: 'AI job not found.' } };
  }
  if (!userId || job.userId !== userId) {
    return { status: 403, body: { error: 'Only the user who started this AI task can cancel it.' } };
  }
  if (job.status !== 'queued' && job.status !== 'running') {
    return { status: 409, body: { error: `AI job is already ${job.status}.` } };
  }

  markJobCancelled(jobId);
  await updateAiJob(jobId, {
    status: 'cancelled',
    stage: 'Cancelled',
    errorMessage: 'Cancelled by user.',
    completedAt: Date.now(),
  });
  await logActivity(boardId, userId, 'ai.cancel', `Cancelled AI ${job.taskType} job`).catch(() => null);

  const updatedJob = await findAiJobById(boardId, jobId);
  if (updatedJob) {
    emitAiEvent(boardId, 'ai:updated', updatedJob);
  }
  return { status: 200, body: { ok: true, job: updatedJob } };
}

export async function getAiUsage(boardId) {
  const usage = await getBoardAiUsageSummary(boardId);
  return { status: 200, body: { usage } };
}
