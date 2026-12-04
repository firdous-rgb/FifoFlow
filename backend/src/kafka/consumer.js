import { env } from '../config/env.js';
import { isDomainError, toDomainError } from '../errors/inventoryErrors.js';
import { logger as rootLogger } from '../lib/logger.js';
import * as defaultIngestionService from '../services/eventIngestionService.js';
import { rejectedEventsService as defaultRejectedEvents } from '../services/rejectedEventsService.js';
import { createKafkaClient } from './client.js';

const log = rootLogger.child({ component: 'kafka-consumer' });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Creates a resilient Kafka message handler for the inventory-events topic.
 *
 * - Poison messages (empty / malformed JSON) and deterministic domain failures (validation,
 *   insufficient stock, idempotency conflict) are written to `rejected_events` (dead letter) and
 *   acknowledged, so one bad message never blocks its partition.
 * - Unexpected (possibly transient) failures are retried in-process with exponential backoff up
 *   to `maxAttempts`, then dead-lettered as PROCESSING_FAILED.
 * - If even the dead-letter write fails (e.g. database down) the error is re-thrown so the
 *   offset is NOT committed and KafkaJS redelivers later: no message is silently lost.
 */
export function createKafkaMessageHandler(
  ingestionService = defaultIngestionService,
  {
    rejectedEvents = defaultRejectedEvents,
    maxAttempts = env.kafkaMaxProcessingAttempts,
    backoffMs = env.kafkaRetryBackoffMs,
    wait = sleep,
  } = {}
) {
  return async function handleKafkaMessage({ topic, partition, message }) {
    const rawValue = message?.value ? message.value.toString('utf8') : '';
    const offset = message?.offset ?? 'unknown';
    const kafka = { topic, partition, offset };
    const ctx = { topic, partition, offset };

    async function deadLetter({ payload = null, rawPayload = null, errorCode, errorMessage }) {
      await rejectedEvents.record(
        { source: 'kafka', payload, rawPayload, errorCode, errorMessage, kafka },
        { throwOnError: true }
      );
    }

    if (!rawValue.trim()) {
      log.warn(ctx, 'Dead-lettering empty Kafka message');
      await deadLetter({ rawPayload: '', errorCode: 'EMPTY_MESSAGE', errorMessage: 'Kafka message had no value' });
      return { status: 'rejected', reason: 'empty_message' };
    }

    let payload;
    try {
      payload = JSON.parse(rawValue);
    } catch (parseErr) {
      log.error({ ...ctx, err: { message: parseErr.message } }, 'Invalid JSON payload in Kafka message');
      await deadLetter({ rawPayload: rawValue, errorCode: 'INVALID_JSON', errorMessage: parseErr.message });
      return { status: 'rejected', reason: 'invalid_json' };
    }

    const fallbackEventId = `kafka:${topic}:${partition}:${offset}`;
    const productId = payload?.product_id ?? payload?.productId;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        const result = await ingestionService.ingestInventoryEvent(payload, { fallbackEventId });
        log.info(
          {
            ...ctx,
            eventType: result.eventType,
            productId,
            eventId: result.ledgerEvent?.eventId ?? fallbackEventId,
            alreadyProcessed: result.alreadyProcessed,
            attempt,
          },
          result.alreadyProcessed ? 'Skipped duplicate inventory event' : 'Processed inventory event'
        );
        return { status: 'processed', result };
      } catch (rawError) {
        const error = toDomainError(rawError);
        if (isDomainError(error)) {
          log.warn({ ...ctx, productId, errorCode: error.code, err: { message: error.message } }, 'Domain error; dead-lettering event');
          await deadLetter({ payload, errorCode: error.code, errorMessage: error.message });
          return { status: 'rejected', reason: error.code, error: error.message };
        }

        log.error(
          { ...ctx, attempt, maxAttempts, err: { message: error.message, code: error.code } },
          'Unexpected error processing inventory event'
        );
        if (attempt >= maxAttempts) {
          await deadLetter({
            payload,
            errorCode: 'PROCESSING_FAILED',
            errorMessage: `Failed after ${maxAttempts} attempts: ${error.message}`,
          });
          return { status: 'dead_lettered', reason: 'PROCESSING_FAILED', error: error.message };
        }
        await wait(backoffMs * 2 ** (attempt - 1));
      }
    }
    /* c8 ignore next */
    return { status: 'dead_lettered', reason: 'PROCESSING_FAILED' };
  };
}

/**
 * Starts the Kafka consumer with non-fatal startup retries so the HTTP server
 * remains available even if the broker or database is temporarily unreachable.
 */
export function startKafkaConsumer({
  ingestionService = defaultIngestionService,
  rejectedEvents = defaultRejectedEvents,
  retryIntervalMs = 10000,
} = {}) {
  if (!env.kafkaEnabled || env.kafkaBrokers.length === 0) {
    log.info('Consumer disabled (set KAFKA_ENABLED=true and KAFKA_BROKERS to enable)');
    return {
      isEnabled: () => false,
      isConnected: () => false,
      stop: async () => {},
    };
  }

  let stopped = false;
  let connected = false;
  let retryTimer = null;
  let consumer = null;

  const handleMessage = createKafkaMessageHandler(ingestionService, { rejectedEvents });

  async function connectAndRun() {
    if (stopped) return;

    try {
      const kafka = createKafkaClient();
      consumer = kafka.consumer({ groupId: env.kafkaGroupId });

      consumer.on(consumer.events.GROUP_JOIN, () => {
        connected = true;
        log.info({ groupId: env.kafkaGroupId, topic: env.kafkaTopic }, 'Consumer joined group');
      });

      consumer.on(consumer.events.DISCONNECT, () => {
        connected = false;
      });

      consumer.on(consumer.events.CRASH, async ({ payload }) => {
        connected = false;
        log.error({ err: { message: payload?.error?.message || 'unknown error' } }, 'Consumer crashed');
        await consumer?.disconnect().catch(() => {});
        scheduleReconnect();
      });

      await consumer.connect();
      await consumer.subscribe({ topic: env.kafkaTopic, fromBeginning: true });

      log.info({ brokers: env.kafkaBrokers, groupId: env.kafkaGroupId, topic: env.kafkaTopic }, 'Consumer connected');

      await consumer.run({
        eachMessage: async (messageContext) => {
          await handleMessage(messageContext);
        },
      });
    } catch (error) {
      connected = false;
      log.error({ err: { message: error.message }, retryInMs: retryIntervalMs }, 'Consumer connection/run error');
      await consumer?.disconnect().catch(() => {});
      scheduleReconnect();
    }
  }

  function scheduleReconnect() {
    if (stopped || retryTimer) return;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      connectAndRun();
    }, retryIntervalMs);
    retryTimer.unref?.();
  }

  // Start asynchronously so HTTP server startup is never blocked
  connectAndRun();

  return {
    isEnabled: () => true,
    isConnected: () => connected,
    stop: async () => {
      stopped = true;
      if (retryTimer) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
      if (consumer) {
        try {
          await consumer.disconnect();
        } catch (err) {
          log.error({ err: { message: err.message } }, 'Error disconnecting consumer');
        }
        connected = false;
      }
    },
  };
}

