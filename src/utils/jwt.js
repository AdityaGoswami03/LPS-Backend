const crypto = require('node:crypto');
const jwt = require('jsonwebtoken');
const { env } = require('../config/env');
const { AppError } = require('./errors');

/**
 * Signs an application session JWT for an authenticated LinkedIn connection.
 * @param {{ connectionId: string, linkedinId: string, name?: string }} payload
 * @returns {string}
 */
function signSessionToken(payload) {
  return jwt.sign(
    {
      sub: payload.connectionId,
      linkedinId: payload.linkedinId,
      name: payload.name,
      type: 'session',
    },
    env.JWT_SECRET,
    { expiresIn: '7d' }
  );
}

/**
 * Verifies an application session JWT.
 * @param {string} token
 * @returns {{ sub: string, linkedinId: string, name?: string }}
 */
function verifySessionToken(token) {
  try {
    const decoded = jwt.verify(token, env.JWT_SECRET);
    if (decoded.type !== 'session' || !decoded.sub) {
      throw new AppError('Invalid session token', 401, 'INVALID_TOKEN');
    }
    return decoded;
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new AppError('Invalid or expired session token', 401, 'INVALID_TOKEN');
  }
}

/**
 * Signs a short-lived CSRF state JWT for LinkedIn OAuth authorization.
 * @param {{ redirectTo?: string, encryptedOAuthConfig?: string }} [meta]
 * @returns {string}
 */
function signOAuthState(meta = {}) {
  return jwt.sign(
    {
      nonce: crypto.randomBytes(16).toString('hex'),
      redirectTo: meta.redirectTo,
      encryptedOAuthConfig: meta.encryptedOAuthConfig,
      type: 'oauth_state',
    },
    env.JWT_SECRET,
    { expiresIn: '10m' }
  );
}

/**
 * Verifies the OAuth CSRF state JWT returned by LinkedIn callback.
 * @param {string} state
 * @returns {{ nonce: string, redirectTo?: string, encryptedOAuthConfig?: string }}
 */
function verifyOAuthState(state) {
  try {
    const decoded = jwt.verify(state, env.JWT_SECRET);
    if (decoded.type !== 'oauth_state') {
      throw new AppError('Invalid OAuth state', 400, 'INVALID_OAUTH_STATE');
    }
    return decoded;
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new AppError('Invalid or expired OAuth state', 400, 'INVALID_OAUTH_STATE');
  }
}

module.exports = {
  signSessionToken,
  verifySessionToken,
  signOAuthState,
  verifyOAuthState,
};

