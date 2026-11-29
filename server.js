const { createApp } = require('./src/app');
const env = require('./src/config/env');
const pool = require('./src/db/pool');
const { disconnectProducer } = require('./src/kafka/producer');

const app = createApp();

const server = app.listen(env.port, () => {
  console.log(
    `[api-gateway] Multi-Tenant B2B SaaS running at http://localhost:${env.port}`
  );
});

async function shutdown(signal) {
  console.log(`[api-gateway] Received ${signal}, shutting down gracefully...`);
  server.close(async () => {
    await disconnectProducer();
    await pool.end();
    process.exit(0);
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
