import { env } from './config/env.js';
import { ensureDatabaseReady } from './db/init.js';
import { closePool } from './db/pool.js';
import { startKafkaConsumer } from './kafka/consumer.js';
import { disconnectSharedProducer } from './kafka/client.js';
import { logger } from './lib/logger.js';
import { createApp } from './app.js';

if (env.basicAuthUsingDefaults) {
  logger.warn('BASIC_AUTH_USER/BASIC_AUTH_PASS not set; using development defaults (refused in production).');
}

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
    logger.info({ tables: verification.existingTables }, 'Database schema verified');

    if (!kafkaConsumer && !shuttingDown) {
      kafkaConsumer = startKafkaConsumer();
    }
  } catch (error) {
    schemaState.ready = false;
    schemaState.status = 'error';
    schemaState.error = error.message;
    logger.error({ err: { message: error.message } }, 'Startup schema initialization failed; retrying in 10s');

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
  logger.info({ port: env.port }, 'FifoFlow backend listening');
});

async function shutdown(signal) {
  shuttingDown = true;
  if (retryTimer) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
  logger.info({ signal }, 'Shutting down gracefully');
  if (kafkaConsumer) {
    await kafkaConsumer.stop();
  }
  await disconnectSharedProducer();
  // SSE connections are long-lived: stop accepting and close idle/streaming sockets.
  server.closeIdleConnections?.();
  setTimeout(() => server.closeAllConnections?.(), 5000).unref();
  server.close(async () => {
    await closePool();
    process.exit(0);
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
