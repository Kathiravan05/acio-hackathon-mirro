/**
 * Mirro backend entrypoint.
 * Loads environment variables, starts shared HTTP + WebSocket server, and pings MySQL.
 */
import './src/config/env.js';
import http from 'http';
import app from './src/app.js';
import { HOST, PORT, DB_CONFIG } from './src/config/env.js';
import { verifyDatabaseConnection } from './src/database/pool.js';
import { attachRealtimeGateway } from './src/modules/realtime/realtime.gateway.js';
import { failStaleAiJobs } from './src/modules/ai/ai.model.js';

const server = http.createServer(app);
const realtimeGateway = attachRealtimeGateway(server);

server.listen(PORT, HOST, async () => {
  console.log(`Mirro running on http://localhost:${PORT} (HTTP + WS bound to ${HOST})`);
  try {
    await verifyDatabaseConnection();
    console.log(`MySQL connected -> db="${DB_CONFIG.database}" host="${DB_CONFIG.host}"`);
    const cleaned = await failStaleAiJobs({
      maxAgeMs: 0,
      reason: 'Server restarted before this AI task completed. Please retry.',
    }).catch(() => 0);
    if (cleaned > 0) {
      console.log(`Marked ${cleaned} interrupted AI job(s) as failed.`);
    }
  } catch (err) {
    console.error('MySQL connection check failed:', err.message);
  }
});

async function shutdown() {
  await realtimeGateway.close();
  server.close(() => process.exit(0));
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
