'use strict';

/**
 * orgMailService — sends organisation-owned email through the Gmail account
 * configured in Admin Dashboard → Configuration & Finance → Email Settings
 * (`InvoicingEmailDetail`: sender address + client-encrypted app password;
 * `InvoicingEmailKey`: the wrapped client secret needed to decrypt it).
 *
 * The app password is encrypted client-side (ChaCha20-Poly1305 'v2:'
 * envelope, or legacy raw ChaCha20 with a zero IV) under
 * SHA-256(clientSecret). The server can only decrypt it by unwrapping the
 * stored key first (utils/invoicingKeyWrap + INVOICING_EMAIL_KEY_WRAP_SECRET).
 *
 * When no usable credentials exist, callers fall back to their own transport
 * (e.g. the listmonk-based emailService) so sending never silently dies.
 */

const crypto = require('crypto');
const nodemailer = require('nodemailer');
const InvoicingEmailDetail = require('../models/InvoicingEmailDetail');
const InvoicingEmailKey = require('../models/InvoicingEmailKey');
const { unwrap } = require('../utils/invoicingKeyWrap');
const logger = require('../utils/logger');

const GMAIL_HOST = 'smtp.gmail.com';
const GMAIL_PORT = 465;

/**
 * Decrypt a client-minted app-password ciphertext.
 * Returns '' when the blob is malformed, the key is missing, or the AEAD tag
 * does not verify (wrong key / tampered record).
 */
function decryptAppPassword(encryptedPassword, clientSecret) {
  if (!encryptedPassword || !clientSecret) return '';
  const key = crypto.createHash('sha256').update(clientSecret).digest();

  try {
    if (String(encryptedPassword).startsWith('v2:')) {
      // Envelope: nonce(12) || ciphertext || mac(16) — the MAC is LAST.
      const blob = Buffer.from(String(encryptedPassword).slice(3), 'base64url');
      if (blob.length < 12 + 16 + 1) return '';
      const nonce = blob.subarray(0, 12);
      const mac = blob.subarray(blob.length - 16);
      const ct = blob.subarray(12, blob.length - 16);
      const decipher = crypto.createDecipheriv('chacha20-poly1305', key, nonce);
      decipher.setAuthTag(mac);
      return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
    }
    // Legacy: raw ChaCha20 with a fixed zero IV, no MAC (no integrity check —
    // a wrong key yields garbage, which then fails at SMTP auth).
    const decipher = crypto.createDecipheriv(
      'chacha20',
      key,
      Buffer.alloc(16, 0),
    );
    return Buffer.concat([
      decipher.update(Buffer.from(String(encryptedPassword), 'hex')),
      decipher.final(),
    ]).toString('utf8');
  } catch (error) {
    logger.warn('orgMailService: app password decrypt failed', {
      error: error.message,
    });
    return '';
  }
}

/**
 * Resolve sender credentials for an org. Preference order mirrors
 * invoicingEmailController: the acting user's detail in this org, then any
 * active detail in the org, then the user's legacy (org-less) detail.
 * Returns { email, password } or null when nothing usable exists.
 */
async function resolveOrgMailCredentials({ organizationId, userEmail }) {
  if (!organizationId) return null;
  const orgId = String(organizationId);
  const email = userEmail ? String(userEmail).toLowerCase() : null;

  let detail = null;
  if (email) {
    detail = await InvoicingEmailDetail.findOne({
      userEmail: email,
      organizationId: orgId,
      isActive: true,
    }).lean();
  }
  if (!detail) {
    detail = await InvoicingEmailDetail.findOne({
      organizationId: orgId,
      isActive: true,
    }).lean();
  }
  if (!detail && email) {
    detail = await InvoicingEmailDetail.findOne({
      userEmail: email,
      isActive: true,
    }).lean();
  }
  if (!detail || !detail.email || !detail.encryptedPassword) return null;

  let keyDoc = null;
  if (email) {
    keyDoc = await InvoicingEmailKey.findOne({
      userEmail: email,
      organizationId: orgId,
    }).lean();
  }
  if (!keyDoc && email) {
    keyDoc = await InvoicingEmailKey.findOne({ userEmail: email }).lean();
  }
  if (!keyDoc || !keyDoc.invoicingBusinessKey) return null;

  const clientSecret = unwrap(keyDoc.invoicingBusinessKey);
  // Gmail displays app passwords in 4-letter groups; SMTP expects the 16
  // characters without whitespace. Strip any spaces/tabs so a password saved
  // as 'abcd efgh ijkl mnop' still authenticates.
  const password = decryptAppPassword(detail.encryptedPassword, clientSecret).replace(/\s+/g, '');
  if (!password) return null;

  return { email: detail.email, password };
}

/**
 * Send through the org's Gmail account. Returns true on success.
 * Throws when credentials are missing (callers may fall back) or the SMTP
 * send fails (surfaced as-is so explicit user actions report honestly).
 */
async function sendOrgMail({
  organizationId,
  userEmail,
  to,
  subject,
  html,
  text,
  attachments,
}) {
  const credentials = await resolveOrgMailCredentials({
    organizationId,
    userEmail,
  });
  if (!credentials) {
    const err = new Error('Email Settings not configured for this organisation');
    err.code = 'EMAIL_SETTINGS_MISSING';
    throw err;
  }

  const transporter = nodemailer.createTransport({
    host: GMAIL_HOST,
    port: GMAIL_PORT,
    secure: true,
    auth: { user: credentials.email, pass: credentials.password },
    // Fail fast instead of hanging the request when Gmail is unreachable or
    // rejects the app password.
    connectionTimeout: 15000,
    greetingTimeout: 15000,
    socketTimeout: 20000,
  });

  const info = await transporter.sendMail({
    from: `"Carenest" <${credentials.email}>`,
    to,
    subject,
    html,
    text,
    attachments,
  });
  return { success: true, messageId: (info && info.messageId) || null };
}

module.exports = {
  decryptAppPassword,
  resolveOrgMailCredentials,
  sendOrgMail,
  GMAIL_HOST,
  GMAIL_PORT,
};