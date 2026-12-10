const dns = require('node:dns');
const mongoose = require('mongoose');
const { env } = require('./env');
const { logger } = require('./logger');

async function connectDatabase() {
  mongoose.set('strictQuery', true);

  const options = {
    dbName: env.MONGODB_DB_NAME,
    serverSelectionTimeoutMS: 10000,
  };

  try {
    await mongoose.connect(env.MONGODB_URI, options);
  } catch (err) {
    const isSrvDnsError =
      env.MONGODB_URI.startsWith('mongodb+srv://') &&
      /querySrv|ECONNREFUSED|EREFUSED/i.test(err?.message || '');

    if (!isSrvDnsError) {
      throw err;
    }

    logger.warn(
      { err: err.message },
      'Local DNS refused MongoDB SRV lookup; retrying with public DNS servers (8.8.8.8, 1.1.1.1)'
    );
    dns.setServers(['8.8.8.8', '1.1.1.1']);
    await mongoose.connect(env.MONGODB_URI, options);
  }

  logger.info(
    { dbName: mongoose.connection.name, host: mongoose.connection.host },
    'Connected to MongoDB'
  );

  return mongoose;
}

async function disconnectDatabase() {
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
    logger.info('Disconnected from MongoDB');
  }
}

module.exports = { connectDatabase, disconnectDatabase };
