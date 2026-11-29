-- =============================================================================
-- benchmark.sql: EXPLAIN ANALYZE before and after composite index
-- Index under test: idx_orders_tenant_created_at ON orders (tenant_id, created_at DESC)
-- Prerequisite: Run `npm run seed:100k` so orders table has 100,000+ rows.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. BEFORE COMPOSITE INDEX (Sequential Scan + Top-N Sort)
-- -----------------------------------------------------------------------------
DROP INDEX IF EXISTS idx_orders_tenant_created_at;
ANALYZE orders;
ANALYZE order_items;

EXPLAIN (ANALYZE, BUFFERS)
SELECT
  o.id,
  o.tenant_id,
  o.order_number,
  o.customer_name,
  o.status,
  o.total_cents,
  o.created_at,
  COALESCE(
    json_agg(
      json_build_object(
        'id', oi.id,
        'product_id', oi.product_id,
        'product_name', oi.product_name,
        'quantity', oi.quantity,
        'unit_price_cents', oi.unit_price_cents
      )
      ORDER BY oi.id ASC
    ) FILTER (WHERE oi.id IS NOT NULL),
    '[]'::json
  ) AS items
FROM (
  SELECT id, tenant_id, order_number, customer_name, status, total_cents, created_at
  FROM orders
  WHERE tenant_id = 'tenant-a'
  ORDER BY created_at DESC
  LIMIT 200
) o
LEFT JOIN order_items oi
  ON oi.order_id = o.id AND oi.tenant_id = o.tenant_id
GROUP BY o.id, o.tenant_id, o.order_number, o.customer_name, o.status, o.total_cents, o.created_at
ORDER BY o.created_at DESC;

-- -----------------------------------------------------------------------------
-- 2. CREATE COMPOSITE INDEX (tenant_id, created_at DESC)
-- -----------------------------------------------------------------------------
CREATE INDEX idx_orders_tenant_created_at
  ON orders (tenant_id, created_at DESC);
ANALYZE orders;
ANALYZE order_items;

-- -----------------------------------------------------------------------------
-- 3. AFTER COMPOSITE INDEX (Index Scan using idx_orders_tenant_created_at)
-- -----------------------------------------------------------------------------
EXPLAIN (ANALYZE, BUFFERS)
SELECT
  o.id,
  o.tenant_id,
  o.order_number,
  o.customer_name,
  o.status,
  o.total_cents,
  o.created_at,
  COALESCE(
    json_agg(
      json_build_object(
        'id', oi.id,
        'product_id', oi.product_id,
        'product_name', oi.product_name,
        'quantity', oi.quantity,
        'unit_price_cents', oi.unit_price_cents
      )
      ORDER BY oi.id ASC
    ) FILTER (WHERE oi.id IS NOT NULL),
    '[]'::json
  ) AS items
FROM (
  SELECT id, tenant_id, order_number, customer_name, status, total_cents, created_at
  FROM orders
  WHERE tenant_id = 'tenant-a'
  ORDER BY created_at DESC
  LIMIT 200
) o
LEFT JOIN order_items oi
  ON oi.order_id = o.id AND oi.tenant_id = o.tenant_id
GROUP BY o.id, o.tenant_id, o.order_number, o.customer_name, o.status, o.total_cents, o.created_at
ORDER BY o.created_at DESC;
