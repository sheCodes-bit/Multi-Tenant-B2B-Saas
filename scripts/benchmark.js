const pool = require('../src/db/pool');
const { createTenantDAL } = require('../src/db/dal');
const { seedBaseData, seed100kOrders } = require('./seed');

const EXPLAIN_QUERY = `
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
  WHERE tenant_id = $1
  ORDER BY created_at DESC
  LIMIT $2
) o
LEFT JOIN order_items oi
  ON oi.order_id = o.id AND oi.tenant_id = o.tenant_id
GROUP BY o.id, o.tenant_id, o.order_number, o.customer_name, o.status, o.total_cents, o.created_at
ORDER BY o.created_at DESC
`;

async function runExplain(tenantId, limit) {
  const { rows } = await pool.query(EXPLAIN_QUERY, [tenantId, limit]);
  return rows.map((r) => r['QUERY PLAN']);
}

function extractTiming(planLines) {
  const joined = planLines.join('\n');
  const planningMatch = joined.match(/Planning Time:\s*([\d.]+)\s*ms/i);
  const execMatch = joined.match(/Execution Time:\s*([\d.]+)\s*ms/i);
  return {
    planningMs: planningMatch ? Number(planningMatch[1]) : null,
    executionMs: execMatch ? Number(execMatch[1]) : null,
  };
}

async function main() {
  const tenantId = 'tenant-a';
  const limit = 200;

  await seedBaseData();
  const totalOrders = await seed100kOrders();
  console.log(`\n=== Benchmark Dataset: ${totalOrders.toLocaleString()} total orders ===\n`);

  const dal = createTenantDAL(tenantId);

  // 1. BEFORE COMPOSITE INDEX
  console.log('--- [1/2] Dropping idx_orders_tenant_created_at (BEFORE index) ---');
  await pool.query('DROP INDEX IF EXISTS idx_orders_tenant_created_at');
  await pool.query('ANALYZE orders; ANALYZE order_items;');

  const planBefore = await runExplain(tenantId, limit);
  const timingBefore = extractTiming(planBefore);
  console.log(planBefore.join('\n'));

  const slowBefore = await dal.listOrdersSlow(limit);
  const fastBefore = await dal.listOrdersFast(limit);

  // 2. AFTER COMPOSITE INDEX
  console.log('\n--- [2/2] Creating idx_orders_tenant_created_at (AFTER index) ---');
  await pool.query(
    'CREATE INDEX IF NOT EXISTS idx_orders_tenant_created_at ON orders (tenant_id, created_at DESC)'
  );
  await pool.query('ANALYZE orders; ANALYZE order_items;');

  const planAfter = await runExplain(tenantId, limit);
  const timingAfter = extractTiming(planAfter);
  console.log(planAfter.join('\n'));

  const slowAfter = await dal.listOrdersSlow(limit);
  const fastAfter = await dal.listOrdersFast(limit);

  console.log('\n=== EXPLAIN ANALYZE Comparison (tenant_id, created_at DESC) ===');
  console.table([
    {
      Stage: 'Before Composite Index',
      PlanningMs: timingBefore.planningMs,
      ExecutionMs: timingBefore.executionMs,
    },
    {
      Stage: 'After Composite Index',
      PlanningMs: timingAfter.planningMs,
      ExecutionMs: timingAfter.executionMs,
    },
  ]);

  console.log(`\n=== Endpoint Latency Comparison (limit=${limit}) ===`);
  console.table([
    {
      Stage: 'Before Index',
      Endpoint: '/orders-slow (N+1)',
      Queries: slowBefore.queryCount,
      LatencyMs: slowBefore.durationMs,
    },
    {
      Stage: 'Before Index',
      Endpoint: '/orders-fast (JOIN json_agg)',
      Queries: fastBefore.queryCount,
      LatencyMs: fastBefore.durationMs,
    },
    {
      Stage: 'After Index',
      Endpoint: '/orders-slow (N+1)',
      Queries: slowAfter.queryCount,
      LatencyMs: slowAfter.durationMs,
    },
    {
      Stage: 'After Index',
      Endpoint: '/orders-fast (JOIN json_agg)',
      Queries: fastAfter.queryCount,
      LatencyMs: fastAfter.durationMs,
    },
  ]);
}

main()
  .then(() => pool.end())
  .catch((err) => {
    console.error('[benchmark] Failed:', err);
    process.exit(1);
  });
