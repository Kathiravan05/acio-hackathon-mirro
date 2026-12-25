/**
 * Shared MySQL / MariaDB connection pool.
 * Pool size is capped at 5 connections to stay light on low-memory hosts (256 MB RAM target).
 */
import mysql from 'mysql2/promise';
import { DB_CONFIG } from '../config/env.js';

export const pool = mysql.createPool(DB_CONFIG);

/**
 * Verifies database reachability by acquiring a pooled connection and issuing a ping.
 *
 * @returns {Promise<void>} Resolves when the database responds.
 * @throws {Error} When connection credentials or host availability fail.
 */
export async function verifyDatabaseConnection() {
  const conn = await pool.getConnection();
  try {
    await conn.ping();
  } finally {
    conn.release();
  }
}
