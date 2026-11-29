const express = require('express');
const { tenantMiddleware } = require('../middleware/tenant');

function createProductsRouter(middleware = tenantMiddleware) {
  const router = express.Router();

  /**
   * GET /api/v1/products
   * Lists products and stock levels strictly for req.tenantId.
   */
  router.get('/', middleware, async (req, res, next) => {
    try {
      const products = await req.dal.listProducts();
      res.json({
        tenantId: req.tenantId,
        count: products.length,
        products,
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

module.exports = { createProductsRouter };
