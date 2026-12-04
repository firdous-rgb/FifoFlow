-- FifoFlow PostgreSQL Schema (FIFO Inventory Management)
-- Idempotent initialization / migration script.

-- 1. Products master table
CREATE TABLE IF NOT EXISTS products (
    product_id VARCHAR(64) PRIMARY KEY,
    name VARCHAR(255) NOT NULL DEFAULT 'Unnamed Product',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Inventory batches created by purchase events (consumed oldest-first via FIFO)
CREATE TABLE IF NOT EXISTS inventory_batches (
    id BIGSERIAL PRIMARY KEY,
    product_id VARCHAR(64) NOT NULL REFERENCES products(product_id) ON DELETE RESTRICT,
    initial_quantity INTEGER NOT NULL CHECK (initial_quantity > 0),
    remaining_quantity INTEGER NOT NULL CHECK (remaining_quantity >= 0 AND remaining_quantity <= initial_quantity),
    unit_price NUMERIC(14, 4) NOT NULL CHECK (unit_price >= 0),
    event_timestamp TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Partial index optimized for FIFO batch lookup (oldest active batches first)
CREATE INDEX IF NOT EXISTS idx_inventory_batches_fifo
    ON inventory_batches (product_id, event_timestamp ASC, id ASC)
    WHERE remaining_quantity > 0;

CREATE INDEX IF NOT EXISTS idx_inventory_batches_product
    ON inventory_batches (product_id, event_timestamp DESC, id DESC);

-- 3. Sales records with computed total FIFO cost
CREATE TABLE IF NOT EXISTS sales (
    id BIGSERIAL PRIMARY KEY,
    product_id VARCHAR(64) NOT NULL REFERENCES products(product_id) ON DELETE RESTRICT,
    quantity_sold INTEGER NOT NULL CHECK (quantity_sold > 0),
    total_fifo_cost NUMERIC(14, 4) NOT NULL CHECK (total_fifo_cost >= 0),
    event_timestamp TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_sales_product_timestamp
    ON sales (product_id, event_timestamp DESC, id DESC);

-- 4. Per-batch allocations proving how each sale consumed specific batches
CREATE TABLE IF NOT EXISTS sale_batch_allocations (
    id BIGSERIAL PRIMARY KEY,
    sale_id BIGINT NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
    batch_id BIGINT NOT NULL REFERENCES inventory_batches(id) ON DELETE RESTRICT,
    quantity_used INTEGER NOT NULL CHECK (quantity_used > 0),
    unit_price NUMERIC(14, 4) NOT NULL CHECK (unit_price >= 0),
    line_cost NUMERIC(14, 4) NOT NULL CHECK (line_cost >= 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_sale_batch_allocations_sale
    ON sale_batch_allocations (sale_id);

CREATE INDEX IF NOT EXISTS idx_sale_batch_allocations_batch
    ON sale_batch_allocations (batch_id);

-- 5. Unified chronological ledger of purchase and sale events
CREATE TABLE IF NOT EXISTS ledger_events (
    id BIGSERIAL PRIMARY KEY,
    event_type VARCHAR(16) NOT NULL CHECK (event_type IN ('purchase', 'sale')),
    product_id VARCHAR(64) NOT NULL REFERENCES products(product_id) ON DELETE RESTRICT,
    quantity INTEGER NOT NULL CHECK (quantity > 0),
    unit_cost NUMERIC(14, 4) NOT NULL CHECK (unit_cost >= 0),
    total_cost NUMERIC(14, 4) NOT NULL CHECK (total_cost >= 0),
    batch_id BIGINT REFERENCES inventory_batches(id) ON DELETE SET NULL,
    sale_id BIGINT REFERENCES sales(id) ON DELETE SET NULL,
    event_id VARCHAR(128) UNIQUE,
    event_timestamp TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ledger_events_timeline
    ON ledger_events (event_timestamp DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_ledger_events_product_timeline
    ON ledger_events (product_id, event_timestamp DESC, id DESC);

