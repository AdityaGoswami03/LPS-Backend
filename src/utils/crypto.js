const crypto = require('node:crypto');
const { env } = require('../config/env');

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12;

/**
 * Derives a 32-byte AES-256 key from `secret`.
 * Supports 64-char hex strings, exact 32-byte UTF-8 keys, or SHA-256 fallback derivation.
 * @param {string} secret
 * @returns {Buffer}
 */
function deriveAesKey(secret = env.ENCRYPTION_KEY) {
  if (!secret || typeof secret !== 'string') {
    throw new Error('ENCRYPTION_KEY must be a non-empty string');
  }

  if (/^[0-9a-fA-F]{64}$/.test(secret)) {
    return Buffer.from(secret, 'hex');
  }

  const utf8Buffer = Buffer.from(secret, 'utf8');
  if (utf8Buffer.length === 32) {
    return utf8Buffer;
  }

  return crypto.createHash('sha256').update(secret, 'utf8').digest();
}

/**
 * Encrypts plaintext using AES-256-GCM.
 * Format: `v1:<ivHex>:<authTagHex>:<ciphertextHex>`
 * @param {string} plaintext
 * @param {string} [secret]
 * @returns {string}
 */
function encryptText(plaintext, secret = env.ENCRYPTION_KEY) {
  if (!plaintext) {
    throw new Error('Cannot encrypt empty value');
  }

  const key = deriveAesKey(secret);
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);

  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return `v1:${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted.toString('hex')}`;
}

/**
 * Decrypts ciphertext produced by `encryptText`.
 * @param {string} payload
 * @param {string} [secret]
 * @returns {string}
 */
function decryptText(payload, secret = env.ENCRYPTION_KEY) {
  if (!payload || typeof payload !== 'string') {
    throw new Error('Encrypted payload must be a non-empty string');
  }

  const parts = payload.split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') {
    throw new Error('Unsupported encrypted payload format');
  }

  const [, ivHex, authTagHex, cipherHex] = parts;
  const key = deriveAesKey(secret);
  const decipher = crypto.createDecipheriv(
    ALGORITHM,
    key,
    Buffer.from(ivHex, 'hex')
  );
  decipher.setAuthTag(Buffer.from(authTagHex, 'hex'));

  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(cipherHex, 'hex')),
    decipher.final(),
  ]);

  return decrypted.toString('utf8');
}

/**
 * Produces a deterministic SHA-256 hex digest for deduplication/fingerprinting.
 * @param {string} value
 * @returns {string}
 */
function sha256Hex(value) {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

module.exports = {
  deriveAesKey,
  encryptText,
  decryptText,
  sha256Hex,
};

