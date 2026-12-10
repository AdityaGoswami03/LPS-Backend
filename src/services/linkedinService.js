const axios = require('axios');
const { env } = require('../config/env');
const { logger } = require('../config/logger');
const { LinkedInConnection } = require('../models/LinkedInConnection');
const { encryptText, decryptText } = require('../utils/crypto');
const { classifyLinkedInError, AppError } = require('../utils/errors');

const LINKEDIN_AUTH_URL = 'https://www.linkedin.com/oauth/v2/authorization';
const LINKEDIN_TOKEN_URL = 'https://www.linkedin.com/oauth/v2/accessToken';
const LINKEDIN_USERINFO_URL = 'https://api.linkedin.com/v2/userinfo';
const LINKEDIN_POSTS_URL = 'https://api.linkedin.com/rest/posts';

/**
 * Builds the LinkedIn OAuth 2.0 authorization URL.
 * @param {string} state
 * @param {{ clientId?: string, redirectUri?: string }} [options]
 * @returns {string}
 */
function buildAuthorizationUrl(state, options = {}) {
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: options.clientId || env.LINKEDIN_CLIENT_ID,
    redirect_uri: options.redirectUri || env.LINKEDIN_REDIRECT_URI,
    state,
    scope: env.LINKEDIN_SCOPES,
  });

  return `${LINKEDIN_AUTH_URL}?${params.toString()}`;
}

/**
 * Exchanges an OAuth authorization code for LinkedIn access/refresh tokens.
 * @param {string} code
 * @param {import('axios').AxiosInstance} [httpClient=axios]
 * @param {{ clientId?: string, clientSecret?: string, redirectUri?: string }} [options]
 */
async function exchangeCodeForToken(code, httpClient = axios, options = {}) {
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    client_id: options.clientId || env.LINKEDIN_CLIENT_ID,
    client_secret: options.clientSecret || env.LINKEDIN_CLIENT_SECRET,
    redirect_uri: options.redirectUri || env.LINKEDIN_REDIRECT_URI,
  });

  try {
    const response = await httpClient.post(LINKEDIN_TOKEN_URL, body.toString(), {
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      timeout: 15000,
    });
    return response.data;
  } catch (err) {
    throw classifyLinkedInError(err);
  }
}

/**
 * Refreshes an expired access token if a LinkedIn refresh token is available.
 * @param {string} refreshToken
 * @param {import('axios').AxiosInstance} [httpClient=axios]
 * @param {{ clientId?: string, clientSecret?: string }} [options]
 */
async function refreshAccessToken(refreshToken, httpClient = axios, options = {}) {
  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
    client_id: options.clientId || env.LINKEDIN_CLIENT_ID,
    client_secret: options.clientSecret || env.LINKEDIN_CLIENT_SECRET,
  });

  try {
    const response = await httpClient.post(LINKEDIN_TOKEN_URL, body.toString(), {
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      timeout: 15000,
    });
    return response.data;
  } catch (err) {
    throw classifyLinkedInError(err);
  }
}

/**
 * Fetches the authenticated LinkedIn member profile via OpenID Connect userinfo.
 * @param {string} accessToken
 * @param {import('axios').AxiosInstance} [httpClient=axios]
 */
async function fetchUserProfile(accessToken, httpClient = axios) {
  try {
    const response = await httpClient.get(LINKEDIN_USERINFO_URL, {
      headers: { Authorization: `Bearer ${accessToken}` },
      timeout: 15000,
    });

    const profile = response.data;
    if (!profile?.sub) {
      throw new AppError('LinkedIn profile response missing member subject (sub)', 502, 'LINKEDIN_PROFILE_INVALID');
    }

    return {
      linkedinId: profile.sub,
      personUrn: `urn:li:person:${profile.sub}`,
      name: profile.name || `${profile.given_name || ''} ${profile.family_name || ''}`.trim(),
      email: profile.email || '',
      avatarUrl: profile.picture || '',
    };
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw classifyLinkedInError(err);
  }
}

/**
 * Encrypts OAuth tokens and upserts the LinkedIn connection in MongoDB.
 * @param {object} params
 */
