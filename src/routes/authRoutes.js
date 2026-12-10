const express = require('express');
const { z } = require('zod');
const { env } = require('../config/env');
const { logger } = require('../config/logger');
const { LinkedInConnection } = require('../models/LinkedInConnection');
const {
  buildAuthorizationUrl,
  exchangeCodeForToken,
  upsertLinkedInConnection,
} = require('../services/linkedinService');
const { signOAuthState, verifyOAuthState, signSessionToken } = require('../utils/jwt');
const { encryptText, decryptText } = require('../utils/crypto');
const { recordWorkerLog } = require('../services/logService');
const { requireAuth, SESSION_COOKIE_NAME } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const { AppError } = require('../utils/errors');

const router = express.Router();

const manualTokenSchema = z.object({
  accessToken: z.string().min(10, 'Valid LinkedIn accessToken is required'),
  refreshToken: z.string().optional(),
  expiresIn: z.coerce.number().int().positive().optional(),
  accountName: z.string().trim().max(120).optional(),
});

const customOAuthStartSchema = z.object({
  clientId: z.string().trim().min(3, 'LinkedIn Client ID is required'),
  clientSecret: z.string().trim().min(3, 'LinkedIn Client Secret is required'),
  redirectUri: z.string().trim().url('Valid OAuth Redirect URI is required'),
  accountName: z.string().trim().max(120).optional(),
  redirectTo: z.string().trim().url().optional(),
});

function sanitizeClientRedirect(redirectTo) {
  if (!redirectTo || typeof redirectTo !== 'string') {
    return env.CLIENT_URL;
  }
  try {
    const parsed = new URL(redirectTo);
    const clientParsed = new URL(env.CLIENT_URL);
    if (
      parsed.origin === clientParsed.origin ||
      parsed.hostname === 'localhost' ||
      parsed.hostname === '127.0.0.1'
    ) {
      return parsed.toString();
    }
  } catch {
    // Ignore invalid URL
  }
  return env.CLIENT_URL;
}

function serializeConnection(connection) {
  return {
    id: connection._id,
    linkedinId: connection.linkedinId,
    personUrn: connection.personUrn,
    name: connection.name,
    accountLabel: connection.accountLabel || '',
    email: connection.email,
    avatarUrl: connection.avatarUrl,
    scopes: connection.scopes || [],
    tokenExpiresAt: connection.tokenExpiresAt,
  };
}

function setSessionCookie(res, token) {
  res.cookie(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: env.NODE_ENV === 'production',
    maxAge: 7 * 24 * 60 * 60 * 1000,
  });
}

/**
 * GET /api/auth/linkedin
 * Redirects user to LinkedIn OAuth consent screen, or returns `{ authUrl }` if `?mode=json`.
 */
router.get('/linkedin', (req, res) => {
  const redirectTo = sanitizeClientRedirect(
    typeof req.query.redirectTo === 'string' ? req.query.redirectTo : undefined
  );
  const state = signOAuthState({ redirectTo });
  const authUrl = buildAuthorizationUrl(state);

  logger.info({ mode: req.query.mode || 'redirect' }, 'Initiating LinkedIn OAuth flow');

  if (req.query.mode === 'json') {
    return res.json({ authUrl });
  }

  return res.redirect(authUrl);
});

/**
 * POST /api/auth/linkedin/oauth-start
 * Initiates LinkedIn OAuth flow using user-supplied OAuth app credentials.
 */
router.post('/linkedin/oauth-start', validate({ body: customOAuthStartSchema }), (req, res) => {
  const { clientId, clientSecret, redirectUri, accountName, redirectTo } = req.body;
  const encryptedOAuthConfig = encryptText(
    JSON.stringify({
      clientId,
      clientSecret,
      redirectUri,
      accountLabel: accountName || '',
    })
  );

  const state = signOAuthState({
    redirectTo: sanitizeClientRedirect(redirectTo),
    encryptedOAuthConfig,
  });
  const authUrl = buildAuthorizationUrl(state, { clientId, redirectUri });

  logger.info({ customClientId: clientId, redirectUri }, 'Initiating custom LinkedIn OAuth flow');
  return res.json({ authUrl });
});

/**
 * GET /api/auth/linkedin/callback
 * Handles LinkedIn OAuth redirect callback, verifies state, encrypts/stores tokens, issues session JWT.
 */
