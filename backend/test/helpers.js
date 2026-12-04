import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { newDb } from 'pg-mem';
import { createFifoService } from '../src/services/fifoService.js';
import { createEventIngestionService } from '../src/services/eventIngestionService.js';
import { createRejectedEventsService } from '../src/services/rejectedEventsService.js';
import { createInventoryEventBus } from '../src/events/inventoryEventBus.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const SCHEMA_PATH = path.resolve(__dirname, '../src/db/schema.sql');

/**
 * Builds a fully wired in-memory (pg-mem) service graph. Nothing here touches a real database.
 */
export async function createMemoryContext() {
  const mem = newDb({ autoCreateForeignKeyIndices: true });
  mem.public.none(await fs.readFile(SCHEMA_PATH, 'utf8'));

  const { Pool } = mem.adapters.createPg();
  const pool = new Pool();

  const dbAdapter = {
    query: (text, params) => pool.query(text, params),
    withTransaction: async (callback) => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await callback(client);
        await client.query('COMMIT');
        return result;
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    },
  };

  const eventBus = createInventoryEventBus();
  const fifoService = createFifoService(dbAdapter);
  const ingestionService = createEventIngestionService(fifoService, { eventBus });
  const rejectedEventsService = createRejectedEventsService({ query: dbAdapter.query, eventBus });

  return { mem, pool, dbAdapter, eventBus, fifoService, ingestionService, rejectedEventsService };
}
