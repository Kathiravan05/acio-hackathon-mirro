/**
 * Express application assembly: static assets, clean page routes, API routers, and error handling.
 * @module app
 */
import express from 'express';
import path from 'path';
import { PUBLIC_DIR } from './config/env.js';
import { errorMiddleware } from './middleware/error.middleware.js';
import healthRoutes from './modules/health/health.routes.js';
import authRoutes from './modules/authentication/auth.routes.js';
import workspaceRoutes from './modules/workspaces/workspace.routes.js';
import templateRoutes from './modules/templates/template.routes.js';
import boardRoutes from './modules/boards/board.routes.js';
import objectRoutes from './modules/objects/object.routes.js';
import shareRoutes from './modules/sharing/share.routes.js';
import logRoutes from './modules/logs/log.routes.js';
import historyRoutes from './modules/history/history.routes.js';
import commentRoutes from './modules/comments/comment.routes.js';
import notificationRoutes from './modules/notifications/notification.routes.js';
import evalRoutes from './modules/eval/eval.routes.js';
import aiRoutes from './modules/ai/ai.routes.js';

const app = express();

app.post('/api/boards/:boardId/ai/voice', express.json({ limit: '8mb' }));
app.use(express.json({ limit: '1mb' }));
app.use(express.static(PUBLIC_DIR));

// Clean HTML page routes (no .html extension in URLs)
app.get('/', (_req, res) => res.redirect('/login'));
app.get('/login', (_req, res) => res.sendFile(path.join(PUBLIC_DIR, 'login.html')));
app.get('/signup', (_req, res) => res.sendFile(path.join(PUBLIC_DIR, 'signup.html')));
app.get('/dashboard', (_req, res) => res.sendFile(path.join(PUBLIC_DIR, 'dashboard.html')));
app.get('/board/:boardId', (_req, res) => res.sendFile(path.join(PUBLIC_DIR, 'board.html')));
app.get('/share/:token', (_req, res) => res.sendFile(path.join(PUBLIC_DIR, 'share.html')));

// Feature API routers
app.use(healthRoutes);
app.use(authRoutes);
app.use(workspaceRoutes);
app.use(templateRoutes);
app.use(boardRoutes);
app.use(objectRoutes);
app.use(shareRoutes);
app.use(logRoutes);
app.use(historyRoutes);
app.use(commentRoutes);
app.use(notificationRoutes);
app.use(evalRoutes);
app.use(aiRoutes);

// Global error handler (must remain last)
app.use(errorMiddleware);

export default app;
