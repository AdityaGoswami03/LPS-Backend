const mongoose = require('mongoose');

const linkedInConnectionSchema = new mongoose.Schema(
  {
    linkedinId: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    personUrn: {
      type: String,
      required: true,
    },
    name: {
      type: String,
      default: '',
    },
    email: {
      type: String,
      default: '',
    },
    avatarUrl: {
      type: String,
      default: '',
    },
    scopes: {
      type: [String],
      default: [],
    },
    accountLabel: {
      type: String,
      default: '',
    },
    customClientId: {
      type: String,
      default: null,
      select: false,
    },
    encryptedClientSecret: {
      type: String,
      default: null,
      select: false,
    },
    customRedirectUri: {
      type: String,
      default: null,
      select: false,
    },
    encryptedAccessToken: {
      type: String,
      required: true,
      select: false,
    },
    encryptedRefreshToken: {
      type: String,
      default: null,
      select: false,
    },
    tokenExpiresAt: {
      type: Date,
      required: true,
    },
    lastSyncedAt: {
      type: Date,
      default: Date.now,
    },
  },
  {
    collection: 'linkedin_connections',
    timestamps: true,
  }
);

const LinkedInConnection = mongoose.model('LinkedInConnection', linkedInConnectionSchema);

module.exports = { LinkedInConnection };

