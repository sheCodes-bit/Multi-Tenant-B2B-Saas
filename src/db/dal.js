const crypto = require('crypto');
const pool = require('./pool');

/**
 * Single Data-Access Layer (DAL) enforcing tenant_id isolation on every query.
 * Route handlers and consumers must never bypass this module for tenant data.
 */
class TenantDAL {
  /**
   * @param {string} tenantId - Verified tenant identifier.
   * @param {import('pg').Pool} [dbPool] - Optional pg Pool override (useful for tests).
   */
  constructor(tenantId, dbPool = pool) {
    if (!tenantId || typeof tenantId !== 'string' || !tenantId.trim()) {
      throw new Error('TenantDAL requires a non-empty tenantId');
    }
    this.tenantId = tenantId.trim();
    this.pool = dbPool;
  }

  /**
   * Verifies the tenant exists in the tenants table.
   */
  async verifyTenantExists() {
    const { rows } = await this.pool.query(
      'SELECT id, name, plan, created_at FROM tenants WHERE id = $1',
      [this.tenantId]
    );
    return rows[0] || null;
  }

  /**
   * Lists all products/inventory items owned by this tenant.
   */
  async listProducts() {
    const { rows } = await this.pool.query(
      `SELECT id, tenant_id, sku, name, price_cents, stock, created_at
       FROM products
       WHERE tenant_id = $1
       ORDER BY id ASC`,
      [this.tenantId]
    );
    return rows;
  }

  /**
   * Counts total orders for this tenant.
   */
  async countOrders() {
    const { rows } = await this.pool.query(
      'SELECT COUNT(*)::bigint AS total FROM orders WHERE tenant_id = $1',
      [this.tenantId]
    );
    return Number(rows[0]?.total || 0);
  }

  /**
   * N+1 Query Pattern (/orders-slow):
   * Executes 1 query for orders, followed by N separate queries for each order's items.
   * Intentionally unoptimized to demonstrate N+1 latency penalty.
   *
   * @param {number} limit
   */
  async listOrdersSlow(limit = 50) {
    const safeLimit = Math.max(1, Math.min(Number(limit) || 50, 1000));
    const startNs = process.hrtime.bigint();

    const ordersRes = await this.pool.query(
      `SELECT id, tenant_id, order_number, customer_name, status, total_cents, created_at
       FROM orders
       WHERE tenant_id = $1
       ORDER BY created_at DESC
       LIMIT $2`,
      [this.tenantId, safeLimit]
    );

    const orders = ordersRes.rows;
    let queryCount = 1;

    // N+1 loop: issues one query per order to fetch its line items
    for (const order of orders) {
      const itemsRes = await this.pool.query(
        `SELECT id, product_id, product_name, quantity, unit_price_cents
         FROM order_items
         WHERE tenant_id = $1 AND order_id = $2
         ORDER BY id ASC`,
        [this.tenantId, order.id]
      );
      queryCount += 1;
      order.items = itemsRes.rows;
    }

    const durationMs = Number(process.hrtime.bigint() - startNs) / 1e6;
    return {
      orders,
      count: orders.length,
      queryCount,
      durationMs: Number(durationMs.toFixed(2)),
      strategy: 'n+1',
    };
  }

  /**
   * Single JOIN + json_agg Pattern (/orders-fast):
   * Fetches orders and aggregated line items in a single round-trip.
   *
   * @param {number} limit
   */
  async listOrdersFast(limit = 50) {
    const safeLimit = Math.max(1, Math.min(Number(limit) || 50, 1000));
    const startNs = process.hrtime.bigint();

    const { rows } = await this.pool.query(
      `SELECT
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
       ORDER BY o.created_at DESC`,
      [this.tenantId, safeLimit]
    );

    const durationMs = Number(process.hrtime.bigint() - startNs) / 1e6;
    return {
      orders: rows,
      count: rows.length,
      queryCount: 1,
      durationMs: Number(durationMs.toFixed(2)),
      strategy: 'single-join-json_agg',
    };
  }

  /**
   * Fetches a single order and its items strictly scoped by tenant_id.
   * Returns null if the order does not exist OR belongs to another tenant.
   *
   * @param {number|string} orderId
   */
  async getOrderById(orderId) {
    const numericId = Number(orderId);
    if (!Number.isInteger(numericId) || numericId <= 0) {
      return null;
    }

    const { rows } = await this.pool.query(
      `SELECT
         o.id,
         o.tenant_id,
         o.order_number,
         o.customer_name,
         o.status,
         o.total_cents,
         o.created_at,
         o.updated_at,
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
       FROM orders o
       LEFT JOIN order_items oi
         ON oi.order_id = o.id AND oi.tenant_id = o.tenant_id
       WHERE o.tenant_id = $1 AND o.id = $2
       GROUP BY o.id`,
      [this.tenantId, numericId]
    );

    return rows[0] || null;
  }

  /**
   * Creates a PENDING order + line items inside a transaction.
   * Validates that every requested product belongs to this.tenantId.
   *
   * @param {{ customerName: string, items: Array<{ productId: number, quantity: number }> }} payload
   */
  async createPendingOrder({ customerName, items }) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      const productIds = [...new Set(items.map((i) => Number(i.productId)))];
      const { rows: products } = await client.query(
        `SELECT id, name, price_cents, stock
         FROM products
         WHERE tenant_id = $1 AND id = ANY($2::bigint[])`,
        [this.tenantId, productIds]
      );

