/**
 * Shared MySQL / MariaDB connection pool.
 * Pool size is capped at 5 connections to stay light on low-memory hosts (256 MB RAM target).
 */
import mysql from 'mysql2/promise';
import { DB_CONFIG } from '../config/env.js';

export const pool = mysql.createPool(DB_CONFIG);

pool.on('connection', (conn) => {
  conn.query(
    "SET SESSION sql_mode = IF(FIND_IN_SET('STRICT_TRANS_TABLES', @@SESSION.sql_mode) > 0 OR FIND_IN_SET('STRICT_ALL_TABLES', @@SESSION.sql_mode) > 0, @@SESSION.sql_mode, CONCAT_WS(',', NULLIF(@@SESSION.sql_mode, ''), 'STRICT_TRANS_TABLES'))",
  );
});

/**
 * Verifies database reachability and pre-warms pooled connections by acquiring
 * concurrent connections and issuing pings so early requests avoid cold handshakes.
 *
 * @param {number} [warmupCount=2]
 * @returns {Promise<void>} Resolves when the database responds.
 * @throws {Error} When connection credentials or host availability fail.
 */
export async function verifyDatabaseConnection(warmupCount = 2) {
  const count = Math.max(1, Math.min(5, Number(warmupCount) || 1));
  const conns = await Promise.all(Array.from({ length: count }, () => pool.getConnection()));
  try {
    await Promise.all(conns.map((conn) => conn.ping()));
  } finally {
    for (const conn of conns) {
      conn.release();
    }
  }
}
