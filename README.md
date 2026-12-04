# FifoFlow

**First in. First out. Always in flow.**

Real-time FIFO inventory management for a small trading business. Purchase and sale events stream through **Kafka** (`inventory-events`), a Node.js consumer applies **FIFO costing** inside PostgreSQL transactions, and a React dashboard shows stock, valuation and a batch-level ledger as events arrive.

## Live links

| | URL |
|---|---|
| Frontend (dashboard) | http://89.251.29.155:4190 |
| Backend API (base) | http://89.251.29.155:4190/api |
| Health check (public) | http://89.251.29.155:4190/health |
| API docs (Swagger / OpenAPI) | http://89.251.29.155:4190/api/docs |

**Login:** `admin` / `admin123` (HTTP Basic Auth, the same credentials for the dashboard and the API)

```bash
curl -u admin:admin123 http://89.251.29.155:4190/api/stock
```

## Architecture

```mermaid
flowchart LR
  SIM[Simulator<br/>npm run simulate:kafka<br/>or dashboard button] -->|produce| K[(Kafka / Redpanda<br/>topic: inventory-events)]
  K -->|consume| C[Kafka consumer<br/>Node.js]
  API[Express REST API<br/>Basic Auth] --> F[FIFO engine]
  C --> F
  F -->|transaction + row locks| DB[(PostgreSQL)]
  DB --> API
  API -->|REST + SSE live stream| UI[React dashboard]
```

| Layer | Tech |
|---|---|
| Backend | Node.js 24, Express 4, kafkajs, pg, pino, helmet |
| Database | PostgreSQL 16 |
| Messaging | Apache Kafka API via Redpanda (topic `inventory-events`) |
| Frontend | React 19, Vite, Recharts, Sonner |
| Deployment | Linux VPS: nginx (static frontend and `/api` reverse proxy), systemd (backend), Docker (PostgreSQL, Redpanda) |

## FIFO logic

Every purchase creates an **inventory batch**. Every sale consumes the **oldest batches first**.

1. **Purchase** (`product_id`, `quantity`, `unit_price`, `timestamp`): upsert the product, insert an `inventory_batches` row with `remaining_quantity = quantity`, and write a `purchase` ledger event.
2. **Sale** (`product_id`, `quantity`, `timestamp`; no unit price needed). In one transaction:
   - Lock the product row (`SELECT ... FOR UPDATE`). Concurrent sales of the same SKU are serialized, so stock can never be oversold.
   - Select batches with `remaining_quantity > 0` and `event_timestamp <= sale timestamp`, ordered by `event_timestamp ASC, id ASC`, and lock them (`FOR UPDATE`).
   - Walk the batches, taking `min(remaining, still_needed)` from each. Write one `sale_batch_allocations` row per batch (quantity used, batch unit price, line cost) and decrement that batch.
   - If total stock is short, the whole transaction rolls back with `409 INSUFFICIENT_STOCK`. Nothing is partially consumed.
   - The sale's FIFO cost (COGS) is the sum of its line costs. It is stored on `sales.total_fifo_cost` and in the ledger.
3. **Money** is computed with scaled integers, not floats, and stored as `NUMERIC(14,4)`, so there is no `0.1 + 0.2` drift.
4. **Idempotency:** each event carries an `event_id` (or an `Idempotency-Key` header). Replays return the original result. The same id with a different payload returns `409`. Kafka redeliveries are therefore safe.

**Worked example**

| Event | Qty | Unit price | Effect |
|---|---|---|---|
| Purchase B1 | 20 | $45 | Batch B1: 20 left |
| Purchase B2 | 15 | $52 | Batch B2: 15 left |
| Sale | 25 | — | 20 × $45 from B1 + 5 × $52 from B2 = **$1,160 COGS** |

After the sale, stock is 10 units (all from B2), inventory value is $520 and the average cost is $52.00.

**Stock overview values:**
- Current quantity = sum of `remaining_quantity`
- Total inventory cost = sum of `remaining_quantity × unit_price` over the remaining batches
- Average cost per unit = total inventory cost ÷ current quantity

## Data model

| Table | Purpose |
|---|---|
| `products` | Product catalog (`product_id` PK, name) |
| `inventory_batches` | One row per purchase: initial and remaining quantity, unit price, timestamp |
| `sales` | One row per sale: quantity, total FIFO cost, optional selling price and revenue |
| `sale_batch_allocations` | Exactly which batches each sale consumed, with quantity and cost per batch |
| `ledger_events` | Chronological purchase and sale ledger used by the dashboard |
| `rejected_events` | Dead-letter store for invalid or unfulfillable events from Kafka or HTTP |

The schema is in `backend/src/db/schema.sql`. It is idempotent and applied automatically on startup under an advisory lock.

## Kafka event format

```json
{
  "event_id": "optional-unique-id",
  "product_id": "PRD001",
  "product_name": "Wireless Barcode Scanner",
  "event_type": "purchase",
  "quantity": 50,
  "unit_price": 100.0,
  "timestamp": "2025-07-12T10:00:00Z"
}
```

