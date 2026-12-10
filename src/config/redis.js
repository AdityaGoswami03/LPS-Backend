const IORedis = require('ioredis');
const { env } = require('./env');
const { logger } = require('./logger');

/**
 * Creates a Redis connection configured for BullMQ compatibility.
 * BullMQ requires `maxRetriesPerRequest: null` on blocking connections.
 * @param {string} [name]
 * @returns {IORedis}
 */
function createRedisConnection(name = 'default') {
  const client = new IORedis({
    host: env.REDIS_HOST,
    port: env.REDIS_PORT,
    password: env.REDIS_PASSWORD || undefined,
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
    retryStrategy(times) {
      return Math.min(times * 500, 5000);
    },
  });

  client.on('connect', () => {
    logger.debug({ redisClient: name, host: env.REDIS_HOST, port: env.REDIS_PORT }, 'Redis connecting');
  });

  client.on('ready', () => {
    logger.info({ redisClient: name }, 'Redis connection ready');
  });

  client.on('error', (err) => {
    logger.error({ redisClient: name, err: err.message }, 'Redis connection error');
  });

  return client;
}

module.exports = { createRedisConnection };

