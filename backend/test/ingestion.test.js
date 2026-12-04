import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test, { beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { newDb } from 'pg-mem';
import { createFifoService } from '../src/services/fifoService.js';
import {
  createEventIngestionService,
  generateSimulationEvents,
} from '../src/services/eventIngestionService.js';
import { createKafkaMessageHandler } from '../src/kafka/consumer.js';
import { createRejectedEventsService } from '../src/services/rejectedEventsService.js';
import { ValidationError } from '../src/errors/inventoryErrors.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SCHEMA_PATH = path.resolve(__dirname, '../src/db/schema.sql');

async function createServiceContext() {
  const mem = newDb({ autoCreateForeignKeyIndices: true });
  const schemaSql = await fs.readFile(SCHEMA_PATH, 'utf8');
  mem.public.none(schemaSql);

  const { Pool } = mem.adapters.createPg();
  const pool = new Pool();

  const fifoService = createFifoService({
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
  });

  const ingestionService = createEventIngestionService(fifoService);
  const rejectedEventsService = createRejectedEventsService({
    query: (text, params) => pool.query(text, params),
  });
  return { fifoService, ingestionService, rejectedEventsService };
}

describe('eventIngestionService and kafka message handler', () => {
  let ctx;

  beforeEach(async () => {
    ctx = await createServiceContext();
  });

  test('processes purchase and sale payloads and rejects unknown event_type', async () => {
    const { ingestionService, fifoService } = ctx;

    const pRes = await ingestionService.ingestInventoryEvent({
      event_id: 'evt-ing-1',
      product_id: 'PRD001',
      product_name: 'Widget A',
      event_type: 'purchase',
      quantity: 20,
      unit_price: 10.5,
      timestamp: '2026-12-01T10:00:00Z',
    });
    assert.equal(pRes.eventType, 'purchase');
    assert.equal(pRes.batch.remainingQuantity, 20);

    const sRes = await ingestionService.ingestInventoryEvent({
      event_id: 'evt-ing-2',
      product_id: 'PRD001',
      event_type: 'sale',
      quantity: 5,
      timestamp: '2026-12-01T11:00:00Z',
    });
    assert.equal(sRes.eventType, 'sale');
    assert.equal(sRes.sale.totalFifoCost, 52.5);

    await assert.rejects(
      () =>
        ingestionService.ingestInventoryEvent({
          product_id: 'PRD001',
          event_type: 'adjustment',
          quantity: 1,
        }),
      ValidationError
    );

    const stock = await fifoService.getProductStockOverview('PRD001');
    assert.equal(stock.currentQuantity, 15);
  });

  test('kafka message handler handles valid messages, fallback idempotency, bad JSON, and insufficient stock cleanly', async () => {
    const { ingestionService, fifoService, rejectedEventsService } = ctx;
    const handleMessage = createKafkaMessageHandler(ingestionService, {
      rejectedEvents: rejectedEventsService,
    });

    // 1. Purchase without explicit event_id uses deterministic topic/partition/offset fallback
    const msg1 = {
      topic: 'inventory-events',
      partition: 0,
      message: {
        offset: '10',
        value: Buffer.from(
          JSON.stringify({
            product_id: 'PRD900',
            event_type: 'purchase',
            quantity: 10,
            unit_price: 20,
            timestamp: '2026-12-01T08:00:00Z',
          })
        ),
      },
    };
    const r1 = await handleMessage(msg1);
    assert.equal(r1.status, 'processed');
    assert.equal(r1.result.alreadyProcessed, false);

    // Re-deliver same offset -> idempotent skip
    const r1Dup = await handleMessage(msg1);
    assert.equal(r1Dup.status, 'processed');
    assert.equal(r1Dup.result.alreadyProcessed, true);

    // 2. Malformed JSON -> rejected cleanly without throwing
    const badJsonRes = await handleMessage({
      topic: 'inventory-events',
      partition: 0,
      message: { offset: '11', value: Buffer.from('{bad-json') },
    });
    assert.equal(badJsonRes.status, 'rejected');
    assert.equal(badJsonRes.reason, 'invalid_json');

    // 3. Insufficient stock -> rejected cleanly without crashing consumer
    const oversellRes = await handleMessage({
      topic: 'inventory-events',
      partition: 0,
      message: {
        offset: '12',
        value: Buffer.from(
          JSON.stringify({
            product_id: 'PRD900',
            event_type: 'sale',
            quantity: 99,
          })
        ),
      },
    });
    assert.equal(oversellRes.status, 'rejected');
    assert.equal(oversellRes.reason, 'INSUFFICIENT_STOCK');

    const stock = await fifoService.getProductStockOverview('PRD900');
    assert.equal(stock.currentQuantity, 10);
  });

  test('generateSimulationEvents produces 5-10 valid chronological events that run cleanly through FIFO engine', async () => {
    const { ingestionService, fifoService } = ctx;
    const events = generateSimulationEvents({ count: 8 });
    assert.equal(events.length, 8);

    for (const event of events) {
      const res = await ingestionService.ingestInventoryEvent(event);
      assert.equal(res.alreadyProcessed, false);
    }

    const overview = await fifoService.getProductStockOverview();
    assert.equal(overview.length, 3);
    const prd1 = overview.find((p) => p.productId === 'PRD001');
    // PRD001: +20 @ 45, +15 @ 52, -25 -> 10 remaining @ 52 = 520
    assert.equal(prd1.currentQuantity, 10);
    assert.equal(prd1.totalInventoryCost, 520);
  });
});

