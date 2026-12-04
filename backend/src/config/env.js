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

  databaseUrl: process.env.DATABASE_URL || '',
  dbSsl: process.env.DB_SSL === 'true',
  dbPoolMax: parseInteger(process.env.DB_POOL_MAX, 10),
  dbIdleTimeoutMs: parseInteger(process.env.DB_IDLE_TIMEOUT_MS, 30000),
  dbConnectionTimeoutMs: parseInteger(process.env.DB_CONNECTION_TIMEOUT_MS, 5000),

  basicAuthUser: process.env.BASIC_AUTH_USER || 'admin',
  basicAuthPass: process.env.BASIC_AUTH_PASS || '',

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