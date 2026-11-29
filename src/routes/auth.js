const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const env = require('../config/env');
const { findUserForLogin } = require('../db/dal');
const { tenantMiddleware } = require('../middleware/tenant');

function createAuthRouter(deps = {}) {
  const router = express.Router();
  const lookupUser = deps.findUserForLogin || findUserForLogin;

  /**
   * POST /api/v1/auth/login
   * Authenticates a tenant user and issues a JWT containing `tenantId`.
   */
  router.post('/login', async (req, res, next) => {
    try {
      const { email, password } = req.body || {};
      const headerTenant = req.headers['x-tenant-id'];
      const tenantId =
        typeof headerTenant === 'string' && headerTenant.trim()
          ? headerTenant.trim()
          : req.body?.tenantId || null;

      if (!email || !password) {
        return res.status(400).json({
          error: 'email and password are required.',
        });
      }

      const user = await lookupUser({ email, tenantId });
      if (!user) {
        return res.status(401).json({ error: 'Invalid credentials.' });
      }

      const validPassword = await bcrypt.compare(password, user.password_hash);
      if (!validPassword) {
        return res.status(401).json({ error: 'Invalid credentials.' });
      }

      const payload = {
        sub: String(user.id),
        email: user.email,
        fullName: user.full_name,
        tenantId: user.tenant_id,
        tenantName: user.tenant_name,
        role: user.role,
      };

      const token = jwt.sign(payload, env.jwtSecret, {
        expiresIn: env.jwtExpiresIn,
      });

      return res.json({
        token,
        tokenType: 'Bearer',
        expiresIn: env.jwtExpiresIn,
        user: {
          id: user.id,
          email: user.email,
          fullName: user.full_name,
          tenantId: user.tenant_id,
          tenantName: user.tenant_name,
          role: user.role,
        },
      });
    } catch (err) {
      return next(err);
    }
  });

  /**
   * GET /api/v1/auth/me
   * Returns active tenant context and authenticated user claims.
   */
  router.get('/me', tenantMiddleware, (req, res) => {
    res.json({
      tenant: req.tenant,
      user: req.user || null,
    });
  });

  return router;
}

module.exports = { createAuthRouter };
