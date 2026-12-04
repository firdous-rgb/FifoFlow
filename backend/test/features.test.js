import test, { after, afterEach, before, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { createFailedAuthLimiter } from '../src/middleware/basicAuth.js';
import { createKafkaMessageHandler } from '../src/kafka/consumer.js';
import { resolveBasicAuthCredentials } from '../src/config/env.js';
import { withTransaction } from '../src/db/pool.js';
import { initDatabase, SCHEMA_ADVISORY_LOCK_KEY } from '../src/db/init.js';
import { toScaledAmount, formatScaledAmount } from '../src/utils/money.js';
import { generateSimulationEvents } from '../src/services/eventIngestionService.js';
import { createMemoryContext } from './helpers.js';

const USER = 'tester';
const PASS = 'secret-pass';
const AUTH = `Basic ${Buffer.from(`${USER}:${PASS}`).toString('base64')}`;

async function startServer({ appOptions = {}, routerOptions = {} } = {}) {
  const ctx = await createMemoryContext();
  const app = createApp({
    dbHealthCheck: async () => ({ server_time: '2026-12-04T00:00:00.000Z' }),
    ...appOptions,
    basicAuthOptions: { username: USER, password: PASS, ...(appOptions.basicAuthOptions || {}) },
    inventoryRouterOptions: {
      fifoService: ctx.fifoService,
      ingestionService: ctx.ingestionService,
      rejectedEventsService: ctx.rejectedEventsService,
      eventBus: ctx.eventBus,
      isKafkaEnabled: () => false,
      ...routerOptions,
    },
  });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const api = (path, { method = 'GET', body, headers = {}, raw } = {}) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { Authorization: AUTH, 'Content-Type': 'application/json', ...headers },
      body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
    });
  const close = () =>
    new Promise((resolve) => {
      server.closeAllConnections?.();
      server.close(resolve);
    });
  return { ...ctx, server, baseUrl, api, close };
}

const purchase = (overrides = {}) => ({
  event_type: 'purchase',
  product_id: 'SKU-1',
  product_name: 'Thermal Printer',
  quantity: 10,
  unit_price: 10,
  timestamp: '2026-12-01T10:00:00Z',
  ...overrides,
});

