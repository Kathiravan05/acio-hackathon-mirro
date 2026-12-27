/**
 * Async in-process job queue worker for M6 AI Facilitator.
 * Enforces bounded concurrency so low-RAM hosts remain responsive while returning HTTP 202 immediately.
 * @module modules/ai/ai.worker
 */

const MAX_CONCURRENCY = 2;
const queue = [];
let activeCount = 0;

/**
 * Enqueues an async AI job runner function onto the bounded FIFO queue.
 *
 * @param {string} jobId
 * @param {() => Promise<void>} runner
 * @returns {{ queued: boolean, activeCount: number, pendingCount: number }}
 */
export function enqueueAiJob(jobId, runner) {
  queue.push({ jobId, runner });
  // Schedule on the next tick so the HTTP 202 response flushes before heavy work begins.
  setImmediate(drainQueue);
  return { queued: true, activeCount, pendingCount: queue.length };
}

function drainQueue() {
  while (activeCount < MAX_CONCURRENCY && queue.length > 0) {
    const task = queue.shift();
    activeCount += 1;
    Promise.resolve()
      .then(() => task.runner())
      .catch((err) => {
        console.error(`AI worker unhandled error for job ${task.jobId}:`, err?.message || err);
      })
      .finally(() => {
        activeCount = Math.max(0, activeCount - 1);
        if (queue.length > 0) {
          setImmediate(drainQueue);
        }
      });
  }
}

/**
 * Returns live worker queue stats for health diagnostics and tests.
 * @returns {{ activeCount: number, pendingCount: number, maxConcurrency: number }}
 */
export function getAiWorkerStats() {
  return { activeCount, pendingCount: queue.length, maxConcurrency: MAX_CONCURRENCY };
}
