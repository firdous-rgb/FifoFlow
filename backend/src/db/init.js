import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { logger } from '../lib/logger.js';
import { closePool, query as defaultQuery, withTransaction } from './pool.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SCHEMA_PATH = path.join(__dirname, 'schema.sql');

export const REQUIRED_TABLES = [
  'products',
  'inventory_batches',
  'sales',
  'sale_batch_allocations',
  'ledger_events',
  'rejected_events',
];

/** Arbitrary constant key so concurrent replicas serialise schema migration. */
export const SCHEMA_ADVISORY_LOCK_KEY = 4_177_310_042;

/**
 * Checks whether all required FifoFlow tables exist in the public schema.
 */
export async function verifyRequiredTables(executor = { query: defaultQuery }) {
  const result = await executor.query(
    `SELECT table_name
     FROM information_schema.tables
     WHERE table_schema = 'public'`
  );

  const existingSet = new Set(result.rows.map((r) => r.table_name));
  const missingTables = REQUIRED_TABLES.filter((name) => !existingSet.has(name));

  return {
    ok: missingTables.length === 0,
    existingTables: REQUIRED_TABLES.filter((name) => existingSet.has(name)),
    missingTables,
  };
}

/**
 * Applies schema.sql idempotently inside a single database transaction and verifies all tables exist.
 * Safe to run repeatedly on every boot: uses CREATE TABLE IF NOT EXISTS / CREATE INDEX IF NOT EXISTS
 * and never deletes existing data.
 */
export async function initDatabase({ transaction = withTransaction } = {}) {
  const schemaSql = await fs.readFile(SCHEMA_PATH, 'utf8');
  return transaction(async (client) => {
    // Transaction-scoped advisory lock: only one instance applies DDL at a time and the
    // lock is released automatically on COMMIT/ROLLBACK (even if the process dies).
    await client.query('SELECT pg_advisory_xact_lock($1)', [SCHEMA_ADVISORY_LOCK_KEY]);
    await client.query(schemaSql);
    const verification = await verifyRequiredTables(client);
    if (!verification.ok) {
      throw new Error(
        `Database schema verification failed; missing tables: ${verification.missingTables.join(', ')}`
      );
    }
    return verification;
  });
}

/**
 * Initializes the database schema with retries for transient startup network/wake-up delays.
 */
export async function ensureDatabaseReady({ maxAttempts = 5, retryDelayMs = 2000 } = {}) {
  let lastError;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const verification = await initDatabase();
      return verification;
    } catch (error) {
      lastError = error;
      logger.error({ attempt, maxAttempts, err: { message: error.message } }, 'Schema init attempt failed');
      if (attempt < maxAttempts) {
        await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
      }
    }
  }
  throw lastError;
}

const isDirectExecution =
  process.argv[1] && path.resolve(process.argv[1]) === __filename;

if (isDirectExecution) {
  initDatabase()
    .then((verification) => {
      logger.info({ tables: verification.existingTables }, 'PostgreSQL schema initialized');
    })
    .catch((err) => {
      logger.error({ err: { message: err.message } }, 'Failed to initialize database schema');
      process.exitCode = 1;
    })
    .finally(async () => {
      await closePool();
    });
}
