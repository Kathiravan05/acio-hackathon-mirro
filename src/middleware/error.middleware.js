/**
 * Centralized Express error-handling middleware.
 * Logs full error details server-side while returning a safe, generic 500 payload to clients.
 *
 * @param {Error} err - Thrown or forwarded error object.
 * @param {import('express').Request} req - Incoming Express request.
 * @param {import('express').Response} res - Express response object.
 * @param {import('express').NextFunction} _next - Express next callback (required 4-arg signature).
 */
export function errorMiddleware(err, req, res, _next) {
  console.error('Server error:', err);
  res.status(500).json({ error: 'Internal server error' });
}
