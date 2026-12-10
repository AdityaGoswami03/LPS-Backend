const { verifySessionToken } = require('../utils/jwt');
const { AppError } = require('../utils/errors');

const SESSION_COOKIE_NAME = 'lps_session';

/**
 * Extracts and verifies the session JWT from Authorization header or httpOnly cookie.
 */
function requireAuth(req, _res, next) {
  const authHeader = req.headers.authorization;
  let token = null;

  if (authHeader && authHeader.startsWith('Bearer ')) {
    token = authHeader.slice(7).trim();
  } else if (req.cookies?.[SESSION_COOKIE_NAME]) {
    token = req.cookies[SESSION_COOKIE_NAME];
  }

  if (!token) {
    return next(new AppError('Authentication required. Connect LinkedIn OAuth first.', 401, 'UNAUTHORIZED'));
  }

  try {
    const decoded = verifySessionToken(token);
    req.auth = {
      connectionId: decoded.sub,
      linkedinId: decoded.linkedinId,
      name: decoded.name,
    };
    return next();
  } catch (err) {
    return next(err);
  }
}

module.exports = { requireAuth, SESSION_COOKIE_NAME };

