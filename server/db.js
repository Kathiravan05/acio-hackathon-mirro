// Loads variables from your hidden .env file into process.env
import 'dotenv/config';
// mysql2/promise lets us use clean async/await with MySQL queries

import mysql from 'mysql2/promise';

// WHY a pool instead of one connection?
// A pool reuses open DB connections instead of reopening them on every request.
// connectionLimit: 5 keeps memory usage low so it runs smoothly on 2 GB RAM systems.
export const pool = mysql.createPool({
  host: process.env.DB_HOST || '127.0.0.1',
  user: process.env.DB_USER || 'root',
  password: process.env.DB_PASSWORD || '',
  database: process.env.DB_NAME || 'mirro',
  waitForConnections: true, // Wait in line instead of crashing if all 5 are busy
  connectionLimit: 5,
  queueLimit: 0,
});