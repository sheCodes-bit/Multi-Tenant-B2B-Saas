-- =============================================================================
-- Multi-Tenant B2B SaaS PostgreSQL Schema (Shared Database, Shared Schema)
-- Every tenant-owned table enforces strict tenant_id scoping.
-- =============================================================================

CREATE TABLE IF NOT EXISTS tenants (
    id          VARCHAR(64) PRIMARY KEY,
    name        VARCHAR(255) NOT NULL,
    plan        VARCHAR(32) NOT NULL DEFAULT 'enterprise',
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS users (
    id            BIGSERIAL PRIMARY KEY,
    tenant_id     VARCHAR(64) NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    email         VARCHAR(255) NOT NULL,
    full_name     VARCHAR(255) NOT NULL,
    password_hash VARCHAR(255) NOT NULL,
    role          VARCHAR(32) NOT NULL DEFAULT 'admin',
    created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (tenant_id, email)
);

CREATE TABLE IF NOT EXISTS products (
    id          BIGSERIAL PRIMARY KEY,
    tenant_id   VARCHAR(64) NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    sku         VARCHAR(64) NOT NULL,
    name        VARCHAR(255) NOT NULL,
    price_cents INTEGER NOT NULL CHECK (price_cents >= 0),
    stock       INTEGER NOT NULL DEFAULT 0 CHECK (stock >= 0),
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (tenant_id, sku)
);

CREATE TABLE IF NOT EXISTS orders (
    id            BIGSERIAL PRIMARY KEY,
    tenant_id     VARCHAR(64) NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    order_number  VARCHAR(64) NOT NULL,
    customer_name VARCHAR(255) NOT NULL,
    status        VARCHAR(32) NOT NULL DEFAULT 'PENDING',
    total_cents   INTEGER NOT NULL DEFAULT 0 CHECK (total_cents >= 0),
    created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (tenant_id, order_number)
);

CREATE TABLE IF NOT EXISTS order_items (
    id               BIGSERIAL PRIMARY KEY,
    tenant_id        VARCHAR(64) NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    order_id         BIGINT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    product_id       BIGINT NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
    product_name     VARCHAR(255) NOT NULL,
    quantity         INTEGER NOT NULL CHECK (quantity > 0),
    unit_price_cents INTEGER NOT NULL CHECK (unit_price_cents >= 0),
    created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Supporting tenant-scoped indexes
CREATE INDEX IF NOT EXISTS idx_users_tenant_email
    ON users (tenant_id, email);

CREATE INDEX IF NOT EXISTS idx_products_tenant_id
    ON products (tenant_id, id);

CREATE INDEX IF NOT EXISTS idx_order_items_tenant_order
    ON order_items (tenant_id, order_id);

-- Primary composite index benchmarked in benchmark.sql / benchmark.js
CREATE INDEX IF NOT EXISTS idx_orders_tenant_created_at
    ON orders (tenant_id, created_at DESC);
