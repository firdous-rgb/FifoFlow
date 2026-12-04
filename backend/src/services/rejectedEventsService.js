import { query as defaultQuery } from '../db/pool.js';
import { inventoryEventBus } from '../events/inventoryEventBus.js';
import { logger } from '../lib/logger.js';

const MAX_RAW_PAYLOAD_CHARS = 16 * 1024;

function truncate(value, max) {
  if (value === null || value === undefined) return null;
  const str = String(value);
  return str.length > max ? str.slice(0, max) : str;
}

function pickString(payload, ...keys) {
  if (!payload || typeof payload !== 'object') return null;
  for (const key of keys) {
    const value = payload[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
    if (typeof value === 'number') return String(value);
  }
  return null;
}

/**
 * Dead-letter store for events that could not be applied (validation failures, insufficient
 * stock, malformed JSON, or Kafka messages that exhausted their processing retries).
 */
export function createRejectedEventsService({ query = defaultQuery, eventBus = inventoryEventBus } = {}) {
  /**
   * Persists a rejected event. Never throws unless `throwOnError` is set: recording a rejection
   * must not mask the original error returned to the client.
   */
  async function record(
    { source, payload = null, rawPayload = null, errorCode, errorMessage, eventId = null, kafka = null },
    { throwOnError = false } = {}
  ) {
    const isObject = payload !== null && typeof payload === 'object';
    let raw = rawPayload;
    if (raw === null && payload !== null && !isObject) raw = String(payload);
    let jsonPayload = isObject ? JSON.stringify(payload) : null;
    if (jsonPayload && jsonPayload.length > MAX_RAW_PAYLOAD_CHARS) {
      raw = jsonPayload;
      jsonPayload = null;
    }

    try {
      const result = await query(
        `INSERT INTO rejected_events (
           source, event_id, product_id, payload, raw_payload, error_code, error_message,
           kafka_topic, kafka_partition, kafka_offset
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         RETURNING id`,
        [
          source,
          truncate(eventId ?? pickString(payload, 'event_id', 'eventId'), 128),
          truncate(pickString(payload, 'product_id', 'productId'), 64),
          jsonPayload,
          truncate(raw, MAX_RAW_PAYLOAD_CHARS),
          truncate(errorCode || 'UNKNOWN', 64),
          truncate(errorMessage || 'Unknown error', 2000),
          kafka?.topic ?? null,
          kafka?.partition ?? null,
          kafka?.offset !== undefined && kafka?.offset !== null ? String(kafka.offset) : null,
        ]
      );
      eventBus.publish({ type: 'rejected', productId: pickString(payload, 'product_id', 'productId') });
      return { id: Number(result.rows[0].id) };
    } catch (error) {
      logger.error({ err: { message: error.message, code: error.code }, source, errorCode }, 'Failed to record rejected event');
      if (throwOnError) throw error;
      return null;
    }
  }

  async function list({ limit = 50 } = {}) {
    const safeLimit = Math.min(Math.max(Number.parseInt(limit, 10) || 50, 1), 500);
    const [rows, count] = await Promise.all([
      query(
        `SELECT id, source, event_id, product_id, payload, raw_payload, error_code, error_message,
                kafka_topic, kafka_partition, kafka_offset, created_at
         FROM rejected_events
         ORDER BY created_at DESC, id DESC
         LIMIT $1`,
        [safeLimit]
      ),
      query('SELECT COUNT(*) AS cnt FROM rejected_events'),
    ]);

    const events = rows.rows.map((row) => {
        let payload = row.payload ?? row.raw_payload ?? null;
        if (typeof payload === 'string' && row.payload !== null && row.payload !== undefined) {
          try {
            payload = JSON.parse(payload);
          } catch {
            /* keep string */
          }
        }
        const event = {
          id: Number(row.id),
          source: row.source,
          event_id: row.event_id ?? null,
          product_id: row.product_id ?? null,
          payload,
          error_code: row.error_code,
          error_message: row.error_message,
          created_at: new Date(row.created_at).toISOString(),
        };
        if (row.kafka_topic) {
          event.kafka = {
            topic: row.kafka_topic,
            partition: row.kafka_partition === null ? null : Number(row.kafka_partition),
            offset: row.kafka_offset,
          };
        }
        return event;
      });
    // `count` mirrors /api/ledger (rows returned); `total` is the size of the dead-letter table.
    return { events, count: events.length, total: Number(count.rows[0].cnt) };
  }

  return { record, list };
}

export const rejectedEventsService = createRejectedEventsService();
