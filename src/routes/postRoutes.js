const express = require('express');
const { z } = require('zod');
const { POST_STATUSES } = require('../models/ScheduledPost');
const {
  createScheduledPost,
  listPostsForConnection,
  getPostById,
  cancelScheduledPost,
  retryScheduledPost,
} = require('../services/postService');
const { listWorkerLogs, clearWorkerLogs } = require('../services/logService');
const { requireAuth } = require('../middleware/auth');
const { validate } = require('../middleware/validate');

const router = express.Router();

const createPostSchema = z.object({
  content: z
    .string()
    .trim()
    .min(1, 'Post content is required')
    .max(3000, 'LinkedIn posts cannot exceed 3000 characters'),
  scheduledAt: z.coerce.date(),
  idempotencyKey: z.string().trim().min(1).max(128).optional(),
  simulateTempError: z.boolean().optional(),
});

const listPostsQuerySchema = z.object({
  status: z.enum(POST_STATUSES).optional(),
});

const postIdParamsSchema = z.object({
  id: z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid post ID format'),
});

router.use(requireAuth);

/**
 * POST /api/posts
 * Schedules a new LinkedIn post (or returns existing post if idempotencyKey matches).
 */
router.post('/', validate({ body: createPostSchema }), async (req, res, next) => {
  try {
    const idempotencyKey =
      req.body.idempotencyKey || req.get('Idempotency-Key') || undefined;

    const { post, deduplicated } = await createScheduledPost({
      connectionId: req.auth.connectionId,
      content: req.body.content,
      scheduledAt: req.body.scheduledAt,
      idempotencyKey,
      simulateTempError: Boolean(req.body.simulateTempError),
    });

    return res.status(deduplicated ? 200 : 201).json({
      deduplicated,
      post,
    });
  } catch (err) {
    return next(err);
  }
});

/**
 * GET /api/posts
 * Lists scheduled/published/failed posts for the authenticated LinkedIn connection.
 */
router.get('/', validate({ query: listPostsQuerySchema }), async (req, res, next) => {
  try {
    const [posts, logs] = await Promise.all([
      listPostsForConnection(req.auth.connectionId, {
        status: req.query.status,
      }),
      listWorkerLogs(req.auth.connectionId),
    ]);
    return res.json({ count: posts.length, posts, logs });
  } catch (err) {
    return next(err);
  }
});

/**
 * DELETE /api/posts/logs
 * Clears persisted worker logs for the authenticated LinkedIn connection.
 */
router.delete('/logs', async (req, res, next) => {
  try {
    const result = await clearWorkerLogs(req.auth.connectionId);
    return res.json({ cleared: true, ...result });
  } catch (err) {
    return next(err);
  }
});

/**
 * GET /api/posts/:id
 * Fetches a single scheduled post and its attempt/error history.
 */
router.get('/:id', validate({ params: postIdParamsSchema }), async (req, res, next) => {
  try {
    const post = await getPostById(req.auth.connectionId, req.params.id);
    return res.json({ post });
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /api/posts/:id/retry
 * Re-queues a failed post while preserving its idempotency key.
 */
router.post('/:id/retry', validate({ params: postIdParamsSchema }), async (req, res, next) => {
  try {
    const post = await retryScheduledPost(req.auth.connectionId, req.params.id);
    return res.json({ post });
  } catch (err) {
    return next(err);
  }
});

/**
 * DELETE /api/posts/:id
 * Cancels and deletes a post if it has not yet published or started processing.
 */
router.delete('/:id', validate({ params: postIdParamsSchema }), async (req, res, next) => {
  try {
    const result = await cancelScheduledPost(req.auth.connectionId, req.params.id);
    return res.json(result);
  } catch (err) {
    return next(err);
  }
});

module.exports = router;

