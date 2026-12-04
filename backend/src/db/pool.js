import pg from 'pg';
import { env, resolveDbSsl } from '../config/env.js';
import { logger } from '../lib/logger.js';

const { Pool } = pg;

let poolInstance = null;

export function buildPoolConfig() {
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
    ssl: useSsl ? { rejectUnauthorized: env.dbSslRejectUnauthorized } : false,
  };
}

/**
 * Returns the singleton PostgreSQL connection pool.
 */
export function getPool() {
  if (!poolInstance) {
    poolInstance = new Pool(buildPoolConfig());
    poolInstance.on('error', (err) => {
      logger.error({ err: { message: err.message, code: err.code } }, 'Unexpected idle PostgreSQL client error');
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
export async function withTransaction(callback, pool = getPool()) {
  const client = await pool.connect();
  // When ROLLBACK itself fails the connection is in an unknown state: pass the error to
  // release() so pg destroys the client instead of returning it to the pool.
  let brokenClientError;
  try {
    await client.query('BEGIN');
    const result = await callback(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch (rollbackError) {
      brokenClientError = rollbackError;
      logger.error(
        { err: { message: rollbackError.message, code: rollbackError.code } },
        'ROLLBACK failed; discarding PostgreSQL client'
      );
    }
    // Always surface the original failure, never the rollback error.
    throw error;
  } finally {
    client.release(brokenClientError);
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
