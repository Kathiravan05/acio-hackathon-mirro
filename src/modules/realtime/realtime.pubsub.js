/**
 * Optional Redis Pub/Sub adapter for scaling Mirro's realtime WebSocket gateway
 * across 2+ Node server instances.
 *
 * When `REDIS_URL` is unset, runs cleanly in single-instance no-op mode.
 * When `REDIS_URL` is set, publishes tagged JSON envelopes (`{ instanceId, kind, ... }`)
 * over a shared Redis channel and ignores self-echoes so updates never loop.
 * @module modules/realtime/realtime.pubsub
 */
import crypto from 'crypto';
import { createClient } from 'redis';

const ERROR_LOG_COOLDOWN_MS = 30000;

/**
 * Normalizes user-supplied Redis URLs:
 * - Strips accidental `redis-cli --tls -u ` prefix
 * - Upgrades `redis://` to `rediss://` automatically for `.upstash.io` TLS hosts
 *
 * @param {string} rawUrl
 * @returns {string}
 */
export function normalizeRedisUrl(rawUrl) {
  let url = String(rawUrl || '').trim();
  if (!url) return '';

  // Strip surrounding quotes copied from .env / CLI snippets
  if ((url.startsWith('"') && url.endsWith('"')) || (url.startsWith("'") && url.endsWith("'"))) {
    url = url.slice(1, -1).trim();
  }

  // Handle pasted `redis-cli --tls -u redis://...`
  const cliMatch = url.match(/rediss?:\/\/\S+/i);
  if (cliMatch) {
    url = cliMatch[0];
  }

  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'redis:' && parsed.hostname.toLowerCase().endsWith('.upstash.io')) {
      parsed.protocol = 'rediss:';
      return parsed.toString();
    }
    return url;
  } catch {
    return url;
  }
}

/**
 * Serializes a cross-instance realtime envelope.
 *
 * @param {string} instanceId
 * @param {string} kind
 * @param {object} data
 * @returns {string}
 */
export function encodePubSubEnvelope(instanceId, kind, data) {
  return JSON.stringify({
    instanceId,
    kind,
    ts: Date.now(),
    data,
  });
}

/**
 * Safely parses an inbound Redis pub/sub envelope and drops malformed or self-originated frames.
 *
 * @param {string} raw
 * @param {string} selfInstanceId
 * @returns {{ instanceId: string, kind: string, ts: number, data: object }|null}
 */
export function decodePubSubEnvelope(raw, selfInstanceId) {
  if (typeof raw !== 'string' || !raw) return null;
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || typeof parsed.kind !== 'string') return null;
  if (!parsed.instanceId || parsed.instanceId === selfInstanceId) return null;
  return parsed;
}

/**
 * Creates a Redis pub/sub bridge for cross-instance WebSocket broadcasting.
 *
 * @param {object} [options]
 * @param {string} [options.redisUrl=''] - Redis connection string (e.g. redis://localhost:6379). Empty disables Redis.
 * @param {string} [options.channelPrefix='mirro:rt']
 * @param {string} [options.instanceId]
 * @param {(envelope: { instanceId: string, kind: string, ts: number, data: object }) => void} [options.onMessage]
 * @param {(opts: { url: string }) => any} [options.createClientFn] - Injectable client factory for unit tests.
 */
