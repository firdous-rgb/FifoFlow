import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Load backend/.env first if present, then fall back to repository root .env
const candidateEnvPaths = [
  path.resolve(__dirname, '../../.env'),
  path.resolve(__dirname, '../../../.env'),
];

for (const envPath of candidateEnvPaths) {
  if (fs.existsSync(envPath)) {
    dotenv.config({ path: envPath });
    break;
  }
}

function parseInteger(value, fallback) {
  const parsed = Number.parseInt(value, 10);
  return Number.isNaN(parsed) ? fallback : parsed;
}

function parseBrokers(value) {
  if (!value || typeof value !== 'string') return [];
  return value
    .split(',')
    .map((b) => b.trim())
    .filter(Boolean);
}

const MANAGED_TLS_DB_HOST_PATTERN =
  /\.(render\.com|neon\.tech|supabase\.co|rds\.amazonaws\.com|aivencloud\.com|elephantsql\.com)$/i;

/**
 * Determines whether PostgreSQL SSL should be enabled for a given connection string.
 * Managed cloud hosts (e.g. Render External, Neon, Supabase) require TLS even when
 * ?sslmode=require is omitted from DATABASE_URL.
 */
export function resolveDbSsl({ databaseUrl = '', dbSslEnv = process.env.DB_SSL } = {}) {
  const rawSsl = typeof dbSslEnv === 'string' ? dbSslEnv.trim().toLowerCase() : '';
  let hostname = '';
  let sslMode = '';

  if (databaseUrl) {
    try {
      const parsed = new URL(databaseUrl);
      hostname = parsed.hostname || '';
      sslMode = (parsed.searchParams.get('sslmode') || '').trim().toLowerCase();
    } catch {
      const lower = databaseUrl.toLowerCase();
      if (lower.includes('sslmode=disable')) sslMode = 'disable';
      else if (lower.includes('sslmode=require')) sslMode = 'require';
    }
  }

  if (sslMode === 'disable') {
    return false;
  }
  if (['require', 'verify-ca', 'verify-full', 'prefer'].includes(sslMode)) {
    return true;
  }
  if (MANAGED_TLS_DB_HOST_PATTERN.test(hostname)) {
    return true;
  }
  if (rawSsl === 'true') {
    return true;
  }
  if (rawSsl === 'false') {
    return false;
  }

  // Auto mode (DB_SSL unset or 'auto'): enable TLS for external FQDNs, keep plain for localhost/internal names
  const isLocalHost =
    !hostname || hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1';
  return !isLocalHost && hostname.includes('.');
}