describe('API additions', () => {
  let ctx;
  beforeEach(async () => {
    ctx = await startServer();
  });
  afterEach(async () => {
    await ctx.close();
  });

  test('numeric overflow and absurd exponents return 400 VALUE_OUT_OF_RANGE (never 500)', async () => {
    for (const unit_price of ['1e400', 1e300, '10000000000', '1e999999999']) {
      const res = await ctx.api('/api/events', { method: 'POST', body: purchase({ unit_price }) });
      assert.equal(res.status, 400, `unit_price=${unit_price}`);
      assert.equal((await res.json()).code, 'VALUE_OUT_OF_RANGE');
    }
    // qty * price exceeds NUMERIC(14,4)
    const res = await ctx.api('/api/events', {
      method: 'POST',
      body: purchase({ quantity: 2_000_000_000, unit_price: 9999 }),
    });
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.equal(body.code, 'VALUE_OUT_OF_RANGE');
    assert.equal(typeof body.error, 'string');
  });

  test('idempotency: same payload replays (200 duplicate), different payload is 409, Idempotency-Key header honoured', async () => {
    const first = await ctx.api('/api/events', {
      method: 'POST',
      body: purchase(),
      headers: { 'Idempotency-Key': 'key-123' },
    });
    assert.equal(first.status, 201);
    const firstBody = await first.json();
    assert.equal(firstBody.duplicate, false);
    assert.equal(firstBody.result.ledgerEvent.eventId, 'key-123');

    const replay = await ctx.api('/api/events', {
      method: 'POST',
      body: purchase(),
      headers: { 'Idempotency-Key': 'key-123' },
    });
    assert.equal(replay.status, 200);
    const replayBody = await replay.json();
    assert.equal(replayBody.duplicate, true);
    assert.equal(replayBody.result.batch.id, firstBody.result.batch.id);

    const conflict = await ctx.api('/api/events', {
      method: 'POST',
      body: purchase({ quantity: 11 }),
      headers: { 'Idempotency-Key': 'key-123' },
    });
    assert.equal(conflict.status, 409);
    assert.equal((await conflict.json()).code, 'IDEMPOTENCY_CONFLICT');

    // Same id reused for a different event type is also a conflict
    const typeConflict = await ctx.api('/api/events', {
      method: 'POST',
      body: { event_id: 'key-123', event_type: 'sale', product_id: 'SKU-1', quantity: 1 },
    });
    assert.equal(typeConflict.status, 409);

    const stock = await (await ctx.api('/api/stock')).json();
    assert.equal(stock.summary.total_units, 10);
  });

  test('FIFO time ordering: a sale only consumes batches with event_timestamp <= sale timestamp', async () => {
    await ctx.api('/api/events', { method: 'POST', body: purchase({ event_id: 'p-old', quantity: 5, unit_price: 1, timestamp: '2026-12-01T00:00:00Z' }) });
    await ctx.api('/api/events', { method: 'POST', body: purchase({ event_id: 'p-new', quantity: 5, unit_price: 100, timestamp: '2026-12-10T00:00:00Z' }) });

    // Back-dated sale between the two purchases: only 5 units existed at that time.
    const tooMany = await ctx.api('/api/events', {
      method: 'POST',
      body: { event_type: 'sale', product_id: 'SKU-1', quantity: 6, timestamp: '2026-12-05T00:00:00Z' },
    });
    assert.equal(tooMany.status, 409);
    const tooManyBody = await tooMany.json();
    assert.equal(tooManyBody.code, 'INSUFFICIENT_STOCK');
    assert.equal(tooManyBody.available_quantity, 5);

    // Sale before ANY purchase cannot consume anything.
    const beforeAll = await ctx.api('/api/events', {
      method: 'POST',
      body: { event_type: 'sale', product_id: 'SKU-1', quantity: 1, timestamp: '2026-11-01T00:00:00Z' },
    });
    assert.equal(beforeAll.status, 409);

    const ok = await ctx.api('/api/events', {
      method: 'POST',
      body: { event_type: 'sale', product_id: 'SKU-1', quantity: 5, timestamp: '2026-12-05T00:00:00Z' },
    });
    assert.equal(ok.status, 201);
    const okBody = await ok.json();
    assert.equal(okBody.result.sale.totalFifoCost, 5); // 5 @ 1, never touching the 100 batch
  });

  test('sale revenue, ledger profit fields, sale detail and product batches', async () => {
    await ctx.api('/api/events', { method: 'POST', body: purchase({ event_id: 'p1', quantity: 10, unit_price: 10 }) });
    await ctx.api('/api/events', { method: 'POST', body: purchase({ event_id: 'p2', quantity: 10, unit_price: 20, timestamp: '2026-12-02T10:00:00Z' }) });
    const saleRes = await ctx.api('/api/events', {
      method: 'POST',
      body: { event_id: 's1', event_type: 'sale', product_id: 'SKU-1', quantity: 15, unit_price: 25.5, timestamp: '2026-12-03T10:00:00Z' },
    });
    assert.equal(saleRes.status, 201);
    const saleId = (await saleRes.json()).result.sale.id;

    const ledger = await (await ctx.api('/api/ledger?event_type=sale')).json();
    const row = ledger.events[0];
    assert.equal(row.sale_unit_price, 25.5);
    assert.equal(row.revenue, 382.5);
    assert.equal(row.total_cost, 200);
    assert.equal(row.gross_profit, 182.5);

    const purchaseRows = await (await ctx.api('/api/ledger?event_type=purchase')).json();
    assert.equal(purchaseRows.events[0].revenue, undefined);

    const detail = await (await ctx.api(`/api/sales/${saleId}`)).json();
    assert.deepEqual(detail.sale, {
      id: saleId,
      event_id: 's1',
      product_id: 'SKU-1',
      product_name: 'Thermal Printer',
      quantity_sold: 15,
      total_fifo_cost: 200,
      avg_unit_cost: 13.3333,
      sale_unit_price: 25.5,
      revenue: 382.5,
      gross_profit: 182.5,
      event_timestamp: '2026-12-03T10:00:00.000Z',
    });
    assert.deepEqual(
      detail.allocations.map((a) => [a.quantity_used, a.unit_price, a.line_cost, a.batch_event_timestamp]),
      [
        [10, 10, 100, '2026-12-01T10:00:00.000Z'],
        [5, 20, 100, '2026-12-02T10:00:00.000Z'],
      ]
    );

    assert.equal((await ctx.api('/api/sales/999999')).status, 404);
    const badSale = await ctx.api('/api/sales/abc');
    assert.equal(badSale.status, 404);
    assert.equal((await badSale.json()).code, 'SALE_NOT_FOUND');

    const batches = await (await ctx.api('/api/products/SKU-1/batches')).json();
    assert.equal(batches.product_name, 'Thermal Printer');
    assert.deepEqual(
      batches.batches.map((b) => [b.event_id, b.remaining_quantity, b.status]),
      [
        ['p1', 0, 'depleted'],
        ['p2', 5, 'active'],
      ]
    );
    const missing = await ctx.api('/api/products/NOPE/batches');
    assert.equal(missing.status, 404);
    assert.equal((await missing.json()).code, 'PRODUCT_NOT_FOUND');
  });

  test('metrics summary and timeseries running totals (including window baseline)', async () => {
    const empty = await (await ctx.api('/api/metrics/summary')).json();
    assert.equal(empty.gross_margin_pct, null);
    assert.equal(empty.last_event_at, null);
    assert.deepEqual((await (await ctx.api('/api/metrics/timeseries')).json()).points, []);

    await ctx.api('/api/events', { method: 'POST', body: purchase({ event_id: 'p1', quantity: 10, unit_price: 10 }) });
    await ctx.api('/api/events', { method: 'POST', body: purchase({ event_id: 'p2', quantity: 10, unit_price: 20, timestamp: '2026-12-02T10:00:00Z' }) });
    await ctx.api('/api/events', { method: 'POST', body: { event_type: 'sale', product_id: 'SKU-1', quantity: 15, unit_price: 30, timestamp: '2026-12-03T10:00:00Z' } });
    await ctx.api('/api/events', { method: 'POST', body: { event_type: 'sale', product_id: 'SKU-1', quantity: 1, timestamp: '2026-12-04T10:00:00Z' } });
    await ctx.api('/api/events', { method: 'POST', body: { event_type: 'sale', product_id: 'SKU-1', quantity: 999 } }); // rejected

    const summary = await (await ctx.api('/api/metrics/summary')).json();
    assert.equal(summary.products, 1);
    assert.equal(summary.purchases_count, 2);
    assert.equal(summary.sales_count, 2);
    assert.equal(summary.units_purchased, 20);
    assert.equal(summary.units_sold, 16);
    assert.equal(summary.units_on_hand, 4);
    assert.equal(summary.purchase_value, 300);
    assert.equal(summary.cogs, 220); // 10*10 + 5*20 + 1*20
    assert.equal(summary.revenue, 450);
    assert.equal(summary.gross_profit, 250); // priced sale only: 450 - 200
    assert.equal(summary.gross_margin_pct, 55.56);
    assert.equal(summary.inventory_value, 80);
    assert.equal(summary.rejected_events_count, 1);
    assert.ok(summary.last_event_at);

    const all = (await (await ctx.api('/api/metrics/timeseries')).json()).points;
    assert.deepEqual(
      all.map((p) => [p.event_type, p.inventory_value, p.units_on_hand, p.cumulative_cogs, p.cumulative_revenue]),
      [
        ['purchase', 100, 10, 0, 0],
        ['purchase', 300, 20, 0, 0],
        ['sale', 100, 5, 200, 450],
        ['sale', 80, 4, 220, 450],
      ]
    );
    const lastTwo = (await (await ctx.api('/api/metrics/timeseries?limit=2')).json()).points;
    assert.deepEqual(lastTwo, all.slice(2));
  });

  test('ledger keyset pagination via before_id / next_cursor', async () => {
    for (let i = 0; i < 5; i += 1) {
      await ctx.api('/api/events', {
        method: 'POST',
        body: purchase({ event_id: `p${i}`, timestamp: `2026-12-0${i + 1}T00:00:00Z` }),
      });
    }
    const seen = [];
    let cursor = null;
    let pages = 0;
    do {
      const qs = cursor ? `&before_id=${cursor}` : '';
      const page = await (await ctx.api(`/api/ledger?limit=2${qs}`)).json();
      seen.push(...page.events.map((e) => e.event_id));
      cursor = page.next_cursor;
      pages += 1;
    } while (cursor && pages < 10);
    assert.deepEqual(seen, ['p4', 'p3', 'p2', 'p1', 'p0']);
    assert.equal(pages, 3);

    const bad = await ctx.api('/api/ledger?before_id=-1');
    assert.equal(bad.status, 400);
    assert.equal((await bad.json()).code, 'VALIDATION_ERROR');
  });

  test('rejected events are recorded for HTTP validation, stock and malformed JSON failures', async () => {
    await ctx.api('/api/events', { method: 'POST', body: { event_type: 'refund', product_id: 'X' } });
    await ctx.api('/api/events', { method: 'POST', body: { event_type: 'sale', product_id: 'X', quantity: 3 } });
    const badJson = await ctx.api('/api/events', { method: 'POST', raw: '{"oops": ' });
    assert.equal(badJson.status, 400);

    const list = await (await ctx.api('/api/rejected-events?limit=10')).json();
    assert.equal(list.count, 3);
    assert.equal(list.total, 3);
    assert.deepEqual(
      list.events.map((e) => [e.source, e.error_code]),
      [
        ['http', 'INVALID_JSON'],
        ['http', 'INSUFFICIENT_STOCK'],
        ['http', 'VALIDATION_ERROR'],
      ]
    );
    assert.equal(list.events[0].payload, '{"oops": ');
    assert.equal(list.events[1].product_id, 'X');
    assert.deepEqual(list.events[1].payload, { event_type: 'sale', product_id: 'X', quantity: 3 });
  });

  test('simulated sales carry a 15-40% markup selling price', () => {
    const events = generateSimulationEvents({ count: 10 });
    const sales = events.filter((e) => e.event_type === 'sale');
    assert.ok(sales.length > 0);
    for (const sale of sales) {
      const cost = events.filter((e) => e.event_type === 'purchase' && e.product_id === sale.product_id && e.timestamp < sale.timestamp).at(-1).unit_price;
      assert.ok(sale.unit_price >= cost * 1.15 - 0.01 && sale.unit_price <= cost * 1.4 + 0.01);
    }
  });

  test('SSE stream emits ready, then inventory notifications after commits', async () => {
    const controller = new AbortController();
    const res = await fetch(`${ctx.baseUrl}/api/stream`, {
      headers: { Authorization: AUTH },
      signal: controller.signal,
    });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /text\/event-stream/);

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    const readUntil = async (pattern) => {
      while (!pattern.test(buffer)) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
      }
      return buffer;
    };

    await readUntil(/event: ready/);
    await ctx.api('/api/events', { method: 'POST', body: purchase() });
    const text = await readUntil(/event: inventory\ndata: .*\n\n/);
    const data = JSON.parse(text.match(/event: inventory\ndata: (.*)\n/)[1]);
    assert.equal(data.type, 'purchase');
    assert.equal(data.product_id, 'SKU-1');
    controller.abort();

    assert.equal((await fetch(`${ctx.baseUrl}/api/stream`)).status, 401);
  });
});

