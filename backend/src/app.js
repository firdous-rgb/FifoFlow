import crypto from 'node:crypto';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import swaggerUi from 'swagger-ui-express';
import { env } from './config/env.js';
import { checkDbHealth } from './db/pool.js';
import { AppError, isDomainError, toDomainError } from './errors/inventoryErrors.js';
import { logger as defaultLogger } from './lib/logger.js';
import { createBasicAuthMiddleware } from './middleware/basicAuth.js';
import { openApiSpec } from './openapi.js';
import { createInventoryRouter } from './routes/inventoryRoutes.js';
import { rejectedEventsService as defaultRejectedEvents } from './services/rejectedEventsService.js';

const REQUEST_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;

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

/** Wraps an async Express handler so rejections reach next(err) (Express 4 does not do this). */
const asyncHandler = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

function sendError(res, status, body) {
  if (res.headersSent) return res.end();
  return res.status(status).json(body);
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
  logger = defaultLogger,
  bodyLimit = env.bodyLimit,
} = {}) {
  const app = express();
  app.disable('x-powered-by');
  // Behind nginx on the same host: trust loopback so req.ip is the real client (rate limiting).
  app.set('trust proxy', env.trustProxy);

  const rejectedEventsService =
    inventoryRouterOptions.rejectedEventsService ?? defaultRejectedEvents;

  // Structured access log + request id propagation (X-Request-Id in, X-Request-Id out).
  app.use(
    pinoHttp({
      logger,
      quietReqLogger: true,
      genReqId(req, res) {
        const incoming = req.headers['x-request-id'];
        const id =
          typeof incoming === 'string' && REQUEST_ID_PATTERN.test(incoming) ? incoming : crypto.randomUUID();
        res.setHeader('X-Request-Id', id);
        return id;
      },
      customLogLevel(_req, res, err) {
        if (err || res.statusCode >= 500) return 'error';
        if (res.statusCode >= 400) return 'warn';
        return 'info';
      },
      serializers: {
        req: (req) => ({ id: req.id, method: req.method, url: req.url, remoteAddress: req.remoteAddress }),
        res: (res) => ({ statusCode: res.statusCode }),
      },
    })
  );

  app.use(
    helmet({
      // JSON API + self-hosted Swagger UI (its inline <style> needs 'unsafe-inline' for styles only).
      contentSecurityPolicy: {
        useDefaults: false,
        directives: {
          defaultSrc: ["'none'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'", "'unsafe-inline'"],
          imgSrc: ["'self'", 'data:'],
          connectSrc: ["'self'"],
          fontSrc: ["'self'", 'data:'],
          baseUri: ["'none'"],
          frameAncestors: ["'none'"],
          formAction: ["'none'"],
        },
      },
      crossOriginResourcePolicy: { policy: 'cross-origin' },
    })
  );

  const corsOrigin = parseCorsOrigins(corsOriginConfig);
  app.use(cors({ origin: corsOrigin, exposedHeaders: ['X-Request-Id', 'Retry-After'] }));

  // Public health check endpoint (never exposes raw database errors).
  app.get(
    '/health',
    asyncHandler(async (req, res) => {
      const kafkaStatus = kafkaStatusProvider();
      const schemaStatus = dbSchemaStatusProvider();

      let db;
      try {
        db = await dbHealthCheck();
      } catch (error) {
        req.log.error({ err: { message: error.message, code: error.code } }, 'Health check: database unreachable');
        return res.status(503).json({
          status: 'degraded',
          service: 'fifoflow-backend',
          database: 'disconnected',
          schema: schemaStatus.status,
          kafka: kafkaStatus,
          error: 'Database unavailable',
        });
      }

      if (!schemaStatus.ready) {
        return res.status(503).json({
          status: 'degraded',
          service: 'fifoflow-backend',
          database: 'connected',
          schema: schemaStatus.status,
          schemaError: schemaStatus.error ? 'Schema initialization failed' : undefined,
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
    })
  );

  // API documentation (public: describes the contract, exposes no data).
  app.get('/api/openapi.json', (_req, res) => res.json(openApiSpec));
  app.use(
    '/api/docs',
    swaggerUi.serveFiles(openApiSpec),
    swaggerUi.setup(openApiSpec, {
      customSiteTitle: 'FifoFlow API',
      swaggerOptions: { validatorUrl: null, persistAuthorization: true },
    })
  );

  // Ensure DB schema is initialized before running /api/* queries
  const requireReadySchema = asyncHandler(async (_req, res, next) => {
    if (typeof waitForDbSchema === 'function') {
      await waitForDbSchema();
    }
    const schemaStatus = dbSchemaStatusProvider();
    if (!schemaStatus.ready) {
      return res.status(503).json({
        error:
          schemaStatus.status === 'error'
            ? 'Database is unavailable. Please retry shortly.'
            : 'Database schema is still initializing. Please retry shortly.',
        code: 'DB_SCHEMA_NOT_READY',
        schema: schemaStatus.status,
      });
    }
    return next();
  });

  // Protect all other /api/* routes: Basic Auth first, THEN parse bodies (unauthenticated
  // clients cannot make the server buffer/parse payloads), then schema readiness.
  const basicAuth = createBasicAuthMiddleware(basicAuthOptions);
  app.use(
    '/api',
    basicAuth,
    express.json({ limit: bodyLimit }),
    requireReadySchema,
    createInventoryRouter(inventoryRouterOptions)
  );

  app.use('/api', (req, res) =>
    sendError(res, 404, { error: `Route ${req.method} ${req.originalUrl} not found`, code: 'NOT_FOUND' })
  );

  // Central JSON error handler: every error body is { error, code, details? }.
  // eslint-disable-next-line no-unused-vars
  app.use(async (rawErr, req, res, _next) => {
    if (rawErr?.type === 'entity.parse.failed') {
      if (req.method === 'POST' && req.path === '/api/events') {
        await rejectedEventsService.record({
          source: 'http',
          rawPayload: typeof rawErr.body === 'string' ? rawErr.body : null,
          errorCode: 'INVALID_JSON',
          errorMessage: rawErr.message,
        });
      }
      return sendError(res, 400, { error: 'Invalid JSON request body', code: 'INVALID_JSON' });
    }
    if (rawErr?.type === 'entity.too.large') {
      return sendError(res, 413, { error: `Request body exceeds ${bodyLimit}`, code: 'PAYLOAD_TOO_LARGE' });
    }

    const err = toDomainError(rawErr);
    if (err instanceof AppError && err.statusCode < 500) {
      const body = { error: err.message, code: err.code };
      if (err.details && Object.keys(err.details).length > 0) body.details = err.details;
      if (err.code === 'INSUFFICIENT_STOCK') {
        // Backward-compatible top-level fields.
        body.product_id = err.productId;
        body.requested_quantity = err.requestedQuantity;
        body.available_quantity = err.availableQuantity;
      }
      if (!isDomainError(err)) req.log?.debug({ code: err.code }, err.message);
      return sendError(res, err.statusCode, body);
    }

    req.log?.error({ err: rawErr }, 'Unhandled error');
    return sendError(res, 500, { error: 'Internal server error', code: 'INTERNAL_ERROR' });
  });

  return app;
}
