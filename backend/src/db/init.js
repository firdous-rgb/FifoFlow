import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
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
];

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
export async function initDatabase() {
  const schemaSql = await fs.readFile(SCHEMA_PATH, 'utf8');
  return withTransaction(async (client) => {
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
      console.error(
        `[db:init] Attempt ${attempt}/${maxAttempts} failed: ${error.message}`
      );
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
      console.log(
        `[db:init] PostgreSQL schema initialized successfully. Verified tables: ${verification.existingTables.join(', ')}.`
      );
    })
    .catch((err) => {
      console.error('[db:init] Failed to initialize database schema:', err.message);
      process.exitCode = 1;
    })
    .finally(async () => {
      await closePool();
    });
}
