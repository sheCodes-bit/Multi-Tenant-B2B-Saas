const { Kafka, logLevel } = require('kafkajs');
const env = require('../config/env');

/**
 * Builds a KafkaJS client configured for either local Redpanda
 * or managed SASL/SSL providers (Upstash, Aiven, Confluent).
 */
function createKafkaClient(clientIdOverride) {
  const kafkaConfig = {
    clientId: clientIdOverride || env.kafka.clientId,
    brokers: env.kafka.brokers,
    logLevel: logLevel.WARN,
    retry: {
      initialRetryTime: 300,
      retries: 8,
    },
  };

  if (env.kafka.ssl) {
    kafkaConfig.ssl = env.kafka.caCertBase64
      ? {
          rejectUnauthorized: true,
          ca: [Buffer.from(env.kafka.caCertBase64, 'base64').toString('utf8')],
        }
      : true;
  }

  if (
    env.kafka.saslMechanism &&
    env.kafka.saslUsername &&
    env.kafka.saslPassword
  ) {
    kafkaConfig.sasl = {
      mechanism: env.kafka.saslMechanism,
      username: env.kafka.saslUsername,
      password: env.kafka.saslPassword,
    };
  }

  return new Kafka(kafkaConfig);
}

module.exports = { createKafkaClient };
