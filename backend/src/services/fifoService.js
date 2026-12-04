import { query as defaultQuery, withTransaction as defaultWithTransaction } from '../db/pool.js';
import { InsufficientStockError, ValidationError } from '../errors/inventoryErrors.js';
import {
  divideScaledByQuantity,
  formatScaledAmount,
  multiplyQuantityByScaledPrice,
  scaledToNumber,
  toScaledAmount,
} from '../utils/money.js';

function normalizeProductId(productId) {
  if (typeof productId !== 'string' || productId.trim().length === 0) {
    throw new ValidationError('productId must be a non-empty string', { field: 'productId' });
  }
  const trimmed = productId.trim();
  if (trimmed.length > 64) {
    throw new ValidationError('productId cannot exceed 64 characters', { field: 'productId' });
  }
  return trimmed;
}

function normalizeProductName(productName) {
  if (productName === undefined || productName === null) {
    return null;
  }
  if (typeof productName !== 'string') {
    throw new ValidationError('productName must be a string', { field: 'productName' });
  }
  const trimmed = productName.trim();
  if (trimmed.length === 0) {
    return null;
  }
  if (trimmed.length > 255) {
    throw new ValidationError('productName cannot exceed 255 characters', {
      field: 'productName',
    });
  }
  return trimmed;
}

function normalizeQuantity(quantity) {
  const parsed =
    typeof quantity === 'string' && quantity.trim() !== '' ? Number(quantity) : quantity;

  if (typeof parsed !== 'number' || !Number.isInteger(parsed) || parsed <= 0) {
    throw new ValidationError('quantity must be a positive integer', { field: 'quantity' });
  }
  if (!Number.isSafeInteger(parsed) || parsed > 2147483647) {
    throw new ValidationError('quantity exceeds supported integer range', { field: 'quantity' });
  }
  return parsed;
}

function normalizeUnitPrice(unitPrice) {
  if (unitPrice === undefined || unitPrice === null || unitPrice === '') {
    throw new ValidationError('unitPrice is required', { field: 'unitPrice' });
  }
  let scaled;
  try {
    scaled = toScaledAmount(unitPrice);
  } catch (err) {
    throw new ValidationError(`Invalid unitPrice: ${err.message}`, { field: 'unitPrice' });
  }
  if (scaled < 0n) {
    throw new ValidationError('unitPrice must be non-negative', { field: 'unitPrice' });
  }
  return scaled;
}

function normalizeTimestamp(timestamp) {
  if (timestamp === undefined || timestamp === null || timestamp === '') {
    return new Date().toISOString();
  }
  const date = timestamp instanceof Date ? timestamp : new Date(timestamp);
  if (Number.isNaN(date.getTime())) {
    throw new ValidationError('timestamp must be a valid date or ISO-8601 string', {
      field: 'timestamp',
    });
  }
  return date.toISOString();
}

function normalizeEventId(eventId) {
  if (eventId === undefined || eventId === null) {
    return null;
  }
  if (typeof eventId !== 'string' || eventId.trim().length === 0) {
    throw new ValidationError('eventId must be a non-empty string when provided', {
      field: 'eventId',
    });
  }
  const trimmed = eventId.trim();
  if (trimmed.length > 128) {
    throw new ValidationError('eventId cannot exceed 128 characters', { field: 'eventId' });
  }
  return trimmed;
}

function mapBatchRow(row) {
  return {
    id: Number(row.id),
    productId: row.product_id,
    initialQuantity: Number(row.initial_quantity),
    remainingQuantity: Number(row.remaining_quantity),
    unitPrice: Number(row.unit_price),
    eventTimestamp: new Date(row.event_timestamp).toISOString(),
    createdAt: new Date(row.created_at).toISOString(),
  };
}

function mapSaleRow(row) {
  return {
    id: Number(row.id),
    productId: row.product_id,
    quantitySold: Number(row.quantity_sold),
    totalFifoCost: Number(row.total_fifo_cost),
    eventTimestamp: new Date(row.event_timestamp).toISOString(),
    createdAt: new Date(row.created_at).toISOString(),
  };
}

function mapAllocationRow(row) {
  return {
    id: Number(row.id),
    saleId: Number(row.sale_id),
    batchId: Number(row.batch_id),
    quantityUsed: Number(row.quantity_used),
    unitPrice: Number(row.unit_price),
    lineCost: Number(row.line_cost),
    createdAt: new Date(row.created_at).toISOString(),
  };
}