      const productMap = new Map(products.map((p) => [Number(p.id), p]));

      let totalCents = 0;
      const resolvedItems = [];

      for (const item of items) {
        const pid = Number(item.productId);
        const qty = Number(item.quantity);
        const product = productMap.get(pid);

        if (!product) {
          const err = new Error(
            `Product ${pid} not found for tenant ${this.tenantId}`
          );
          err.statusCode = 404;
          throw err;
        }
        if (!Number.isInteger(qty) || qty <= 0) {
          const err = new Error(`Invalid quantity for product ${pid}`);
          err.statusCode = 400;
          throw err;
        }
        if (product.stock < qty) {
          const err = new Error(
            `Insufficient stock for product ${product.name} (available: ${product.stock})`
          );
          err.statusCode = 409;
          throw err;
        }

        totalCents += product.price_cents * qty;
        resolvedItems.push({
          productId: pid,
          productName: product.name,
          quantity: qty,
          unitPriceCents: product.price_cents,
        });
      }

      const orderNumber = `ORD-${this.tenantId.toUpperCase()}-${Date.now()}-${crypto
        .randomBytes(2)
        .toString('hex')
        .toUpperCase()}`;

      const { rows: orderRows } = await client.query(
        `INSERT INTO orders (tenant_id, order_number, customer_name, status, total_cents)
         VALUES ($1, $2, $3, 'PENDING', $4)
         RETURNING id, tenant_id, order_number, customer_name, status, total_cents, created_at`,
        [this.tenantId, orderNumber, customerName, totalCents]
      );
      const order = orderRows[0];

      for (const line of resolvedItems) {
        await client.query(
          `INSERT INTO order_items (tenant_id, order_id, product_id, product_name, quantity, unit_price_cents)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [
            this.tenantId,
            order.id,
            line.productId,
            line.productName,
            line.quantity,
            line.unitPriceCents,
          ]
        );
      }

      await client.query('COMMIT');
      return { ...order, items: resolvedItems };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Idempotently processes an OrderCreated Kafka message:
   * decrements tenant-scoped inventory and marks the order PROCESSED.
   *
   * @param {number|string} orderId
   * @param {Array<{ productId: number, quantity: number }>} items
   */
  async processOrderInventory(orderId, items) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      // Lock the tenant-scoped order row to prevent duplicate processing
      const { rows: orderRows } = await client.query(
        `SELECT id, status
         FROM orders
         WHERE tenant_id = $1 AND id = $2
         FOR UPDATE`,
        [this.tenantId, Number(orderId)]
      );

      if (orderRows.length === 0) {
        await client.query('ROLLBACK');
        return { skipped: true, reason: 'order_not_found_for_tenant' };
      }

      if (orderRows[0].status === 'PROCESSED') {
        await client.query('ROLLBACK');
        return { skipped: true, reason: 'already_processed' };
      }

      for (const item of items) {
        const updateRes = await client.query(
          `UPDATE products
           SET stock = stock - $3
           WHERE tenant_id = $1 AND id = $2 AND stock >= $3
           RETURNING id, sku, stock`,
          [this.tenantId, Number(item.productId), Number(item.quantity)]
        );

        if (updateRes.rowCount === 0) {
          // Mark order FAILED_OUT_OF_STOCK instead of crashing the consumer loop
          await client.query(
            `UPDATE orders
             SET status = 'FAILED_STOCK', updated_at = NOW()
             WHERE tenant_id = $1 AND id = $2`,
            [this.tenantId, Number(orderId)]
          );
          await client.query('COMMIT');
          return {
            skipped: false,
            status: 'FAILED_STOCK',
            productId: item.productId,
          };
        }
      }

      await client.query(
        `UPDATE orders
         SET status = 'PROCESSED', updated_at = NOW()
         WHERE tenant_id = $1 AND id = $2`,
        [this.tenantId, Number(orderId)]
      );

      await client.query('COMMIT');
      return { skipped: false, status: 'PROCESSED' };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }
}

/**
 * Auth-specific lookup helper kept inside the single DAL module.
 * Searches by (tenant_id, email) when tenantId is provided, or unique email across tenants.
 */
async function findUserForLogin({ email, tenantId }, dbPool = pool) {
  if (tenantId) {
    const { rows } = await dbPool.query(
      `SELECT u.id, u.tenant_id, u.email, u.full_name, u.password_hash, u.role, t.name AS tenant_name
       FROM users u
       JOIN tenants t ON t.id = u.tenant_id
       WHERE u.tenant_id = $1 AND LOWER(u.email) = LOWER($2)
       LIMIT 1`,
      [tenantId.trim(), email.trim()]
    );
    return rows[0] || null;
  }

  const { rows } = await dbPool.query(
    `SELECT u.id, u.tenant_id, u.email, u.full_name, u.password_hash, u.role, t.name AS tenant_name
     FROM users u
     JOIN tenants t ON t.id = u.tenant_id
     WHERE LOWER(u.email) = LOWER($1)
     LIMIT 2`,
    [email.trim()]
  );

  if (rows.length > 1) {
    const err = new Error('Ambiguous email across tenants; provide x-tenant-id header');
    err.statusCode = 400;
    throw err;
  }

  return rows[0] || null;
}

function createTenantDAL(tenantId, dbPool = pool) {
  return new TenantDAL(tenantId, dbPool);
}

module.exports = {
  TenantDAL,
  createTenantDAL,
  findUserForLogin,
};
