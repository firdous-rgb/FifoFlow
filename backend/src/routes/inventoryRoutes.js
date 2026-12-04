import { Router } from 'express';
import { env } from '../config/env.js';
import { NotFoundError, ValidationError, isDomainError, toDomainError } from '../errors/inventoryErrors.js';
import { inventoryEventBus } from '../events/inventoryEventBus.js';
import { publishEventsToKafka } from '../kafka/client.js';
import * as defaultFifoService from '../services/fifoService.js';
import {
  createEventIngestionService,
  generateSimulationEvents,
} from '../services/eventIngestionService.js';
import { rejectedEventsService as defaultRejectedEvents } from '../services/rejectedEventsService.js';
import { formatScaledAmount, scaledToNumber, toScaledAmount } from '../utils/money.js';

const SSE_PING_INTERVAL_MS = 25_000;
const MAX_SSE_CLIENTS = 200;

function formatStockItem(item) {
  return {
    product_id: item.productId,
    product_name: item.productName,
    current_quantity: item.currentQuantity,
    total_inventory_cost: item.totalInventoryCost,
    average_cost_per_unit: item.averageCostPerUnit,
    active_batch_count: item.activeBatchCount,
    created_at: item.createdAt,
  };
}

function formatAllocation(alloc) {
  return {
    id: alloc.id,
    batch_id: alloc.batchId,
    quantity_used: alloc.quantityUsed,
    unit_price: alloc.unitPrice,
    line_cost: alloc.lineCost,
  };
}

function formatLedgerEntry(entry, allocations = []) {
  const formatted = {
    id: entry.id,
    event_type: entry.eventType,
    product_id: entry.productId,
    product_name: entry.productName ?? null,
    quantity: entry.quantity,
    unit_cost: entry.unitCost,
    total_cost: entry.totalCost,
    batch_id: entry.batchId,
    sale_id: entry.saleId,
    event_id: entry.eventId,
    event_timestamp: entry.eventTimestamp,
    created_at: entry.createdAt,
  };

  if (entry.eventType === 'sale') {
    formatted.sale_unit_price = entry.saleUnitPrice ?? null;
    formatted.revenue = entry.revenue ?? null;
    formatted.gross_profit = entry.grossProfit ?? null;
    formatted.allocations = allocations.map(formatAllocation);
  }

  return formatted;
}

function readIdempotencyKey(req) {
  const header = req.get('Idempotency-Key');
  if (header === undefined) return null;
  const key = header.trim();
  if (!key || key.length > 128) {
    throw new ValidationError('Idempotency-Key header must be 1-128 characters', {
      field: 'Idempotency-Key',
    });
  }
  return key;
}

/**
 * Creates the Express router for inventory stock, ledger, ingestion, analytics and simulation endpoints.
 */
