const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { PassThrough } = require('node:stream');
const jwt = require('jsonwebtoken');

const env = require('../src/config/env');
const { TenantDAL } = require('../src/db/dal');
const { createTenantMiddleware } = require('../src/middleware/tenant');
const { createApp } = require('../src/app');

/**
 * In-process HTTP request dispatcher for Express apps (requires no TCP port binding).
 */
function dispatch(app, { method = 'GET', url = '/', headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const socket = new PassThrough();
    socket.remoteAddress = '127.0.0.1';

    const req = new http.IncomingMessage(socket);
    req.method = method.toUpperCase();
    req.url = url;
    req.headers = {};
    for (const [k, v] of Object.entries(headers)) {
      req.headers[k.toLowerCase()] = v;
    }

    let rawBody = null;
    if (body !== null && body !== undefined) {
      rawBody = typeof body === 'string' ? body : JSON.stringify(body);
      req.headers['content-type'] = req.headers['content-type'] || 'application/json';
      req.headers['content-length'] = String(Buffer.byteLength(rawBody));
    }

    const res = new http.ServerResponse(req);
    const chunks = [];
    res.assignSocket(socket);

    const origWrite = res.write.bind(res);
    const origEnd = res.end.bind(res);

    res.write = (chunk, encoding, cb) => {
      if (chunk) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding));
      }
      return origWrite(chunk, encoding, cb);
    };

    res.end = (chunk, encoding, cb) => {
      if (chunk) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding));
      }
      const result = origEnd(chunk, encoding, cb);
      const buffer = Buffer.concat(chunks);
      const rawText = buffer.toString('utf8');

      // Strip HTTP response framing if present on socket write vs body write
      const headerMap = {};
      for (const [k, v] of Object.entries(res.getHeaders())) {
        headerMap[k.toLowerCase()] = Array.isArray(v) ? v.join(', ') : String(v);
      }

      resolve({
        status: res.statusCode,
        headers: headerMap,
        buffer,
        text: rawText,
        json() {
          return JSON.parse(rawText);
        },
      });
      return result;
    };

    res.on('error', reject);

    app.handle(req, res, (err) => {
      if (err) reject(err);
    });

    if (rawBody !== null) {
      req.push(rawBody);
    }
    req.push(null);
  });
}

/**
 * In-memory SQL-aware PostgreSQL Pool stub that records every SQL query and
 * bound parameter, enforcing the exact tenant_id WHERE predicates from TenantDAL.
 */
