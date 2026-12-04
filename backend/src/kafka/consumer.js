import { env } from '../config/env.js';
import { InsufficientStockError, ValidationError } from '../errors/inventoryErrors.js';
import * as defaultIngestionService from '../services/eventIngestionService.js';
import { createKafkaClient } from './client.js';

/**
 * Creates a resilient Kafka message handler for the inventory-events topic.
 * Invalid payloads and InsufficientStockError are logged cleanly without crashing the consumer.
 */
export function createKafkaMessageHandler(ingestionService = defaultIngestionService) {
  return async function handleKafkaMessage({ topic, partition, message }) {
    const rawValue = message?.value ? message.value.toString('utf8') : '';
    const offset = message?.offset ?? 'unknown';

    if (!rawValue.trim()) {
      console.warn(
        JSON.stringify({
          level: 'warn',
          component: 'kafka-consumer',
          message: 'Skipping empty Kafka message',
          topic,
          partition,
          offset,
        })
      );
      return { status: 'skipped', reason: 'empty_message' };
    }

    let payload;
    try {
      payload = JSON.parse(rawValue);
    } catch (parseErr) {
      console.error(
        JSON.stringify({
          level: 'error',
          component: 'kafka-consumer',
          message: 'Invalid JSON payload in Kafka message',
          topic,
          partition,
          offset,
          error: parseErr.message,
        })
      );
      return { status: 'rejected', reason: 'invalid_json' };
    }

    const fallbackEventId = `kafka:${topic}:${partition}:${offset}`;

    try {
      const result = await ingestionService.ingestInventoryEvent(payload, { fallbackEventId });
      console.log(
        JSON.stringify({
          level: 'info',
          component: 'kafka-consumer',
          message: result.alreadyProcessed
            ? 'Skipped duplicate inventory event'
            : 'Processed inventory event',
          eventType: result.eventType,
          productId: payload.product_id ?? payload.productId,
          eventId: result.ledgerEvent?.eventId ?? fallbackEventId,
          alreadyProcessed: result.alreadyProcessed,
          topic,
          partition,
          offset,
        })
      );
      return { status: 'processed', result };
    } catch (error) {
      if (error instanceof ValidationError || error instanceof InsufficientStockError) {
        console.error(
          JSON.stringify({
            level: 'error',
            component: 'kafka-consumer',
            message: 'Domain error processing inventory event',
            errorCode: error.code,
            error: error.message,
            productId: payload.product_id ?? payload.productId,
            topic,
            partition,
            offset,
          })
        );
        return { status: 'rejected', reason: error.code, error: error.message };
      }

      console.error(
        JSON.stringify({
          level: 'error',
          component: 'kafka-consumer',
          message: 'Unexpected error processing inventory event',
          error: error.message,
          topic,
          partition,
          offset,
        })
      );
      throw error;
    }
  };
}

/**
 * Starts the Kafka consumer with non-fatal startup retries so the HTTP server
 * remains available even if the broker or database is temporarily unreachable.
 */
export function startKafkaConsumer({
  ingestionService = defaultIngestionService,
  retryIntervalMs = 10000,
} = {}) {
  if (!env.kafkaEnabled || env.kafkaBrokers.length === 0) {
    console.log(
      '[kafka] Consumer disabled (set KAFKA_ENABLED=true and KAFKA_BROKERS to enable).'
    );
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

  const handleMessage = createKafkaMessageHandler(ingestionService);

  async function connectAndRun() {
    if (stopped) return;

    try {
      const kafka = createKafkaClient();
      consumer = kafka.consumer({ groupId: env.kafkaGroupId });

      consumer.on(consumer.events.GROUP_JOIN, () => {
        connected = true;
        console.log(
          `[kafka] Consumer joined group "${env.kafkaGroupId}" on topic "${env.kafkaTopic}".`
        );
      });

      consumer.on(consumer.events.DISCONNECT, () => {
        connected = false;
      });

      consumer.on(consumer.events.CRASH, async ({ payload }) => {
        connected = false;
        console.error('[kafka] Consumer crashed:', payload?.error?.message || 'unknown error');
        await consumer?.disconnect().catch(() => {});
        scheduleReconnect();
      });

      await consumer.connect();
      await consumer.subscribe({ topic: env.kafkaTopic, fromBeginning: true });

      console.log(
        `[kafka] Consumer connected to [${env.kafkaBrokers.join(', ')}], joining group "${env.kafkaGroupId}" for "${env.kafkaTopic}"...`
      );

      await consumer.run({
        eachMessage: async (messageContext) => {
          await handleMessage(messageContext);
        },
      });
    } catch (error) {
      connected = false;
      console.error(
        `[kafka] Consumer connection/run error: ${error.message}. Retrying in ${retryIntervalMs / 1000}s...`
      );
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
          console.error('[kafka] Error disconnecting consumer:', err.message);
        }
        connected = false;
      }
    },
  };
}

