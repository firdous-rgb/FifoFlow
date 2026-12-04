import crypto from 'node:crypto';
import * as defaultFifoService from './fifoService.js';
import { ValidationError } from '../errors/inventoryErrors.js';
import { inventoryEventBus } from '../events/inventoryEventBus.js';

/** Random selling price = latest purchase cost of the SKU plus a 15-40% markup, 2 dp. */
function withMarkup(cost, random = Math.random) {
  const markup = 1.15 + random() * 0.25;
  return Math.round(cost * markup * 100) / 100;
}

/**
 * Generates 5 to 10 realistic chronological purchase and FIFO sale events.
 * Every prefix of length 5..10 guarantees purchases precede sales with sufficient stock.
 */
export function generateSimulationEvents({
  count = 8,
  runId = crypto.randomUUID().slice(0, 8),
  random = Math.random,
} = {}) {
  const clampedCount = Math.min(Math.max(Number.parseInt(count, 10) || 8, 5), 10);
  const baseMs = Date.now();

  const template = [
    {
      product_id: 'PRD001',
      product_name: 'Wireless Barcode Scanner',
      event_type: 'purchase',
      quantity: 20,
      unit_price: 45.0,
    },
    {
      product_id: 'PRD002',
      product_name: 'Thermal Label Roll',
      event_type: 'purchase',
      quantity: 50,
      unit_price: 6.5,
    },
    {
      product_id: 'PRD001',
      product_name: 'Wireless Barcode Scanner',
      event_type: 'purchase',
      quantity: 15,
      unit_price: 52.0,
    },
    {
      product_id: 'PRD001',
      event_type: 'sale',
      quantity: 25,
    },
    {
      product_id: 'PRD003',
      product_name: 'Industrial Packing Tape',
      event_type: 'purchase',
      quantity: 30,
      unit_price: 3.2,
    },
    {
      product_id: 'PRD002',
      product_name: 'Thermal Label Roll',
      event_type: 'purchase',
      quantity: 40,
      unit_price: 7.25,
    },
    {
      product_id: 'PRD002',
      event_type: 'sale',
      quantity: 65,
    },
    {
      product_id: 'PRD003',
      event_type: 'sale',
      quantity: 12,
    },
    {
      product_id: 'PRD003',
      product_name: 'Industrial Packing Tape',
      event_type: 'purchase',
      quantity: 20,
      unit_price: 3.6,
    },
    {
      product_id: 'PRD001',
      event_type: 'sale',
      quantity: 5,
    },
  ];

  const lastCost = new Map();
  return template.slice(0, clampedCount).map((item, idx) => {
    const event = {
      event_id: `sim-${runId}-${String(idx + 1).padStart(2, '0')}`,
      ...item,
      timestamp: new Date(baseMs + idx * 1000).toISOString(),
    };
    if (item.event_type === 'purchase') {
      lastCost.set(item.product_id, item.unit_price);
    } else {
      event.unit_price = withMarkup(lastCost.get(item.product_id), random);
    }
    return event;
  });
}

/**
 * Creates an ingestion handler that normalizes Kafka/HTTP event payloads
 * and dispatches them to the FIFO inventory service.
 */
export function createEventIngestionService(
  fifoService = defaultFifoService,
  { eventBus = inventoryEventBus } = {}
) {
  async function ingestInventoryEvent(payload, { fallbackEventId = null, notify = true } = {}) {
    const result = await applyEvent(payload, fallbackEventId);
    if (notify && !result.alreadyProcessed) {
      eventBus.publish({ type: result.eventType, productId: result.ledgerEvent?.productId });
    }
    return result;
  }

  async function applyEvent(payload, fallbackEventId) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new ValidationError('Event payload must be a JSON object');
    }

    const rawType = payload.event_type ?? payload.eventType;
    if (typeof rawType !== 'string') {
      throw new ValidationError('event_type is required and must be "purchase" or "sale"', {
        field: 'event_type',
      });
    }

    const eventType = rawType.trim().toLowerCase();
    const productId = payload.product_id ?? payload.productId;
    const productName = payload.product_name ?? payload.productName;
    const quantity = payload.quantity;
    const unitPrice = payload.unit_price ?? payload.unitPrice;
    const timestamp = payload.timestamp ?? payload.event_timestamp ?? payload.eventTimestamp;
    const eventId = payload.event_id ?? payload.eventId ?? fallbackEventId;

    if (eventType === 'purchase') {
      const result = await fifoService.recordPurchase({
        productId,
        productName,
        quantity,
        unitPrice,
        timestamp,
        eventId,
      });
      return { eventType: 'purchase', ...result };
    }

    if (eventType === 'sale') {
      // For sales, unit_price is the optional selling price per unit (revenue = qty * unit_price).
      const result = await fifoService.recordSale({
        productId,
        quantity,
        timestamp,
        eventId,
        salePrice: unitPrice ?? payload.sale_unit_price,
      });
      return { eventType: 'sale', ...result };
    }

    throw new ValidationError('event_type must be either "purchase" or "sale"', {
      field: 'event_type',
      received: rawType,
    });
  }

  return {
    ingestInventoryEvent,
  };
}

const defaultIngestion = createEventIngestionService();
export const { ingestInventoryEvent } = defaultIngestion;