async function upsertLinkedInConnection({
  accessToken,
  refreshToken = null,
  expiresIn = 5184000,
  scope = env.LINKEDIN_SCOPES,
  customOAuth = null,
}) {
  const profile = await fetchUserProfile(accessToken);
  const tokenExpiresAt = new Date(Date.now() + Number(expiresIn) * 1000);
  const scopes = Array.isArray(scope)
    ? scope
    : String(scope || '')
      .split(/[\s,]+/)
      .filter(Boolean);

  const updateFields = {
    personUrn: profile.personUrn,
    name: profile.name,
    email: profile.email,
    avatarUrl: profile.avatarUrl,
    scopes,
    encryptedAccessToken: encryptText(accessToken),
    tokenExpiresAt,
    lastSyncedAt: new Date(),
  };

  if (customOAuth?.accountLabel) {
    updateFields.accountLabel = customOAuth.accountLabel;
  }
  if (customOAuth?.clientId && customOAuth?.clientSecret) {
    updateFields.customClientId = customOAuth.clientId;
    updateFields.encryptedClientSecret = encryptText(customOAuth.clientSecret);
    if (customOAuth.redirectUri) {
      updateFields.customRedirectUri = customOAuth.redirectUri;
    }
  }

  if (refreshToken) {
    updateFields.encryptedRefreshToken = encryptText(refreshToken);
  }

  const connection = await LinkedInConnection.findOneAndUpdate(
    { linkedinId: profile.linkedinId },
    { $set: updateFields },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  );

  logger.info(
    { connectionId: connection._id.toString(), linkedinId: profile.linkedinId },
    'LinkedIn OAuth connection saved with encrypted token'
  );

  return connection;
}

/**
 * Loads and decrypts a valid LinkedIn access token for a connection, refreshing if needed.
 * @param {string} connectionId
 * @returns {Promise<{ accessToken: string, connection: object }>}
 */
async function getValidAccessToken(connectionId) {
  const connection = await LinkedInConnection.findById(connectionId).select(
    '+encryptedAccessToken +encryptedRefreshToken +customClientId +encryptedClientSecret'
  );

  if (!connection) {
    throw new AppError('LinkedIn connection not found', 404, 'CONNECTION_NOT_FOUND');
  }

  const isExpired =
    connection.tokenExpiresAt && connection.tokenExpiresAt.getTime() <= Date.now() + 60_000;

  if (isExpired && connection.encryptedRefreshToken) {
    logger.info({ connectionId }, 'Refreshing expired LinkedIn access token');
    const oauthOptions =
      connection.customClientId && connection.encryptedClientSecret
        ? {
          clientId: connection.customClientId,
          clientSecret: decryptText(connection.encryptedClientSecret),
        }
        : {};
    const refreshed = await refreshAccessToken(
      decryptText(connection.encryptedRefreshToken),
      axios,
      oauthOptions
    );
    connection.encryptedAccessToken = encryptText(refreshed.access_token);
    if (refreshed.refresh_token) {
      connection.encryptedRefreshToken = encryptText(refreshed.refresh_token);
    }
    connection.tokenExpiresAt = new Date(
      Date.now() + Number(refreshed.expires_in || 5184000) * 1000
    );
    await connection.save();
    return { accessToken: refreshed.access_token, connection };
  }

  if (isExpired) {
    throw new AppError(
      'LinkedIn access token has expired. Please reconnect LinkedIn OAuth.',
      401,
      'LINKEDIN_TOKEN_EXPIRED'
    );
  }

  return {
    accessToken: decryptText(connection.encryptedAccessToken),
    connection,
  };
}

/**
 * Publishes a text post to LinkedIn via `/rest/posts`.
 * @param {{ accessToken: string, authorUrn: string, content: string }} params
 * @param {import('axios').AxiosInstance} [httpClient=axios]
 * @returns {Promise<{ linkedinPostId: string, status: number }>}
 */
async function publishTextPost({ accessToken, authorUrn, content }, httpClient = axios) {
  const payload = {
    author: authorUrn,
    commentary: content,
    visibility: 'PUBLIC',
    distribution: {
      feedDistribution: 'MAIN_FEED',
      targetEntities: [],
      thirdPartyDistributionChannels: [],
    },
    lifecycleState: 'PUBLISHED',
    isReshareDisabledByAuthor: false,
  };

  try {
    const response = await httpClient.post(LINKEDIN_POSTS_URL, payload, {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
        'X-Restli-Protocol-Version': '2.0.0',
        'Linkedin-Version': env.LINKEDIN_API_VERSION,
      },
      timeout: 15000,
    });

    const linkedinPostId =
      response.headers?.['x-restli-id'] ||
      response.headers?.['X-RestLi-Id'] ||
      response.data?.id;

    if (!linkedinPostId) {
      throw new AppError(
        'LinkedIn accepted the post but did not return an x-restli-id header',
        502,
        'LINKEDIN_MISSING_POST_ID'
      );
    }

    return {
      linkedinPostId: String(linkedinPostId),
      status: response.status,
    };
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw classifyLinkedInError(err);
  }
}

module.exports = {
  buildAuthorizationUrl,
  exchangeCodeForToken,
  refreshAccessToken,
  fetchUserProfile,
  upsertLinkedInConnection,
  getValidAccessToken,
  publishTextPost,
};

