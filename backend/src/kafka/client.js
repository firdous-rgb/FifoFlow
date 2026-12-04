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

/**
 * Publishes an array of inventory events to Kafka, keyed by product_id to preserve per-SKU order.
 */
export async function publishEventsToKafka(
  events,
  {
    topic = env.kafkaTopic,
    delayMs = 0,
    kafkaOptions = {},
    onPublish = null,
  } = {}
) {
  const kafka = createKafkaClient(kafkaOptions);
  const producer = kafka.producer({
    createPartitioner: Partitioners.DefaultPartitioner,
  });

  await producer.connect();
  try {
    for (let i = 0; i < events.length; i += 1) {
      const event = events[i];
      await producer.send({
        topic,
        messages: [
          {
            key: String(event.product_id ?? event.productId ?? ''),
            value: JSON.stringify(event),
          },
        ],
      });

      if (typeof onPublish === 'function') {
        onPublish(event, i, events.length);
      }

      if (delayMs > 0 && i < events.length - 1) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }
  } finally {
    await producer.disconnect();
  }
}
