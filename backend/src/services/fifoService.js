import { query as defaultQuery, withTransaction as defaultWithTransaction } from '../db/pool.js';
import crypto from 'node:crypto';
import {
  IdempotencyConflictError,
  InsufficientStockError,
  ValidationError,
  ValueOutOfRangeError,
  toDomainError,
} from '../errors/inventoryErrors.js';
import {
  AmountRangeError,
  divideScaledByQuantity,
  formatScaledAmount,
  isWithinNumericBounds,
  multiplyQuantityByScaledPrice,
  scaledToNumber,
  toScaledAmount,
} from '../utils/money.js';

function amountToNumber(value) {
  if (value === null || value === undefined) return null;
  return scaledToNumber(toScaledAmount(value));
}

function toIso(value) {
  return value === null || value === undefined ? null : new Date(value).toISOString();
}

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

function normalizeUnitPrice(unitPrice, field = 'unitPrice') {
  if (unitPrice === undefined || unitPrice === null || unitPrice === '') {
    throw new ValidationError(`${field} is required`, { field });
  }
  let scaled;
  try {
    scaled = toScaledAmount(unitPrice);
  } catch (err) {
    if (err instanceof AmountRangeError) {
      throw new ValueOutOfRangeError(`${field} is out of the supported range`, { field });
    }
    throw new ValidationError(`Invalid ${field}: ${err.message}`, { field });
  }
  if (scaled < 0n) {
    throw new ValidationError(`${field} must be non-negative`, { field });
  }
  if (!isWithinNumericBounds(scaled)) {
    throw new ValueOutOfRangeError(`${field} exceeds the maximum of 9999999999.9999`, { field });
  }
  return scaled;
}

function assertAmountInRange(scaled, field) {
  if (!isWithinNumericBounds(scaled)) {
    throw new ValueOutOfRangeError(
      `${field} (${formatScaledAmount(scaled)}) exceeds the maximum storable amount of 9999999999.9999`,
      { field }
    );
  }
}

/**
 * Deterministic SHA-256 over the client-supplied, normalised event fields. Used to tell a
 * genuine retry (same hash) apart from an event_id collision with different content.
 */
