const express = require('express');
const { publishOrderCreated } = require('../kafka/producer');
const { tenantMiddleware } = require('../middleware/tenant');

function createOrdersRouter(deps = {}) {
  const router = express.Router();
  const publishEvent = deps.publishOrderCreated || publishOrderCreated;
  const middleware = deps.tenantMiddleware || tenantMiddleware;

  /**
   * POST /api/v1/orders
   * Creates a PENDING order in PostgreSQL and publishes an `OrderCreated`
   * event to Kafka topic `tenant.orders` with key = tenant_id.
   * Returns 202 Accepted for asynchronous inventory processing.
   */
  router.post('/', middleware, async (req, res, next) => {
    try {
      const { customerName, items } = req.body || {};

      if (!Array.isArray(items) || items.length === 0) {
        return res.status(400).json({
          error: 'items must be a non-empty array of { productId, quantity }.',
        });
      }

      const resolvedCustomer =
        typeof customerName === 'string' && customerName.trim()
          ? customerName.trim()
          : req.user?.fullName || 'B2B Account Buyer';

      const order = await req.dal.createPendingOrder({
        customerName: resolvedCustomer,
        items,
      });

      const eventPayload = {
        tenantId: req.tenantId,
        orderId: Number(order.id),
        orderNumber: order.order_number,
        customerName: order.customer_name,
        totalCents: order.total_cents,
        items: order.items,
      };

      const kafkaResult = await publishEvent(eventPayload);

      return res.status(202).json({
        status: 'accepted',
        message: 'Order accepted and queued for asynchronous inventory processing.',
        tenantId: req.tenantId,
        orderId: Number(order.id),
        orderNumber: order.order_number,
        orderStatus: order.status,
        totalCents: order.total_cents,
        kafka: {
          topic: kafkaResult?.[0]?.topicName || 'tenant.orders',
          partition: kafkaResult?.[0]?.partition ?? null,
          baseOffset: kafkaResult?.[0]?.baseOffset ?? null,
          key: req.tenantId,
          event: 'OrderCreated',
        },
      });
    } catch (err) {
      return next(err);
    }
  });

  /**
   * GET /api/v1/orders
   * Fast tenant-scoped order listing using single JOIN + json_agg.
   */
  router.get('/', middleware, async (req, res, next) => {
    try {
      const result = await req.dal.listOrdersFast(req.query.limit);
      const totalOrders = await req.dal.countOrders();
      return res.json({
        tenantId: req.tenantId,
        totalOrders,
        ...result,
      });
    } catch (err) {
      return next(err);
    }
  });

  /**
   * GET /api/v1/orders/:id
   * Returns 404 if the order does not exist OR belongs to a different tenant.
   */
  router.get('/:id', middleware, async (req, res, next) => {
    try {
      const order = await req.dal.getOrderById(req.params.id);
      if (!order) {
        return res.status(404).json({
          error: 'Order not found for the active tenant.',
        });
      }
      return res.json({
        tenantId: req.tenantId,
        order,
      });
    } catch (err) {
      return next(err);
    }
  });

  return router;
}

/**
 * Handler for GET /orders-slow (N+1 query demonstration).
 */
async function ordersSlowHandler(req, res, next) {
  try {
    const result = await req.dal.listOrdersSlow(req.query.limit || 50);
    res.json({
      tenantId: req.tenantId,
      ...result,
    });
  } catch (err) {
    next(err);
  }
}

/**
 * Handler for GET /orders-fast (Single JOIN + json_agg).
 */
async function ordersFastHandler(req, res, next) {
  try {
    const result = await req.dal.listOrdersFast(req.query.limit || 50);
    res.json({
      tenantId: req.tenantId,
      ...result,
    });
  } catch (err) {
    next(err);
  }
}

module.exports = {
  createOrdersRouter,
  ordersSlowHandler,
  ordersFastHandler,
};
