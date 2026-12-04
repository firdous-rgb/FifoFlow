import { Kafka, logLevel, Partitioners } from 'kafkajs';
import { env } from '../config/env.js';

/**
 * Builds a configured KafkaJS client from environment settings.
 */
export function createKafkaClient({
  brokers = env.kafkaBrokers,
  clientId = env.kafkaClientId,
  ssl = env.kafkaSsl,
  mechanism = env.kafkaMechanism,
  username = env.kafkaUsername,
  password = env.kafkaPassword,
} = {}) {
  if (!brokers || brokers.length === 0) {
    throw new Error('KAFKA_BROKERS is not configured.');
  }

  const kafkaConfig = {
    clientId,
    brokers,
    connectionTimeout: 10000,
    authenticationTimeout: 10000,
    requestTimeout: 30000,
    logLevel: logLevel.WARN,
    retry: {
      initialRetryTime: 300,
      retries: 5,
    },
  };

  if (ssl) {
    kafkaConfig.ssl = true;
  }

  if (username && password) {
    kafkaConfig.sasl = {
      mechanism,
      username,
      password,
    };
  }

  return new Kafka(kafkaConfig);
}

/**
 * Verifies Kafka broker connectivity, SASL/SSL authentication, topic Describe access,
 * and consumer group access.
 */
export async function verifyKafkaTopicAccess({
  topic = env.kafkaTopic,
  groupId = env.kafkaGroupId,
  kafkaOptions = {},
} = {}) {
  const kafka = createKafkaClient(kafkaOptions);
  const admin = kafka.admin();
  await admin.connect();
  try {
    const metadata = await admin.fetchTopicMetadata({ topics: [topic] });
    const topicMeta = metadata.topics.find((t) => t.name === topic);

    if (groupId) {
      await admin.describeGroups([groupId]);
    }

    return {
      topic,
      groupId,
      partitions: topicMeta ? topicMeta.partitions.length : 0,
    };
  } finally {
    await admin.disconnect();
  }
}

let sharedProducer = null;
let sharedProducerConnecting = null;

/**
 * Lazily creates and connects ONE idempotent producer per process (connecting per request is
 * slow and leaks sockets under load). Idempotence + a single in-flight request guarantees no
 * duplicates and preserved ordering on broker-side retries.
 */
export async function getSharedProducer({ kafkaOptions = {} } = {}) {
  if (sharedProducer) return sharedProducer;
  if (!sharedProducerConnecting) {
    const producer = createKafkaClient(kafkaOptions).producer({
      createPartitioner: Partitioners.DefaultPartitioner,
      idempotent: true,
      maxInFlightRequests: 1,
    });
    sharedProducerConnecting = producer
      .connect()
      .then(() => {
        sharedProducer = producer;
        producer.on(producer.events.DISCONNECT, () => {
          if (sharedProducer === producer) sharedProducer = null;
        });
        return producer;
      })
      .finally(() => {
        sharedProducerConnecting = null;
      });
  }
  return sharedProducerConnecting;
}

export async function disconnectSharedProducer() {
  const producer = sharedProducer;
  sharedProducer = null;
  if (producer) await producer.disconnect().catch(() => {});
}

function toMessage(event) {
  return {
    key: String(event.product_id ?? event.productId ?? ''),
    value: JSON.stringify(event),
  };
}

/**
 * Publishes an array of inventory events to Kafka, keyed by product_id to preserve per-SKU order.
 * Uses the shared producer unless a dedicated `producer` is supplied (e.g. by CLI scripts).
 */
export async function publishEventsToKafka(
  events,
  { topic = env.kafkaTopic, delayMs = 0, producer = null, onPublish = null } = {}
) {
  const activeProducer = producer || (await getSharedProducer());

  if (delayMs <= 0 && typeof onPublish !== 'function') {
    // One batched request: same-key messages keep their relative order within the partition.
    await activeProducer.send({ topic, messages: events.map(toMessage) });
    return;
  }

  for (let i = 0; i < events.length; i += 1) {
    await activeProducer.send({ topic, messages: [toMessage(events[i])] });
    if (typeof onPublish === 'function') onPublish(events[i], i, events.length);
    if (delayMs > 0 && i < events.length - 1) {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
}