function mapLedgerRow(row) {
  const mapped = {
    id: Number(row.id),
    eventType: row.event_type,
    productId: row.product_id,
    quantity: Number(row.quantity),
    unitCost: Number(row.unit_cost),
    totalCost: Number(row.total_cost),
    batchId: row.batch_id !== null && row.batch_id !== undefined ? Number(row.batch_id) : null,
    saleId: row.sale_id !== null && row.sale_id !== undefined ? Number(row.sale_id) : null,
    eventId: row.event_id ?? null,
    eventTimestamp: new Date(row.event_timestamp).toISOString(),
    createdAt: new Date(row.created_at).toISOString(),
  };
  if (row.product_name !== undefined) {
    mapped.productName = row.product_name;
  }
  return mapped;
}

/**
 * Factory creating the FIFO inventory service bound to a database adapter.
 * Defaults to the application's PostgreSQL pool helpers.
 */
export function createFifoService({
  withTransaction = defaultWithTransaction,
  query = defaultQuery,
} = {}) {
  async function findLedgerByEventId(executor, eventId) {
    if (!eventId) return null;
    const result = await executor.query(
      `SELECT id, event_type, product_id, quantity, unit_cost, total_cost,
              batch_id, sale_id, event_id, event_timestamp, created_at
       FROM ledger_events
       WHERE event_id = $1
       LIMIT 1`,
      [eventId]
    );
    return result.rows[0] || null;
  }

  async function buildIdempotentResult(executor, ledgerRow) {
    const ledgerEvent = mapLedgerRow(ledgerRow);

    if (ledgerRow.event_type === 'purchase' && ledgerRow.batch_id !== null) {
      const batchRes = await executor.query(
        `SELECT id, product_id, initial_quantity, remaining_quantity, unit_price,
                event_timestamp, created_at
         FROM inventory_batches
         WHERE id = $1`,
        [ledgerRow.batch_id]
      );
      return {
        alreadyProcessed: true,
        batch: batchRes.rows[0] ? mapBatchRow(batchRes.rows[0]) : null,
        ledgerEvent,
      };
    }

    if (ledgerRow.event_type === 'sale' && ledgerRow.sale_id !== null) {
      const saleRes = await executor.query(
        `SELECT id, product_id, quantity_sold, total_fifo_cost, event_timestamp, created_at
         FROM sales
         WHERE id = $1`,
        [ledgerRow.sale_id]
      );
      const allocRes = await executor.query(
        `SELECT id, sale_id, batch_id, quantity_used, unit_price, line_cost, created_at
         FROM sale_batch_allocations
         WHERE sale_id = $1
         ORDER BY id ASC`,
        [ledgerRow.sale_id]
      );
      return {
        alreadyProcessed: true,
        sale: saleRes.rows[0] ? mapSaleRow(saleRes.rows[0]) : null,
        allocations: allocRes.rows.map(mapAllocationRow),
        ledgerEvent,
      };
    }

    return {
      alreadyProcessed: true,
      ledgerEvent,
    };
  }

  /**
   * Records a purchase event, creating a new inventory batch and ledger entry.
   */
  async function recordPurchase({
    productId,
    productName,
    quantity,
    unitPrice,
    timestamp,
    eventId,
  }) {
    const cleanProductId = normalizeProductId(productId);
    const cleanProductName = normalizeProductName(productName);
    const cleanQuantity = normalizeQuantity(quantity);
    const unitPriceScaled = normalizeUnitPrice(unitPrice);
    const eventTimestamp = normalizeTimestamp(timestamp);
    const cleanEventId = normalizeEventId(eventId);

    const unitPriceStr = formatScaledAmount(unitPriceScaled);
    const totalCostScaled = multiplyQuantityByScaledPrice(cleanQuantity, unitPriceScaled);
    const totalCostStr = formatScaledAmount(totalCostScaled);

    try {
      return await withTransaction(async (client) => {
        if (cleanEventId) {
          const existing = await findLedgerByEventId(client, cleanEventId);
          if (existing) {
            return buildIdempotentResult(client, existing);
          }
        }

        if (cleanProductName !== null) {
          await client.query(
            `INSERT INTO products (product_id, name)
             VALUES ($1, $2)
             ON CONFLICT (product_id) DO UPDATE SET name = EXCLUDED.name`,
            [cleanProductId, cleanProductName]
          );
        } else {
          await client.query(
            `INSERT INTO products (product_id)
             VALUES ($1)
             ON CONFLICT (product_id) DO NOTHING`,
            [cleanProductId]
          );
        }

        const batchRes = await client.query(
          `INSERT INTO inventory_batches (
             product_id, initial_quantity, remaining_quantity, unit_price, event_timestamp
           )
           VALUES ($1, $2, $3, $4, $5)
           RETURNING id, product_id, initial_quantity, remaining_quantity, unit_price,
                     event_timestamp, created_at`,
          [cleanProductId, cleanQuantity, cleanQuantity, unitPriceStr, eventTimestamp]
        );
        const batchRow = batchRes.rows[0];

        const ledgerRes = await client.query(
          `INSERT INTO ledger_events (
             event_type, product_id, quantity, unit_cost, total_cost,
             batch_id, sale_id, event_id, event_timestamp
           )
           VALUES ('purchase', $1, $2, $3, $4, $5, NULL, $6, $7)
           RETURNING id, event_type, product_id, quantity, unit_cost, total_cost,
                     batch_id, sale_id, event_id, event_timestamp, created_at`,
          [
            cleanProductId,
            cleanQuantity,
            unitPriceStr,
            totalCostStr,
            batchRow.id,
            cleanEventId,
            eventTimestamp,
          ]
        );

        return {
          alreadyProcessed: false,
          batch: mapBatchRow(batchRow),
          ledgerEvent: mapLedgerRow(ledgerRes.rows[0]),
        };
      });
    } catch (error) {
      if (cleanEventId && error?.code === '23505') {
        const existing = await findLedgerByEventId({ query }, cleanEventId);
        if (existing) {
          return buildIdempotentResult({ query }, existing);
        }
      }
      throw error;
    }
  }

  /**
   * Records a sale event by consuming oldest active inventory batches (FIFO) inside a transaction.
   */
  async function recordSale({ productId, quantity, timestamp, eventId }) {
    const cleanProductId = normalizeProductId(productId);
    const cleanQuantity = normalizeQuantity(quantity);
    const eventTimestamp = normalizeTimestamp(timestamp);
    const cleanEventId = normalizeEventId(eventId);

    try {
      return await withTransaction(async (client) => {
        if (cleanEventId) {
          const existing = await findLedgerByEventId(client, cleanEventId);
          if (existing) {
            return buildIdempotentResult(client, existing);
          }
        }

        const batchesRes = await client.query(
          `SELECT id, product_id, initial_quantity, remaining_quantity, unit_price,
                  event_timestamp, created_at
           FROM inventory_batches
           WHERE product_id = $1 AND remaining_quantity > 0
           ORDER BY event_timestamp ASC, id ASC
           FOR UPDATE`,
          [cleanProductId]
        );

        const eligibleBatches = batchesRes.rows;
        const availableQuantity = eligibleBatches.reduce(
          (sum, row) => sum + Number(row.remaining_quantity),
          0
        );

        if (availableQuantity < cleanQuantity) {
          throw new InsufficientStockError({
            productId: cleanProductId,
            requestedQuantity: cleanQuantity,
            availableQuantity,
          });
        }

        let remainingToFulfill = cleanQuantity;
        let totalFifoCostScaled = 0n;
        const pendingAllocations = [];

        for (const batch of eligibleBatches) {
          if (remainingToFulfill <= 0) break;

          const batchRemaining = Number(batch.remaining_quantity);
          const used = Math.min(batchRemaining, remainingToFulfill);
          const batchUnitPriceScaled = toScaledAmount(batch.unit_price);
          const lineCostScaled = multiplyQuantityByScaledPrice(used, batchUnitPriceScaled);

          totalFifoCostScaled += lineCostScaled;
          remainingToFulfill -= used;

          const nextRemaining = batchRemaining - used;
          await client.query(
            `UPDATE inventory_batches
             SET remaining_quantity = $1
             WHERE id = $2`,
            [nextRemaining, batch.id]
          );

          pendingAllocations.push({
            batchId: batch.id,
            quantityUsed: used,
            unitPriceStr: formatScaledAmount(batchUnitPriceScaled),
            lineCostStr: formatScaledAmount(lineCostScaled),
          });
        }

        const totalFifoCostStr = formatScaledAmount(totalFifoCostScaled);
        const avgUnitCostScaled = divideScaledByQuantity(totalFifoCostScaled, cleanQuantity);
        const avgUnitCostStr = formatScaledAmount(avgUnitCostScaled);

        const saleRes = await client.query(
          `INSERT INTO sales (product_id, quantity_sold, total_fifo_cost, event_timestamp)
           VALUES ($1, $2, $3, $4)
           RETURNING id, product_id, quantity_sold, total_fifo_cost, event_timestamp, created_at`,
          [cleanProductId, cleanQuantity, totalFifoCostStr, eventTimestamp]
        );
        const saleRow = saleRes.rows[0];

        const allocationRows = [];
        for (const alloc of pendingAllocations) {
          const allocRes = await client.query(
            `INSERT INTO sale_batch_allocations (
               sale_id, batch_id, quantity_used, unit_price, line_cost
             )
             VALUES ($1, $2, $3, $4, $5)
             RETURNING id, sale_id, batch_id, quantity_used, unit_price, line_cost, created_at`,
            [saleRow.id, alloc.batchId, alloc.quantityUsed, alloc.unitPriceStr, alloc.lineCostStr]
          );
          allocationRows.push(allocRes.rows[0]);
        }

        const ledgerRes = await client.query(
          `INSERT INTO ledger_events (
             event_type, product_id, quantity, unit_cost, total_cost,
             batch_id, sale_id, event_id, event_timestamp
           )
           VALUES ('sale', $1, $2, $3, $4, NULL, $5, $6, $7)
           RETURNING id, event_type, product_id, quantity, unit_cost, total_cost,
                     batch_id, sale_id, event_id, event_timestamp, created_at`,
          [
            cleanProductId,
            cleanQuantity,
            avgUnitCostStr,
            totalFifoCostStr,
            saleRow.id,
            cleanEventId,
            eventTimestamp,
          ]
        );

        return {
          alreadyProcessed: false,
          sale: mapSaleRow(saleRow),
          allocations: allocationRows.map(mapAllocationRow),
          ledgerEvent: mapLedgerRow(ledgerRes.rows[0]),
        };
      });
    } catch (error) {
      if (cleanEventId && error?.code === '23505') {
        const existing = await findLedgerByEventId({ query }, cleanEventId);
        if (existing) {
          return buildIdempotentResult({ query }, existing);
        }
      }
      throw error;
    }
  }

  /**
   * Returns current stock quantity, total remaining FIFO inventory value, and average cost per unit.
   */
  async function getProductStockOverview(productId = null) {
    const cleanProductId = productId !== null && productId !== undefined ? normalizeProductId(productId) : null;

    const params = [];
    let whereClause = '';
    if (cleanProductId) {
      params.push(cleanProductId);
      whereClause = 'WHERE p.product_id = $1';
    }

    const result = await query(
      `SELECT
         p.product_id,
         p.name AS product_name,
         p.created_at,
         b.id AS batch_id,
         b.remaining_quantity,
         b.unit_price
       FROM products p
       LEFT JOIN inventory_batches b
         ON b.product_id = p.product_id AND b.remaining_quantity > 0
       ${whereClause}
       ORDER BY p.product_id ASC, b.event_timestamp ASC, b.id ASC`,
      params
    );

    const byProduct = new Map();

    for (const row of result.rows) {
      let entry = byProduct.get(row.product_id);
      if (!entry) {
        entry = {
          productId: row.product_id,
          productName: row.product_name,
          currentQuantity: 0,
          totalInventoryCostScaled: 0n,
          activeBatchCount: 0,
          createdAt: new Date(row.created_at).toISOString(),
        };
        byProduct.set(row.product_id, entry);
      }

      if (row.batch_id !== null && row.batch_id !== undefined) {
        const remaining = Number(row.remaining_quantity);
        const unitPriceScaled = toScaledAmount(row.unit_price);
        entry.currentQuantity += remaining;
        entry.totalInventoryCostScaled += multiplyQuantityByScaledPrice(remaining, unitPriceScaled);
        entry.activeBatchCount += 1;
      }
    }

    const overview = Array.from(byProduct.values()).map((item) => {
      const avgCostScaled =
        item.currentQuantity > 0
          ? divideScaledByQuantity(item.totalInventoryCostScaled, item.currentQuantity)
          : 0n;

      return {
        productId: item.productId,
        productName: item.productName,
        currentQuantity: item.currentQuantity,
        totalInventoryCost: scaledToNumber(item.totalInventoryCostScaled),
        averageCostPerUnit: scaledToNumber(avgCostScaled),
        activeBatchCount: item.activeBatchCount,
        createdAt: item.createdAt,
      };
    });

    return cleanProductId ? overview[0] || null : overview;
  }

  /**
   * Lists inventory batches for a product in FIFO order (oldest first).
   */
  async function getProductBatches(productId, { includeEmpty = false } = {}) {
    const cleanProductId = normalizeProductId(productId);
    const filterSql = includeEmpty ? '' : 'AND remaining_quantity > 0';

    const result = await query(
      `SELECT id, product_id, initial_quantity, remaining_quantity, unit_price,
              event_timestamp, created_at
       FROM inventory_batches
       WHERE product_id = $1 ${filterSql}
       ORDER BY event_timestamp ASC, id ASC`,
      [cleanProductId]
    );

    return result.rows.map(mapBatchRow);
  }

  /**
   * Lists chronological ledger events (newest first by default).
   */
  async function getLedgerEvents({
    productId = null,
    eventType = null,
    limit = 100,
    offset = 0,
    order = 'DESC',
  } = {}) {
    const conditions = [];
    const params = [];

    if (productId !== null && productId !== undefined) {
      params.push(normalizeProductId(productId));
      conditions.push(`l.product_id = $${params.length}`);
    }

    if (eventType !== null && eventType !== undefined) {
      if (eventType !== 'purchase' && eventType !== 'sale') {
        throw new ValidationError('eventType must be "purchase" or "sale"', {
          field: 'eventType',
        });
      }
      params.push(eventType);
      conditions.push(`l.event_type = $${params.length}`);
    }

    const safeLimit = Math.min(Math.max(Number.parseInt(limit, 10) || 100, 1), 500);
    const safeOffset = Math.max(Number.parseInt(offset, 10) || 0, 0);
    const sortDir = String(order).toUpperCase() === 'ASC' ? 'ASC' : 'DESC';

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    params.push(safeLimit, safeOffset);

    const result = await query(
      `SELECT l.id, l.event_type, l.product_id, p.name AS product_name,
              l.quantity, l.unit_cost, l.total_cost, l.batch_id, l.sale_id,
              l.event_id, l.event_timestamp, l.created_at
       FROM ledger_events l
       LEFT JOIN products p ON p.product_id = l.product_id
       ${whereClause}
       ORDER BY l.event_timestamp ${sortDir}, l.id ${sortDir}
       LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params
    );

    return result.rows.map(mapLedgerRow);
  }

  /**
   * Retrieves a sale record and its batch allocation breakdown.
   */
  async function getSaleWithAllocations(saleId) {
    const numericId = Number(saleId);
    if (!Number.isInteger(numericId) || numericId <= 0) {
      throw new ValidationError('saleId must be a positive integer', { field: 'saleId' });
    }

    const saleRes = await query(
      `SELECT id, product_id, quantity_sold, total_fifo_cost, event_timestamp, created_at
       FROM sales
       WHERE id = $1`,
      [numericId]
    );
    if (saleRes.rows.length === 0) {
      return null;
    }

    const allocRes = await query(
      `SELECT id, sale_id, batch_id, quantity_used, unit_price, line_cost, created_at
       FROM sale_batch_allocations
       WHERE sale_id = $1
       ORDER BY id ASC`,
      [numericId]
    );

    return {
      sale: mapSaleRow(saleRes.rows[0]),
      allocations: allocRes.rows.map(mapAllocationRow),
    };
  }

  /**
   * Retrieves batch allocations grouped by saleId for a list of sale IDs.
   */
  async function getAllocationsBySaleIds(saleIds) {
    const validIds = [...new Set(saleIds.map(Number).filter((id) => Number.isInteger(id) && id > 0))];
    const grouped = new Map();
    if (validIds.length === 0) {
      return grouped;
    }

    const placeholders = validIds.map((_, idx) => `$${idx + 1}`).join(', ');
    const result = await query(
      `SELECT id, sale_id, batch_id, quantity_used, unit_price, line_cost, created_at
       FROM sale_batch_allocations
       WHERE sale_id IN (${placeholders})
       ORDER BY sale_id ASC, id ASC`,
      validIds
    );

    for (const row of result.rows) {
      const mapped = mapAllocationRow(row);
      if (!grouped.has(mapped.saleId)) {
        grouped.set(mapped.saleId, []);
      }
      grouped.get(mapped.saleId).push(mapped);
    }

    return grouped;
  }

  return {
    recordPurchase,
    recordSale,
    getProductStockOverview,
    getProductBatches,
    getLedgerEvents,
    getSaleWithAllocations,
    getAllocationsBySaleIds,
  };
}

const defaultService = createFifoService();

export const {
  recordPurchase,
  recordSale,
  getProductStockOverview,
  getProductBatches,
  getLedgerEvents,
  getSaleWithAllocations,
  getAllocationsBySaleIds,
} = defaultService;

