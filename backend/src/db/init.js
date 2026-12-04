import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { closePool, withTransaction } from './pool.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SCHEMA_PATH = path.join(__dirname, 'schema.sql');

/**
 * Applies schema.sql idempotently inside a single database transaction.
 */
export async function initDatabase() {
  const schemaSql = await fs.readFile(SCHEMA_PATH, 'utf8');
  await withTransaction(async (client) => {
    await client.query(schemaSql);
  });
}

const isDirectExecution =
  process.argv[1] && path.resolve(process.argv[1]) === __filename;

if (isDirectExecution) {
  initDatabase()
    .then(() => {
      console.log('[db:init] PostgreSQL schema initialized successfully.');
    })
    .catch((err) => {
      console.error('[db:init] Failed to initialize database schema:', err.message);
      process.exitCode = 1;
    })
    .finally(async () => {
      await closePool();
    });
}

