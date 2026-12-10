const { Worker, UnrecoverableError } = require('bullmq');
const { env } = require('../config/env');
const { logger } = require('../config/logger');
const { createRedisConnection } = require('../config/redis');
const { ScheduledPost } = require('../models/ScheduledPost');
const { getValidAccessToken, publishTextPost } = require('../services/linkedinService');
const { QUEUE_NAME } = require('../services/queueService');
const { recordWorkerLog } = require('../services/logService');
const { classifyLinkedInError, AppError, LinkedInApiError } = require('../utils/errors');

/**
 * Computes increasing retry delay in milliseconds.
 * Uses exponential backoff (`baseDelay * 2^(attemptsMade - 1)`) and respects LinkedIn `Retry-After` if larger.
 * @param {number} attemptsMade
 * @param {string} _type
 * @param {Error & { retryAfterMs?: number | null }} err
 * @param {number} [baseDelay=env.JOB_BACKOFF_DELAY_MS]
 * @returns {number}
 */
function calculateBackoffDelayMs(attemptsMade, _type, err, baseDelay = env.JOB_BACKOFF_DELAY_MS) {
  const exponent = Math.max(0, (attemptsMade || 1) - 1);
  const exponentialDelay = baseDelay * Math.pow(2, exponent);
  const retryAfterMs = typeof err?.retryAfterMs === 'number' ? err.retryAfterMs : 0;
  return Math.max(exponentialDelay, retryAfterMs);
}

/**
 * Processes a single BullMQ scheduled post job with atomic state transitions,
 * duplicate-post protection, and transient vs. permanent error classification.
 *
 * @param {import('bullmq').Job<{ postId: string }>} job
 * @param {object} [deps] Optional dependency overrides for unit testing
 */
