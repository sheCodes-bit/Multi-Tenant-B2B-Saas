/**
 * Standalone KafkaJS Consumer Worker (Group: order-processors)
 * Subscribes to `tenant.orders`, updates tenant-scoped inventory in PostgreSQL,
 * and logs partition & offset for every processed message.
 */
const env = require('./src/config/env');
const pool = require('./src/db/pool');

const http = require('http');
http
  .createServer((req, res) => {
    res.writeHead(200);
    res.end('consumer alive');
  })
  .listen(process.env.PORT || 10000);

const { createTenantDAL } = require('./src/db/dal');
const { createKafkaClient } = require('./src/kafka/client');

const kafka = createKafkaClient(`${env.kafka.clientId}-consumer`);
const consumer = kafka.consumer({
  groupId: env.kafka.consumerGroup || 'order-processors',
});

async function startConsumer() {
  await consumer.connect();
  await consumer.subscribe({
    topic: env.kafka.ordersTopic,
    fromBeginning: true,
  });

  console.log(
    `[kafka-consumer] Connected. Group="${env.kafka.consumerGroup}" Topic="${env.kafka.ordersTopic}" Brokers="${env.kafka.brokers.join(', ')}"`
  );

  await consumer.run({
    eachMessage: async ({ topic, partition, message }) => {
      const key = message.key ? message.key.toString('utf8') : null;
      const offset = message.offset;

      try {
        const payload = JSON.parse(message.value.toString('utf8'));
        const tenantId = payload.tenantId || key;

        if (!tenantId || payload.eventType !== 'OrderCreated') {
          console.warn(
            `[kafka-consumer] Skipping unsupported message topic=${topic} partition=${partition} offset=${offset} key=${key}`
          );
          return;
        }

        // Enforce strict tenant isolation inside consumer using the single DAL
        const dal = createTenantDAL(tenantId);
        const result = await dal.processOrderInventory(
          payload.orderId,
          payload.items || []
        );

        console.log(
          `[kafka-consumer] Processed OrderCreated | topic=${topic} partition=${partition} offset=${offset} key=${key} tenantId=${tenantId} orderId=${payload.orderId} result=${JSON.stringify(result)}`
        );
      } catch (err) {
        console.error(
          `[kafka-consumer] Error processing message topic=${topic} partition=${partition} offset=${offset} key=${key}:`,
          err.message
        );
      }
    },
  });
}

async function shutdown(signal) {
  console.log(`[kafka-consumer] Received ${signal}, shutting down...`);
  try {
    await consumer.disconnect();
    await pool.end();
  } finally {
    process.exit(0);
  }
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

startConsumer().catch((err) => {
  console.error('[kafka-consumer] Fatal startup error:', err);
  process.exit(1);
});
