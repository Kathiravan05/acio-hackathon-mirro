/**
 * Server-side Gemini Interactions API adapter for M6 AI Facilitator.
 * Uses @google/genai exclusively on the backend with structured JSON response_format.
 * Never exposes GEMINI_API_KEY to the browser and never returns simulated model outputs.
 * @module modules/ai/ai.gemini
 */
import { GoogleGenAI } from '@google/genai';
import { getAiConfig } from '../../config/env.js';

let cachedKey = '';
let cachedClient = null;
let cachedAudioKey = '';
let cachedAudioClient = null;

/**
 * Returns a shared server-side GoogleGenAI client keyed by the active GEMINI_API_KEY.
 *
 * @returns {{ client: GoogleGenAI, model: string }}
 * @throws {Error} When GEMINI_API_KEY is not configured.
 */
function getGeminiClient() {
  const { apiKey, model } = getAiConfig();
  if (!apiKey) {
    const err = new Error(
      'AI facilitator is not configured. Set GEMINI_API_KEY in the server environment (Settings > Secrets).',
    );
    err.status = 503;
    throw err;
  }
  if (!cachedClient || cachedKey !== apiKey) {
    cachedKey = apiKey;
    cachedClient = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
  }
  return { client: cachedClient, model };
}

/**
 * Returns a dedicated v1beta GoogleGenAI client for pre-recorded audio transcription
 * (`gemini-3.5-transcribe` requires apiVersion: "v1beta").
 *
 * @returns {{ client: GoogleGenAI }}
 */
function getAudioGeminiClient() {
  const { apiKey } = getAiConfig();
  if (!apiKey) {
    const err = new Error(
      'AI facilitator is not configured. Set GEMINI_API_KEY in the server environment (Settings > Secrets).',
    );
    err.status = 503;
    throw err;
  }
  if (!cachedAudioClient || cachedAudioKey !== apiKey) {
    cachedAudioKey = apiKey;
    cachedAudioClient = new GoogleGenAI({
      apiKey,
      apiVersion: 'v1beta',
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
  }
  return { client: cachedAudioClient };
}

/**
 * Converts upstream Gemini API errors into clear user-facing messages.
 *
 * @param {any} err
 * @returns {Error}
 */
function formatGeminiError(err) {
  const msg = String(err?.message || 'AI request failed');
  const status = Number(err?.status || err?.statusCode || 0);
  if (status === 403 || /PERMISSION_DENIED|API_KEY_INVALID/i.test(msg)) {
    const out = new Error('Gemini API key was rejected. Please verify GEMINI_API_KEY in Settings > Secrets.');
    out.status = 403;
    return out;
  }
  if (status === 429 || /RESOURCE_EXHAUSTED/i.test(msg)) {
    const out = new Error('Gemini API rate limit or quota reached. Wait a moment and retry.');
    out.status = 429;
    return out;
  }
  const out = new Error(msg.slice(0, 360));
  out.status = status >= 400 && status < 600 ? status : 502;
  return out;
}

/**
 * Executes a structured JSON interaction with exponential backoff on transient failures.
 *
 * @param {object} params
 * @param {string} params.systemInstruction
 * @param {string} params.prompt
 * @param {object} params.schema - JSON Schema using lowercase primitive types.
 * @param {number} [params.maxRetries=2]
 * @returns {Promise<object>} Parsed JSON response.
 */
async function callStructuredJson({ systemInstruction, prompt, schema, maxRetries = 2 }) {
  const { client, model } = getGeminiClient();
  let lastErr = null;
  const startedAt = Date.now();

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    try {
      const interaction = await client.interactions.create({
        model,
        input: prompt,
        system_instruction: systemInstruction,
        store: false,
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema,
        },
      });
      const text = String(interaction?.output_text || '').trim();
      if (!text) {
        throw new Error('AI returned an empty response.');
      }
      const rawUsage = interaction?.usage || interaction?.usage_metadata || {};
      const promptTokens = Math.max(0, Math.round(Number(
        rawUsage.total_input_tokens ?? rawUsage.input_tokens ?? rawUsage.prompt_token_count ?? rawUsage.prompt_tokens ?? 0,
      ) || 0));
      const outputTokens = Math.max(0, Math.round(Number(
        rawUsage.total_output_tokens ?? rawUsage.output_tokens ?? rawUsage.candidates_token_count ?? rawUsage.completion_tokens ?? 0,
      ) || 0));
      const totalTokens = Math.max(
        promptTokens + outputTokens,
        Math.round(Number(rawUsage.total_tokens ?? rawUsage.total_token_count ?? 0) || 0),
      );
      return {
        data: JSON.parse(text),
        usage: {
          model,
          promptTokens,
          outputTokens,
          totalTokens,
          latencyMs: Math.max(0, Date.now() - startedAt),
        },
      };
    } catch (err) {
      lastErr = err;
      const status = Number(err?.status || err?.statusCode || 0);
      const retryable = status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
      if (!retryable || attempt === maxRetries) {
        break;
      }
      const delayMs = 600 * Math.pow(2, attempt);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  const formatted = formatGeminiError(lastErr);
  formatted.usage = {
    model,
    promptTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    latencyMs: Math.max(0, Date.now() - startedAt),
  };
  throw formatted;
}

/**
 * Asks Gemini to group selected sticky notes into concise, labelled themes.
 *
 * @param {Array<{id: string, text: string}>} stickies
 * @param {string} [instructions]
 * @returns {Promise<object>}
 */
export async function generateClusters(stickies, instructions = '') {
  const notesBlock = stickies
    .map((s) => `- ID: ${s.id} | Text: ${String(s.text || '(empty note)').replace(/\s+/g, ' ').slice(0, 280)}`)
    .join('\n');

  const extra = instructions ? `\nAdditional facilitator guidance: ${instructions}` : '';
  return callStructuredJson({
    systemInstruction:
      'You are an expert agile workshop facilitator. Group the provided sticky notes into 2 to 6 clear, cohesive themes. '
      + 'Every supplied sticky note ID MUST appear in exactly one theme. Choose pastel hex colors from: '
      + '#FEF08A, #BFDBFE, #BBF7D0, #FED7AA, #FBCFE8, #DDD6FE, #99F6E4, #FECACA. Keep titles under 4 words.',
    prompt: `Cluster these sticky notes into labelled themes:${extra}\n\n${notesBlock}`,
    schema: {
      type: 'object',
      properties: {
        themes: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              title: { type: 'string', description: 'Short theme heading (1-4 words).' },
              description: { type: 'string', description: 'One-sentence summary of the theme.' },
              color: { type: 'string', description: 'Pastel hex color for stickies in this theme.' },
              stickyIds: {
                type: 'array',
                items: { type: 'string' },
                description: 'Exact sticky note IDs belonging to this theme.',
              },
            },
            required: ['title', 'description', 'color', 'stickyIds'],
          },
        },
      },
      required: ['themes'],
    },
  });
}

