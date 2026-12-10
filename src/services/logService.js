const mongoose = require('mongoose');
const { WorkerLog } = require('../models/WorkerLog');
const { logger } = require('../config/logger');

/**
 * Persists an audit log entry for UI display without interrupting the caller on DB failures.
 * @param {{ connectionId?: unknown, postId?: unknown, level?: 'info'|'warn'|'error'|'success', message: string }} entry
 */
async function recordWorkerLog({ connectionId, postId = null, level = 'info', message }) {
  try {
    if (!connectionId || mongoose.connection.readyState !== 1) {
      return null;
    }

    return await WorkerLog.create({
      connectionId,
      postId: postId || null,
      level,
      message,
    });
  } catch (err) {
    logger.debug({ err: err.message }, 'Skipped persisting worker log');
    return null;
  }
}

/**
 * Lists recent worker logs for a connection, newest first.
 * @param {string} connectionId
 * @param {number} [limit=50]
 */
async function listWorkerLogs(connectionId, limit = 50) {
  if (!connectionId || mongoose.connection.readyState !== 1) {
    return [];
  }

  const docs = await WorkerLog.find({ connectionId })
    .sort({ createdAt: -1 })
    .limit(limit)
    .lean();

  return docs.map((doc) => ({
    id: doc._id.toString(),
    postId: doc.postId ? doc.postId.toString() : null,
    level: doc.level,
    message: doc.message,
    timestamp: new Date(doc.createdAt).toLocaleTimeString(),
    createdAt: doc.createdAt,
  }));
}

/**
 * Clears all persisted worker logs for a connection.
 * @param {string} connectionId
 */
async function clearWorkerLogs(connectionId) {
  if (!connectionId || mongoose.connection.readyState !== 1) {
    return { deletedCount: 0 };
  }

  const result = await WorkerLog.deleteMany({ connectionId });
  return { deletedCount: result.deletedCount || 0 };
}

module.exports = {
  recordWorkerLog,
  listWorkerLogs,
  clearWorkerLogs,
};
