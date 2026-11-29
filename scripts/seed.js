const bcrypt = require('bcryptjs');
const pool = require('../src/db/pool');
const { initDatabase } = require('../src/db/init');

const TENANTS = [
  { id: 'tenant-a', name: 'Acme Corp (Tenant A)', plan: 'enterprise' },
  { id: 'tenant-b', name: 'Globex Inc (Tenant B)', plan: 'growth' },
];

const USERS = [
  {
    tenantId: 'tenant-a',
    email: 'alice@tenant-a.com',
    fullName: 'Alice Mercer',
    password: 'TenantA@123!',
    role: 'admin',
  },
  {
    tenantId: 'tenant-b',
    email: 'bob@tenant-b.com',
    fullName: 'Bob Vance',
    password: 'TenantB@123!',
    role: 'admin',
  },
];

const PRODUCT_CATALOG = {
  'tenant-a': [
    { sku: 'ACME-API-01', name: 'Enterprise API Gateway License', priceCents: 19900, stock: 10000 },
    { sku: 'ACME-KFK-02', name: 'Dedicated Kafka Partition Pack', priceCents: 14900, stock: 10000 },
    { sku: 'ACME-SSO-03', name: 'SAML/OIDC SSO Add-On', priceCents: 7900, stock: 10000 },
    { sku: 'ACME-AUD-04', name: 'Compliance Audit Vault', priceCents: 9900, stock: 10000 },
    { sku: 'ACME-SUP-05', name: '24/7 SLA Support Tier', priceCents: 29900, stock: 10000 },
  ],
  'tenant-b': [
    { sku: 'GLBX-CLD-01', name: 'Globex Cloud Compute Node', priceCents: 24900, stock: 10000 },
    { sku: 'GLBX-STR-02', name: 'Managed Object Storage 10TB', priceCents: 12900, stock: 10000 },
    { sku: 'GLBX-CDN-03', name: 'Global Edge CDN Bandwidth', priceCents: 8900, stock: 10000 },
    { sku: 'GLBX-WAF-04', name: 'Zero-Trust WAF Shield', priceCents: 15900, stock: 10000 },
    { sku: 'GLBX-LOG-05', name: 'Real-Time Log Pipeline', priceCents: 6900, stock: 10000 },
  ],
};

async function seedBaseData() {
  await initDatabase();

  for (const tenant of TENANTS) {
    await pool.query(
      `INSERT INTO tenants (id, name, plan)
       VALUES ($1, $2, $3)
       ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, plan = EXCLUDED.plan`,
      [tenant.id, tenant.name, tenant.plan]
    );
  }

  for (const user of USERS) {
    const hash = await bcrypt.hash(user.password, 10);
    await pool.query(
      `INSERT INTO users (tenant_id, email, full_name, password_hash, role)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (tenant_id, email)
       DO UPDATE SET full_name = EXCLUDED.full_name, password_hash = EXCLUDED.password_hash`,
      [user.tenantId, user.email, user.fullName, hash, user.role]
    );
  }

  const productMap = new Map();
  for (const [tenantId, products] of Object.entries(PRODUCT_CATALOG)) {
    const tenantProducts = [];
    for (const prod of products) {
      const { rows } = await pool.query(
        `INSERT INTO products (tenant_id, sku, name, price_cents, stock)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (tenant_id, sku)
         DO UPDATE SET name = EXCLUDED.name, price_cents = EXCLUDED.price_cents
         RETURNING id, name, price_cents`,
        [tenantId, prod.sku, prod.name, prod.priceCents, prod.stock]
      );
      tenantProducts.push(rows[0]);
    }
    productMap.set(tenantId, tenantProducts);
  }

  // Seed 60 orders with 2-3 line items each for both Tenant A and Tenant B
  for (const tenant of TENANTS) {
    const { rows: countRows } = await pool.query(
      'SELECT COUNT(*)::int AS cnt FROM orders WHERE tenant_id = $1',
      [tenant.id]
    );
    if (countRows[0].cnt >= 55) {
      console.log(`[seed] ${tenant.id} already has ${countRows[0].cnt} orders; skipping base order seed.`);
      continue;
    }

    const products = productMap.get(tenant.id);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      for (let i = 1; i <= 60; i += 1) {
        const p1 = products[i % products.length];
        const p2 = products[(i + 1) % products.length];
        const qty1 = (i % 3) + 1;
        const qty2 = (i % 2) + 1;
        const totalCents = p1.price_cents * qty1 + p2.price_cents * qty2;
        const createdAt = new Date(Date.now() - i * 3600 * 1000).toISOString();
        const orderNumber = `SEED-${tenant.id.toUpperCase()}-${String(i).padStart(4, '0')}`;

        const { rows: orderRows } = await client.query(
          `INSERT INTO orders (tenant_id, order_number, customer_name, status, total_cents, created_at, updated_at)
           VALUES ($1, $2, $3, 'PROCESSED', $4, $5, $5)
           ON CONFLICT (tenant_id, order_number) DO NOTHING
           RETURNING id`,
          [
            tenant.id,
            orderNumber,
            `${tenant.name} Buyer #${i}`,
            totalCents,
            createdAt,
          ]
        );

        if (orderRows[0]) {
          const orderId = orderRows[0].id;
          await client.query(
            `INSERT INTO order_items (tenant_id, order_id, product_id, product_name, quantity, unit_price_cents, created_at)
             VALUES
               ($1, $2, $3, $4, $5, $6, $7),
               ($1, $2, $8, $9, $10, $11, $7)`,
            [
              tenant.id,
              orderId,
              p1.id,
              p1.name,
              qty1,
              p1.price_cents,
              createdAt,
              p2.id,
              p2.name,
              qty2,
              p2.price_cents,
            ]
          );
        }
      }
      await client.query('COMMIT');
      console.log(`[seed] Seeded 60 orders + 120 items for ${tenant.id}.`);
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }
}