/**
 * Asks Gemini to convert a natural-language prompt into a structured tiered diagram graph.
 *
 * @param {string} userPrompt
 * @returns {Promise<object>}
 */
export async function generateDiagram(userPrompt) {
  return callStructuredJson({
    systemInstruction:
      'You are a principal systems architect drawing clean whiteboard diagrams. '
      + 'Turn the user request into 4 to 12 concise, editable nodes connected by directed edges. '
      + 'Assign an integer tier from 0 (leftmost, e.g. Client/User) through 4 (rightmost, e.g. Storage/Analytics) so the layout reads left-to-right. '
      + 'Use node types from: "rect" (services/APIs/gateways), "ellipse" (external actors/caches/queues), "halfcircle" (databases/storage), "sticky" (key notes). '
      + 'Use soft pastel hex colors (#BFDBFE, #BBF7D0, #FEF08A, #FED7AA, #DDD6FE, #99F6E4, #FBCFE8).',
    prompt: `Create an editable architecture/flow diagram for:\n${userPrompt}`,
    schema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Concise diagram title.' },
        nodes: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              key: { type: 'string', description: 'Unique short node identifier, e.g. client, api, db.' },
              label: { type: 'string', description: 'Concise node label (2-6 words, optional short detail line).' },
              type: { type: 'string', description: 'One of: rect, ellipse, halfcircle, sticky.' },
              tier: { type: 'integer', description: 'Left-to-right column tier starting at 0.' },
              color: { type: 'string', description: 'Pastel hex background color.' },
            },
            required: ['key', 'label', 'type', 'tier', 'color'],
          },
        },
        edges: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              from: { type: 'string', description: 'Source node key.' },
              to: { type: 'string', description: 'Target node key.' },
              label: { type: 'string', description: 'Short arrow label (0-3 words).' },
            },
            required: ['from', 'to', 'label'],
          },
        },
      },
      required: ['title', 'nodes', 'edges'],
    },
  });
}

