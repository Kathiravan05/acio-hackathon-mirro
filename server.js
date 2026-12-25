/**
 * Mirro backend entrypoint.
 * Loads environment variables, starts the Express server, and pings MySQL.
 */
import 'dotenv/config';
import app from './src/app.js';
import { HOST, PORT, DB_CONFIG } from './src/config/env.js';
import { verifyDatabaseConnection } from './src/database/pool.js';

app.listen(PORT, HOST, async () => {
  console.log(`Mirro running on http://localhost:${PORT} (bound to ${HOST})`);
  try {
    await verifyDatabaseConnection();
    console.log(`MySQL connected -> db="${DB_CONFIG.database}" host="${DB_CONFIG.host}"`);
  } catch (err) {
    console.error('MySQL connection check failed:', err.message);
  }
});