router.get('/linkedin/callback', async (req, res, next) => {
  try {
    const { code, state, error, error_description: errorDescription } = req.query;

    if (error) {
      logger.warn({ error, errorDescription }, 'LinkedIn OAuth denied or failed');
      if (req.query.mode === 'json') {
        throw new AppError(errorDescription || `LinkedIn OAuth error: ${error}`, 400, 'OAUTH_DENIED');
      }
      const failUrl = new URL(env.CLIENT_URL);
      failUrl.searchParams.set('oauth_error', String(errorDescription || error));
      return res.redirect(failUrl.toString());
    }

    if (!code || !state) {
      throw new AppError('Missing authorization code or state parameter', 400, 'INVALID_CALLBACK');
    }

    const statePayload = verifyOAuthState(String(state));
    let customOAuth = null;
    if (statePayload.encryptedOAuthConfig) {
      customOAuth = JSON.parse(decryptText(statePayload.encryptedOAuthConfig));
    }

    const tokenResponse = await exchangeCodeForToken(
      String(code),
      undefined,
      customOAuth || {}
    );

    const connection = await upsertLinkedInConnection({
      accessToken: tokenResponse.access_token,
      refreshToken: tokenResponse.refresh_token || null,
      expiresIn: tokenResponse.expires_in,
      scope: tokenResponse.scope,
      customOAuth,
    });

    await recordWorkerLog({
      connectionId: connection._id,
      level: 'success',
      message: `LinkedIn OAuth connected for ${connection.name || connection.personUrn}. Tokens encrypted at rest (AES-256-GCM).`,
    });

    const sessionToken = signSessionToken({
      connectionId: connection._id.toString(),
      linkedinId: connection.linkedinId,
      name: connection.name,
    });

    setSessionCookie(res, sessionToken);

    if (req.query.mode === 'json') {
      return res.json({
        connected: true,
        token: sessionToken,
        connection: serializeConnection(connection),
      });
    }

    const targetBase = sanitizeClientRedirect(statePayload.redirectTo);
    const redirectUrl = new URL(targetBase);
    redirectUrl.searchParams.set('connected', 'true');
    redirectUrl.searchParams.set('token', sessionToken);
    return res.redirect(redirectUrl.toString());
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /api/auth/linkedin/token
 * Allows connecting with an existing LinkedIn OAuth access token (verified against LinkedIn userinfo).
 */
router.post('/linkedin/token', validate({ body: manualTokenSchema }), async (req, res, next) => {
  try {
    const { accessToken, refreshToken, expiresIn, accountName } = req.body;
    const connection = await upsertLinkedInConnection({
      accessToken,
      refreshToken: refreshToken || null,
      expiresIn,
      customOAuth: accountName ? { accountLabel: accountName } : null,
    });

    await recordWorkerLog({
      connectionId: connection._id,
      level: 'success',
      message: `LinkedIn access token verified and stored encrypted for ${connection.name || connection.personUrn}.`,
    });

    const sessionToken = signSessionToken({
      connectionId: connection._id.toString(),
      linkedinId: connection.linkedinId,
      name: connection.name,
    });

    setSessionCookie(res, sessionToken);

    return res.status(200).json({
      connected: true,
      token: sessionToken,
      connection: serializeConnection(connection),
    });
  } catch (err) {
    return next(err);
  }
});

/**
 * GET /api/auth/status
 * Returns current authenticated LinkedIn connection metadata (never returns OAuth tokens).
 */
router.get('/status', requireAuth, async (req, res, next) => {
  try {
    const connection = await LinkedInConnection.findById(req.auth.connectionId).lean();
    if (!connection) {
      throw new AppError('LinkedIn connection not found', 404, 'CONNECTION_NOT_FOUND');
    }

    const isTokenExpired =
      connection.tokenExpiresAt && new Date(connection.tokenExpiresAt).getTime() <= Date.now();

    return res.json({
      connected: !isTokenExpired,
      tokenExpired: Boolean(isTokenExpired),
      connection: serializeConnection(connection),
    });
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /api/auth/logout
 * Clears session cookie.
 */
router.post('/logout', (_req, res) => {
  res.clearCookie(SESSION_COOKIE_NAME);
  return res.json({ success: true, message: 'Logged out' });
});

module.exports = router;

