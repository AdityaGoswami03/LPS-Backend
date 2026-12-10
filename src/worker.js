const { logger } = require('./config/logger');
const { connectDatabase, disconnectDatabase } = require('./config/database');
const { reconcilePendingPosts, closeQueue } = require('./services/queueService');
const { startPostWorker } = require('./workers/postWorker');

async function bootstrapWorker() {
  await connectDatabase();
  await reconcilePendingPosts();

  const { close } = startPostWorker();
  logger.info('Standalone LinkedIn post worker process running');

  const shutdown = async (signal) => {
    logger.info({ signal }, 'Worker shutdown initiated');
    try {
      await close();
      await closeQueue();
      await disconnectDatabase();
      process.exit(0);
    } catch (err) {
      logger.error({ err: err.message }, 'Error shutting down worker');
      process.exit(1);
    }
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

bootstrapWorker().catch((err) => {
  logger.fatal({ err: err.message, stack: err.stack }, 'Worker failed to start');
  process.exit(1);
});

