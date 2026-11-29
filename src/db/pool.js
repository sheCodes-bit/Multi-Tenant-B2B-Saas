const { Pool } = require('pg');
const env = require('../config/env');

/**
 * Shared PostgreSQL connection pool capped at max 10 connections
 * (suitable for serverless/containerized B2B SaaS workloads).
 */
const poolConfig = {
  connectionString: env.db.connectionString,
  max: Math.min(env.db.max || 10, 10),
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 10_000,
};

if (env.db.ssl) {
  poolConfig.ssl = {
    rejectUnauthorized: env.db.sslRejectUnauthorized,
  };
}

const pool = new Pool(poolConfig);

pool.on('error', (err) => {
  console.error('[pg-pool] Unexpected idle client error:', err.message);
});

module.exports = pool;
