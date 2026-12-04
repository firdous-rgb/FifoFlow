import express from 'express';
import cors from 'cors';
import { env } from './config/env.js';
import { checkDbHealth } from './db/pool.js';
import { createBasicAuthMiddleware } from './middleware/basicAuth.js';
import { createInventoryRouter } from './routes/inventoryRoutes.js';

export function parseCorsOrigins(rawOrigin = env.corsOrigin) {
  if (!rawOrigin || rawOrigin.trim() === '*') {
    return '*';
  }
  const origins = rawOrigin
    .split(',')
    .map((o) => o.trim().replace(/\/+$/, ''))
    .filter(Boolean);
  return origins.length > 0 ? origins : '*';
}

/**
 * Builds the Express application with configurable dependencies for production and testing.
 */
export function createApp({
  dbHealthCheck = checkDbHealth,
  dbSchemaStatusProvider = () => ({ ready: true, status: 'ready', error: null }),
  waitForDbSchema = null,
  corsOriginConfig = env.corsOrigin,
  basicAuthOptions = {},
  inventoryRouterOptions = {},
  kafkaStatusProvider = () => ({ enabled: false, connected: false }),
} = {}) {
  const app = express();

  const corsOrigin = parseCorsOrigins(corsOriginConfig);
  app.use(cors({ origin: corsOrigin }));
  app.use(express.json());

  // Public health check endpoint
  app.get('/health', async (_req, res) => {
    const kafkaStatus = kafkaStatusProvider();
    const schemaStatus = dbSchemaStatusProvider();

    try {
      const db = await dbHealthCheck();
      if (!schemaStatus.ready) {
        return res.status(503).json({
          status: 'degraded',
          service: 'fifoflow-backend',
          database: 'connected',
          schema: schemaStatus.status,
          schemaError: schemaStatus.error || undefined,
          kafka: kafkaStatus,
          serverTime: db.server_time,
        });
      }

      return res.json({
        status: 'ok',
        service: 'fifoflow-backend',
        database: 'connected',
        schema: schemaStatus.status,
        kafka: kafkaStatus,
        serverTime: db.server_time,
      });
    } catch (error) {
      return res.status(503).json({
        status: 'degraded',
        service: 'fifoflow-backend',
        database: 'disconnected',
        schema: schemaStatus.status,
        kafka: kafkaStatus,
        error: error.message,
      });
    }
  });

  // Ensure DB schema is initialized before running /api/* queries
  async function requireReadySchema(_req, res, next) {
    if (typeof waitForDbSchema === 'function') {
      await waitForDbSchema();
    }
    const schemaStatus = dbSchemaStatusProvider();
    if (!schemaStatus.ready) {
      return res.status(503).json({
        error:
          schemaStatus.error ||
          'Database schema is still initializing. Please retry shortly.',
        code: 'DB_SCHEMA_NOT_READY',
        schema: schemaStatus.status,
      });
    }
    return next();
  }

  // Protect all /api/* routes with HTTP Basic Auth + schema readiness check
  const basicAuth = createBasicAuthMiddleware(basicAuthOptions);
  app.use('/api', basicAuth, requireReadySchema, createInventoryRouter(inventoryRouterOptions));

  // Return structured JSON on malformed JSON request bodies
  app.use((err, _req, res, next) => {
    if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
      return res.status(400).json({
        error: 'Invalid JSON request body',
        code: 'INVALID_JSON',
      });
    }
    return next(err);
  });

  return app;
}
