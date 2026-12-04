/**
 * OpenAPI 3.0 description of the FifoFlow HTTP API, served at GET /api/openapi.json and
 * rendered by Swagger UI at GET /api/docs.
 */
const money = { type: 'number', description: 'Monetary amount, exact to 4 decimal places', example: 12.5 };
const nullableMoney = { ...money, nullable: true };
const isoDate = { type: 'string', format: 'date-time' };

const errorResponse = (description) => ({
  description,
  content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
});

const json = (schemaRef, description = 'OK') => ({
  description,
  content: { 'application/json': { schema: { $ref: `#/components/schemas/${schemaRef}` } } },
});

const authErrors = {
  401: errorResponse('Missing or invalid Basic credentials (code UNAUTHORIZED)'),
  429: errorResponse('Too many failed authentication attempts (code TOO_MANY_AUTH_FAILURES)'),
  503: errorResponse('Database schema not ready (code DB_SCHEMA_NOT_READY)'),
};

export const openApiSpec = {
  openapi: '3.0.3',
  info: {
    title: 'FifoFlow API',
    version: '1.1.0',
    description:
      'Event-driven FIFO inventory costing. Purchases create cost batches; sales consume the oldest ' +
      'eligible batches (event_timestamp <= sale timestamp) and record exact per-batch allocations. ' +
      'All /api/* data endpoints require HTTP Basic auth. Every error body is `{ error, code, details? }`.',
  },
  servers: [{ url: '/' }],
  security: [{ basicAuth: [] }],
  tags: [
    { name: 'Health' },
    { name: 'Inventory' },
    { name: 'Ingestion' },
    { name: 'Analytics' },
    { name: 'Realtime' },
  ],
  components: {
    securitySchemes: { basicAuth: { type: 'http', scheme: 'basic' } },
    parameters: {
      RequestId: {
        name: 'X-Request-Id',
        in: 'header',
        required: false,
        description: 'Optional correlation id (echoed back; generated when absent)',
        schema: { type: 'string', maxLength: 128 },
      },
    },
    schemas: {
      Error: {
        type: 'object',
        required: ['error', 'code'],
        properties: {
          error: { type: 'string' },
          code: {
            type: 'string',
            example: 'VALIDATION_ERROR',
            description:
              'VALIDATION_ERROR | VALUE_OUT_OF_RANGE | INVALID_JSON | PAYLOAD_TOO_LARGE | INSUFFICIENT_STOCK | ' +
              'IDEMPOTENCY_CONFLICT | PRODUCT_NOT_FOUND | SALE_NOT_FOUND | NOT_FOUND | UNAUTHORIZED | ' +
              'TOO_MANY_AUTH_FAILURES | DB_SCHEMA_NOT_READY | INTERNAL_ERROR',
          },
          details: { type: 'object', additionalProperties: true },
        },
      },
      InventoryEvent: {
        type: 'object',
        required: ['event_type', 'product_id', 'quantity'],
        properties: {
          event_id: { type: 'string', maxLength: 128, description: 'Idempotency key (or use the Idempotency-Key header)' },
          event_type: { type: 'string', enum: ['purchase', 'sale'] },
          product_id: { type: 'string', maxLength: 64, example: 'PRD001' },
          product_name: { type: 'string', maxLength: 255, description: 'Purchases only' },
          quantity: { type: 'integer', minimum: 1, maximum: 2147483647 },
          unit_price: {
            ...money,
            minimum: 0,
            maximum: 9999999999.9999,
            description:
              'Purchase: cost per unit (required). Sale: optional selling price per unit (enables revenue/profit).',
          },
          timestamp: { ...isoDate, description: 'Event time; defaults to now. Drives FIFO order.' },
        },
        example: {
          event_id: 'evt-1001',
          event_type: 'purchase',
          product_id: 'PRD001',
          product_name: 'Wireless Barcode Scanner',
          quantity: 20,
          unit_price: 45,
          timestamp: '2026-12-01T10:00:00Z',
        },
      },
      EventResult: {
        type: 'object',
        properties: {
          status: { type: 'string', enum: ['processed', 'duplicate'] },
          duplicate: { type: 'boolean' },
          already_processed: { type: 'boolean' },
          event_type: { type: 'string', enum: ['purchase', 'sale'] },
          result: {
            type: 'object',
            description: 'Created batch (purchase) or sale + allocations (sale), plus the ledger event',
            additionalProperties: true,
          },
        },
      },
      StockItem: {
        type: 'object',
        properties: {
          product_id: { type: 'string' },
          product_name: { type: 'string' },
          current_quantity: { type: 'integer' },
          total_inventory_cost: money,
          average_cost_per_unit: money,
          active_batch_count: { type: 'integer' },
          created_at: isoDate,
        },
      },
      StockResponse: {
        type: 'object',
        properties: {
          products: { type: 'array', items: { $ref: '#/components/schemas/StockItem' } },
          summary: {
            type: 'object',
            properties: {
              total_products: { type: 'integer' },
              total_units: { type: 'integer' },
              total_inventory_cost: money,
            },
          },
        },
      },
      Allocation: {
        type: 'object',
        properties: {
          id: { type: 'integer' },
          batch_id: { type: 'integer' },
          quantity_used: { type: 'integer' },
          unit_price: money,
          line_cost: money,
        },
      },
      LedgerEvent: {
        type: 'object',
        properties: {
          id: { type: 'integer' },
          event_type: { type: 'string', enum: ['purchase', 'sale'] },
          product_id: { type: 'string' },
          product_name: { type: 'string', nullable: true },
          quantity: { type: 'integer' },
          unit_cost: { ...money, description: 'Purchase cost, or average FIFO cost per unit for sales' },
          total_cost: { ...money, description: 'Purchase value, or FIFO COGS for sales' },
          batch_id: { type: 'integer', nullable: true },
          sale_id: { type: 'integer', nullable: true },
          event_id: { type: 'string', nullable: true },
          event_timestamp: isoDate,
          created_at: isoDate,
          sale_unit_price: { ...nullableMoney, description: 'Sales only' },
          revenue: { ...nullableMoney, description: 'Sales only' },
          gross_profit: { ...nullableMoney, description: 'Sales only: revenue - total_cost' },
          allocations: { type: 'array', items: { $ref: '#/components/schemas/Allocation' }, description: 'Sales only' },
        },
      },
      LedgerResponse: {
        type: 'object',
        properties: {
          events: { type: 'array', items: { $ref: '#/components/schemas/LedgerEvent' } },
          count: { type: 'integer' },
          next_cursor: { type: 'integer', nullable: true, description: 'Pass as before_id to fetch the next page' },
        },
      },
      BatchesResponse: {
        type: 'object',
        properties: {
          product_id: { type: 'string' },
          product_name: { type: 'string' },
          batches: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: { type: 'integer' },
                event_id: { type: 'string', nullable: true },
                initial_quantity: { type: 'integer' },
                remaining_quantity: { type: 'integer' },
                unit_price: money,
                event_timestamp: isoDate,
                status: { type: 'string', enum: ['active', 'depleted'] },
              },
            },
          },
        },
      },
      SaleDetail: {
        type: 'object',
        properties: {
          sale: {
            type: 'object',
            properties: {
              id: { type: 'integer' },
              event_id: { type: 'string', nullable: true },
              product_id: { type: 'string' },
              product_name: { type: 'string', nullable: true },
              quantity_sold: { type: 'integer' },
              total_fifo_cost: money,
              avg_unit_cost: money,
              sale_unit_price: nullableMoney,
              revenue: nullableMoney,
              gross_profit: nullableMoney,
              event_timestamp: isoDate,
            },
          },
          allocations: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                batch_id: { type: 'integer' },
                batch_event_timestamp: isoDate,
                quantity_used: { type: 'integer' },
                unit_price: money,
                line_cost: money,
              },
            },
          },
        },
      },
      MetricsSummary: {
        type: 'object',
        properties: {
          products: { type: 'integer' },
          purchases_count: { type: 'integer' },
          sales_count: { type: 'integer' },
          units_purchased: { type: 'integer' },
          units_sold: { type: 'integer' },
          units_on_hand: { type: 'integer' },
          purchase_value: money,
          cogs: money,
          revenue: money,
          gross_profit: { ...money, description: 'Revenue minus COGS of priced sales' },
          gross_margin_pct: { type: 'number', nullable: true },
          inventory_value: money,
          rejected_events_count: { type: 'integer' },
          last_event_at: { ...isoDate, nullable: true },
        },
      },
      Timeseries: {
        type: 'object',
        properties: {
          points: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                ledger_id: { type: 'integer' },
                event_timestamp: isoDate,
                event_type: { type: 'string', enum: ['purchase', 'sale'] },
                product_id: { type: 'string' },
                inventory_value: money,
                units_on_hand: { type: 'integer' },
                cumulative_cogs: money,
                cumulative_revenue: money,
              },
            },
          },
        },
      },
      RejectedEvents: {
        type: 'object',
        properties: {
          events: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: { type: 'integer' },
                source: { type: 'string', enum: ['http', 'kafka'] },
                event_id: { type: 'string', nullable: true },
                product_id: { type: 'string', nullable: true },
                payload: { oneOf: [{ type: 'object' }, { type: 'string' }], nullable: true },
                error_code: { type: 'string' },
                error_message: { type: 'string' },
                created_at: isoDate,
                kafka: {
                  type: 'object',
                  properties: { topic: { type: 'string' }, partition: { type: 'integer' }, offset: { type: 'string' } },
                },
              },
            },
          },
          count: { type: 'integer', description: 'Rows returned' },
          total: { type: 'integer', description: 'Total rejected events stored' },
        },
      },
    },
  },
  paths: {
    '/health': {
      get: {
        tags: ['Health'],
        summary: 'Liveness/readiness (public)',
        security: [],
        responses: {
          200: { description: 'Healthy' },
          503: { description: 'Database or schema unavailable (no internal error details are exposed)' },
        },
      },
    },
    '/api/stock': {
      get: {
        tags: ['Inventory'],
        summary: 'Stock overview per product (aggregated in SQL)',
        parameters: [
          { $ref: '#/components/parameters/RequestId' },
          { name: 'product_id', in: 'query', schema: { type: 'string' } },
        ],
        responses: { 200: json('StockResponse'), ...authErrors },
      },
    },
    '/api/ledger': {
      get: {
        tags: ['Inventory'],
        summary: 'Purchase/sale ledger with FIFO allocations',
        parameters: [
          { name: 'product_id', in: 'query', schema: { type: 'string' } },
          { name: 'event_type', in: 'query', schema: { type: 'string', enum: ['purchase', 'sale'] } },
          { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 500, default: 100 } },
          { name: 'offset', in: 'query', schema: { type: 'integer', minimum: 0, default: 0 }, description: 'Ignored when before_id is set' },
          { name: 'order', in: 'query', schema: { type: 'string', enum: ['ASC', 'DESC'], default: 'DESC' } },
          { name: 'before_id', in: 'query', schema: { type: 'integer' }, description: 'Keyset cursor: continue after this ledger id (use next_cursor)' },
        ],
        responses: { 200: json('LedgerResponse'), 400: errorResponse('Invalid filter'), ...authErrors },
      },
    },
    '/api/products/{productId}/batches': {
      get: {
        tags: ['Inventory'],
        summary: 'All batches of a product in FIFO order (oldest first, including depleted)',
        parameters: [{ name: 'productId', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: json('BatchesResponse'), 404: errorResponse('PRODUCT_NOT_FOUND'), ...authErrors },
      },
    },
    '/api/sales/{saleId}': {
      get: {
        tags: ['Inventory'],
        summary: 'Sale detail with consumed batches',
        parameters: [{ name: 'saleId', in: 'path', required: true, schema: { type: 'integer' } }],
        responses: { 200: json('SaleDetail'), 404: errorResponse('SALE_NOT_FOUND'), ...authErrors },
      },
    },
    '/api/events': {
      post: {
        tags: ['Ingestion'],
        summary: 'Ingest a purchase or sale event (idempotent)',
        description:
          'Replaying an event_id with the same payload returns 200 with `duplicate: true`. Reusing it with a ' +
          'different payload returns 409 IDEMPOTENCY_CONFLICT. Rejected events are stored in the dead-letter list.',
        parameters: [
          {
            name: 'Idempotency-Key',
            in: 'header',
            required: false,
            schema: { type: 'string', maxLength: 128 },
            description: 'Used as event_id when the body has none',
          },
        ],
        requestBody: {
          required: true,
          content: { 'application/json': { schema: { $ref: '#/components/schemas/InventoryEvent' } } },
        },
        responses: {
          201: json('EventResult', 'Processed'),
          200: json('EventResult', 'Duplicate replay (same payload)'),
          400: errorResponse('VALIDATION_ERROR | VALUE_OUT_OF_RANGE | INVALID_JSON'),
          409: errorResponse('INSUFFICIENT_STOCK | IDEMPOTENCY_CONFLICT'),
          413: errorResponse('PAYLOAD_TOO_LARGE'),
          ...authErrors,
        },
      },
    },
    '/api/simulate': {
      post: {
        tags: ['Ingestion'],
        summary: 'Generate 5-10 realistic events (via Kafka when enabled, else direct)',
        requestBody: {
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  count: { type: 'integer', minimum: 5, maximum: 10, default: 8 },
                  direct: { type: 'boolean', description: 'Bypass Kafka' },
                },
              },
            },
          },
        },
        responses: {
          201: { description: 'Processed directly (mode direct | direct_fallback)' },
          202: { description: 'Queued to Kafka (mode kafka)' },
          ...authErrors,
        },
      },
    },
    '/api/metrics/summary': {
      get: { tags: ['Analytics'], summary: 'Portfolio KPIs', responses: { 200: json('MetricsSummary'), ...authErrors } },
    },
    '/api/metrics/timeseries': {
      get: {
        tags: ['Analytics'],
        summary: 'Running totals after each ledger event (chronological)',
        parameters: [{ name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 1000, default: 200 } }],
        responses: { 200: json('Timeseries'), ...authErrors },
      },
    },
    '/api/rejected-events': {
      get: {
        tags: ['Analytics'],
        summary: 'Dead-letter list of rejected HTTP/Kafka events (newest first)',
        parameters: [{ name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 500, default: 50 } }],
        responses: { 200: json('RejectedEvents'), ...authErrors },
      },
    },
    '/api/stream': {
      get: {
        tags: ['Realtime'],
        summary: 'Server-Sent Events stream of inventory changes',
        description:
          'Emits `event: ready` on connect, `event: inventory` with `{type, product_id, at}` after each committed ' +
          'change (type: purchase | sale | simulation | rejected), and a `: ping` comment every 25s.',
        responses: {
          200: { description: 'text/event-stream', content: { 'text/event-stream': { schema: { type: 'string' } } } },
          ...authErrors,
        },
      },
    },
  },
};
