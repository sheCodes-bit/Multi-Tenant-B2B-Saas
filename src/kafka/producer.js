const env = require('../config/env');
const { createKafkaClient } = require('./client');

let producerInstance = null;
let connectPromise = null;

/**
 * Returns a connected singleton KafkaJS producer.
 */
async function getProducer() {
  if (producerInstance) {
    return producerInstance;
  }

  if (!connectPromise) {
    const kafka = createKafkaClient(`${env.kafka.clientId}-producer`);
    const producer = kafka.producer({
      allowAutoTopicCreation: true,
    });

    connectPromise = producer
      .connect()
      .then(() => {
        producerInstance = producer;
        console.log('[kafka-producer] Connected to brokers:', env.kafka.brokers.join(', '));
        return producerInstance;
      })
      .catch((err) => {
        connectPromise = null;
        throw err;
      });
  }

  return connectPromise;
}

/**
 * Publishes an OrderCreated event to topic `tenant.orders` partitioned by tenant_id.
 *
 * @param {object} eventPayload
 * @param {string} eventPayload.tenantId
 * @param {number|string} eventPayload.orderId
 */
async function publishOrderCreated(eventPayload) {
  const producer = await getProducer();
  const message = {
    key: String(eventPayload.tenantId),
    value: JSON.stringify({
      eventType: 'OrderCreated',
      occurredAt: new Date().toISOString(),
      ...eventPayload,
    }),
    headers: {
      'x-tenant-id': String(eventPayload.tenantId),
      'x-event-type': 'OrderCreated',
    },
  };

  const result = await producer.send({
    topic: env.kafka.ordersTopic,
    messages: [message],
  });

  return result;
}

async function disconnectProducer() {
  if (producerInstance) {
    await producerInstance.disconnect();
    producerInstance = null;
    connectPromise = null;
  }
}

module.exports = {
  publishOrderCreated,
  disconnectProducer,
};
