require('dotenv').config();

/**
 * Centralized application configuration loaded from environment variables.
 */
const env = {
  nodeEnv: process.env.NODE_ENV || 'development',
  port: parseInt(process.env.PORT || '3000', 10),
  jwtSecret: process.env.JWT_SECRET || 'dev-insecure-secret-change-in-prod',
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '12h',
  allowHeaderTenant: process.env.ALLOW_HEADER_TENANT !== 'false',

  db: {
    connectionString:
      process.env.DATABASE_URL ||
      'postgres://saas_user:saas_pass@localhost:5432/saas_db',
    max: parseInt(process.env.PG_POOL_MAX || '10', 10),
    ssl: process.env.PG_SSL === 'true',
    sslRejectUnauthorized: process.env.PG_SSL_REJECT_UNAUTHORIZED !== 'false',
  },

  kafka: {
    clientId: process.env.KAFKA_CLIENT_ID || 'multi-tenant-saas',
    brokers: (process.env.KAFKA_BROKERS || 'localhost:9092')
      .split(',')
      .map((b) => b.trim())
      .filter(Boolean),
    ordersTopic: process.env.KAFKA_ORDERS_TOPIC || 'tenant.orders',
    consumerGroup: process.env.KAFKA_CONSUMER_GROUP || 'order-processors',
    ssl: process.env.KAFKA_SSL === 'true',
    saslMechanism: process.env.KAFKA_SASL_MECHANISM || '',
    saslUsername: process.env.KAFKA_SASL_USERNAME || '',
    saslPassword: process.env.KAFKA_SASL_PASSWORD || '',
    caCertBase64: process.env.KAFKA_CA_CERT_BASE64 || '',
  },
};

module.exports = env;
