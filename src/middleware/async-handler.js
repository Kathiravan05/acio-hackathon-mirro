/**
 * Wraps an async Express route handler so rejected promises are forwarded to next(err)
 * instead of triggering unhandled rejection crashes.
 *
 * @param {Function} fn - Async Express handler (req, res, next) => Promise<any>.
 * @returns {Function} Wrapped Express middleware.
 */
export const asyncHandler = (fn) => (req, res, next) =>
  Promise.resolve(fn(req, res, next)).catch(next);
