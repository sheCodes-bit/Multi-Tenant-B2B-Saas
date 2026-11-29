const path = require('path');
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');

const { tenantMiddleware } = require('./middleware/tenant');
const { notFoundHandler, errorHandler } = require('./middleware/errorHandler');
const { createAuthRouter } = require('./routes/auth');
const { createProductsRouter } = require('./routes/products');
const {
  createOrdersRouter,
  ordersSlowHandler,
  ordersFastHandler,
} = require('./routes/orders');
const invoiceHandler = require('../api/invoice');

/**
 * Creates the Express application. Supports dependency injection for testing.
 */
function createApp(deps = {}) {
  const app = express();
  const activeTenantMiddleware = deps.tenantMiddleware || tenantMiddleware;

  app.use(
    helmet({
      // Allow React CDN scripts in the local demo frontend
      contentSecurityPolicy: false,
    })
  );
  app.use(
    cors({
      exposedHeaders: ['X-Cold-Start', 'X-Execution-Ms', 'X-Invocation-Count'],
    })
  );
  app.use(express.json({ limit: '1mb' }));

  // Serve simple React/HTML frontend
  app.use(express.static(path.join(__dirname, '..', 'public')));

  // Healthcheck
  app.get('/health', (req, res) => {
    res.json({
      status: 'ok',
      service: 'multi-tenant-b2b-saas',
      timestamp: new Date().toISOString(),
    });
  });

  // Auth routes
  app.use('/api/v1/auth', createAuthRouter(deps.authDeps));

  // Tenant-scoped REST APIs
  app.use('/api/v1/products', createProductsRouter(activeTenantMiddleware));
  app.use(
    '/api/v1/orders',
    createOrdersRouter({
      tenantMiddleware: activeTenantMiddleware,
      ...(deps.ordersDeps || {}),
    })
  );

  // DB Performance comparison endpoints (N+1 vs Single JOIN json_agg)
  app.get('/orders-slow', activeTenantMiddleware, ordersSlowHandler);
  app.get('/orders-fast', activeTenantMiddleware, ordersFastHandler);

  // Mount serverless invoice handler locally so `npm start` serves it identically to Vercel
  app.all('/api/invoice', invoiceHandler);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}

module.exports = { createApp };
