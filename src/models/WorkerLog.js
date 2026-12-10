const mongoose = require('mongoose');

const workerLogSchema = new mongoose.Schema(
  {
    connectionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'LinkedInConnection',
      required: true,
      index: true,
    },
    postId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'ScheduledPost',
      default: null,
    },
    level: {
      type: String,
      enum: ['info', 'warn', 'error', 'success'],
      default: 'info',
    },
    message: {
      type: String,
      required: true,
      maxlength: 1000,
    },
  },
  {
    collection: 'worker_logs',
    timestamps: { createdAt: true, updatedAt: false },
  }
);

workerLogSchema.index({ connectionId: 1, createdAt: -1 });

const WorkerLog = mongoose.model('WorkerLog', workerLogSchema);

module.exports = { WorkerLog };
