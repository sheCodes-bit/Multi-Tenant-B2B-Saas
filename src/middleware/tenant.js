const jwt = require('jsonwebtoken');
const env = require('../config/env');
const { createTenantDAL } = require('../db/dal');

/**
 * Resolves tenant context from JWT `tenantId` claim and/or `x-tenant-id` header.
 * Rejects mismatched JWT vs header claims with 403 Forbidden and attaches a
 * strictly scoped TenantDAL instance to `req.dal`.
 */
function createTenantMiddleware(options = {}) {
  const jwtSecret = options.jwtSecret || env.jwtSecret;
  const allowHeaderTenant =
    options.allowHeaderTenant !== undefined
      ? options.allowHeaderTenant
      : env.allowHeaderTenant;
  const dalFactory = options.dalFactory || createTenantDAL;

  return async function tenantMiddleware(req, res, next) {
    try {
      const authHeader = req.headers.authorization;
      const rawHeaderTenant = req.headers['x-tenant-id'];
      const headerTenantId =
        typeof rawHeaderTenant === 'string' && rawHeaderTenant.trim()
          ? rawHeaderTenant.trim()
          : null;

      let tokenTenantId = null;

      if (authHeader) {
        if (!authHeader.startsWith('Bearer ')) {
          return res.status(401).json({
            error: 'Invalid Authorization header format. Expected Bearer token.',
          });
        }

        const token = authHeader.slice('Bearer '.length).trim();
        try {
          const decoded = jwt.verify(token, jwtSecret);
          if (!decoded || !decoded.tenantId) {
            return res.status(401).json({
              error: 'JWT token missing tenantId claim.',
            });
          }
          req.user = decoded;
          tokenTenantId = String(decoded.tenantId).trim();
        } catch (err) {
          return res.status(401).json({
            error: 'Invalid or expired JWT token.',
          });
        }
      }

      // Prevent cross-tenant spoofing if client supplies both JWT and x-tenant-id
      if (tokenTenantId && headerTenantId && tokenTenantId !== headerTenantId) {
        return res.status(403).json({
          error: 'Tenant mismatch between JWT claim and x-tenant-id header.',
        });
      }

      let resolvedTenantId = tokenTenantId;
      if (!resolvedTenantId && allowHeaderTenant && headerTenantId) {
        resolvedTenantId = headerTenantId;
      }

      if (!resolvedTenantId) {
        return res.status(401).json({
          error:
            'Missing tenant context. Provide a Bearer JWT or x-tenant-id header.',
        });
      }

      const dal = dalFactory(resolvedTenantId);
      const tenant = await dal.verifyTenantExists();

      if (!tenant) {
        return res.status(404).json({
          error: `Tenant '${resolvedTenantId}' does not exist.`,
        });
      }

      req.tenantId = resolvedTenantId;
      req.tenant = tenant;
      req.dal = dal;
      return next();
    } catch (err) {
      return next(err);
    }
  };
}

const tenantMiddleware = createTenantMiddleware();

module.exports = {
  createTenantMiddleware,
  tenantMiddleware,
};
