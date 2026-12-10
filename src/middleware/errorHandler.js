const { logger } = require('../config/logger');
const { AppError } = require('../utils/errors');

function notFoundHandler(req, _res, next) {
  next(new AppError(`Route not found: ${req.method} ${req.originalUrl}`, 404, 'NOT_FOUND'));
}

// eslint-disable-next-line no-unused-vars
function errorHandler(err, req, res, _next) {
  let statusCode = err?.statusCode || 500;
  let code = err?.code || 'INTERNAL_ERROR';
  let message = err?.message || 'Internal server error';
  let details = err?.details;

  if (err?.name === 'CastError') {
    statusCode = 400;
    code = 'INVALID_ID';
    message = `Invalid identifier for field "${err.path}"`;
  } else if (err?.code === 11000) {
    statusCode = 409;
    code = 'DUPLICATE_RESOURCE';
    message = 'Duplicate post or resource detected';
  } else if (!(err instanceof AppError) && statusCode >= 500) {
    logger.error(
      { err: err?.message, stack: err?.stack, path: req.originalUrl, method: req.method },
      'Unhandled server error'
    );
  } else {
    logger.warn(
      { statusCode, code, message, path: req.originalUrl, method: req.method },
      'Handled request error'
    );
  }

  return res.status(statusCode).json({
    error: {
      code,
      message,
      ...(details ? { details } : {}),
    },
  });
}

module.exports = { notFoundHandler, errorHandler };

