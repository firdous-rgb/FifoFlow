# FifoFlow

**Inventory Management System (FIFO) — Real-Time Ingestion & Live Dashboard**

## Project Structure

```text
FifoFlow/
├── .env.example
├── backend/
│   ├── .env.example
│   ├── package.json
│   └── src/
│       ├── config/env.js       # Environment variable loader
│       ├── db/
│       │   ├── pool.js         # PostgreSQL connection pool & transaction helper
│       │   ├── schema.sql      # Idempotent PostgreSQL DDL schema
│       │   └── init.js         # Schema migration / initialization script
│       └── server.js           # Express application entry point
└── frontend/
    ├── .env.example
    ├── index.html
    ├── package.json
    ├── vite.config.js
    └── src/
        ├── App.jsx
        ├── index.css
        └── main.jsx
```

## Database Schema

Defined in `backend/src/db/schema.sql`:

1. `products`: Master product catalog (`product_id` PK, `name`, `created_at`).
2. `inventory_batches`: Purchase lots tracked with `initial_quantity`, `remaining_quantity`, `unit_price`, and `event_timestamp` (indexed on `(product_id, event_timestamp ASC, id ASC) WHERE remaining_quantity > 0` for FIFO consumption).
3. `sales`: Completed sales with `quantity_sold`, `total_fifo_cost`, and `event_timestamp`.
4. `sale_batch_allocations`: Line-item breakdown linking each sale to the exact batches consumed (`quantity_used`, `unit_price`, `line_cost`).
5. `ledger_events`: Unified chronological ledger recording `purchase` and `sale` events with quantities, unit/FIFO costs, and timestamps.

## Setup (Step 1)

1. Copy `.env.example` to `backend/.env` and set `DATABASE_URL` to your PostgreSQL instance.
2. Initialize the database schema:
   ```bash
   cd backend
   npm install
   npm run db:init
   ```
3. Start the backend API:
   ```bash
   npm run dev
   ```
4. Start the frontend:
   ```bash
   cd ../frontend
   npm install
   npm run dev
   ```