export function createInventoryRouter({
  fifoService = defaultFifoService,
  ingestionService = createEventIngestionService(fifoService),
  rejectedEventsService = defaultRejectedEvents,
  eventBus = inventoryEventBus,
  kafkaPublisher = publishEventsToKafka,
  isKafkaEnabled = () => env.kafkaEnabled && env.kafkaBrokers.length > 0,
  kafkaTopic = env.kafkaTopic,
  ssePingIntervalMs = SSE_PING_INTERVAL_MS,
} = {}) {
  const router = Router();

  /**
   * GET /api/stock
   * Product Stock Overview with current quantities, total FIFO inventory cost, and avg unit cost.
   */
  router.get('/stock', async (req, res, next) => {
    try {
      const productId = req.query.product_id ? String(req.query.product_id) : null;
      const result = await fifoService.getProductStockOverview(productId);

      const items = productId ? (result ? [result] : []) : result;
      const formattedItems = items.map(formatStockItem);

      let totalUnits = 0;
      let totalValueScaled = 0n;
      for (const item of items) {
        totalUnits += item.currentQuantity;
        totalValueScaled += toScaledAmount(item.totalInventoryCost);
      }

      return res.json({
        products: formattedItems,
        summary: {
          total_products: formattedItems.length,
          total_units: totalUnits,
          total_inventory_cost: scaledToNumber(toScaledAmount(formatScaledAmount(totalValueScaled))),
        },
      });
    } catch (error) {
      return next(error);
    }
  });

  /**
   * GET /api/ledger
   * Purchase & FIFO sale ledger entries (newest first), with batch allocations for sales.
   * Supports offset pagination (legacy) and keyset pagination via before_id / next_cursor.
   */
  router.get('/ledger', async (req, res, next) => {
    try {
      const page = await fifoService.getLedgerPage({
        productId: req.query.product_id ? String(req.query.product_id) : null,
        eventType: req.query.event_type ? String(req.query.event_type) : null,
        limit: req.query.limit !== undefined ? Number(req.query.limit) : 100,
        offset: req.query.offset !== undefined ? Number(req.query.offset) : 0,
        order: req.query.order ? String(req.query.order) : 'DESC',
        beforeId: req.query.before_id !== undefined ? String(req.query.before_id) : null,
      });

      const saleIds = page.events
        .filter((e) => e.eventType === 'sale' && e.saleId !== null)
        .map((e) => e.saleId);
      const allocationsMap = await fifoService.getAllocationsBySaleIds(saleIds);

      const formatted = page.events.map((entry) =>
        formatLedgerEntry(entry, entry.saleId ? allocationsMap.get(entry.saleId) || [] : [])
      );

      return res.json({
        events: formatted,
        count: formatted.length,
        next_cursor: page.nextCursor,
      });
    } catch (error) {
      return next(error);
    }
  });

  /**
   * GET /api/products/:productId/batches
   * All batches of a product (including depleted) in FIFO consumption order.
   */
  router.get('/products/:productId/batches', async (req, res, next) => {
    try {
      const product = await fifoService.getProduct(req.params.productId);
      if (!product) {
        throw new NotFoundError(`Product "${req.params.productId}" not found`, 'PRODUCT_NOT_FOUND');
      }
      const batches = await fifoService.getProductBatches(product.productId, { includeEmpty: true });
      return res.json({
        product_id: product.productId,
        product_name: product.productName,
        batches: batches.map((b) => ({
          id: b.id,
          event_id: b.eventId ?? null,
          initial_quantity: b.initialQuantity,
          remaining_quantity: b.remainingQuantity,
          unit_price: b.unitPrice,
          event_timestamp: b.eventTimestamp,
          status: b.remainingQuantity > 0 ? 'active' : 'depleted',
        })),
      });
    } catch (error) {
      return next(error);
    }
  });

  /**
   * GET /api/sales/:saleId
   * Sale header with revenue/profit and the exact batches it consumed.
   */
  router.get('/sales/:saleId', async (req, res, next) => {
    try {
      if (!/^\d{1,15}$/.test(req.params.saleId) || Number(req.params.saleId) <= 0) {
        throw new NotFoundError(`Sale "${req.params.saleId}" not found`, 'SALE_NOT_FOUND');
      }
      const detail = await fifoService.getSaleDetail(req.params.saleId);
      if (!detail) {
        throw new NotFoundError(`Sale "${req.params.saleId}" not found`, 'SALE_NOT_FOUND');
      }
      return res.json(detail);
    } catch (error) {
      return next(error);
    }
  });

  /**
   * GET /api/metrics/summary
   */
  router.get('/metrics/summary', async (_req, res, next) => {
    try {
      return res.json(await fifoService.getMetricsSummary());
    } catch (error) {
      return next(error);
    }
  });

  /**
   * GET /api/metrics/timeseries?limit=200
   */
  router.get('/metrics/timeseries', async (req, res, next) => {
    try {
      return res.json(await fifoService.getMetricsTimeseries({ limit: req.query.limit ?? 200 }));
    } catch (error) {
      return next(error);
    }
  });

  /**
   * GET /api/rejected-events?limit=50
   */
  router.get('/rejected-events', async (req, res, next) => {
    try {
      return res.json(await rejectedEventsService.list({ limit: req.query.limit ?? 50 }));
    } catch (error) {
      return next(error);
    }
  });

  /**
   * GET /api/stream — Server-Sent Events notifying clients after each committed change.
   */
  let sseClients = 0;
  router.get('/stream', (req, res) => {
    if (sseClients >= MAX_SSE_CLIENTS) {
      return res.status(503).json({ error: 'Too many open event streams', code: 'STREAM_CAPACITY' });
    }
    sseClients += 1;

    res.status(200);
    res.set({
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no', // disable nginx response buffering
    });
    res.flushHeaders();
    req.socket.setTimeout(0);

    const write = (chunk) => {
      if (!res.writableEnded) res.write(chunk);
    };
    write('retry: 5000\n');
    write(`event: ready\ndata: ${JSON.stringify({ at: new Date().toISOString() })}\n\n`);

    const unsubscribe = eventBus.subscribe((change) => {
      write(`event: inventory\ndata: ${JSON.stringify(change)}\n\n`);
    });
    const ping = setInterval(() => write(': ping\n\n'), ssePingIntervalMs);
    ping.unref?.();

    let closed = false;
    const cleanup = () => {
      if (closed) return;
      closed = true;
      sseClients -= 1;
      clearInterval(ping);
      unsubscribe();
    };
    req.on('close', cleanup);
    res.on('close', cleanup);
    return undefined;
  });

  /**
   * POST /api/events
   * Direct event ingestion endpoint (HTTP producer). Honours the Idempotency-Key header.
   */
  router.post('/events', async (req, res, next) => {
    try {
      let payload = req.body;
      const idempotencyKey = readIdempotencyKey(req);
      if (
        idempotencyKey &&
        payload &&
        typeof payload === 'object' &&
        !Array.isArray(payload) &&
        (payload.event_id === undefined || payload.event_id === null) &&
        (payload.eventId === undefined || payload.eventId === null)
      ) {
        payload = { ...payload, event_id: idempotencyKey };
      }

      const result = await ingestionService.ingestInventoryEvent(payload);
      const statusCode = result.alreadyProcessed ? 200 : 201;
      return res.status(statusCode).json({
        status: result.alreadyProcessed ? 'duplicate' : 'processed',
        duplicate: result.alreadyProcessed,
        already_processed: result.alreadyProcessed,
        event_type: result.eventType,
        result,
      });
    } catch (rawError) {
      const error = toDomainError(rawError);
      // Idempotency conflicts are client retries gone wrong, not inventory events to inspect.
      if (isDomainError(error) && error.code !== 'IDEMPOTENCY_CONFLICT') {
        await rejectedEventsService.record({
          source: 'http',
          payload: req.body ?? null,
          errorCode: error.code,
          errorMessage: error.message,
        });
      }
      return next(error);
    }
  });

  async function ingestEventsBatch(events) {
    const results = [];
    for (const event of events) {
      results.push(await ingestionService.ingestInventoryEvent(event, { notify: false }));
    }
    eventBus.publish({ type: 'simulation', productId: null });
    return results;
  }

  /**
   * POST /api/simulate (and /api/events/simulate)
   * Pushes 5-10 realistic purchase & sale events via Kafka (if enabled) or direct FIFO pipeline.
   */
  async function handleSimulate(req, res, next) {
    try {
      const count = req.body?.count ?? 8;
      const forceDirect = req.body?.direct === true;
      const events = generateSimulationEvents({ count });

      if (!forceDirect && isKafkaEnabled()) {
        try {
          await kafkaPublisher(events, { topic: kafkaTopic });
          return res.status(202).json({
            status: 'queued',
            mode: 'kafka',
            topic: kafkaTopic,
            count: events.length,
            events,
          });
        } catch (kafkaErr) {
          req.log?.warn({ err: { message: kafkaErr.message } }, 'Kafka publish failed; falling back to direct ingestion');
          const results = await ingestEventsBatch(events);
          return res.status(201).json({
            status: 'processed',
            mode: 'direct_fallback',
            warning: `Kafka unavailable (${kafkaErr.message}); ingested directly into FIFO engine.`,
            count: results.length,
            events,
          });
        }
      }

      const results = await ingestEventsBatch(events);
      return res.status(201).json({
        status: 'processed',
        mode: 'direct',
        count: results.length,
        events,
      });
    } catch (error) {
      return next(error);
    }
  }

  router.post('/simulate', handleSimulate);
  router.post('/events/simulate', handleSimulate);

  return router;
}