export function createRedisPubSub({
  redisUrl = '',
  channelPrefix = 'mirro:rt',
  instanceId = `mirro-${process.pid}-${crypto.randomBytes(4).toString('hex')}`,
  onMessage = () => {},
  createClientFn = createClient,
} = {}) {
  const url = normalizeRedisUrl(redisUrl);
  const usesTls = /^rediss:\/\//i.test(url);
  const channel = `${String(channelPrefix || 'mirro:rt').trim() || 'mirro:rt'}:events`;
  let pubClient = null;
  let subClient = null;
  let connected = false;
  let closed = false;
  let connectPromise = null;
  let publishedCount = 0;
  let receivedCount = 0;
  let errorCount = 0;
  let lastErrorLogAt = 0;

  function logThrottledError(label, err) {
    errorCount += 1;
    const now = Date.now();
    if (now - lastErrorLogAt < ERROR_LOG_COOLDOWN_MS) return;
    lastErrorLogAt = now;
    const msg = String(err?.message || err || 'Unknown Redis error');
    const hint = /Socket closed unexpectedly/i.test(msg)
      ? ' (check TLS rediss:// scheme, firewall/network, or Upstash token)'
      : '';
    console.error(`${label}: ${msg}${hint}`);
  }

  function isEnabled() {
    return Boolean(url);
  }

  function isConnected() {
    return connected && !closed;
  }

  function buildClientOptions() {
    return {
      url,
      pingInterval: 30000,
      socket: {
        ...(usesTls ? { tls: true } : {}),
        keepAlive: true,
        connectTimeout: 10000,
        reconnectStrategy: (retries) => {
          if (closed) return false;
          if (retries >= 10) {
            return new Error('Redis reconnect limit reached; staying in single-instance mode.');
          }
          return Math.min(500 * Math.pow(2, retries), 15000);
        },
      },
    };
  }

  async function start() {
    if (!url || closed) return false;
    if (connectPromise) return connectPromise;

    connectPromise = (async () => {
      try {
        pubClient = createClientFn(buildClientOptions());
        subClient = typeof pubClient.duplicate === 'function'
          ? pubClient.duplicate()
          : createClientFn(buildClientOptions());

        pubClient.on?.('error', (err) => {
          logThrottledError('Redis pub error', err);
        });
        subClient.on?.('error', (err) => {
          logThrottledError('Redis sub error', err);
        });
        pubClient.on?.('ready', () => {
          if (!closed) connected = true;
        });
        pubClient.on?.('end', () => {
          connected = false;
        });
        subClient.on?.('reconnecting', () => {
          connected = false;
        });
        subClient.on?.('ready', () => {
          if (!closed) connected = true;
        });

        await Promise.all([pubClient.connect(), subClient.connect()]);
        if (closed || !subClient || !pubClient) return false;
        await subClient.subscribe(channel, (rawMessage) => {
          const env = decodePubSubEnvelope(rawMessage, instanceId);
          if (!env) return;
          receivedCount += 1;
          try {
            onMessage(env);
          } catch (err) {
            console.error('Redis pub/sub message handler error:', err?.message || err);
          }
        });
        if (closed || !subClient || !pubClient) return false;
        connected = true;
        console.log(`Redis pub/sub connected -> channel="${channel}" instance="${instanceId}"${usesTls ? ' (TLS)' : ''}`);
        return true;
      } catch (err) {
        connected = false;
        logThrottledError('Redis pub/sub unavailable (falling back to single-instance mode)', err);
        await close().catch(() => null);
        return false;
      }
    })();

    return connectPromise;
  }

  function publish(kind, data) {
    if (!connected || closed || !pubClient) return false;
    const envelope = encodePubSubEnvelope(instanceId, kind, data);
    publishedCount += 1;
    Promise.resolve(pubClient.publish(channel, envelope)).catch((err) => {
      errorCount += 1;
      console.error('Redis publish failed:', err?.message || err);
    });
    return true;
  }

  async function close() {
    closed = true;
    connected = false;
    const tasks = [];
    if (subClient) {
      try {
        if (typeof subClient.unsubscribe === 'function') {
          tasks.push(Promise.resolve(subClient.unsubscribe(channel)).catch(() => null));
        }
        if (typeof subClient.quit === 'function') {
          tasks.push(Promise.resolve(subClient.quit()).catch(() => null));
        } else if (typeof subClient.disconnect === 'function') {
          tasks.push(Promise.resolve(subClient.disconnect()).catch(() => null));
        }
      } catch {
        // Ignore teardown errors
      }
      subClient = null;
    }
    if (pubClient) {
      try {
        if (typeof pubClient.quit === 'function') {
          tasks.push(Promise.resolve(pubClient.quit()).catch(() => null));
        } else if (typeof pubClient.disconnect === 'function') {
          tasks.push(Promise.resolve(pubClient.disconnect()).catch(() => null));
        }
      } catch {
        // Ignore teardown errors
      }
      pubClient = null;
    }
    await Promise.all(tasks);
  }

  function getStats() {
    return {
      enabled: isEnabled(),
      connected: isConnected(),
      instanceId,
      channel: isEnabled() ? channel : null,
      publishedCount,
      receivedCount,
      errorCount,
    };
  }

  return {
    instanceId,
    channel,
    isEnabled,
    isConnected,
    start,
    publish,
    close,
    getStats,
  };
}
