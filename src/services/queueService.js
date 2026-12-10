const { Queue } = require('bullmq');
const { env } = require('../config/env');
const { logger } = require('../config/logger');
const { createRedisConnection } = require('../config/redis');
const { ScheduledPost } = require('../models/ScheduledPost');

const QUEUE_NAME = 'linkedin-post-publish';

let queueInstance = null;
let queueRedisClient = null;

function getQueue() {
  if (!queueInstance) {
    queueRedisClient = createRedisConnection('bullmq-queue');
    queueInstance = new Queue(QUEUE_NAME, {
      connection: queueRedisClient,
      defaultJobOptions: {
        attempts: env.JOB_MAX_ATTEMPTS,
        backoff: {
          type: 'linkedin-exponential',
          delay: env.JOB_BACKOFF_DELAY_MS,
        },
        removeOnComplete: { age: 86400, count: 500 },
        removeOnFail: { age: 7 * 86400, count: 500 },
      },
    });
  }
  return queueInstance;
}

/**
 * Computes the deterministic BullMQ jobId for a scheduled post.
 * Using a deterministic jobId guarantees Redis/BullMQ will not enqueue duplicate jobs.
 * @param {string} postId
 * @returns {string}
 */
function buildPostJobId(postId) {
  return `post-${postId}`;
}

/**
 * Enqueues a delayed BullMQ job to publish a post at its `scheduledAt` timestamp.
 * @param {import('mongoose').Document} post
 */
async function enqueueScheduledPost(post) {
  const queue = getQueue();
  const postId = post._id.toString();
  const jobId = buildPostJobId(postId);
  const delay = Math.max(0, new Date(post.scheduledAt).getTime() - Date.now());

  const job = await queue.add(
    'publish-post',
    { postId },
    {
      jobId,
      delay,
      attempts: post.maxAttempts || env.JOB_MAX_ATTEMPTS,
      backoff: {
        type: 'linkedin-exponential',
        delay: env.JOB_BACKOFF_DELAY_MS,
      },
    }
  );

  logger.info(
    { postId, jobId: job.id, delayMs: delay, scheduledAt: post.scheduledAt },
    'Enqueued scheduled LinkedIn post job'
  );

  return job;
}

/**
 * Removes a pending/delayed job from BullMQ (e.g. when user cancels a scheduled post).
 * @param {string} jobId
 */
async function removeScheduledPostJob(jobId) {
  if (!jobId) return false;
  const queue = getQueue();
  const job = await queue.getJob(jobId);
  if (!job) return false;

  const state = await job.getState();
  if (state === 'active') {
    return false;
  }

  await job.remove();
  logger.info({ jobId, previousState: state }, 'Removed scheduled post job from queue');
  return true;
}

/**
 * Re-enqueues any `scheduled` posts in MongoDB whose BullMQ job is missing (e.g. after Redis restart).
 */
async function reconcilePendingPosts() {
  const queue = getQueue();
  const pendingPosts = await ScheduledPost.find({ status: 'scheduled' });

  let reEnqueued = 0;
  for (const post of pendingPosts) {
    const jobId = post.bullmqJobId || buildPostJobId(post._id.toString());
    const existingJob = await queue.getJob(jobId);
    if (!existingJob) {
      const job = await enqueueScheduledPost(post);
      if (post.bullmqJobId !== job.id) {
        post.bullmqJobId = job.id;
        await post.save();
      }
      reEnqueued += 1;
    }
  }

  if (reEnqueued > 0) {
    logger.info({ reEnqueued }, 'Reconciled pending scheduled posts into BullMQ');
  }
}

async function pingQueueRedis() {
  getQueue();
  const pong = await queueRedisClient.ping();
  return pong === 'PONG';
}

async function closeQueue() {
  if (queueInstance) {
    await queueInstance.close();
    queueInstance = null;
  }
  if (queueRedisClient) {
    await queueRedisClient.quit();
    queueRedisClient = null;
  }
}

module.exports = {
  QUEUE_NAME,
  getQueue,
  buildPostJobId,
  enqueueScheduledPost,
  removeScheduledPostJob,
  reconcilePendingPosts,
  pingQueueRedis,
  closeQueue,
};
