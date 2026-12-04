import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test, { beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { newDb } from 'pg-mem';
import { createFifoService } from '../src/services/fifoService.js';
import { InsufficientStockError, ValidationError } from '../src/errors/inventoryErrors.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SCHEMA_PATH = path.resolve(__dirname, '../src/db/schema.sql');

async function createTestContext() {
  const mem = newDb({ autoCreateForeignKeyIndices: true });
  const schemaSql = await fs.readFile(SCHEMA_PATH, 'utf8');
  mem.public.none(schemaSql);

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

  const service = createFifoService(dbAdapter);
  return { mem, pool, dbAdapter, service };
}

describe('fifoService', () => {
  let ctx;

  beforeEach(async () => {
    ctx = await createTestContext();
  });

  test('single-batch purchase followed by partial and full sale', async () => {
    const { service } = ctx;

    const purchase = await service.recordPurchase({
      productId: 'PRD-100',
      productName: 'Arabica Coffee Beans 1kg',
      quantity: 10,
      unitPrice: 12.5,
      timestamp: '2026-12-01T10:00:00.000Z',
      eventId: 'evt-p-1',
    });

    assert.equal(purchase.alreadyProcessed, false);
    assert.equal(purchase.batch.productId, 'PRD-100');
    assert.equal(purchase.batch.initialQuantity, 10);
    assert.equal(purchase.batch.remainingQuantity, 10);
    assert.equal(purchase.batch.unitPrice, 12.5);
    assert.equal(purchase.ledgerEvent.eventType, 'purchase');
    assert.equal(purchase.ledgerEvent.totalCost, 125);

    // Partial sale of 4 units
    const sale1 = await service.recordSale({
      productId: 'PRD-100',
      quantity: 4,
      timestamp: '2026-12-01T12:00:00.000Z',
      eventId: 'evt-s-1',
    });

    assert.equal(sale1.alreadyProcessed, false);
    assert.equal(sale1.sale.quantitySold, 4);
    assert.equal(sale1.sale.totalFifoCost, 50);
    assert.equal(sale1.allocations.length, 1);
    assert.equal(sale1.allocations[0].batchId, purchase.batch.id);
    assert.equal(sale1.allocations[0].quantityUsed, 4);
    assert.equal(sale1.allocations[0].lineCost, 50);
    assert.equal(sale1.ledgerEvent.eventType, 'sale');
    assert.equal(sale1.ledgerEvent.unitCost, 12.5);
    assert.equal(sale1.ledgerEvent.totalCost, 50);

    let overview = await service.getProductStockOverview('PRD-100');
    assert.equal(overview.currentQuantity, 6);
    assert.equal(overview.totalInventoryCost, 75);
    assert.equal(overview.averageCostPerUnit, 12.5);
    assert.equal(overview.activeBatchCount, 1);

    // Full depletion of remaining 6 units
    const sale2 = await service.recordSale({
      productId: 'PRD-100',
      quantity: 6,
      timestamp: '2026-12-01T15:00:00.000Z',
      eventId: 'evt-s-2',
    });

    assert.equal(sale2.sale.totalFifoCost, 75);

    overview = await service.getProductStockOverview('PRD-100');
    assert.equal(overview.currentQuantity, 0);
    assert.equal(overview.totalInventoryCost, 0);
    assert.equal(overview.averageCostPerUnit, 0);
    assert.equal(overview.activeBatchCount, 0);

    const activeBatches = await service.getProductBatches('PRD-100');
    assert.equal(activeBatches.length, 0);

    const allBatches = await service.getProductBatches('PRD-100', { includeEmpty: true });
    assert.equal(allBatches.length, 1);
    assert.equal(allBatches[0].remainingQuantity, 0);
  });

  test('multi-batch FIFO consumption orders by event_timestamp ASC then id ASC with exact decimal math', async () => {
    const { service } = ctx;

    // Insert newer batch FIRST to verify FIFO uses event_timestamp, not insertion order
    const newerBatch = await service.recordPurchase({
      productId: 'PRD-200',
      productName: 'Precision Resistor',
      quantity: 10,
      unitPrice: 0.2,
      timestamp: '2026-12-02T09:00:00.000Z',
      eventId: 'evt-p-newer',
    });

    // Insert older batch SECOND
    const olderBatch = await service.recordPurchase({
      productId: 'PRD-200',
      quantity: 5,
      unitPrice: 0.1,
      timestamp: '2026-12-01T09:00:00.000Z',
      eventId: 'evt-p-older',
    });

    // Third batch even later at higher price
    const latestBatch = await service.recordPurchase({
      productId: 'PRD-200',
      quantity: 8,
      unitPrice: 0.35,
      timestamp: '2026-12-03T09:00:00.000Z',
      eventId: 'evt-p-latest',
    });

    // Sell 12 units:
    // Should consume 5 @ 0.10 (= 0.50) from olderBatch, and 7 @ 0.20 (= 1.40) from newerBatch
    // Total FIFO cost = 1.90 (exact, no 0.1+0.2 float drift)
    const sale = await service.recordSale({
      productId: 'PRD-200',
      quantity: 12,
      timestamp: '2026-12-03T12:00:00.000Z',
      eventId: 'evt-s-multi',
    });

    assert.equal(sale.sale.quantitySold, 12);
    assert.equal(sale.sale.totalFifoCost, 1.9);
    assert.equal(sale.allocations.length, 2);

    assert.equal(sale.allocations[0].batchId, olderBatch.batch.id);
    assert.equal(sale.allocations[0].quantityUsed, 5);
    assert.equal(sale.allocations[0].unitPrice, 0.1);
    assert.equal(sale.allocations[0].lineCost, 0.5);

    assert.equal(sale.allocations[1].batchId, newerBatch.batch.id);
    assert.equal(sale.allocations[1].quantityUsed, 7);
    assert.equal(sale.allocations[1].unitPrice, 0.2);
    assert.equal(sale.allocations[1].lineCost, 1.4);

    // Remaining: 3 @ 0.20 (= 0.60) + 8 @ 0.35 (= 2.80) => qty 11, total 3.40
    const overview = await service.getProductStockOverview('PRD-200');
    assert.equal(overview.productName, 'Precision Resistor');
    assert.equal(overview.currentQuantity, 11);
    assert.equal(overview.totalInventoryCost, 3.4);
    assert.equal(overview.averageCostPerUnit, 0.3091); // 3.4 / 11 = 0.30909... -> 0.3091
    assert.equal(overview.activeBatchCount, 2);

    const activeBatches = await service.getProductBatches('PRD-200');
    assert.deepEqual(
      activeBatches.map((b) => ({ id: b.id, remaining: b.remainingQuantity })),
      [
        { id: newerBatch.batch.id, remaining: 3 },
        { id: latestBatch.batch.id, remaining: 8 },
      ]
    );
  });

  test('insufficient stock rolls back cleanly without partial batch mutation', async () => {
    const { service, dbAdapter } = ctx;

    await service.recordPurchase({
      productId: 'PRD-300',
      productName: 'Copper Wire Spool',
      quantity: 3,
      unitPrice: 10,
      timestamp: '2026-12-01T08:00:00.000Z',
    });

    await service.recordPurchase({
      productId: 'PRD-300',
      quantity: 2,
      unitPrice: 15,
      timestamp: '2026-12-02T08:00:00.000Z',
    });

    // Request 8 when only 5 are available across 2 batches
    await assert.rejects(
      () =>
        service.recordSale({
          productId: 'PRD-300',
          quantity: 8,
          timestamp: '2026-12-03T08:00:00.000Z',
          eventId: 'evt-fail-sale',
        }),
      (err) => {
        assert.ok(err instanceof InsufficientStockError);
        assert.equal(err.code, 'INSUFFICIENT_STOCK');
        assert.equal(err.productId, 'PRD-300');
        assert.equal(err.requestedQuantity, 8);
        assert.equal(err.availableQuantity, 5);
        return true;
      }
    );

    // Verify batches were NOT mutated
    const batches = await service.getProductBatches('PRD-300');
    assert.equal(batches.length, 2);
    assert.equal(batches[0].remainingQuantity, 3);
    assert.equal(batches[1].remainingQuantity, 2);

    // Verify no sales, allocations, or failed sale ledger entries were persisted
    const salesCount = await dbAdapter.query('SELECT COUNT(*)::int AS cnt FROM sales');
    const allocCount = await dbAdapter.query(
      'SELECT COUNT(*)::int AS cnt FROM sale_batch_allocations'
    );
    const ledger = await service.getLedgerEvents({ productId: 'PRD-300' });

    assert.equal(salesCount.rows[0].cnt, 0);
    assert.equal(allocCount.rows[0].cnt, 0);
    assert.equal(ledger.length, 2);
    assert.ok(ledger.every((entry) => entry.eventType === 'purchase'));
  });

  test('duplicate eventId is idempotent for both purchases and sales', async () => {
    const { service, dbAdapter } = ctx;

    const firstPurchase = await service.recordPurchase({
      productId: 'PRD-400',
      productName: 'Olive Oil 5L',
      quantity: 10,
      unitPrice: 25,
      timestamp: '2026-12-01T10:00:00.000Z',
      eventId: 'kafka-msg-001',
    });
    assert.equal(firstPurchase.alreadyProcessed, false);

    // Replay same purchase eventId (even if called again)
    const duplicatePurchase = await service.recordPurchase({
      productId: 'PRD-400',
      productName: 'Olive Oil 5L',
      quantity: 10,
      unitPrice: 25,
      timestamp: '2026-12-01T10:00:00.000Z',
      eventId: 'kafka-msg-001',
    });
    assert.equal(duplicatePurchase.alreadyProcessed, true);
    assert.equal(duplicatePurchase.batch.id, firstPurchase.batch.id);
    assert.equal(duplicatePurchase.ledgerEvent.id, firstPurchase.ledgerEvent.id);

    // Stock must still be 10, not 20
    let overview = await service.getProductStockOverview('PRD-400');
    assert.equal(overview.currentQuantity, 10);
    assert.equal(overview.totalInventoryCost, 250);

    // First sale
    const firstSale = await service.recordSale({
      productId: 'PRD-400',
      quantity: 4,
      timestamp: '2026-12-02T10:00:00.000Z',
      eventId: 'kafka-msg-002',
    });
    assert.equal(firstSale.alreadyProcessed, false);
    assert.equal(firstSale.sale.totalFifoCost, 100);

    // Replay same sale eventId
    const duplicateSale = await service.recordSale({
      productId: 'PRD-400',
      quantity: 4,
      timestamp: '2026-12-02T10:00:00.000Z',
      eventId: 'kafka-msg-002',
    });
    assert.equal(duplicateSale.alreadyProcessed, true);
    assert.equal(duplicateSale.sale.id, firstSale.sale.id);
    assert.equal(duplicateSale.allocations.length, 1);
    assert.equal(duplicateSale.ledgerEvent.id, firstSale.ledgerEvent.id);

    // Stock must still be 6, not 2
    overview = await service.getProductStockOverview('PRD-400');
    assert.equal(overview.currentQuantity, 6);
    assert.equal(overview.totalInventoryCost, 150);

    const ledgerCount = await dbAdapter.query('SELECT COUNT(*)::int AS cnt FROM ledger_events');
    assert.equal(ledgerCount.rows[0].cnt, 2);
  });

  test('validates inputs with ValidationError', async () => {
    const { service } = ctx;

    await assert.rejects(
      () => service.recordPurchase({ productId: '', quantity: 5, unitPrice: 10 }),
      ValidationError
    );
    await assert.rejects(
      () => service.recordPurchase({ productId: 'P1', quantity: 0, unitPrice: 10 }),
      ValidationError
    );
    await assert.rejects(
      () => service.recordPurchase({ productId: 'P1', quantity: 1.5, unitPrice: 10 }),
      ValidationError
    );
    await assert.rejects(
      () => service.recordPurchase({ productId: 'P1', quantity: 5, unitPrice: -1 }),
      ValidationError
    );
    await assert.rejects(
      () => service.recordSale({ productId: 'P1', quantity: -3 }),
      ValidationError
    );
    await assert.rejects(
      () =>
        service.recordPurchase({
          productId: 'P1',
          quantity: 5,
          unitPrice: 10,
          timestamp: 'not-a-date',
        }),
      ValidationError
    );
  });
});

