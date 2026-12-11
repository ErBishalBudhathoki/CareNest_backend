'use strict';

/**
 * At-rest wrapping for the invoicing business key (the client-side secret
 * used to encrypt the invoicing-email app password).
 *
 * Previously the raw key sat next to the ciphertext it protects in the same
 * Mongo collection, so DB read access undid the client-side encryption. The
 * key is now AES-256-GCM-wrapped ('w2:' prefix) with a secret held only by
 * the server (env), so the DB alone never contains the unwrapped key.
 *
 * Dev environments should set INVOICING_EMAIL_KEY_WRAP_SECRET; without it we
 * fall back to a process-local random secret (records stay wrapped, but
 * unwrapping only works within one process lifetime).
 */

const crypto = require('crypto');

const WRAP_SECRET = process.env.INVOICING_EMAIL_KEY_WRAP_SECRET || null;
let _fallbackWrapKey = null;

function _wrapKey() {
  if (WRAP_SECRET) {
    return crypto.createHash('sha256').update(WRAP_SECRET).digest();
  }
  if (!_fallbackWrapKey) {
    _fallbackWrapKey = crypto.randomBytes(32);
    console.warn(
      '[InvoicingEmailKey] INVOICING_EMAIL_KEY_WRAP_SECRET not set — using an ephemeral wrap key (safe for dev).',
    );
  }
  return _fallbackWrapKey;
}

function isWrapped(value) {
  return typeof value === 'string' && value.startsWith('w2:');
}

function wrap(rawKey) {
  if (!rawKey || isWrapped(rawKey)) return rawKey;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', _wrapKey(), iv);
  const ct = Buffer.concat([
    cipher.update(Buffer.from(String(rawKey), 'utf8')),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return 'w2:' + Buffer.concat([iv, tag, ct]).toString('base64url');
}

function unwrap(storedValue) {
  if (!storedValue) return '';
  if (!isWrapped(storedValue)) return String(storedValue);
  const blob = Buffer.from(storedValue.slice(3), 'base64url');
  if (blob.length < 12 + 16 + 1) return '';
  const iv = blob.subarray(0, 12);
  const tag = blob.subarray(12, 28);
  const ct = blob.subarray(28);
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', _wrapKey(), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([
      decipher.update(ct),
      decipher.final(),
    ]).toString('utf8');
  } catch {
    return '';
  }
}

module.exports = { wrap, unwrap, isWrapped };