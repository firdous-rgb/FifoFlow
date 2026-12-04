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

const databaseUrl = process.env.DATABASE_URL || '';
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
  nodeEnv: process.env.NODE_ENV || 'development',
  port: parseInteger(process.env.PORT, 4000),
  corsOrigin: process.env.CORS_ORIGIN || '*',

  databaseUrl,
  dbSsl: resolveDbSsl({ databaseUrl, dbSslEnv: process.env.DB_SSL }),
  dbPoolMax: parseInteger(process.env.DB_POOL_MAX, 10),
  dbIdleTimeoutMs: parseInteger(process.env.DB_IDLE_TIMEOUT_MS, 30000),
  dbConnectionTimeoutMs: parseInteger(process.env.DB_CONNECTION_TIMEOUT_MS, 10000),

  basicAuthUser: process.env.BASIC_AUTH_USER || 'admin',
  basicAuthPass: process.env.BASIC_AUTH_PASS || 'fifoflow123',

  kafkaEnabled:
    process.env.KAFKA_ENABLED !== undefined
      ? process.env.KAFKA_ENABLED === 'true'
      : kafkaBrokers.length > 0,
  kafkaBrokers,
  kafkaClientId: process.env.KAFKA_CLIENT_ID || 'fifoflow-backend',
  kafkaGroupId: process.env.KAFKA_GROUP_ID || 'fifoflow-inventory-consumer',
  kafkaTopic: process.env.KAFKA_TOPIC || 'inventory-events',
  kafkaSecurityProtocol: kafkaSecurityProtocol || (resolveKafkaSsl() ? 'SASL_SSL' : 'PLAINTEXT'),
  kafkaSsl: resolveKafkaSsl(),
  kafkaMechanism: kafkaRawMechanism.trim().toLowerCase(),
  kafkaUsername,
  kafkaPassword,
};
