import { Router } from 'express';
import { env } from '../config/env.js';
import { InsufficientStockError, ValidationError } from '../errors/inventoryErrors.js';
import { publishEventsToKafka } from '../kafka/client.js';
import * as defaultFifoService from '../services/fifoService.js';
import {
  createEventIngestionService,
  generateSimulationEvents,
} from '../services/eventIngestionService.js';
import { formatScaledAmount, scaledToNumber, toScaledAmount } from '../utils/money.js';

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
    formatted.allocations = allocations.map(formatAllocation);
  }

  return formatted;
}

/**
 * Creates the Express router for inventory stock, ledger, ingestion, and simulation endpoints.
 */
export function createInventoryRouter({
  fifoService = defaultFifoService,
  ingestionService = createEventIngestionService(fifoService),
  kafkaPublisher = publishEventsToKafka,
  isKafkaEnabled = () => env.kafkaEnabled && env.kafkaBrokers.length > 0,
  kafkaTopic = env.kafkaTopic,
} = {}) {
  const router = Router();

  /**
   * GET /api/stock
   * Returns Product Stock Overview with current quantities, total FIFO inventory cost, and avg unit cost.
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
   * Returns chronological purchase & FIFO sale ledger entries, including batch allocations for sales.
   */
  router.get('/ledger', async (req, res, next) => {
    try {
      const productId = req.query.product_id ? String(req.query.product_id) : null;
      const eventType = req.query.event_type ? String(req.query.event_type) : null;
      const limit = req.query.limit !== undefined ? Number(req.query.limit) : 100;
      const offset = req.query.offset !== undefined ? Number(req.query.offset) : 0;
      const order = req.query.order ? String(req.query.order) : 'DESC';

      const entries = await fifoService.getLedgerEvents({
        productId,
        eventType,
        limit,
        offset,
        order,
      });

      const saleIds = entries
        .filter((e) => e.eventType === 'sale' && e.saleId !== null)
        .map((e) => e.saleId);

      const allocationsMap = await fifoService.getAllocationsBySaleIds(saleIds);

      const formatted = entries.map((entry) =>
        formatLedgerEntry(
          entry,
          entry.saleId ? allocationsMap.get(entry.saleId) || [] : []
        )
      );

      return res.json({
        events: formatted,
        count: formatted.length,
      });
    } catch (error) {
      return next(error);
    }
  });

  /**
   * POST /api/events
   * Direct event ingestion endpoint (useful for testing or HTTP producer fallback).
   */
  router.post('/events', async (req, res, next) => {
    try {
      const result = await ingestionService.ingestInventoryEvent(req.body);
      const statusCode = result.alreadyProcessed ? 200 : 201;
      return res.status(statusCode).json({
        status: result.alreadyProcessed ? 'duplicate' : 'processed',
        already_processed: result.alreadyProcessed,
        event_type: result.eventType,
        result,
      });
    } catch (error) {
      return next(error);
    }
  });

  async function ingestEventsBatch(events) {
    const results = [];
    for (const event of events) {
      const ingested = await ingestionService.ingestInventoryEvent(event);
      results.push(ingested);
    }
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
          console.warn(
            `[api/simulate] Kafka publish failed (${kafkaErr.message}); falling back to direct FIFO ingestion.`
          );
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

  /**
   * Router-level error mapping for domain and validation errors.
   */
  router.use((error, _req, res, _next) => {
    if (error instanceof ValidationError) {
      return res.status(error.statusCode).json({
        error: error.message,
        code: error.code,
        details: error.details,
      });
    }

    if (error instanceof InsufficientStockError) {
      return res.status(error.statusCode).json({
        error: error.message,
        code: error.code,
        product_id: error.productId,
        requested_quantity: error.requestedQuantity,
        available_quantity: error.availableQuantity,
      });
    }

    console.error('[api] Unhandled error:', error);
    return res.status(500).json({
      error: 'Internal server error',
    });
  });

  return router;
}

