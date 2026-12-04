import { env } from './config/env.js';
import { closePool } from './db/pool.js';
import { startKafkaConsumer } from './kafka/consumer.js';
import { createApp } from './app.js';

const kafkaConsumer = startKafkaConsumer();

const app = createApp({
  kafkaStatusProvider: () => ({
    enabled: kafkaConsumer.isEnabled(),
    connected: kafkaConsumer.isConnected(),
    topic: env.kafkaTopic,
  }),
});

const server = app.listen(env.port, () => {
  console.log(`[server] FifoFlow backend listening on port ${env.port}`);
});

async function shutdown(signal) {
  console.log(`[server] Received ${signal}. Shutting down gracefully...`);
  await kafkaConsumer.stop();
  server.close(async () => {
    await closePool();
    process.exit(0);
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
