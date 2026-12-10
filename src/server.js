const { env } = require('./config/env');
const { logger } = require('./config/logger');
const { connectDatabase, disconnectDatabase } = require('./config/database');
const { createApp } = require('./app');
const { reconcilePendingPosts, closeQueue } = require('./services/queueService');
const { startPostWorker } = require('./workers/postWorker');

async function bootstrap() {
  await connectDatabase();
  await reconcilePendingPosts();

  let workerHandle = null;
  if (env.RUN_WORKER_IN_API) {
    workerHandle = startPostWorker();
    logger.info('Embedded BullMQ worker started inside API process');
  }

  const app = createApp();
  const server = app.listen(env.PORT, () => {
    logger.info(
      { port: env.PORT, apiUrl: env.API_URL, dbName: env.MONGODB_DB_NAME },
      'LPS-Backend API server listening'
    );
  });

  const shutdown = async (signal) => {
    logger.info({ signal }, 'Graceful shutdown initiated');
    server.close(async () => {
      try {
        if (workerHandle) {
          await workerHandle.close();
        }
        await closeQueue();
        await disconnectDatabase();
        logger.info('Shutdown complete');
        process.exit(0);
      } catch (err) {
        logger.error({ err: err.message }, 'Error during shutdown');
        process.exit(1);
      }
    });
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

bootstrap().catch((err) => {
  logger.fatal({ err: err.message, stack: err.stack }, 'Failed to start LPS-Backend');
  process.exit(1);
});

