import { env } from './config/env.js';
import { ensureDatabaseReady } from './db/init.js';
import { closePool } from './db/pool.js';
import { startKafkaConsumer } from './kafka/consumer.js';
import { createApp } from './app.js';

const schemaState = {
  ready: false,
  status: 'initializing',
  error: null,
};

let kafkaConsumer = null;
let retryTimer = null;
let shuttingDown = false;

async function initializeSchemaAndKafka() {
  if (shuttingDown) return;

  try {
    const verification = await ensureDatabaseReady({ maxAttempts: 3, retryDelayMs: 2000 });
    schemaState.ready = true;
    schemaState.status = 'ready';
    schemaState.error = null;
    console.log(
      `[db:init] Schema verified (${verification.existingTables.join(', ')}).`
    );

    if (!kafkaConsumer && !shuttingDown) {
      kafkaConsumer = startKafkaConsumer();
    }
  } catch (error) {
    schemaState.ready = false;
    schemaState.status = 'error';
    schemaState.error = error.message;
    console.error(
      `[db:init] Startup schema initialization failed: ${error.message}. Retrying in 10s...`
    );

    if (!shuttingDown && !retryTimer) {
      retryTimer = setTimeout(() => {
        retryTimer = null;
        initializeSchemaAndKafka();
      }, 10000);
      retryTimer.unref?.();
    }
  }
}

const initialDbPromise = initializeSchemaAndKafka();

const app = createApp({
  dbSchemaStatusProvider: () => ({ ...schemaState }),
  waitForDbSchema: async () => {
    if (!schemaState.ready) {
      await Promise.race([
        initialDbPromise,
        new Promise((resolve) => setTimeout(resolve, 5000)),
      ]);
    }
  },
  kafkaStatusProvider: () => ({
    enabled: kafkaConsumer ? kafkaConsumer.isEnabled() : env.kafkaEnabled && env.kafkaBrokers.length > 0,
    connected: kafkaConsumer ? kafkaConsumer.isConnected() : false,
    topic: env.kafkaTopic,
  }),
});

const server = app.listen(env.port, () => {
  console.log(`[server] FifoFlow backend listening on port ${env.port}`);
});

async function shutdown(signal) {
  shuttingDown = true;
  if (retryTimer) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
  console.log(`[server] Received ${signal}. Shutting down gracefully...`);
  if (kafkaConsumer) {
    await kafkaConsumer.stop();
  }
  server.close(async () => {
    await closePool();
    process.exit(0);
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