export function computePayloadHash(fields) {
  const canonical = JSON.stringify(
    Object.keys(fields)
      .sort()
      .map((key) => [key, fields[key] ?? null])
  );
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

function hasValue(value) {
  return value !== undefined && value !== null && value !== '';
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
  const mapped = {
    id: Number(row.id),
    productId: row.product_id,
    initialQuantity: Number(row.initial_quantity),
    remainingQuantity: Number(row.remaining_quantity),
    unitPrice: Number(row.unit_price),
    eventTimestamp: new Date(row.event_timestamp).toISOString(),
    createdAt: new Date(row.created_at).toISOString(),
  };
  if (row.event_id !== undefined) {
    mapped.eventId = row.event_id ?? null;
  }
  return mapped;
}

function mapSaleRow(row) {
  const totalScaled = toScaledAmount(row.total_fifo_cost);
  const revenueScaled = row.revenue !== null && row.revenue !== undefined ? toScaledAmount(row.revenue) : null;
  return {
    id: Number(row.id),
    productId: row.product_id,
    quantitySold: Number(row.quantity_sold),
    totalFifoCost: scaledToNumber(totalScaled),
    saleUnitPrice: amountToNumber(row.sale_unit_price),
    revenue: revenueScaled === null ? null : scaledToNumber(revenueScaled),
    grossProfit: revenueScaled === null ? null : scaledToNumber(revenueScaled - totalScaled),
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
  if (row.event_type === 'sale' && row.sale_revenue !== undefined) {
    const revenueScaled =
      row.sale_revenue !== null && row.sale_revenue !== undefined ? toScaledAmount(row.sale_revenue) : null;
    mapped.saleUnitPrice = amountToNumber(row.sale_unit_price);
    mapped.revenue = revenueScaled === null ? null : scaledToNumber(revenueScaled);
    mapped.grossProfit =
      revenueScaled === null ? null : scaledToNumber(revenueScaled - toScaledAmount(row.total_cost));
  }
  return mapped;
}

const LEDGER_SELECT = `SELECT l.id, l.event_type, l.product_id, p.name AS product_name,
              l.quantity, l.unit_cost, l.total_cost, l.batch_id, l.sale_id,
              l.event_id, l.event_timestamp, l.created_at,
              s.sale_unit_price, s.revenue AS sale_revenue
       FROM ledger_events l
       LEFT JOIN products p ON p.product_id = l.product_id
       LEFT JOIN sales s ON s.id = l.sale_id`;

const SALE_COLUMNS =
  'id, product_id, quantity_sold, total_fifo_cost, sale_unit_price, revenue, event_timestamp, created_at';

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
              batch_id, sale_id, event_id, event_timestamp, created_at, payload_hash
       FROM ledger_events
       WHERE event_id = $1
       LIMIT 1`,
      [eventId]
    );
    return result.rows[0] || null;
  }

  /**
   * Replays a previously processed event. A different payload under the same event_id is a
   * client bug (or a collision) and is rejected rather than silently acknowledged.
   */
  async function replayExisting(executor, ledgerRow, { eventId, eventType, payloadHash }) {
    const hashMismatch = ledgerRow.payload_hash && ledgerRow.payload_hash !== payloadHash;
    // Legacy rows (written before payload hashing) can still be checked for type mismatch.
    if (hashMismatch || ledgerRow.event_type !== eventType) {
      throw new IdempotencyConflictError(eventId);
    }
    return buildIdempotentResult(executor, ledgerRow);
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
        `SELECT ${SALE_COLUMNS}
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
   * Runs an event-writing transaction with idempotency handling, including the race where two
   * concurrent requests with the same event_id both pass the pre-check (unique violation 23505).
   */
  async function runIdempotent({ eventId, eventType, payloadHash }, work) {
    const idempotency = { eventId, eventType, payloadHash };
    try {
      return await withTransaction(async (client) => {
        if (eventId) {
          const existing = await findLedgerByEventId(client, eventId);
          if (existing) {
            return replayExisting(client, existing, idempotency);
          }
        }
        return work(client);
      });
    } catch (error) {
      if (eventId && error?.code === '23505') {
        const existing = await findLedgerByEventId({ query }, eventId);
        if (existing) {
          return replayExisting({ query }, existing, idempotency);
        }
      }
      throw toDomainError(error);
    }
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
    assertAmountInRange(totalCostScaled, 'total_cost');
    const totalCostStr = formatScaledAmount(totalCostScaled);

    const payloadHash = computePayloadHash({
      event_type: 'purchase',
      product_id: cleanProductId,
      product_name: cleanProductName,
      quantity: cleanQuantity,
      unit_price: unitPriceStr,
      timestamp: hasValue(timestamp) ? eventTimestamp : null,
    });

    return runIdempotent(
      { eventId: cleanEventId, eventType: 'purchase', payloadHash },
      async (client) => {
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
             batch_id, sale_id, event_id, event_timestamp, payload_hash
           )
           VALUES ('purchase', $1, $2, $3, $4, $5, NULL, $6, $7, $8)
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
            payloadHash,
          ]
        );

        return {
          alreadyProcessed: false,
          batch: mapBatchRow(batchRow),
          ledgerEvent: mapLedgerRow(ledgerRes.rows[0]),
        };
      }
    );
  }

  /**
   * Records a sale event by consuming the oldest eligible inventory batches (FIFO) inside a
   * transaction. Only batches purchased at or before the sale's event_timestamp are eligible,
   * so a back-dated sale can never consume stock that did not exist yet.
   *
   * Concurrency: the product row is locked FOR UPDATE first, serialising sales of the same SKU.
   * Each subsequent statement (READ COMMITTED) then sees the latest committed remaining
   * quantities, which makes overselling impossible even under heavy parallelism.
   */
  async function recordSale({ productId, quantity, timestamp, eventId, salePrice }) {
    const cleanProductId = normalizeProductId(productId);
    const cleanQuantity = normalizeQuantity(quantity);
    const eventTimestamp = normalizeTimestamp(timestamp);
    const cleanEventId = normalizeEventId(eventId);
    const salePriceScaled = hasValue(salePrice) ? normalizeUnitPrice(salePrice, 'unit_price') : null;

    let revenueScaled = null;
    if (salePriceScaled !== null) {
      revenueScaled = multiplyQuantityByScaledPrice(cleanQuantity, salePriceScaled);
      assertAmountInRange(revenueScaled, 'revenue');
    }

    const payloadHash = computePayloadHash({
      event_type: 'sale',
      product_id: cleanProductId,
      quantity: cleanQuantity,
      unit_price: salePriceScaled === null ? null : formatScaledAmount(salePriceScaled),
      timestamp: hasValue(timestamp) ? eventTimestamp : null,
    });

    return runIdempotent({ eventId: cleanEventId, eventType: 'sale', payloadHash }, async (client) => {
      await client.query('SELECT product_id FROM products WHERE product_id = $1 FOR UPDATE', [
        cleanProductId,
      ]);

      const batchesRes = await client.query(
        `SELECT id, product_id, initial_quantity, remaining_quantity, unit_price,
                event_timestamp, created_at
         FROM inventory_batches
         WHERE product_id = $1 AND remaining_quantity > 0 AND event_timestamp <= $2
         ORDER BY event_timestamp ASC, id ASC
         FOR UPDATE`,
        [cleanProductId, eventTimestamp]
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

        await client.query(
          `UPDATE inventory_batches
           SET remaining_quantity = remaining_quantity - $1::integer
           WHERE id = $2`,
          [used, batch.id]
        );

        pendingAllocations.push({
          batchId: batch.id,
          quantityUsed: used,
          unitPriceStr: formatScaledAmount(batchUnitPriceScaled),
          lineCostStr: formatScaledAmount(lineCostScaled),
        });
      }

      assertAmountInRange(totalFifoCostScaled, 'total_fifo_cost');
      const totalFifoCostStr = formatScaledAmount(totalFifoCostScaled);
      const avgUnitCostScaled = divideScaledByQuantity(totalFifoCostScaled, cleanQuantity);
      const avgUnitCostStr = formatScaledAmount(avgUnitCostScaled);

      const saleRes = await client.query(
        `INSERT INTO sales (product_id, quantity_sold, total_fifo_cost, sale_unit_price, revenue, event_timestamp)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING ${SALE_COLUMNS}`,
        [
          cleanProductId,
          cleanQuantity,
          totalFifoCostStr,
          salePriceScaled === null ? null : formatScaledAmount(salePriceScaled),
          revenueScaled === null ? null : formatScaledAmount(revenueScaled),
          eventTimestamp,
        ]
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
           batch_id, sale_id, event_id, event_timestamp, payload_hash
         )
         VALUES ('sale', $1, $2, $3, $4, NULL, $5, $6, $7, $8)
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
          payloadHash,
        ]
      );

      return {
        alreadyProcessed: false,
        sale: mapSaleRow(saleRow),
        allocations: allocationRows.map(mapAllocationRow),
        ledgerEvent: mapLedgerRow(ledgerRes.rows[0]),
      };
    });
  }

  /**
   * Returns current stock quantity, total remaining FIFO inventory value, and average cost per unit.
   * Aggregation happens in PostgreSQL (exact NUMERIC arithmetic) so only one row per product
   * crosses the wire regardless of how many batches exist.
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
         COALESCE(SUM(b.remaining_quantity), 0) AS current_quantity,
         COALESCE(SUM(b.remaining_quantity * b.unit_price), 0) AS total_inventory_cost,
         COUNT(b.id) AS active_batch_count
       FROM products p
       LEFT JOIN inventory_batches b
         ON b.product_id = p.product_id AND b.remaining_quantity > 0
       ${whereClause}
       GROUP BY p.product_id, p.name, p.created_at
       ORDER BY p.product_id ASC`,
      params
    );

    const overview = result.rows.map((row) => {
      const currentQuantity = Number(row.current_quantity);
      const totalScaled = toScaledAmount(row.total_inventory_cost);
      const avgCostScaled =
        currentQuantity > 0 ? divideScaledByQuantity(totalScaled, currentQuantity) : 0n;
      return {
        productId: row.product_id,
        productName: row.product_name,
        currentQuantity,
        totalInventoryCost: scaledToNumber(totalScaled),
        averageCostPerUnit: scaledToNumber(avgCostScaled),
        activeBatchCount: Number(row.active_batch_count),
        createdAt: new Date(row.created_at).toISOString(),
      };
    });

    return cleanProductId ? overview[0] || null : overview;
  }

  /**
   * Returns a product row or null.
   */
  async function getProduct(productId) {
    const cleanProductId = normalizeProductId(productId);
    const result = await query(
      'SELECT product_id, name, created_at FROM products WHERE product_id = $1',
      [cleanProductId]
    );
    const row = result.rows[0];
    return row
      ? { productId: row.product_id, productName: row.name, createdAt: toIso(row.created_at) }
      : null;
  }

  /**
   * Lists inventory batches for a product in FIFO order (oldest first), with the purchase event_id.
   */
  async function getProductBatches(productId, { includeEmpty = false } = {}) {
    const cleanProductId = normalizeProductId(productId);
    const filterSql = includeEmpty ? '' : 'AND b.remaining_quantity > 0';

    const result = await query(
      `SELECT b.id, b.product_id, b.initial_quantity, b.remaining_quantity, b.unit_price,
              b.event_timestamp, b.created_at, l.event_id
       FROM inventory_batches b
       LEFT JOIN ledger_events l ON l.batch_id = b.id AND l.event_type = 'purchase'
       WHERE b.product_id = $1 ${filterSql}
       ORDER BY b.event_timestamp ASC, b.id ASC`,
      [cleanProductId]
    );

    return result.rows.map(mapBatchRow);
  }

  function parsePositiveId(value, field) {
    const numeric = typeof value === 'string' && /^\d+$/.test(value.trim()) ? Number(value) : value;
    if (!Number.isSafeInteger(numeric) || numeric <= 0) {
      throw new ValidationError(`${field} must be a positive integer`, { field });
    }
    return numeric;
  }

  /**
   * Lists ledger events (newest first by default) with optional keyset pagination.
   * `beforeId` continues after the given ledger row in the current sort order; the returned
   * `nextCursor` is the id to pass for the following page (null when exhausted).
   */
  async function getLedgerPage({
    productId = null,
    eventType = null,
    limit = 100,
    offset = 0,
    order = 'DESC',
    beforeId = null,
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
    const sortDir = String(order).toUpperCase() === 'ASC' ? 'ASC' : 'DESC';
    let safeOffset = Math.max(Number.parseInt(offset, 10) || 0, 0);

    if (beforeId !== null && beforeId !== undefined && beforeId !== '') {
      const cursorId = parsePositiveId(beforeId, 'before_id');
      const cursorRes = await query('SELECT id, event_timestamp FROM ledger_events WHERE id = $1', [
        cursorId,
      ]);
      if (cursorRes.rows.length === 0) {
        throw new ValidationError('before_id does not reference an existing ledger event', {
          field: 'before_id',
        });
      }
      const cmp = sortDir === 'DESC' ? '<' : '>';
      params.push(toIso(cursorRes.rows[0].event_timestamp));
      const tsParam = `$${params.length}`;
      params.push(cursorId);
      const idParam = `$${params.length}`;
      conditions.push(
        `(l.event_timestamp ${cmp} ${tsParam} OR (l.event_timestamp = ${tsParam} AND l.id ${cmp} ${idParam}))`
      );
      safeOffset = 0;
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    // Fetch one extra row to know whether another page exists.
    params.push(safeLimit + 1, safeOffset);

    const result = await query(
      `${LEDGER_SELECT}
       ${whereClause}
       ORDER BY l.event_timestamp ${sortDir}, l.id ${sortDir}
       LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params
    );

    const hasMore = result.rows.length > safeLimit;
    const events = result.rows.slice(0, safeLimit).map(mapLedgerRow);
    return {
      events,
      nextCursor: hasMore && events.length > 0 ? events[events.length - 1].id : null,
    };
  }

  /**
   * Lists chronological ledger events (newest first by default).
   */
  async function getLedgerEvents(options = {}) {
    const page = await getLedgerPage(options);
    return page.events;
  }

  /**
   * Retrieves a sale record and its batch allocation breakdown.
   */
  async function getSaleWithAllocations(saleId) {
    const numericId = parsePositiveId(saleId, 'saleId');

    const saleRes = await query(`SELECT ${SALE_COLUMNS} FROM sales WHERE id = $1`, [numericId]);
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
   * Full sale breakdown for the sale detail view: sale header, product, ledger event_id and
   * each consumed batch with its purchase timestamp.
   */
  async function getSaleDetail(saleId) {
    const numericId = parsePositiveId(saleId, 'saleId');

    const saleRes = await query(
      `SELECT s.id, s.product_id, s.quantity_sold, s.total_fifo_cost, s.sale_unit_price, s.revenue,
              s.event_timestamp, s.created_at, p.name AS product_name, l.event_id, l.unit_cost
       FROM sales s
       LEFT JOIN products p ON p.product_id = s.product_id
       LEFT JOIN ledger_events l ON l.sale_id = s.id AND l.event_type = 'sale'
       WHERE s.id = $1`,
      [numericId]
    );
    const row = saleRes.rows[0];
    if (!row) return null;

    const allocRes = await query(
      `SELECT a.batch_id, a.quantity_used, a.unit_price, a.line_cost, b.event_timestamp AS batch_event_timestamp
       FROM sale_batch_allocations a
       LEFT JOIN inventory_batches b ON b.id = a.batch_id
       WHERE a.sale_id = $1
       ORDER BY a.id ASC`,
      [numericId]
    );

    const sale = mapSaleRow(row);
    const avgUnitCost =
      row.unit_cost !== null && row.unit_cost !== undefined
        ? amountToNumber(row.unit_cost)
        : scaledToNumber(divideScaledByQuantity(toScaledAmount(row.total_fifo_cost), sale.quantitySold));

    return {
      sale: {
        id: sale.id,
        event_id: row.event_id ?? null,
        product_id: sale.productId,
        product_name: row.product_name ?? null,
        quantity_sold: sale.quantitySold,
        total_fifo_cost: sale.totalFifoCost,
        avg_unit_cost: avgUnitCost,
        sale_unit_price: sale.saleUnitPrice,
        revenue: sale.revenue,
        gross_profit: sale.grossProfit,
        event_timestamp: sale.eventTimestamp,
      },
      allocations: allocRes.rows.map((a) => ({
        batch_id: Number(a.batch_id),
        batch_event_timestamp: toIso(a.batch_event_timestamp),
        quantity_used: Number(a.quantity_used),
        unit_price: amountToNumber(a.unit_price),
        line_cost: amountToNumber(a.line_cost),
      })),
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

  /**
   * Portfolio-level KPIs computed with SQL aggregates (exact NUMERIC sums).
   * gross_profit / gross_margin_pct cover priced sales only (sales recorded with a unit_price).
   */
  async function getMetricsSummary() {
    const [productsRes, ledgerRes, salesRes, stockRes, rejectedRes] = await Promise.all([
      query('SELECT COUNT(*) AS cnt FROM products'),
      query(
        `SELECT event_type, COUNT(*) AS cnt, COALESCE(SUM(quantity), 0) AS units,
                COALESCE(SUM(total_cost), 0) AS value, MAX(created_at) AS last_at
         FROM ledger_events
         GROUP BY event_type`
      ),
      query(
        `SELECT COALESCE(SUM(revenue), 0) AS revenue,
                COALESCE(SUM(CASE WHEN revenue IS NULL THEN 0 ELSE total_fifo_cost END), 0) AS priced_cogs
         FROM sales`
      ),
      query(
        `SELECT COALESCE(SUM(remaining_quantity), 0) AS units,
                COALESCE(SUM(remaining_quantity * unit_price), 0) AS value
         FROM inventory_batches
         WHERE remaining_quantity > 0`
      ),
      query('SELECT COUNT(*) AS cnt FROM rejected_events'),
    ]);

    const byType = Object.fromEntries(ledgerRes.rows.map((r) => [r.event_type, r]));
    const purchase = byType.purchase || { cnt: 0, units: 0, value: 0, last_at: null };
    const sale = byType.sale || { cnt: 0, units: 0, value: 0, last_at: null };

    const revenueScaled = toScaledAmount(salesRes.rows[0].revenue);
    const grossProfitScaled = revenueScaled - toScaledAmount(salesRes.rows[0].priced_cogs);
    const lastTimes = [purchase.last_at, sale.last_at].filter(Boolean).map((d) => new Date(d).getTime());

    return {
      products: Number(productsRes.rows[0].cnt),
      purchases_count: Number(purchase.cnt),
      sales_count: Number(sale.cnt),
      units_purchased: Number(purchase.units),
      units_sold: Number(sale.units),
      units_on_hand: Number(stockRes.rows[0].units),
      purchase_value: amountToNumber(purchase.value),
      cogs: amountToNumber(sale.value),
      revenue: scaledToNumber(revenueScaled),
      gross_profit: scaledToNumber(grossProfitScaled),
      gross_margin_pct:
        revenueScaled > 0n
          ? Math.round((Number(grossProfitScaled) / Number(revenueScaled)) * 10000) / 100
          : null,
      inventory_value: amountToNumber(stockRes.rows[0].value),
      rejected_events_count: Number(rejectedRes.rows[0].cnt),
      last_event_at: lastTimes.length > 0 ? new Date(Math.max(...lastTimes)).toISOString() : null,
    };
  }

  /**
   * Running totals after each ledger event in chronological order, for the last `limit` events.
   * Totals preceding the window are computed with one aggregate query so the series is exact
   * without scanning the whole ledger in JS. Inventory value = purchases - COGS, which holds
   * because every allocation's line_cost is quantity_used * batch unit_price.
   */
  async function getMetricsTimeseries({ limit = 200 } = {}) {
    const safeLimit = Math.min(Math.max(Number.parseInt(limit, 10) || 200, 1), 1000);

    const windowRes = await query(
      `SELECT l.id, l.event_type, l.product_id, l.quantity, l.total_cost, l.event_timestamp, s.revenue
       FROM ledger_events l
       LEFT JOIN sales s ON s.id = l.sale_id
       ORDER BY l.event_timestamp DESC, l.id DESC
       LIMIT $1`,
      [safeLimit]
    );
    const rows = windowRes.rows.reverse();
    if (rows.length === 0) return { points: [] };

    const first = rows[0];
    const baseRes = await query(
      `SELECT
         COALESCE(SUM(CASE WHEN l.event_type = 'purchase' THEN l.total_cost ELSE 0 END), 0) AS purchased_value,
         COALESCE(SUM(CASE WHEN l.event_type = 'sale' THEN l.total_cost ELSE 0 END), 0) AS cogs,
         COALESCE(SUM(CASE WHEN l.event_type = 'purchase' THEN l.quantity ELSE 0 END), 0) AS units_in,
         COALESCE(SUM(CASE WHEN l.event_type = 'sale' THEN l.quantity ELSE 0 END), 0) AS units_out,
         COALESCE(SUM(s.revenue), 0) AS revenue
       FROM ledger_events l
       LEFT JOIN sales s ON s.id = l.sale_id
       WHERE l.event_timestamp < $1 OR (l.event_timestamp = $1 AND l.id < $2)`,
      [toIso(first.event_timestamp), first.id]
    );
    const base = baseRes.rows[0];

    let purchased = toScaledAmount(base.purchased_value);
    let cogs = toScaledAmount(base.cogs);
    let revenue = toScaledAmount(base.revenue);
    let units = Number(base.units_in) - Number(base.units_out);

    const points = rows.map((row) => {
      const cost = toScaledAmount(row.total_cost);
      if (row.event_type === 'purchase') {
        purchased += cost;
        units += Number(row.quantity);
      } else {
        cogs += cost;
        units -= Number(row.quantity);
        if (row.revenue !== null && row.revenue !== undefined) revenue += toScaledAmount(row.revenue);
      }
      return {
        ledger_id: Number(row.id),
        event_timestamp: toIso(row.event_timestamp),
        event_type: row.event_type,
        product_id: row.product_id,
        inventory_value: scaledToNumber(purchased - cogs),
        units_on_hand: units,
        cumulative_cogs: scaledToNumber(cogs),
        cumulative_revenue: scaledToNumber(revenue),
      };
    });

    return { points };
  }

  return {
    recordPurchase,
    recordSale,
    getProductStockOverview,
    getProduct,
    getProductBatches,
    getLedgerEvents,
    getLedgerPage,
    getSaleWithAllocations,
    getSaleDetail,
    getAllocationsBySaleIds,
    getMetricsSummary,
    getMetricsTimeseries,
  };
}

const defaultService = createFifoService();

export const {
  recordPurchase,
  recordSale,
  getProductStockOverview,
  getProduct,
  getProductBatches,
  getLedgerEvents,
  getLedgerPage,
  getSaleWithAllocations,
  getSaleDetail,
  getAllocationsBySaleIds,
  getMetricsSummary,
  getMetricsTimeseries,
} = defaultService;