async function processPostJob(job, deps = {}) {
  const { postId } = job.data;
  const PostModel = deps.PostModel || ScheduledPost;
  const getTokenFn = deps.getValidAccessToken || getValidAccessToken;
  const publishFn = deps.publishTextPost || publishTextPost;
  const logFn = deps.recordWorkerLog || recordWorkerLog;

  const existing = await PostModel.findById(postId);
  if (!existing) {
    logger.warn({ postId, jobId: job.id }, 'Scheduled post record not found; skipping job');
    return { skipped: true, reason: 'not_found' };
  }

  // Duplicate-post guard #1: Never publish again if a LinkedIn post URN already exists.
  if (existing.linkedinPostId || existing.status === 'published') {
    if (existing.status !== 'published') {
      await PostModel.updateOne(
        { _id: existing._id },
        {
          $set: {
            status: 'published',
            publishedAt: existing.publishedAt || new Date(),
          },
        }
      );
    }
    logger.warn(
      { postId, linkedinPostId: existing.linkedinPostId, jobId: job.id },
      'Duplicate publish prevented: post already published'
    );
    await logFn({
      connectionId: existing.connectionId,
      postId: existing._id,
      level: 'warn',
      message: `Duplicate-post guard blocked re-publish for ${postId} (already published as ${existing.linkedinPostId}).`,
    });
    return {
      skipped: true,
      reason: 'already_published',
      linkedinPostId: existing.linkedinPostId,
    };
  }

  // Atomic state claim: prevents concurrent workers from claiming the same post.
  const claimedPost = await PostModel.findOneAndUpdate(
    {
      _id: postId,
      status: { $in: ['scheduled', 'processing'] },
      linkedinPostId: null,
    },
    {
      $set: { status: 'processing' },
      $inc: { attempts: 1 },
    },
    { new: true }
  );

  if (!claimedPost) {
    logger.warn({ postId, jobId: job.id }, 'Could not atomically claim post for processing');
    return { skipped: true, reason: 'not_claimable' };
  }

  logger.info(
    {
      postId,
      jobId: job.id,
      attempt: claimedPost.attempts,
      bullmqAttempt: (job.attemptsMade ?? 0) + 1,
    },
    'Processing scheduled LinkedIn post'
  );

  await logFn({
    connectionId: claimedPost.connectionId,
    postId: claimedPost._id,
    level: 'info',
    message: `Worker picked up ${postId} (attempt ${claimedPost.attempts}/${claimedPost.maxAttempts}). Status -> processing.`,
  });

  try {
    if (claimedPost.simulateTransientFailuresRemaining > 0) {
      await PostModel.updateOne(
        { _id: claimedPost._id },
        { $inc: { simulateTransientFailuresRemaining: -1 } }
      );
      throw new LinkedInApiError(
        'Simulated LinkedIn HTTP 503 Service Unavailable (demo temporary error)',
        {
          statusCode: 503,
          isTransient: true,
          code: 'LINKEDIN_TRANSIENT_ERROR',
        }
      );
    }

    const { accessToken } = await getTokenFn(claimedPost.connectionId);
    const result = await publishFn({
      accessToken,
      authorUrn: claimedPost.authorUrn,
      content: claimedPost.content,
    });

    await PostModel.updateOne(
      { _id: claimedPost._id },
      {
        $set: {
          status: 'published',
          linkedinPostId: result.linkedinPostId,
          publishedAt: new Date(),
          lastError: null,
        },
      }
    );

    logger.info(
      {
        postId,
        jobId: job.id,
        linkedinPostId: result.linkedinPostId,
        attempts: claimedPost.attempts,
      },
      'LinkedIn post published successfully'
    );

    await logFn({
      connectionId: claimedPost.connectionId,
      postId: claimedPost._id,
      level: 'success',
      message: `Published ${postId} to LinkedIn (${result.linkedinPostId}) using idempotencyKey ${claimedPost.idempotencyKey}.`,
    });

    return { published: true, linkedinPostId: result.linkedinPostId };
  } catch (err) {
    const classified =
      err instanceof AppError && typeof err.isTransient !== 'boolean'
        ? {
            message: err.message,
            code: err.code || 'PERMANENT_ERROR',
            statusCode: err.statusCode || 400,
            isTransient: false,
            retryAfterMs: null,
          }
        : classifyLinkedInError(err);

    const maxAttempts = job.opts?.attempts || claimedPost.maxAttempts || env.JOB_MAX_ATTEMPTS;
    const currentBullAttempt = (job.attemptsMade ?? 0) + 1;
    const retriesExhausted = !classified.isTransient || currentBullAttempt >= maxAttempts;

    const errorRecord = {
      attempt: claimedPost.attempts,
      message: classified.message,
      code: classified.code,
      statusCode: classified.statusCode || null,
      isTransient: Boolean(classified.isTransient),
      occurredAt: new Date(),
    };

    await PostModel.updateOne(
      { _id: claimedPost._id },
      {
        $set: {
          status: retriesExhausted ? 'failed' : 'processing',
          lastError: errorRecord,
        },
        $push: { errorHistory: errorRecord },
      }
    );

    if (!classified.isTransient) {
      logger.error(
        {
          postId,
          jobId: job.id,
          statusCode: classified.statusCode,
          code: classified.code,
          err: classified.message,
        },
        'Permanent error publishing LinkedIn post; marking failed without retry'
      );
      await logFn({
        connectionId: claimedPost.connectionId,
        postId: claimedPost._id,
        level: 'error',
        message: `Permanent error on ${postId} (${classified.code}): ${classified.message}. Status -> failed.`,
      });
      throw new UnrecoverableError(classified.message);
    }

    if (retriesExhausted) {
      logger.error(
        {
          postId,
          jobId: job.id,
          attempts: currentBullAttempt,
          maxAttempts,
          err: classified.message,
        },
        'Temporary LinkedIn error exhausted all retries; post marked failed'
      );
      await logFn({
        connectionId: claimedPost.connectionId,
        postId: claimedPost._id,
        level: 'error',
        message: `Job ${postId} exhausted ${maxAttempts} retries (${classified.message}). Status -> failed.`,
      });
      throw classified;
    }

    const nextDelayMs = calculateBackoffDelayMs(
      currentBullAttempt,
      'linkedin-exponential',
      classified
    );

    logger.warn(
      {
        postId,
        jobId: job.id,
        attempt: currentBullAttempt,
        maxAttempts,
        nextRetryDelayMs: nextDelayMs,
        statusCode: classified.statusCode,
        err: classified.message,
      },
      'Temporary LinkedIn error; retrying automatically with increasing delay'
    );

    await logFn({
      connectionId: claimedPost.connectionId,
      postId: claimedPost._id,
      level: 'warn',
      message: `Temporary LinkedIn error on ${postId} (attempt ${currentBullAttempt}/${maxAttempts}, HTTP ${classified.statusCode || 'NET'}). Scheduling backoff retry in ${Math.round(nextDelayMs / 1000)}s without creating duplicate.`,
    });

    throw classified;
  }
}

/**
 * Starts the BullMQ Worker listening on `linkedin-post-publish`.
 */
function startPostWorker() {
  const connection = createRedisConnection('bullmq-worker');

  const worker = new Worker(QUEUE_NAME, (job) => processPostJob(job), {
    connection,
    concurrency: 5,
    settings: {
      backoffStrategy: (attemptsMade, type, err) =>
        calculateBackoffDelayMs(attemptsMade, type, err),
    },
  });

  worker.on('ready', () => {
    logger.info({ queue: QUEUE_NAME }, 'BullMQ post worker ready');
  });

  worker.on('completed', (job, result) => {
    logger.debug({ jobId: job.id, result }, 'BullMQ job completed');
  });

  worker.on('failed', (job, err) => {
    logger.error(
      { jobId: job?.id, postId: job?.data?.postId, err: err?.message },
      'BullMQ job failed'
    );
  });

  worker.on('error', (err) => {
    logger.error({ err: err.message }, 'BullMQ worker error');
  });

  const close = async () => {
    await worker.close();
    await connection.quit();
  };

  return { worker, close };
}

module.exports = {
  calculateBackoffDelayMs,
  processPostJob,
  startPostWorker,
};

