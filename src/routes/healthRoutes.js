const express = require('express');
const mongoose = require('mongoose');
const { pingQueueRedis } = require('../services/queueService');

const router = express.Router();

/**
 * GET /api/health
 * Reports service, MongoDB (`LSP-db`), and Redis queue connectivity status.
 */
router.get('/', async (_req, res) => {
  const mongoReady = mongoose.connection.readyState === 1;
  let redisStatus = 'disconnected';

  try {
    const ok = await pingQueueRedis();
    redisStatus = ok ? 'connected' : 'degraded';
  } catch (err) {
    redisStatus = `error: ${err.message}`;
  }

  const healthy = mongoReady && redisStatus === 'connected';
  return res.status(healthy ? 200 : 503).json({
    status: healthy ? 'ok' : 'degraded',
    timestamp: new Date().toISOString(),
    database: {
      name: mongoose.connection.name || 'LSP-db',
      status: mongoReady ? 'connected' : 'disconnected',
    },
    redis: {
      status: redisStatus,
    },
  });
});

module.exports = router;
