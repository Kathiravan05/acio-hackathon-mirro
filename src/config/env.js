/**
 * Centralized environment configuration and runtime constants.
 * Keeps every process.env lookup in one place so modules stay easy to audit and test.
 */
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
dotenv.config();
dotenv.config({ path: path.resolve(__dirname, '..', '..', '.env') });

/** Absolute path to the static frontend directory (public/). */
export const PUBLIC_DIR = path.resolve(__dirname, '..', '..', 'public');

/** HTTP bind host and port for Express. */
export const HOST = process.env.IP || '::';
export const PORT = Number(process.env.PORT || 3000);

/** MySQL / MariaDB connection configuration (low-memory pool defaults). */
export const DB_CONFIG = {
  host: process.env.DB_HOST || 'localhost',
  port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER || 'root',
  password: process.env.DB_PASSWORD || '',
  database: process.env.DB_NAME || 'mirro',
  waitForConnections: true,
  connectionLimit: 5,
  queueLimit: 0,
  charset: 'utf8mb4',
};

/** Session lifetime in milliseconds (7 days). */
export const SESSION_MS = 7 * 24 * 60 * 60 * 1000;

/** Default collaborator avatar colors assigned cyclically or randomly on signup. */
export const USER_COLORS = ['#2563EB', '#059669', '#D97706', '#DC2626', '#7C3AED', '#0891B2'];

/**
 * Checks whether automated evaluation endpoints (POST /api/eval/session) are enabled.
 * Read dynamically from process.env so tests and runtime toggles take immediate effect.
 *
 * @returns {boolean} True only when ENABLE_EVAL_HOOKS is strictly "true".
 */
export function isEvalHooksEnabled() {
  return process.env.ENABLE_EVAL_HOOKS === 'true';
}

/**
 * Returns server-side Gemini AI configuration read dynamically from process.env.
 * Never exposes the API key to client responses.
 *
 * @returns {{ apiKey: string, model: string, maxObjectsInPrompt: number }}
 */
export function getAiConfig() {
  const apiKey = String(process.env.GEMINI_API_KEY || '').trim();
  const model = String(process.env.AI_MODEL || 'gemini-helium').trim() || 'gemini-helium';
  const maxObjects = Number(process.env.AI_MAX_OBJECTS || 250);
  return {
    apiKey,
    model,
    maxObjectsInPrompt: Number.isFinite(maxObjects) && maxObjects > 10 ? Math.min(500, Math.round(maxObjects)) : 250,
  };
}

/**
 * Returns optional Redis pub/sub configuration for multi-instance realtime scaling.
 * When REDIS_URL is unset, the gateway runs cleanly in single-instance mode.
 *
 * @returns {{ redisUrl: string, channelPrefix: string }}
 */
export function getRedisConfig() {
  const redisUrl = String(process.env.REDIS_URL || '').trim();
  const channelPrefix = String(process.env.REDIS_CHANNEL_PREFIX || 'mirro:rt').trim() || 'mirro:rt';
  return { redisUrl, channelPrefix };
}