function parseBoolean(value, fallback) {
  if (value === undefined || value === null || String(value).trim() === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(String(value).trim().toLowerCase());
}

/**
 * Resolves HTTP Basic Auth credentials. In production, missing credentials are a fatal
 * misconfiguration (we never fall back to well-known defaults on a public deployment).
 */
export function resolveBasicAuthCredentials({
  nodeEnv = process.env.NODE_ENV || 'development',
  user = process.env.BASIC_AUTH_USER,
  pass = process.env.BASIC_AUTH_PASS,
} = {}) {
  const hasUser = typeof user === 'string' && user.length > 0;
  const hasPass = typeof pass === 'string' && pass.length > 0;
  if (hasUser && hasPass) {
    return { user, pass, usingDefaults: false };
  }
  if (nodeEnv === 'production') {
    throw new Error(
      'BASIC_AUTH_USER and BASIC_AUTH_PASS must be set when NODE_ENV=production; refusing to start with default credentials.'
    );
  }
  return { user: hasUser ? user : 'admin', pass: hasPass ? pass : 'fifoflow123', usingDefaults: true };
}

const databaseUrl = process.env.DATABASE_URL || '';
const nodeEnv = process.env.NODE_ENV || 'development';
const basicAuth = resolveBasicAuthCredentials({ nodeEnv });
const kafkaBrokers = parseBrokers(process.env.KAFKA_BROKERS);
const kafkaUsername = process.env.KAFKA_USERNAME || '';
const kafkaPassword = process.env.KAFKA_PASSWORD || '';
const kafkaHasSasl = Boolean(kafkaUsername && kafkaPassword);
const kafkaSecurityProtocol = (process.env.KAFKA_SECURITY_PROTOCOL || '').trim().toUpperCase();
const kafkaRawMechanism =
  process.env.KAFKA_SASL_MECHANISM || process.env.KAFKA_MECHANISM || 'plain';

function resolveKafkaSsl() {
  if (process.env.KAFKA_SSL !== undefined && process.env.KAFKA_SSL !== '') {
    return process.env.KAFKA_SSL === 'true';
  }
  if (kafkaSecurityProtocol === 'SASL_SSL' || kafkaSecurityProtocol === 'SSL') {
    return true;
  }
  if (kafkaSecurityProtocol === 'PLAINTEXT' || kafkaSecurityProtocol === 'SASL_PLAINTEXT') {
    return false;
  }
  return kafkaHasSasl;
}

export const env = {
  nodeEnv,
  port: parseInteger(process.env.PORT, 4000),
  corsOrigin: process.env.CORS_ORIGIN || '*',
  logLevel: process.env.LOG_LEVEL || (process.env.NODE_TEST_CONTEXT ? 'silent' : 'info'),
  bodyLimit: process.env.BODY_LIMIT || '100kb',
  // Express "trust proxy" setting; default trusts loopback (nginx on the same host) for req.ip.
  trustProxy: process.env.TRUST_PROXY || 'loopback',
  authMaxFailures: parseInteger(process.env.AUTH_MAX_FAILURES, 20),
  authFailureWindowMs: parseInteger(process.env.AUTH_FAILURE_WINDOW_MS, 15 * 60 * 1000),

  databaseUrl,
  dbSsl: resolveDbSsl({ databaseUrl, dbSslEnv: process.env.DB_SSL }),
  dbPoolMax: parseInteger(process.env.DB_POOL_MAX, 10),
  dbIdleTimeoutMs: parseInteger(process.env.DB_IDLE_TIMEOUT_MS, 30000),
  dbConnectionTimeoutMs: parseInteger(process.env.DB_CONNECTION_TIMEOUT_MS, 10000),
  // Verify the server certificate when TLS is used (set false only for self-signed dev hosts).
  dbSslRejectUnauthorized: parseBoolean(process.env.DB_SSL_REJECT_UNAUTHORIZED, true),

  basicAuthUser: basicAuth.user,
  basicAuthPass: basicAuth.pass,
  basicAuthUsingDefaults: basicAuth.usingDefaults,

  kafkaEnabled:
    process.env.KAFKA_ENABLED !== undefined
      ? process.env.KAFKA_ENABLED === 'true'
      : kafkaBrokers.length > 0,
  kafkaBrokers,
  kafkaClientId: process.env.KAFKA_CLIENT_ID || 'fifoflow-backend',
  kafkaGroupId: process.env.KAFKA_GROUP_ID || 'fifoflow-inventory-consumer',
  kafkaTopic: process.env.KAFKA_TOPIC || 'inventory-events',
  kafkaMaxProcessingAttempts: parseInteger(process.env.KAFKA_MAX_PROCESSING_ATTEMPTS, 5),
  kafkaRetryBackoffMs: parseInteger(process.env.KAFKA_RETRY_BACKOFF_MS, 500),
  kafkaSecurityProtocol: kafkaSecurityProtocol || (resolveKafkaSsl() ? 'SASL_SSL' : 'PLAINTEXT'),
  kafkaSsl: resolveKafkaSsl(),
  kafkaMechanism: kafkaRawMechanism.trim().toLowerCase(),
  kafkaUsername,
  kafkaPassword,
};