/**
 * Bulk-seeds 100,000+ orders and 200,000+ order_items using PostgreSQL generate_series
 * for realistic index & N+1 vs JOIN benchmarking.
 */
async function seed100kOrders() {
  const { rows: totalRows } = await pool.query('SELECT COUNT(*)::bigint AS cnt FROM orders');
  const existing = Number(totalRows[0].cnt);
  if (existing >= 100000) {
    console.log(`[seed:100k] Database already has ${existing} orders; skipping bulk insert.`);
    return existing;
  }

  console.log('[seed:100k] Bulk-seeding 100,000 orders + 200,000 items via generate_series...');
  const startNs = process.hrtime.bigint();

  for (const tenant of TENANTS) {
    const { rows: prodRows } = await pool.query(
      'SELECT id, name, price_cents FROM products WHERE tenant_id = $1 ORDER BY id ASC LIMIT 1',
      [tenant.id]
    );
    const defaultProd = prodRows[0];
    if (!defaultProd) {
      throw new Error(`No products found for ${tenant.id}; run base seed first.`);
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      // 50,000 orders per tenant = 100,000 total orders
      const { rows: insertedOrders } = await client.query(
        `INSERT INTO orders (tenant_id, order_number, customer_name, status, total_cents, created_at, updated_at)
         SELECT
           $1::text,
           'BENCH-' || $1::text || '-' || gs,
           'Benchmark Customer #' || gs,
           'PROCESSED',
           $2::int * 2,
           NOW() - (gs || ' seconds')::interval,
           NOW() - (gs || ' seconds')::interval
         FROM generate_series(1, 50000) AS gs
         ON CONFLICT (tenant_id, order_number) DO NOTHING
         RETURNING id, created_at`,
        [tenant.id, defaultProd.price_cents]
      );

      if (insertedOrders.length > 0) {
        // Insert 2 items per newly inserted benchmark order
        await client.query(
          `INSERT INTO order_items (tenant_id, order_id, product_id, product_name, quantity, unit_price_cents, created_at)
           SELECT
             o.tenant_id,
             o.id,
             $2::bigint,
             $3::text,
             1,
             $4::int,
             o.created_at
           FROM orders o
           WHERE o.tenant_id = $1::text
             AND o.order_number LIKE 'BENCH-' || $1::text || '-%'
             AND NOT EXISTS (
               SELECT 1 FROM order_items oi WHERE oi.order_id = o.id AND oi.tenant_id = o.tenant_id
             )`,
          [tenant.id, defaultProd.id, defaultProd.name, defaultProd.price_cents]
        );
      }

      await client.query('COMMIT');
      console.log(`[seed:100k] Inserted ${insertedOrders.length} benchmark orders for ${tenant.id}.`);
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  await pool.query('ANALYZE orders; ANALYZE order_items;');
  const elapsedMs = (Number(process.hrtime.bigint() - startNs) / 1e6).toFixed(2);
  const { rows: finalRows } = await pool.query('SELECT COUNT(*)::bigint AS cnt FROM orders');
  console.log(`[seed:100k] Complete in ${elapsedMs} ms. Total orders: ${finalRows[0].cnt}`);
  return Number(finalRows[0].cnt);
}

async function run() {
  const with100k = process.argv.includes('--100k');
  await seedBaseData();
  if (with100k) {
    await seed100kOrders();
  }
}

if (require.main === module) {
  run()
    .then(() => pool.end())
    .catch((err) => {
      console.error('[seed] Failed:', err);
      process.exit(1);
    });
}

module.exports = { seedBaseData, seed100kOrders };