For `"event_type": "sale"`, `unit_price` is optional. If it is present, it is treated as the **selling** price and used for revenue and margin. Cost always comes from FIFO.

Invalid JSON, validation failures and insufficient stock are written to `rejected_events` (shown on the dashboard) instead of blocking the partition. Unexpected errors are retried with capped backoff.

## API

All `/api/*` routes except the docs require Basic Auth. The full spec is at `/api/docs`.

| Method | Path | Description |
|---|---|---|
| GET | `/health` | DB, schema and Kafka status (public) |
| GET | `/api/stock` | Per-product quantity, inventory cost, average cost |
| GET | `/api/ledger?product_id=&event_type=&limit=&before_id=` | Ledger with FIFO allocations; cursor paging |
| POST | `/api/events` | Ingest one purchase or sale directly |
| POST | `/api/simulate` | `{ "count": 5-10, "direct": false }` publishes dummy events to Kafka |
| GET | `/api/products/:id/batches` | A product's batch queue, oldest first |
| GET | `/api/sales/:id` | One sale with its batch allocations |
| GET | `/api/metrics/summary` | Totals: inventory value, COGS, revenue, margin |
| GET | `/api/metrics/timeseries` | Running inventory value, COGS and revenue per event |
| GET | `/api/rejected-events` | Dead-lettered events |
| GET | `/api/stream` | Server-Sent Events for live dashboard updates |

## Run locally

Requires Node 20+ and Docker.

```bash
# 1. Start PostgreSQL and Redpanda (Kafka API)
docker run -d --name fifoflow-db -e POSTGRES_USER=postgres -e POSTGRES_PASSWORD=postgres \
  -e POSTGRES_DB=fifoflow -p 5432:5432 postgres:16-alpine
docker run -d --name redpanda -p 19092:19092 docker.redpanda.com/redpandadata/redpanda:v24.2.7 \
  redpanda start --mode dev-container --smp 1 \
  --kafka-addr internal://0.0.0.0:9092,external://0.0.0.0:19092 \
  --advertise-kafka-addr internal://redpanda:9092,external://localhost:19092

# 2. Backend
cd backend
cp .env.example .env   # then set DATABASE_URL, KAFKA_ENABLED=true, KAFKA_BROKERS=localhost:19092
npm install
npm run db:init
npm run dev            # API on http://localhost:4000, Kafka consumer starts automatically

# 3. Frontend (new terminal)
cd frontend
npm install
npm run dev            # http://localhost:5173 (proxies /api to :4000)
```

### Run the Kafka producer (simulator) locally

`backend/src/scripts/simulateKafka.js` generates 5–10 realistic, chronologically ordered purchase and sale events and publishes them to `inventory-events`:

```bash
cd backend
npm run simulate:kafka                         # publish 8 events to Kafka
npm run simulate:kafka -- --count 10 --delay 300
npm run simulate:kafka -- --dry-run            # print events without sending
npm run simulate:kafka -- --http --url http://localhost:4000   # send via REST instead of Kafka
npm run kafka:verify                           # check broker connectivity and the topic
```

The dashboard's **Ingest events** button does the same through `POST /api/simulate`.

## Tests

```bash
cd backend
npm test        # 38 tests: FIFO engine, money math, ingestion, Kafka handler, API, auth
```

The tests run against an in-memory PostgreSQL (pg-mem). They cover:
- Multi-batch FIFO consumption and allocation accuracy
- Insufficient stock rollback
- Time-ordered consumption
- Idempotent replays and conflicts
- Bad Kafka payloads
- Money precision
- Auth

## Project structure

```text
backend/src
  app.js, server.js          Express app (helmet, request ids, error handler) and bootstrap
  config/env.js              Environment loading and validation
  db/                        pool + transaction helper, schema.sql, init (advisory lock)
  services/fifoService.js    FIFO engine and read models
  services/eventIngestionService.js   Event validation and normalization
  kafka/                     Producer (idempotent singleton) and consumer (retries, dead letters)
  routes/inventoryRoutes.js  REST + SSE endpoints
  middleware/basicAuth.js    Constant-time Basic Auth with failed-attempt rate limiting
  openapi.js                 OpenAPI 3 spec served at /api/docs
  scripts/simulateKafka.js   Kafka producer / simulator CLI
frontend/src
  components/                Dashboard, KPIs, charts, stock, ledger, product batch drawer, event console
  hooks/                     Data loading, live stream (SSE with polling fallback), theme
  api/client.js              Typed API client
```

## Design notes and trade-offs

- **Correctness under concurrency** comes from row locks inside a single transaction, not application-level locks. Sales of different products run in parallel; sales of the same product are serialized.
- **Basic Auth** is required by the brief. The browser keeps the token in `sessionStorage` for the tab session only. In production I'd use short-lived signed tokens over HTTPS.
- **Live updates** use Server-Sent Events, with an automatic fallback to 5-second polling.
- **Next steps:**
  - A real-Postgres concurrency stress test in CI.
  - docker-compose for one-command local startup.
  - HTTPS with a domain.
  - Returns and adjustments as event types.
