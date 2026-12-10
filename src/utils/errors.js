class AppError extends Error {
  /**
   * @param {string} message
   * @param {number} [statusCode=500]
   * @param {string} [code='INTERNAL_ERROR']
   * @param {unknown} [details]
   */
  constructor(message, statusCode = 500, code = 'INTERNAL_ERROR', details = undefined) {
    super(message);
    this.name = this.constructor.name;
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
    Error.captureStackTrace(this, this.constructor);
  }
}

class LinkedInApiError extends AppError {
  /**
   * @param {string} message
   * @param {object} options
   * @param {number} [options.statusCode=502]
   * @param {boolean} [options.isTransient=false]
   * @param {number | null} [options.retryAfterMs=null]
   * @param {string} [options.code='LINKEDIN_API_ERROR']
   * @param {unknown} [options.details]
   */
  constructor(
    message,
    {
      statusCode = 502,
      isTransient = false,
      retryAfterMs = null,
      code = 'LINKEDIN_API_ERROR',
      details = undefined,
    } = {}
  ) {
    super(message, statusCode, code, details);
    this.isTransient = isTransient;
    this.retryAfterMs = retryAfterMs;
  }
}

const TRANSIENT_HTTP_STATUSES = new Set([408, 425, 429, 500, 502, 503, 504]);
const TRANSIENT_NETWORK_CODES = new Set([
  'ECONNRESET',
  'ECONNABORTED',
  'ETIMEDOUT',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EPIPE',
]);

/**
 * Parses an HTTP Retry-After header (seconds or HTTP-date) into milliseconds.
 * @param {string | number | undefined} headerValue
 * @returns {number | null}
 */
function parseRetryAfterMs(headerValue) {
  if (headerValue === undefined || headerValue === null || headerValue === '') {
    return null;
  }

  const numericSeconds = Number(headerValue);
  if (Number.isFinite(numericSeconds) && numericSeconds >= 0) {
    return Math.ceil(numericSeconds * 1000);
  }

  const parsedDate = Date.parse(String(headerValue));
  if (!Number.isNaN(parsedDate)) {
    return Math.max(0, parsedDate - Date.now());
  }

  return null;
}

/**
 * Classifies an Axios/network error from LinkedIn into a transient or permanent LinkedInApiError.
 * @param {unknown} error
 * @returns {LinkedInApiError}
 */
function classifyLinkedInError(error) {
  if (error instanceof LinkedInApiError) {
    return error;
  }

  const status = error?.response?.status;
  const data = error?.response?.data;
  const networkCode = error?.code;
  const apiMessage =
    data?.message ||
    data?.error_description ||
    data?.error ||
    error?.message ||
    'Unknown LinkedIn API error';

  if (status) {
    const retryAfterMs = parseRetryAfterMs(error?.response?.headers?.['retry-after']);
    const isTransient = TRANSIENT_HTTP_STATUSES.has(status);
    return new LinkedInApiError(
      `LinkedIn API responded with HTTP ${status}: ${apiMessage}`,
      {
        statusCode: status,
        isTransient,
        retryAfterMs,
        code: isTransient ? 'LINKEDIN_TRANSIENT_ERROR' : 'LINKEDIN_PERMANENT_ERROR',
        details: data,
      }
    );
  }

  if (networkCode && TRANSIENT_NETWORK_CODES.has(networkCode)) {
    return new LinkedInApiError(
      `LinkedIn network error (${networkCode}): ${apiMessage}`,
      {
        statusCode: 503,
        isTransient: true,
        code: 'LINKEDIN_NETWORK_ERROR',
        details: { networkCode },
      }
    );
  }

  return new LinkedInApiError(`LinkedIn request failed: ${apiMessage}`, {
    statusCode: 500,
    isTransient: false,
    code: 'LINKEDIN_PERMANENT_ERROR',
  });
}

module.exports = {
  AppError,
  LinkedInApiError,
  classifyLinkedInError,
  parseRetryAfterMs,
  TRANSIENT_HTTP_STATUSES,
  TRANSIENT_NETWORK_CODES,
};