function createScopedFakePool() {
  const state = {
    tenants: [
      { id: 'tenant-a', name: 'Acme Corp (Tenant A)', plan: 'enterprise', created_at: new Date().toISOString() },
      { id: 'tenant-b', name: 'Globex Inc (Tenant B)', plan: 'growth', created_at: new Date().toISOString() },
    ],
    products: [
      { id: 101, tenant_id: 'tenant-a', sku: 'A-1', name: 'Tenant A API Pack', price_cents: 1000, stock: 50 },
      { id: 201, tenant_id: 'tenant-b', sku: 'B-1', name: 'Tenant B Cloud Node', price_cents: 2500, stock: 50 },
    ],
    orders: [
      {
        id: 1,
        tenant_id: 'tenant-a',
        order_number: 'ORD-A-001',
        customer_name: 'Alice Buyer',
        status: 'PROCESSED',
        total_cents: 1000,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
      {
        id: 2,
        tenant_id: 'tenant-b',
        order_number: 'ORD-B-001',
        customer_name: 'Bob Secret Buyer',
        status: 'PROCESSED',
        total_cents: 2500,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
    ],
    orderItems: [
      { id: 10, tenant_id: 'tenant-a', order_id: 1, product_id: 101, product_name: 'Tenant A API Pack', quantity: 1, unit_price_cents: 1000 },
      { id: 20, tenant_id: 'tenant-b', order_id: 2, product_id: 201, product_name: 'Tenant B Cloud Node', quantity: 1, unit_price_cents: 2500 },
    ],
    queries: [],
  };

  async function query(sql, params = []) {
    state.queries.push({ sql, params });
    const normalized = sql.replace(/\s+/g, ' ').trim();

    if (normalized.startsWith('BEGIN') || normalized.startsWith('COMMIT') || normalized.startsWith('ROLLBACK')) {
      return { rows: [], rowCount: 0 };
    }

    if (normalized.includes('FROM tenants WHERE id = $1')) {
      const tenant = state.tenants.find((t) => t.id === params[0]);
      return { rows: tenant ? [tenant] : [], rowCount: tenant ? 1 : 0 };
    }

    if (normalized.includes('FROM products') && normalized.includes('ANY($2')) {
      const [tenantId, ids] = params;
      const rows = state.products.filter(
        (p) => p.tenant_id === tenantId && ids.includes(p.id)
      );
      return { rows, rowCount: rows.length };
    }

    if (normalized.includes('FROM products WHERE tenant_id = $1')) {
      const rows = state.products.filter((p) => p.tenant_id === params[0]);
      return { rows, rowCount: rows.length };
    }

    if (normalized.includes('COUNT(*)::bigint AS total FROM orders WHERE tenant_id = $1')) {
      const count = state.orders.filter((o) => o.tenant_id === params[0]).length;
      return { rows: [{ total: String(count) }], rowCount: 1 };
    }

    if (normalized.includes('FROM orders o') && normalized.includes('WHERE o.tenant_id = $1 AND o.id = $2')) {
      const [tenantId, orderId] = params;
      const order = state.orders.find(
        (o) => o.tenant_id === tenantId && o.id === Number(orderId)
      );
      if (!order) return { rows: [], rowCount: 0 };
      const items = state.orderItems.filter(
        (oi) => oi.tenant_id === tenantId && oi.order_id === order.id
      );
      return { rows: [{ ...order, items }], rowCount: 1 };
    }

    if (normalized.includes('LEFT JOIN order_items oi') && normalized.includes('WHERE tenant_id = $1')) {
      const [tenantId, limit] = params;
      const rows = state.orders
        .filter((o) => o.tenant_id === tenantId)
        .slice(0, limit)
        .map((o) => ({
          ...o,
          items: state.orderItems.filter(
            (oi) => oi.tenant_id === tenantId && oi.order_id === o.id
          ),
        }));
      return { rows, rowCount: rows.length };
    }

    if (normalized.includes('FROM orders WHERE tenant_id = $1 ORDER BY created_at DESC')) {
      const [tenantId, limit] = params;
      const rows = state.orders.filter((o) => o.tenant_id === tenantId).slice(0, limit);
      return { rows, rowCount: rows.length };
    }

    if (normalized.includes('FROM order_items WHERE tenant_id = $1 AND order_id = $2')) {
      const [tenantId, orderId] = params;
      const rows = state.orderItems.filter(
        (oi) => oi.tenant_id === tenantId && oi.order_id === Number(orderId)
      );
      return { rows, rowCount: rows.length };
    }

    if (normalized.startsWith('INSERT INTO orders')) {
      const [tenantId, orderNumber, customerName, totalCents] = params;
      const newOrder = {
        id: state.orders.length + 1,
        tenant_id: tenantId,
        order_number: orderNumber,
        customer_name: customerName,
        status: 'PENDING',
        total_cents: totalCents,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      state.orders.push(newOrder);
      return { rows: [newOrder], rowCount: 1 };
    }

    if (normalized.startsWith('INSERT INTO order_items')) {
      const [tenantId, orderId, productId, productName, quantity, unitPriceCents] = params;
      state.orderItems.push({
        id: state.orderItems.length + 100,
        tenant_id: tenantId,
        order_id: orderId,
        product_id: productId,
        product_name: productName,
        quantity,
        unit_price_cents: unitPriceCents,
      });
      return { rows: [], rowCount: 1 };
    }

    throw new Error(`Unhandled SQL in FakePool: ${normalized}`);
  }

  return {
    state,
    query,
    async connect() {
      return {
        query,
        release() {},
      };
    },
  };
}

describe('Multi-Tenant Isolation & Security Tests', () => {
  let app;
  let fakePool;
  let tokenA;
  let tokenB;
  const publishedEvents = [];

  before(() => {
    fakePool = createScopedFakePool();

    const scopedTenantMiddleware = createTenantMiddleware({
      dalFactory: (tenantId) => new TenantDAL(tenantId, fakePool),
    });

    app = createApp({
      tenantMiddleware: scopedTenantMiddleware,
      ordersDeps: {
        publishOrderCreated: async (payload) => {
          publishedEvents.push(payload);
          return [{ topicName: 'tenant.orders', partition: 0, baseOffset: '0' }];
        },
      },
    });

    tokenA = jwt.sign(
      { sub: '1', email: 'alice@tenant-a.com', tenantId: 'tenant-a', role: 'admin' },
      env.jwtSecret,
      { expiresIn: '1h' }
    );

    tokenB = jwt.sign(
      { sub: '2', email: 'bob@tenant-b.com', tenantId: 'tenant-b', role: 'admin' },
      env.jwtSecret,
      { expiresIn: '1h' }
    );
  });

  it('rejects requests without JWT or x-tenant-id with 401', async () => {
    const res = await dispatch(app, { method: 'GET', url: '/api/v1/orders' });
    assert.equal(res.status, 401);
  });

  it('rejects Tenant A JWT paired with forged x-tenant-id: tenant-b with 403', async () => {
    const res = await dispatch(app, {
      method: 'GET',
      url: '/api/v1/orders',
      headers: {
        Authorization: `Bearer ${tokenA}`,
        'x-tenant-id': 'tenant-b',
      },
    });
    assert.equal(res.status, 403);
    assert.match(res.json().error, /Tenant mismatch/i);
  });

  it('returns 404 when Tenant A tries to read Tenant B order by ID (via JWT)', async () => {
    const res = await dispatch(app, {
      method: 'GET',
      url: '/api/v1/orders/2',
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(res.status, 404);
    assert.match(res.json().error, /not found/i);
  });

  it('returns 404 when Tenant A tries to read Tenant B order via x-tenant-id header', async () => {
    const res = await dispatch(app, {
      method: 'GET',
      url: '/api/v1/orders/2',
      headers: { 'x-tenant-id': 'tenant-a' },
    });
    assert.equal(res.status, 404);
  });

  it('allows Tenant B to read its own order ID 2, and scopes list endpoints strictly', async () => {
    const ownRes = await dispatch(app, {
      method: 'GET',
      url: '/api/v1/orders/2',
      headers: { Authorization: `Bearer ${tokenB}` },
    });
    assert.equal(ownRes.status, 200);
    const ownBody = ownRes.json();
    assert.equal(ownBody.order.tenant_id, 'tenant-b');
    assert.equal(ownBody.order.order_number, 'ORD-B-001');

    const listA = await dispatch(app, {
      method: 'GET',
      url: '/orders-fast',
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(listA.status, 200);
    const listABody = listA.json();
    assert.ok(listABody.orders.length > 0);
    assert.ok(listABody.orders.every((o) => o.tenant_id === 'tenant-a'));
    assert.equal(
      listABody.orders.some((o) => o.tenant_id === 'tenant-b'),
      false
    );
  });

  it('returns empty list when querying a newly provisioned tenant with zero orders', async () => {
    fakePool.state.tenants.push({
      id: 'tenant-empty',
      name: 'Empty Corp',
      plan: 'starter',
      created_at: new Date().toISOString(),
    });
    const res = await dispatch(app, {
      method: 'GET',
      url: '/orders-fast',
      headers: { 'x-tenant-id': 'tenant-empty' },
    });
    assert.equal(res.status, 200);
    const body = res.json();
    assert.equal(body.count, 0);
    assert.deepEqual(body.orders, []);
  });

  it('prevents Tenant A from ordering Tenant B product (404) and returns 202 for valid order', async () => {
    const forbiddenOrder = await dispatch(app, {
      method: 'POST',
      url: '/api/v1/orders',
      headers: {
        Authorization: `Bearer ${tokenA}`,
        'Content-Type': 'application/json',
      },
      body: {
        customerName: 'Cross-Tenant Attempt',
        items: [{ productId: 201, quantity: 1 }],
      },
    });
    assert.equal(forbiddenOrder.status, 404);

    const validOrder = await dispatch(app, {
      method: 'POST',
      url: '/api/v1/orders',
      headers: {
        Authorization: `Bearer ${tokenA}`,
        'Content-Type': 'application/json',
      },
      body: {
        customerName: 'Valid Acme Order',
        items: [{ productId: 101, quantity: 2 }],
      },
    });
    assert.equal(validOrder.status, 202);
    const body = validOrder.json();
    assert.equal(body.status, 'accepted');
    assert.equal(body.kafka.key, 'tenant-a');
    assert.equal(body.kafka.topic, 'tenant.orders');
    assert.equal(publishedEvents.length, 1);
    assert.equal(publishedEvents[0].tenantId, 'tenant-a');
  });

  it('tracks cold-start -> warm-start transition in /api/invoice', async () => {
    const first = await dispatch(app, {
      method: 'GET',
      url: '/api/invoice?tenantId=tenant-a&mode=email',
    });
    assert.equal(first.status, 200);
    const firstBody = first.json();
    assert.equal(firstBody.coldStart, true);
    assert.equal(first.headers['x-cold-start'], 'true');
    assert.ok(Number(firstBody.executionMs) >= 0);

    const second = await dispatch(app, {
      method: 'GET',
      url: '/api/invoice?tenantId=tenant-a&mode=email',
    });
    assert.equal(second.status, 200);
    const secondBody = second.json();
    assert.equal(secondBody.coldStart, false);
    assert.equal(second.headers['x-cold-start'], 'false');
    assert.equal(secondBody.invocationCount, 2);
  });

  it('throws if TenantDAL is constructed without a tenantId', () => {
    assert.throws(() => new TenantDAL('', fakePool), /non-empty tenantId/);
    assert.throws(() => new TenantDAL(null, fakePool), /non-empty tenantId/);
  });
});
