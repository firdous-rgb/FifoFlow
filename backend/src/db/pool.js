import pg from 'pg';
import { env, resolveDbSsl } from '../config/env.js';

const { Pool } = pg;

let poolInstance = null;

function buildPoolConfig() {
  if (!env.databaseUrl) {
    throw new Error(
      'DATABASE_URL environment variable is not set. Copy .env.example to .env and configure DATABASE_URL.'
    );
  }

  const useSsl = resolveDbSsl({
    databaseUrl: env.databaseUrl,
    dbSslEnv: process.env.DB_SSL,
  });

  return {
    connectionString: env.databaseUrl,
    max: env.dbPoolMax,
    idleTimeoutMillis: env.dbIdleTimeoutMs,
    connectionTimeoutMillis: env.dbConnectionTimeoutMs,
    ssl: useSsl ? { rejectUnauthorized: false } : false,
  };
}

/**
 * Returns the singleton PostgreSQL connection pool.
 */
export function getPool() {
  if (!poolInstance) {
    poolInstance = new Pool(buildPoolConfig());
    poolInstance.on('error', (err) => {
      console.error('[db] Unexpected idle PostgreSQL client error:', err.message);
    });
  }
  return poolInstance;
}

/**
 * Executes a parameterized SQL query against the pool.
 */
export async function query(text, params = []) {
  return getPool().query(text, params);
}

/**
 * Runs a callback inside a PostgreSQL transaction (BEGIN / COMMIT / ROLLBACK).
 */
export async function withTransaction(callback) {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const result = await callback(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Verifies database connectivity.
 */
export async function checkDbHealth() {
  const result = await query('SELECT NOW() AS server_time');
  return result.rows[0];
}

/**
 * Gracefully closes all connections in the pool.
 */
export async function closePool() {
  if (poolInstance) {
    await poolInstance.end();
    poolInstance = null;
  }
}
