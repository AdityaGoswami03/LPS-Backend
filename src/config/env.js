const dotenv = require('dotenv');
const { z } = require('zod');

dotenv.config({ quiet: true });

/**
 * Removes matching or stray surrounding quotes from env strings
 * (e.g., an unclosed leading quote in `.env`).
 * @param {string | undefined} value
 * @returns {string | undefined}
 */
function sanitizeEnvString(value) {
  if (typeof value !== 'string') return value;
  return value.trim().replace(/^["']+|["']+$/g, '');
}

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(5000),
  CLIENT_URL: z.string().url().default('http://localhost:5173'),
  API_URL: z.string().url().default('http://localhost:5000'),

  MONGODB_URI: z.string().min(1, 'MONGODB_URI is required'),
  MONGODB_DB_NAME: z.string().min(1).default('LSP-db'),

  REDIS_HOST: z.string().min(1).default('localhost'),
  REDIS_PORT: z.coerce.number().int().positive().default(6379),
  REDIS_PASSWORD: z.string().optional().default(''),

  JWT_SECRET: z.string().min(8, 'JWT_SECRET must be at least 8 characters'),
  ENCRYPTION_KEY: z.string().min(8, 'ENCRYPTION_KEY is required'),

  LINKEDIN_CLIENT_ID: z.string().min(1, 'LINKEDIN_CLIENT_ID is required'),
  LINKEDIN_CLIENT_SECRET: z.string().min(1, 'LINKEDIN_CLIENT_SECRET is required'),
  LINKEDIN_REDIRECT_URI: z
    .string()
    .url()
    .default('http://localhost:5000/api/auth/linkedin/callback'),
  LINKEDIN_API_VERSION: z.string().regex(/^\d{6}$/).default('202610'),
  LINKEDIN_SCOPES: z
    .string()
    .default('openid profile email w_member_social'),

  LOG_LEVEL: z
    .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
    .default('info'),

  RUN_WORKER_IN_API: z
    .string()
    .optional()
    .default('true')
    .transform((v) => v.toLowerCase() !== 'false'),
  JOB_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(10).default(5),
  JOB_BACKOFF_DELAY_MS: z.coerce.number().int().min(500).default(5000),
});

function loadEnv(source = process.env) {
  const normalized = {
    ...source,
    MONGODB_URI: sanitizeEnvString(source.MONGODB_URI),
    CLIENT_URL: sanitizeEnvString(source.CLIENT_URL),
    API_URL: sanitizeEnvString(source.API_URL),
    LINKEDIN_REDIRECT_URI: sanitizeEnvString(source.LINKEDIN_REDIRECT_URI),
    REDIS_PASSWORD: sanitizeEnvString(source.REDIS_PASSWORD),
  };

  const parsed = envSchema.safeParse(normalized);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${details}`);
  }

  return parsed.data;
}

const env = loadEnv();

module.exports = { env, loadEnv, sanitizeEnvString };

