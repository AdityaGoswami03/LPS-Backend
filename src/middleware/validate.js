const { AppError } = require('../utils/errors');

/**
 * Validates request `body`, `query`, and/or `params` against Zod schemas.
 * @param {{ body?: import('zod').ZodTypeAny, query?: import('zod').ZodTypeAny, params?: import('zod').ZodTypeAny }} schemas
 */
function validate(schemas) {
  return (req, _res, next) => {
    try {
      if (schemas.params) {
        req.params = schemas.params.parse(req.params);
      }
      if (schemas.query) {
        req.query = schemas.query.parse(req.query);
      }
      if (schemas.body) {
        req.body = schemas.body.parse(req.body);
      }
      return next();
    } catch (err) {
      if (err?.name === 'ZodError') {
        const issues = err.issues.map((i) => ({
          path: i.path.join('.'),
          message: i.message,
        }));
        return next(new AppError('Validation failed', 400, 'VALIDATION_ERROR', issues));
      }
      return next(err);
    }
  };
}

module.exports = { validate };

