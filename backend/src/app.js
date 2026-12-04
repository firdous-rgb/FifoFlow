import express from 'express';
import cors from 'cors';
import { env } from './config/env.js';
import { checkDbHealth } from './db/pool.js';
import { createBasicAuthMiddleware } from './middleware/basicAuth.js';
import { createInventoryRouter } from './routes/inventoryRoutes.js';

/**
 * Builds the Express application with configurable dependencies for production and testing.
 */
export function createApp({
  dbHealthCheck = checkDbHealth,
  basicAuthOptions = {},
  inventoryRouterOptions = {},
  kafkaStatusProvider = () => ({ enabled: false, connected: false }),
} = {}) {
  const app = express();

  const corsOrigin =
    env.corsOrigin === '*'
      ? '*'
      : env.corsOrigin
          .split(',')
          .map((o) => o.trim())
          .filter(Boolean);

  app.use(cors({ origin: corsOrigin }));
  app.use(express.json());

  // Public health check endpoint
  app.get('/health', async (_req, res) => {
    const kafkaStatus = kafkaStatusProvider();
    try {
      const db = await dbHealthCheck();
      return res.json({
        status: 'ok',
        service: 'fifoflow-backend',
        database: 'connected',
        kafka: kafkaStatus,
        serverTime: db.server_time,
      });
    } catch (error) {
      return res.status(503).json({
        status: 'degraded',
        service: 'fifoflow-backend',
        database: 'disconnected',
        kafka: kafkaStatus,
        error: error.message,
      });
    }
  });

  // Protect all /api/* routes with HTTP Basic Auth
  const basicAuth = createBasicAuthMiddleware(basicAuthOptions);
  app.use('/api', basicAuth, createInventoryRouter(inventoryRouterOptions));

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