/**
 * Asks Gemini to summarize board contents into an executive overview, themes, decisions, and action items.
 *
 * @param {string} boardName
 * @param {Array<{type: string, text: string}>} objects
 * @param {string} [focus]
 * @returns {Promise<object>}
 */
export async function generateBoardSummary(boardName, objects, focus = '') {
  const { maxObjectsInPrompt } = getAiConfig();
  const textItems = objects
    .map((o) => ({ type: o.type, text: String(o.text || '').replace(/\s+/g, ' ').trim() }))
    .filter((o) => o.text.length > 0 && o.text !== 'Frame' && o.text !== 'Text');

  const truncated = textItems.length > maxObjectsInPrompt;
  const sampled = truncated ? textItems.slice(0, maxObjectsInPrompt) : textItems;
  const contentBlock = sampled
    .map((o, idx) => `${idx + 1}. [${o.type}] ${o.text.slice(0, 260)}`)
    .join('\n');

  const extra = focus ? `\nSummary focus: ${focus}` : '';
  const note = truncated ? `\n(Note: Showing first ${maxObjectsInPrompt} of ${textItems.length} text objects.)` : '';

  return callStructuredJson({
    systemInstruction:
      'You are an executive workshop facilitator summarizing a collaborative whiteboard. '
      + 'Synthesize what is actually on the board accurately without inventing unrelated facts. '
      + 'Return a concise overview, key themes, decisions, concrete action items (with priority high/medium/low and owner if implied else "Unassigned"), and open questions.',
    prompt: `Summarize whiteboard "${boardName}":${extra}${note}\n\n${contentBlock}`,
    schema: {
      type: 'object',
      properties: {
        overview: { type: 'string', description: '2-4 sentence synthesis of the board.' },
        keyThemes: { type: 'array', items: { type: 'string' }, description: 'Up to 6 major themes.' },
        decisions: { type: 'array', items: { type: 'string' }, description: 'Key decisions identified.' },
        actionItems: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              task: { type: 'string', description: 'Specific next step.' },
              owner: { type: 'string', description: 'Owner name if known, else Unassigned.' },
              priority: { type: 'string', description: 'One of: high, medium, low.' },
            },
            required: ['task', 'owner', 'priority'],
          },
        },
        openQuestions: { type: 'array', items: { type: 'string' }, description: 'Unresolved questions or risks.' },
      },
      required: ['overview', 'keyThemes', 'decisions', 'actionItems', 'openQuestions'],
    },
  });
}

/**
 * Asks Gemini to critique a system design board and anchor concrete review findings to object IDs.
 *
 * @param {string} boardName
 * @param {Array<{id: string, type: string, text: string, x: number, y: number}>} objects
 * @param {string} [focus='']
 * @returns {Promise<{ data: object, usage: object }>}
 */
export async function generateSystemDesignCritique(boardName, objects, focus = '') {
  const { maxObjectsInPrompt } = getAiConfig();
  const candidates = objects
    .filter((o) => o && (String(o.text || '').trim().length > 0 || o.type === 'connector'))
    .slice(0, maxObjectsInPrompt);

  const boardLines = candidates.map((o) => {
    const label = String(o.text || '(unlabeled)').replace(/\s+/g, ' ').trim().slice(0, 180);
    return `- ID: ${o.id} | Type: ${o.type} | Pos: (${Math.round(Number(o.x || 0))}, ${Math.round(Number(o.y || 0))}) | Label: ${label}`;
  }).join('\n');

  const extra = focus ? `\nReview focus: ${focus}` : '';
  return callStructuredJson({
    systemInstruction:
      'You are a principal software architect conducting a constructive system design review of a collaborative whiteboard. '
      + 'Identify 3 to 7 specific, actionable findings covering bottlenecks, single points of failure, caching, data durability, security, observability, or missing components. '
      + 'Whenever a finding relates to a specific node on the board, set objectId to that exact supplied ID (otherwise empty string). '
      + 'Assign severity strictly from: high, medium, low. Keep recommendations crisp (1-3 sentences) and directly tied to the board.',
    prompt: `Critique the system design on board "${boardName}":${extra}\n\n${boardLines}`,
    schema: {
      type: 'object',
      properties: {
        summary: { type: 'string', description: '1-3 sentence executive assessment of the design.' },
        findings: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              severity: { type: 'string', description: 'One of: high, medium, low.' },
              category: { type: 'string', description: 'Short area label e.g. Reliability, Scalability, Security, Caching, Observability.' },
              title: { type: 'string', description: 'Concise issue headline (3-8 words).' },
              recommendation: { type: 'string', description: 'Concrete fix or improvement (1-3 sentences).' },
              objectId: { type: 'string', description: 'Exact board object ID to pin this comment to, or empty string for general board finding.' },
            },
            required: ['severity', 'category', 'title', 'recommendation', 'objectId'],
          },
        },
      },
      required: ['summary', 'findings'],
    },
  });
}

