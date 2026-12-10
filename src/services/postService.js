const crypto = require('node:crypto');
const { env } = require('../config/env');
const { logger } = require('../config/logger');
const { LinkedInConnection } = require('../models/LinkedInConnection');
const { ScheduledPost } = require('../models/ScheduledPost');
const { sha256Hex } = require('../utils/crypto');
const { AppError } = require('../utils/errors');
const { enqueueScheduledPost, removeScheduledPostJob } = require('./queueService');
const { recordWorkerLog } = require('./logService');

/**
 * Normalizes post content and produces a SHA-256 fingerprint for duplicate detection.
 * @param {string} content
 * @returns {string}
 */
function computeContentHash(content) {
  return sha256Hex(content.trim().replace(/\s+/g, ' '));
}

/**
 * Creates a scheduled LinkedIn post with idempotency & duplicate-post protection,
 * persists it in MongoDB (`LSP-db`), and enqueues a delayed BullMQ job.
 */
async function createScheduledPost(
  { connectionId, content, scheduledAt, idempotencyKey, simulateTempError = false },
  deps = {}
) {
  const ConnectionModel = deps.ConnectionModel || LinkedInConnection;
  const PostModel = deps.PostModel || ScheduledPost;
  const enqueueFn = deps.enqueueScheduledPost || enqueueScheduledPost;
  const logFn = deps.recordWorkerLog || recordWorkerLog;

  const trimmedContent = content.trim();
  const scheduledDate = new Date(scheduledAt);
  if (Number.isNaN(scheduledDate.getTime())) {
    throw new AppError('Invalid scheduledAt date/time', 400, 'INVALID_SCHEDULE_TIME');
  }

  // Allow up to 60s clock skew for "schedule immediately" requests, reject older past times.
  if (scheduledDate.getTime() < Date.now() - 60_000) {
    throw new AppError(
      'scheduledAt must be in the future',
      400,
      'SCHEDULE_TIME_IN_PAST'
    );
  }

  const connection = await ConnectionModel.findById(connectionId);
  if (!connection) {
    throw new AppError(
      'LinkedIn connection not found. Please connect LinkedIn OAuth first.',
      404,
      'CONNECTION_NOT_FOUND'
    );
  }

  if (connection.tokenExpiresAt && connection.tokenExpiresAt.getTime() <= Date.now()) {
    throw new AppError(
      'LinkedIn OAuth token expired. Please reconnect your LinkedIn account.',
      401,
      'LINKEDIN_TOKEN_EXPIRED'
    );
  }

  const normalizedKey = idempotencyKey?.trim() || null;

  // Idempotency layer 1: return existing post if the exact idempotencyKey was already submitted.
  if (normalizedKey) {
    const existingByKey = await PostModel.findOne({ idempotencyKey: normalizedKey });
    if (existingByKey) {
      if (existingByKey.connectionId.toString() !== connectionId.toString()) {
        throw new AppError('Idempotency key belongs to another connection', 409, 'IDEMPOTENCY_CONFLICT');
      }
      logger.info(
        { postId: existingByKey._id.toString(), idempotencyKey: normalizedKey },
        'Idempotent replay: returning existing scheduled post'
      );
      await logFn({
        connectionId,
        postId: existingByKey._id,
        level: 'warn',
        message: `Duplicate-post protection triggered for idempotencyKey ${normalizedKey}; returning existing job ${existingByKey._id}.`,
      });
      return { post: existingByKey, deduplicated: true };
    }
  }

  // Idempotency layer 2: prevent duplicate active/published posts with same content around the same timestamp.
  const contentHash = computeContentHash(trimmedContent);
  const windowStart = new Date(scheduledDate.getTime() - 60_000);
  const windowEnd = new Date(scheduledDate.getTime() + 60_000);

  const duplicatePost = await PostModel.findOne({
    connectionId: connection._id,
    contentHash,
    status: { $in: ['scheduled', 'processing', 'published'] },
    scheduledAt: { $gte: windowStart, $lte: windowEnd },
  });

  if (duplicatePost) {
    throw new AppError(
      'A post with identical content is already scheduled or published around this time.',
      409,
      'DUPLICATE_POST',
      { existingPostId: duplicatePost._id, status: duplicatePost.status }
    );
  }

  const generatedKey = normalizedKey || `${connection._id}-${contentHash.slice(0, 16)}-${scheduledDate.getTime()}-${crypto.randomUUID()}`;

  const simulatedFailures =
    simulateTempError && env.NODE_ENV !== 'production' ? 2 : 0;

  const post = await PostModel.create({
    connectionId: connection._id,
    authorUrn: connection.personUrn,
    content: trimmedContent,
    contentHash,
    scheduledAt: scheduledDate,
    status: 'scheduled',
    idempotencyKey: generatedKey,
    maxAttempts: env.JOB_MAX_ATTEMPTS,
    simulateTransientFailuresRemaining: simulatedFailures,
  });

  try {
    const job = await enqueueFn(post);
    post.bullmqJobId = job.id;
    await post.save();
  } catch (err) {
    await PostModel.findByIdAndUpdate(post._id, {
      $set: {
        status: 'failed',
        lastError: {
          message: `Failed to enqueue background job: ${err.message}`,
          code: 'QUEUE_ENQUEUE_ERROR',
          isTransient: true,
          occurredAt: new Date(),
        },
      },
    });
    await logFn({
      connectionId: connection._id,
      postId: post._id,
      level: 'error',
      message: `Failed to enqueue job for post ${post._id}: ${err.message}`,
    });
    throw err;
  }

  logger.info(
    {
      postId: post._id.toString(),
      connectionId: connection._id.toString(),
      scheduledAt: post.scheduledAt,
      bullmqJobId: post.bullmqJobId,
    },
    'Created and scheduled LinkedIn post'
  );

  await logFn({
    connectionId: connection._id,
    postId: post._id,
    level: 'info',
    message: `Stored post ${post._id} (status=scheduled, runAt=${scheduledDate.toLocaleTimeString()}, idem=${generatedKey}${simulatedFailures > 0 ? ', sim503=2x' : ''}).`,
  });

  return { post, deduplicated: false };
}

