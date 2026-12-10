const mongoose = require('mongoose');

const POST_STATUSES = ['scheduled', 'processing', 'published', 'failed'];

const errorRecordSchema = new mongoose.Schema(
  {
    attempt: { type: Number },
    message: { type: String, required: true },
    code: { type: String, default: 'UNKNOWN_ERROR' },
    statusCode: { type: Number, default: null },
    isTransient: { type: Boolean, default: false },
    occurredAt: { type: Date, default: Date.now },
  },
  { _id: false }
);

const scheduledPostSchema = new mongoose.Schema(
  {
    connectionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'LinkedInConnection',
      required: true,
      index: true,
    },
    authorUrn: {
      type: String,
      required: true,
    },
    content: {
      type: String,
      required: true,
      trim: true,
      minlength: 1,
      maxlength: 3000,
    },
    contentHash: {
      type: String,
      required: true,
      index: true,
    },
    scheduledAt: {
      type: Date,
      required: true,
      index: true,
    },
    status: {
      type: String,
      enum: POST_STATUSES,
      default: 'scheduled',
      index: true,
    },
    idempotencyKey: {
      type: String,
      required: true,
      unique: true,
    },
    bullmqJobId: {
      type: String,
      default: null,
      index: true,
    },
    linkedinPostId: {
      type: String,
      default: null,
    },
    attempts: {
      type: Number,
      default: 0,
    },
    maxAttempts: {
      type: Number,
      default: 5,
    },
    simulateTransientFailuresRemaining: {
      type: Number,
      default: 0,
    },
    lastError: {
      type: errorRecordSchema,
      default: null,
    },
    errorHistory: {
      type: [errorRecordSchema],
      default: [],
    },
    publishedAt: {
      type: Date,
      default: null,
    },
  },
  {
    collection: 'scheduled_posts',
    timestamps: true,
  }
);

scheduledPostSchema.index({ connectionId: 1, contentHash: 1, scheduledAt: 1, status: 1 });

const ScheduledPost = mongoose.model('ScheduledPost', scheduledPostSchema);

module.exports = { ScheduledPost, POST_STATUSES };

