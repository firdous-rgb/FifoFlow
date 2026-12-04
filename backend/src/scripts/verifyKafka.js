import { env } from '../config/env.js';
import { verifyKafkaTopicAccess } from '../kafka/client.js';

async function main() {
  if (!env.kafkaEnabled) {
    throw new Error('KAFKA_ENABLED is false. Set KAFKA_ENABLED=true in backend/.env.');
  }
  if (env.kafkaBrokers.length === 0) {
    throw new Error('KAFKA_BROKERS is empty in backend/.env.');
  }
  if (env.kafkaUsername && !env.kafkaPassword) {
    throw new Error(
      'KAFKA_PASSWORD is not set in backend/.env. Please enter your Redpanda password first.'
    );
  }

  console.log(
    `[kafka:verify] Connecting to [${env.kafkaBrokers.join(', ')}] using protocol=${env.kafkaSecurityProtocol}, mechanism=${env.kafkaMechanism}, username=${env.kafkaUsername || '(none)'}...`
  );

  const info = await verifyKafkaTopicAccess({
    topic: env.kafkaTopic,
    groupId: env.kafkaGroupId,
  });
  console.log(
    `[kafka:verify] Success! Authenticated, verified topic "${info.topic}" (${info.partitions} partition(s)), and verified consumer group "${info.groupId}".`
  );
}

main().catch((err) => {
  console.error('[kafka:verify] Failed:', err.message);
  process.exitCode = 1;
});