/**
 * Lists scheduled posts for a connection, newest first.
 */
async function listPostsForConnection(connectionId, { status } = {}) {
  const filter = { connectionId };
  if (status) {
    filter.status = status;
  }
  return ScheduledPost.find(filter).sort({ createdAt: -1 }).lean();
}

/**
 * Gets a single post owned by the authenticated connection.
 */
async function getPostById(connectionId, postId) {
  const post = await ScheduledPost.findOne({ _id: postId, connectionId }).lean();
  if (!post) {
    throw new AppError('Scheduled post not found', 404, 'POST_NOT_FOUND');
  }
  return post;
}

/**
 * Cancels/deletes a scheduled post before it starts processing or publishing.
 */
async function cancelScheduledPost(connectionId, postId) {
  const post = await ScheduledPost.findOne({ _id: postId, connectionId });
  if (!post) {
    throw new AppError('Scheduled post not found', 404, 'POST_NOT_FOUND');
  }

  if (post.status === 'published') {
    throw new AppError('Cannot cancel a post that is already published', 409, 'ALREADY_PUBLISHED');
  }

  if (post.status === 'processing') {
    throw new AppError('Cannot cancel a post while it is actively processing', 409, 'POST_PROCESSING');
  }

  if (post.bullmqJobId) {
    await removeScheduledPostJob(post.bullmqJobId);
  }

  await ScheduledPost.deleteOne({ _id: post._id });
  logger.info({ postId: post._id.toString() }, 'Cancelled and removed scheduled post');
  await recordWorkerLog({
    connectionId,
    postId: post._id,
    level: 'info',
    message: `Removed scheduled job ${post._id} from queue.`,
  });
  return { deleted: true, postId: post._id.toString() };
}

/**
 * Re-queues a failed (or error-halted) post while preserving idempotency and duplicate-post protection.
 */
async function retryScheduledPost(connectionId, postId) {
  const post = await ScheduledPost.findOne({ _id: postId, connectionId });
  if (!post) {
    throw new AppError('Scheduled post not found', 404, 'POST_NOT_FOUND');
  }

  if (post.status === 'published' || post.linkedinPostId) {
    throw new AppError(
      'Post is already published to LinkedIn; retry blocked to prevent duplicates.',
      409,
      'ALREADY_PUBLISHED'
    );
  }

  if (post.status === 'processing') {
    throw new AppError(
      'Post is currently being processed by a worker.',
      409,
      'POST_PROCESSING'
    );
  }

  if (post.bullmqJobId) {
    await removeScheduledPostJob(post.bullmqJobId);
  }

  post.status = 'scheduled';
  post.scheduledAt = new Date();
  post.lastError = null;
  post.simulateTransientFailuresRemaining = 0;
  await post.save();

  const job = await enqueueScheduledPost(post);
  post.bullmqJobId = job.id;
  await post.save();

  logger.info(
    { postId: post._id.toString(), jobId: job.id, idempotencyKey: post.idempotencyKey },
    'Manual retry queued for scheduled post'
  );

  await recordWorkerLog({
    connectionId,
    postId: post._id,
    level: 'info',
    message: `Manual retry queued for ${post._id} (idempotencyKey=${post.idempotencyKey} preserved).`,
  });

  return post;
}

module.exports = {
  computeContentHash,
  createScheduledPost,
  listPostsForConnection,
  getPostById,
  cancelScheduledPost,
  retryScheduledPost,
};

