import pino from 'pino';
import { env } from '../config/env.js';

/**
 * Application-wide structured JSON logger. Silent under `node --test` unless LOG_LEVEL is set.
 */
export const logger = pino({
  level: env.logLevel,
  base: { service: 'fifoflow-backend' },
  timestamp: pino.stdTimeFunctions.isoTime,
  redact: {
    paths: ['req.headers.authorization', 'req.headers.cookie', '*.password', '*.pass'],
    censor: '[redacted]',
  },
});