describe('HTTP hardening', () => {
  let ctx;
  before(async () => {
    ctx = await startServer({
      appOptions: {
        basicAuthOptions: { limiter: createFailedAuthLimiter({ maxFailures: 3, windowMs: 60_000 }) },
        bodyLimit: '1kb',
      },
    });
  });
  after(async () => {
    await ctx.close();
  });

  test('docs are public, data is not; request id is echoed; helmet headers present; unknown routes are JSON 404', async () => {
    const docs = await fetch(`${ctx.baseUrl}/api/docs/`);
    assert.equal(docs.status, 200);
    assert.match(await docs.text(), /swagger-ui/);
    const spec = await (await fetch(`${ctx.baseUrl}/api/openapi.json`)).json();
    assert.equal(spec.openapi, '3.0.3');
    for (const path of ['/api/stock', '/api/ledger', '/api/events', '/api/metrics/summary', '/api/stream', '/api/sales/{saleId}']) {
      assert.ok(spec.paths[path], `spec documents ${path}`);
    }

    const unauth = await fetch(`${ctx.baseUrl}/api/metrics/summary`);
    assert.equal(unauth.status, 401);
    assert.equal((await unauth.json()).code, 'UNAUTHORIZED');

    const res = await ctx.api('/api/stock', { headers: { 'X-Request-Id': 'abc-123' } });
    assert.equal(res.headers.get('x-request-id'), 'abc-123');
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('x-powered-by'), null);
    const generated = await ctx.api('/api/stock', { headers: { 'X-Request-Id': 'bad id with spaces' } });
    assert.match(generated.headers.get('x-request-id'), /^[0-9a-f-]{36}$/);

    const notFound = await ctx.api('/api/nope');
    assert.equal(notFound.status, 404);
    assert.equal((await notFound.json()).code, 'NOT_FOUND');
  });

  test('request bodies over the limit are rejected with 413', async () => {
    const res = await ctx.api('/api/events', { method: 'POST', body: { pad: 'x'.repeat(5000) } });
    assert.equal(res.status, 413);
    assert.equal((await res.json()).code, 'PAYLOAD_TOO_LARGE');
  });

  test('repeated failed logins are rate limited (429) even with correct credentials afterwards', async () => {
    const bad = `Basic ${Buffer.from(`${USER}:wrong`).toString('base64')}`;
    for (let i = 0; i < 3; i += 1) {
      assert.equal((await ctx.api('/api/stock', { headers: { Authorization: bad } })).status, 401);
    }
    const blocked = await ctx.api('/api/stock');
    assert.equal(blocked.status, 429);
    assert.equal((await blocked.json()).code, 'TOO_MANY_AUTH_FAILURES');
    assert.ok(Number(blocked.headers.get('retry-after')) > 0);
  });
});