/**
 * Transcribes a short pre-recorded audio clip using `gemini-3.5-transcribe` on v1beta.
 *
 * @param {string} audioBase64
 * @param {string} mimeType
 * @returns {Promise<{ transcript: string, usage: object }>}
 */
export async function transcribeAudioWithGemini(audioBase64, mimeType) {
  const { client } = getAudioGeminiClient();
  const model = 'gemini-3.5-transcribe';
  const startedAt = Date.now();
  try {
    const interaction = await client.interactions.create({
      model,
      input: [
        {
          type: 'audio',
          data: audioBase64,
          mime_type: mimeType || 'audio/webm',
        },
        {
          type: 'text',
          text: 'Transcribe this audio accurately. Return only the spoken words.',
        },
      ],
      store: false,
    });
    const transcript = String(interaction?.output_text || '').trim();
    if (!transcript) {
      throw new Error('Could not detect any speech in the recorded audio.');
    }
    const rawUsage = interaction?.usage || interaction?.usage_metadata || {};
    const promptTokens = Math.max(0, Math.round(Number(
      rawUsage.total_input_tokens ?? rawUsage.input_tokens ?? rawUsage.prompt_token_count ?? 0,
    ) || 0));
    const outputTokens = Math.max(0, Math.round(Number(
      rawUsage.total_output_tokens ?? rawUsage.output_tokens ?? rawUsage.candidates_token_count ?? 0,
    ) || 0));
    const totalTokens = Math.max(
      promptTokens + outputTokens,
      Math.round(Number(rawUsage.total_tokens ?? rawUsage.total_token_count ?? 0) || 0),
    );
    return {
      transcript,
      usage: {
        model,
        promptTokens,
        outputTokens,
        totalTokens,
        latencyMs: Math.max(0, Date.now() - startedAt),
      },
    };
  } catch (err) {
    const formatted = formatGeminiError(err);
    formatted.usage = {
      model,
      promptTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      latencyMs: Math.max(0, Date.now() - startedAt),
    };
    throw formatted;
  }
}

/**
 * Splits a spoken brainstorm transcript into concise, color-coded sticky notes.
 *
 * @param {string} transcript
 * @param {string} [instructions='']
 * @returns {Promise<{ data: object, usage: object }>}
 */
export async function generateStickiesFromTranscript(transcript, instructions = '') {
  const extra = instructions ? `\nGrouping guidance: ${instructions}` : '';
  return callStructuredJson({
    systemInstruction:
      'You are an agile workshop scribe converting a voice brainstorm into crisp sticky notes. '
      + 'Split the spoken transcript into 1 to 12 distinct, concise sticky notes (each 3-20 words, remove filler words like "um"/"uh"). '
      + 'Assign a short category (e.g. Idea, Action, Risk, Question, Feedback) and choose matching pastel hex colors from: '
      + '#FEF08A, #BFDBFE, #BBF7D0, #FED7AA, #FBCFE8, #DDD6FE, #99F6E4, #FECACA.',
    prompt: `Convert this spoken transcript into sticky notes:${extra}\n\n${transcript.slice(0, 6000)}`,
    schema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Short frame title summarizing these voice notes (2-4 words).' },
        items: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              text: { type: 'string', description: 'Concise sticky note text without filler words.' },
              category: { type: 'string', description: 'Short category label (1-2 words).' },
              color: { type: 'string', description: 'Pastel hex color for this sticky note.' },
            },
            required: ['text', 'category', 'color'],
          },
        },
      },
      required: ['title', 'items'],
    },
  });
}

