import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test, { afterEach, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { newDb } from 'pg-mem';
import { createApp } from '../src/app.js';
import { createFifoService } from '../src/services/fifoService.js';
import { createEventIngestionService } from '../src/services/eventIngestionService.js';
import { createRejectedEventsService } from '../src/services/rejectedEventsService.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SCHEMA_PATH = path.resolve(__dirname, '../src/db/schema.sql');

const TEST_USER = 'tester';
const TEST_PASS = 'secret-pass';
const AUTH_HEADER = `Basic ${Buffer.from(`${TEST_USER}:${TEST_PASS}`).toString('base64')}`;

async function startTestServer(routerOverrides = {}) {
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

  const app = createApp({
    dbHealthCheck: async () => ({ server_time: '2026-12-03T12:00:00.000Z' }),
    basicAuthOptions: { username: TEST_USER, password: TEST_PASS },
    kafkaStatusProvider: () => ({ enabled: false, connected: false, topic: 'inventory-events' }),
    inventoryRouterOptions: {
      fifoService,
      ingestionService,
      rejectedEventsService,
      isKafkaEnabled: () => false,
      ...routerOverrides,
    },
  });

  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });

  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  return { server, baseUrl, fifoService, ingestionService };
}

describe('REST API & Basic Auth', () => {
  let ctx;

  beforeEach(async () => {
    ctx = await startTestServer();
  });

  afterEach(async () => {
    if (ctx?.server) {
      await new Promise((resolve) => ctx.server.close(resolve));
    }
  });

  test('GET /health is public while /api/* requires valid HTTP Basic Auth', async () => {
    const healthRes = await fetch(`${ctx.baseUrl}/health`);
    assert.equal(healthRes.status, 200);
    const healthJson = await healthRes.json();
    assert.equal(healthJson.status, 'ok');
    assert.equal(healthJson.database, 'connected');

    // Unauthenticated request -> 401
    const unauthStock = await fetch(`${ctx.baseUrl}/api/stock`);
    assert.equal(unauthStock.status, 401);
    assert.ok(unauthStock.headers.get('www-authenticate')?.includes('Basic'));

    // Wrong password -> 401
    const badAuth = `Basic ${Buffer.from(`${TEST_USER}:wrong`).toString('base64')}`;
    const badRes = await fetch(`${ctx.baseUrl}/api/ledger`, {
      headers: { Authorization: badAuth },
    });
    assert.equal(badRes.status, 401);

    // Valid credentials -> 200
    const okRes = await fetch(`${ctx.baseUrl}/api/stock`, {
      headers: { Authorization: AUTH_HEADER },
    });
    assert.equal(okRes.status, 200);
  });

  test('POST /api/events, GET /api/stock, and GET /api/ledger work end-to-end with FIFO allocations', async () => {
    // Batch 1: 10 @ 10.00
    const p1 = await fetch(`${ctx.baseUrl}/api/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: AUTH_HEADER },
      body: JSON.stringify({
        event_id: 'api-p-1',
        product_id: 'SKU-1',
        product_name: 'Thermal Printer',
        event_type: 'purchase',
        quantity: 10,
        unit_price: 10,
        timestamp: '2026-12-01T10:00:00Z',
      }),
    });
    assert.equal(p1.status, 201);

    // Batch 2: 10 @ 20.00
    const p2 = await fetch(`${ctx.baseUrl}/api/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: AUTH_HEADER },
      body: JSON.stringify({
        event_id: 'api-p-2',
        product_id: 'SKU-1',
        event_type: 'purchase',
        quantity: 10,
        unit_price: 20,
        timestamp: '2026-12-02T10:00:00Z',
      }),
    });
    assert.equal(p2.status, 201);

    // Sale of 15 units -> 10@10 + 5@20 = 200
    const s1 = await fetch(`${ctx.baseUrl}/api/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: AUTH_HEADER },
      body: JSON.stringify({
        event_id: 'api-s-1',
        product_id: 'SKU-1',
        event_type: 'sale',
        quantity: 15,
        timestamp: '2026-12-03T10:00:00Z',
      }),
    });
    assert.equal(s1.status, 201);

    // Oversell -> 409 Conflict
    const oversell = await fetch(`${ctx.baseUrl}/api/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: AUTH_HEADER },
      body: JSON.stringify({
        product_id: 'SKU-1',
        event_type: 'sale',
        quantity: 100,
      }),
    });
    assert.equal(oversell.status, 409);
    const oversellBody = await oversell.json();
    assert.equal(oversellBody.code, 'INSUFFICIENT_STOCK');
    assert.equal(oversellBody.available_quantity, 5);

    // GET /api/stock
    const stockRes = await fetch(`${ctx.baseUrl}/api/stock`, {
      headers: { Authorization: AUTH_HEADER },
    });
    assert.equal(stockRes.status, 200);
    const stockBody = await stockRes.json();
    assert.equal(stockBody.products.length, 1);
    assert.deepEqual(
      {
        product_id: stockBody.products[0].product_id,
        current_quantity: stockBody.products[0].current_quantity,
        total_inventory_cost: stockBody.products[0].total_inventory_cost,
        average_cost_per_unit: stockBody.products[0].average_cost_per_unit,
      },
      {
        product_id: 'SKU-1',
        current_quantity: 5,
        total_inventory_cost: 100,
        average_cost_per_unit: 20,
      }
    );
    assert.equal(stockBody.summary.total_units, 5);
    assert.equal(stockBody.summary.total_inventory_cost, 100);

    // GET /api/ledger with limit & allocations check
    const ledgerRes = await fetch(`${ctx.baseUrl}/api/ledger?product_id=SKU-1&limit=10`, {
      headers: { Authorization: AUTH_HEADER },
    });
    assert.equal(ledgerRes.status, 200);
    const ledgerBody = await ledgerRes.json();
    assert.equal(ledgerBody.events.length, 3);
    // Newest first: sale is index 0
    const saleEntry = ledgerBody.events[0];
    assert.equal(saleEntry.event_type, 'sale');
    assert.equal(saleEntry.total_cost, 200);
    assert.equal(saleEntry.allocations.length, 2);
    assert.equal(saleEntry.allocations[0].quantity_used, 10);
    assert.equal(saleEntry.allocations[1].quantity_used, 5);
  });

  test('POST /api/simulate ingests 8 events directly when Kafka is disabled', async () => {
    const simRes = await fetch(`${ctx.baseUrl}/api/simulate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: AUTH_HEADER },
      body: JSON.stringify({ count: 8 }),
    });
    assert.equal(simRes.status, 201);
    const simBody = await simRes.json();
    assert.equal(simBody.mode, 'direct');
    assert.equal(simBody.count, 8);

    const ledgerRes = await fetch(`${ctx.baseUrl}/api/ledger?limit=20`, {
      headers: { Authorization: AUTH_HEADER },
    });
    const ledgerBody = await ledgerRes.json();
    assert.equal(ledgerBody.count, 8);
  });

  test('POST /api/simulate publishes to Kafka when enabled and falls back cleanly on broker failure', async () => {
    await new Promise((resolve) => ctx.server.close(resolve));

    const publishedBatches = [];
    ctx = await startTestServer({
      isKafkaEnabled: () => true,
      kafkaPublisher: async (events) => {
        publishedBatches.push(events);
      },
    });

    const queuedRes = await fetch(`${ctx.baseUrl}/api/events/simulate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: AUTH_HEADER },
      body: JSON.stringify({ count: 6 }),
    });
    assert.equal(queuedRes.status, 202);
    const queuedBody = await queuedRes.json();
    assert.equal(queuedBody.mode, 'kafka');
    assert.equal(queuedBody.count, 6);
    assert.equal(publishedBatches[0].length, 6);

    // Now simulate broker error -> direct_fallback
    await new Promise((resolve) => ctx.server.close(resolve));
    ctx = await startTestServer({
      isKafkaEnabled: () => true,
      kafkaPublisher: async () => {
        throw new Error('Broker connection refused');
      },
    });

    const fallbackRes = await fetch(`${ctx.baseUrl}/api/simulate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: AUTH_HEADER },
      body: JSON.stringify({ count: 5 }),
    });
    assert.equal(fallbackRes.status, 201);
    const fallbackBody = await fallbackRes.json();
    assert.equal(fallbackBody.mode, 'direct_fallback');
    assert.equal(fallbackBody.count, 5);
    assert.ok(fallbackBody.warning.includes('Broker connection refused'));
  });

  test('returns structured 400 errors on malformed JSON and invalid ledger query filters', async () => {
    const badJsonRes = await fetch(`${ctx.baseUrl}/api/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: AUTH_HEADER },
      body: '{"product_id": "PRD001", ',
    });
    assert.equal(badJsonRes.status, 400);
    const badJsonBody = await badJsonRes.json();
    assert.equal(badJsonBody.code, 'INVALID_JSON');

    const badFilterRes = await fetch(`${ctx.baseUrl}/api/ledger?event_type=invalid`, {
      headers: { Authorization: AUTH_HEADER },
    });
    assert.equal(badFilterRes.status, 400);
    const badFilterBody = await badFilterRes.json();
    assert.equal(badFilterBody.code, 'VALIDATION_ERROR');
  });

  test('E2E consistency: duplicate API events are idempotent and stock matches ledger FIFO depletion after simulation', async () => {
    const purchasePayload = {
      event_id: 'e2e-dup-p1',
      product_id: 'PRD001',
      product_name: 'Wireless Barcode Scanner',
      event_type: 'purchase',
      quantity: 10,
      unit_price: 40,
      timestamp: '2026-12-01T08:00:00Z',
    };

    const first = await fetch(`${ctx.baseUrl}/api/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: AUTH_HEADER },
      body: JSON.stringify(purchasePayload),
    });
    assert.equal(first.status, 201);

    // Replay same event_id -> 200 duplicate without double counting
    const replay = await fetch(`${ctx.baseUrl}/api/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: AUTH_HEADER },
      body: JSON.stringify(purchasePayload),
    });
    assert.equal(replay.status, 200);
    const replayBody = await replay.json();
    assert.equal(replayBody.already_processed, true);

    // Run 8-event simulation on top of existing PRD001 batch (10 @ 40)
    // Simulation adds for PRD001: +20 @ 45, +15 @ 52, then sells 25
    // FIFO sale consumes 10@40 (=400) + 15@45 (=675) => total FIFO cost 1075
    // Remaining PRD001: 5@45 (=225) + 15@52 (=780) => 20 units, total 1005
    const simRes = await fetch(`${ctx.baseUrl}/api/simulate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: AUTH_HEADER },
      body: JSON.stringify({ count: 8 }),
    });
    assert.equal(simRes.status, 201);

    const stockRes = await fetch(`${ctx.baseUrl}/api/stock?product_id=PRD001`, {
      headers: { Authorization: AUTH_HEADER },
    });
    assert.equal(stockRes.status, 200);
    const stockBody = await stockRes.json();
    assert.equal(stockBody.products.length, 1);
    assert.equal(stockBody.products[0].current_quantity, 20);
    assert.equal(stockBody.products[0].total_inventory_cost, 1005);
    assert.equal(stockBody.products[0].average_cost_per_unit, 50.25);

    const salesLedgerRes = await fetch(
      `${ctx.baseUrl}/api/ledger?product_id=PRD001&event_type=sale`,
      { headers: { Authorization: AUTH_HEADER } }
    );
    assert.equal(salesLedgerRes.status, 200);
    const salesLedgerBody = await salesLedgerRes.json();
    assert.equal(salesLedgerBody.events.length, 1);
    assert.equal(salesLedgerBody.events[0].total_cost, 1075);
    assert.equal(salesLedgerBody.events[0].allocations.length, 2);
  });

  test('returns 503 DB_SCHEMA_NOT_READY when schema is initializing instead of 500 relation does not exist', async () => {
    await new Promise((resolve) => ctx.server.close(resolve));

    const { createApp: buildApp } = await import('../src/app.js');
    const app = buildApp({
      dbHealthCheck: async () => ({ server_time: '2026-12-04T08:00:00.000Z' }),
      dbSchemaStatusProvider: () => ({
        ready: false,
        status: 'initializing',
        error: null,
      }),
      basicAuthOptions: { username: TEST_USER, password: TEST_PASS },
    });

    const server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const { port } = server.address();
    const url = `http://127.0.0.1:${port}`;

    try {
      const healthRes = await fetch(`${url}/health`);
      assert.equal(healthRes.status, 503);
      const healthBody = await healthRes.json();
      assert.equal(healthBody.status, 'degraded');
      assert.equal(healthBody.schema, 'initializing');

      const stockRes = await fetch(`${url}/api/stock`, {
        headers: { Authorization: AUTH_HEADER },
      });
      assert.equal(stockRes.status, 503);
      const stockBody = await stockRes.json();
      assert.equal(stockBody.code, 'DB_SCHEMA_NOT_READY');
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});

