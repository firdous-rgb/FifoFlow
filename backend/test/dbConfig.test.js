import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';
import { newDb } from 'pg-mem';
import { resolveDbSsl } from '../src/config/env.js';
import { REQUIRED_TABLES, verifyRequiredTables } from '../src/db/init.js';
import { parseCorsOrigins } from '../src/app.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SCHEMA_PATH = path.resolve(__dirname, '../src/db/schema.sql');

test('resolveDbSsl automatically enables TLS for Render External and other managed Postgres hosts', () => {
  assert.equal(
    resolveDbSsl({
      databaseUrl:
        'postgresql://user:pass@dpg-12345.oregon-postgres.render.com/fifoflow_db',
      dbSslEnv: 'false',
    }),
    true
  );

  assert.equal(
    resolveDbSsl({
      databaseUrl: 'postgresql://user:pass@ep-cool-host.ap-southeast-1.aws.neon.tech/neondb',
      dbSslEnv: undefined,
    }),
    true
  );

  // Render internal hostname (no dots) stays plain unless DB_SSL=true or sslmode=require
  assert.equal(
    resolveDbSsl({
      databaseUrl: 'postgresql://user:pass@dpg-12345-a/fifoflow_db',
      dbSslEnv: 'auto',
    }),
    false
  );

  // Localhost stays non-SSL unless requested
  assert.equal(
    resolveDbSsl({
      databaseUrl: 'postgresql://postgres:postgres@localhost:5432/fifoflow',
      dbSslEnv: 'auto',
    }),
    false
  );
  assert.equal(
    resolveDbSsl({
      databaseUrl: 'postgresql://postgres:postgres@localhost:5432/fifoflow',
      dbSslEnv: 'true',
    }),
    true
  );

  // Explicit sslmode=disable overrides host detection
  assert.equal(
    resolveDbSsl({
      databaseUrl:
        'postgresql://user:pass@dpg-12345.oregon-postgres.render.com/fifoflow_db?sslmode=disable',
      dbSslEnv: 'true',
    }),
    false
  );
});

test('verifyRequiredTables detects missing tables and passes once schema.sql is applied', async () => {
  const mem = newDb({ autoCreateForeignKeyIndices: true });
  const { Pool } = mem.adapters.createPg();
  const pool = new Pool();

  const before = await verifyRequiredTables(pool);
  assert.equal(before.ok, false);
  assert.deepEqual(before.missingTables, REQUIRED_TABLES);

  const schemaSql = await fs.readFile(SCHEMA_PATH, 'utf8');
  mem.public.none(schemaSql);

  const after = await verifyRequiredTables(pool);
  assert.equal(after.ok, true);
  assert.deepEqual(after.missingTables, []);
  assert.deepEqual(after.existingTables, REQUIRED_TABLES);
});

test('parseCorsOrigins normalizes trailing slashes and comma-separated origins', () => {
  assert.equal(parseCorsOrigins('*'), '*');
  assert.deepEqual(
    parseCorsOrigins('https://fifoflow.vercel.app/, http://localhost:5173/ '),
    ['https://fifoflow.vercel.app', 'http://localhost:5173']
  );
});