describe('health and resilience', () => {
  test('/health does not leak raw database error text', async () => {
    const app = createApp({
      dbHealthCheck: async () => {
        throw new Error('password authentication failed for user "secret_user" at 10.0.0.5');
      },
    });
    const server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    try {
      const res = await fetch(`http://127.0.0.1:${server.address().port}/health`);
      assert.equal(res.status, 503);
      const text = await res.text();
      assert.doesNotMatch(text, /secret_user|10\.0\.0\.5|password/);
      assert.equal(JSON.parse(text).database, 'disconnected');
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  test('kafka handler dead-letters poison messages and retries transient failures with a cap', async () => {
    const ctx = await createMemoryContext();
    const noWait = async () => {};

    let calls = 0;
    const flaky = {
      ingestInventoryEvent: async (...args) => {
        calls += 1;
        if (calls < 3) throw Object.assign(new Error('connection reset'), { code: 'ECONNRESET' });
        return ctx.ingestionService.ingestInventoryEvent(...args);
      },
    };
    const handler = createKafkaMessageHandler(flaky, { rejectedEvents: ctx.rejectedEventsService, maxAttempts: 5, wait: noWait });
    const message = (offset, value) => ({ topic: 't', partition: 0, message: { offset, value: Buffer.from(value) } });

    const ok = await handler(message('1', JSON.stringify(purchase())));
    assert.equal(ok.status, 'processed');
    assert.equal(calls, 3);

    const alwaysFails = createKafkaMessageHandler(
      { ingestInventoryEvent: async () => { throw new Error('db timeout'); } },
      { rejectedEvents: ctx.rejectedEventsService, maxAttempts: 3, wait: noWait }
    );
    const dead = await alwaysFails(message('2', JSON.stringify(purchase())));
    assert.equal(dead.status, 'dead_lettered');

    const empty = await handler(message('3', ''));
    assert.equal(empty.status, 'rejected');
    const tooBig = await handler(message('4', JSON.stringify(purchase({ unit_price: '1e400' }))));
    assert.equal(tooBig.reason, 'VALUE_OUT_OF_RANGE');

    const list = await ctx.rejectedEventsService.list();
    assert.deepEqual(
      list.events.map((e) => [e.source, e.error_code, e.kafka.offset]),
      [
        ['kafka', 'VALUE_OUT_OF_RANGE', '4'],
        ['kafka', 'EMPTY_MESSAGE', '3'],
        ['kafka', 'PROCESSING_FAILED', '2'],
      ]
    );

    // If even the dead-letter write fails, the error propagates so the offset is not committed.
    const brokenDlq = createKafkaMessageHandler(ctx.ingestionService, {
      rejectedEvents: { record: async () => { throw new Error('db down'); } },
    });
    await assert.rejects(() => brokenDlq(message('5', '{bad')), /db down/);
  });
});

describe('infrastructure units', () => {
  test('production refuses to start without explicit Basic Auth credentials', () => {
    assert.throws(() => resolveBasicAuthCredentials({ nodeEnv: 'production', user: '', pass: undefined }), /BASIC_AUTH/);
    assert.deepEqual(resolveBasicAuthCredentials({ nodeEnv: 'production', user: 'a', pass: 'b' }), {
      user: 'a',
      pass: 'b',
      usingDefaults: false,
    });
    assert.equal(resolveBasicAuthCredentials({ nodeEnv: 'development', user: '', pass: '' }).usingDefaults, true);
  });

  test('money parser bounds pathological input without expanding it', () => {
    assert.throws(() => toScaledAmount('1e999999999'), RangeError);
    assert.throws(() => toScaledAmount('9'.repeat(100)), RangeError);
    assert.equal(formatScaledAmount(toScaledAmount('1.5e3')), '1500.0000');
  });

  test('withTransaction surfaces the original error and discards a client whose ROLLBACK failed', async () => {
    const released = [];
    const fakePool = {
      connect: async () => ({
        query: async (sql) => {
          if (sql === 'ROLLBACK') throw new Error('connection terminated');
        },
        release: (err) => released.push(err),
      }),
    };
    await assert.rejects(
      () => withTransaction(async () => { throw new Error('original failure'); }, fakePool),
      /original failure/
    );
    assert.equal(released.length, 1);
    assert.match(released[0].message, /connection terminated/);

    const healthyPool = {
      connect: async () => ({ query: async () => ({ rows: [] }), release: (err) => released.push(err) }),
    };
    assert.equal(await withTransaction(async () => 42, healthyPool), 42);
    assert.equal(released[1], undefined);
  });

  test('schema init takes a transaction-scoped advisory lock before running DDL', async () => {
    const statements = [];
    const fakeClient = {
      query: async (sql, params) => {
        statements.push([sql, params]);
        if (/information_schema/.test(sql)) {
          return { rows: ['products', 'inventory_batches', 'sales', 'sale_batch_allocations', 'ledger_events', 'rejected_events'].map((table_name) => ({ table_name })) };
        }
        return { rows: [] };
      },
    };
    const result = await initDatabase({ transaction: (cb) => cb(fakeClient) });
    assert.equal(result.ok, true);
    assert.deepEqual(statements[0], ['SELECT pg_advisory_xact_lock($1)', [SCHEMA_ADVISORY_LOCK_KEY]]);
    assert.match(statements[1][0], /CREATE TABLE IF NOT EXISTS products/);
  });
});
