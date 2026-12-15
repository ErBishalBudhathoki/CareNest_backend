'use strict';

/**
 * Tenant authorization for private files.
 *
 * Two shapes of key reach the private file paths:
 *
 *  1. New objects: `<env>/org/<organizationId>/<folder>/<file>` — the
 *     organisation is part of the key, so authorization is a comparison
 *     against the caller's validated memberships.
 *  2. Legacy objects: `<env>/<folder>/<file>` — written before org scoping.
 *     Ownership is proven by looking for an organisation-scoped database
 *     record that references the file (an expense receipt, an employee
 *     document, a claim batch CSV, ...). Anything that cannot be attributed to
 *     one of the caller's organisations is denied.
 *
 * Both `/api/files/download` and the `/uploads` static mount go through
 * `authorizePrivateFileAccess`, so there is a single tenant boundary.
 */
const {
  normalizeKey,
  extractOrganizationScope,
  folderForKey,
  basenameForKey,
} = require('../utils/fileTenantScope');
const { createLogger } = require('../utils/logger');

const logger = createLogger('FileTenantAccess');

const LEGACY_CACHE_TTL_MS = 60 * 1000;
const LEGACY_CACHE_MAX_ENTRIES = 1000;
const legacyOwnershipCache = new Map();

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Stored URLs may hold the key raw or percent-encoded (`...%2Ffile.pdf`), so a
 * separator-aware pattern is unreliable. Generated filenames carry a
 * timestamp + random suffix, and very short basenames are refused below, which
 * keeps a substring match from colliding with another file's URL.
 */
function filenamePattern(basename) {
  return escapeRegex(basename);
}

const MIN_LEGACY_BASENAME_LENGTH = 8;

// Rules for legacy keys, grouped by the folder the uploader used. Keeping the
// list narrow keeps the common case to a single indexed query; unknown folders
// fall back to every rule.
const FOLDER_RULES = {
  receipts: [
    { model: 'Expense', orgField: 'organizationId', fields: ['receiptUrl', 'receiptFiles', 'receiptPhotos'] },
  ],
  receipt: [
    { model: 'Expense', orgField: 'organizationId', fields: ['receiptUrl', 'receiptFiles', 'receiptPhotos'] },
  ],
  certifications: [
    { model: 'EmployeeDocument', orgField: 'organizationId', fields: ['fileUrl'] },
    { model: 'Certification', membershipField: 'userId', fields: ['fileUrl'] },
  ],
  profileimage: [
    { model: 'User', orgField: 'organizationId', fields: ['photoUrl', 'profilePic', 'photoURL'] },
  ],
  photos: [
    { model: 'User', orgField: 'organizationId', fields: ['photoUrl', 'profilePic', 'photoURL'] },
  ],
  profile: [
    { model: 'User', orgField: 'organizationId', fields: ['photoUrl', 'profilePic', 'photoURL'] },
  ],
  claimbatches: [
    { model: 'ClaimBatch', orgField: 'organizationId', fields: ['fileUrl', 'fileRef'] },
  ],
  agreements: [
    { model: 'ServiceAgreement', orgField: 'organizationId', fields: ['signedPdfUrl', 'custom.externalSignedPdfUrl'] },
  ],
  serviceagreements: [
    { model: 'ServiceAgreement', orgField: 'organizationId', fields: ['signedPdfUrl', 'custom.externalSignedPdfUrl'] },
  ],
};

const DEFAULT_RULES = [
  { model: 'User', orgField: 'organizationId', fields: ['photoUrl', 'profilePic', 'photoURL'] },
  { model: 'EmployeeDocument', orgField: 'organizationId', fields: ['fileUrl'] },
  { model: 'Expense', orgField: 'organizationId', fields: ['receiptUrl', 'receiptFiles', 'receiptPhotos'] },
  { model: 'ClaimBatch', orgField: 'organizationId', fields: ['fileUrl', 'fileRef'] },
  { model: 'ServiceAgreement', orgField: 'organizationId', fields: ['signedPdfUrl', 'custom.externalSignedPdfUrl'] },
  { model: 'Note', orgField: 'organizationId', fields: ['attachments.url'] },
  { model: 'LeaveRequest', orgField: 'organizationId', fields: ['attachments.url'] },
  { model: 'Client', orgField: 'organizationId', fields: ['plan.documentUrl'] },
  { model: 'Certification', membershipField: 'userId', fields: ['fileUrl'] },
];

function loadModel(name) {
  // Lazy require keeps app startup cheap and lets tests mock individual
  // models without loading every collection.
  return require(`../models/${name}`);
}

/**
 * Active organisations for the caller. The validated membership context wins;
 * otherwise fall back to the caller's active memberships (file requests do not
 * carry an organisation header — image loads only send a bearer token).
 */
async function callerOrganizationIds(req) {
  const context = req && req.organizationContext;
  if (context && context.organizationId) {
    return [String(context.organizationId)];
  }

  const userId = req && req.user && req.user.userId;
  const ids = new Set();
  if (userId) {
    const UserOrganization = require('../models/UserOrganization');
    const rows = await UserOrganization.find({ userId, isActive: true })
      .select('organizationId')
      .lean();
    for (const row of rows) {
      if (row && row.organizationId) ids.add(String(row.organizationId));
    }
  }

  if (ids.size === 0 && req && req.user && req.user.organizationId) {
    ids.add(String(req.user.organizationId));
  }

  return [...ids];
}

async function matchesRule(rule, basename, organizationIds) {
  const Model = loadModel(rule.model);
  const pattern = filenamePattern(basename);
  const fileFilter = {
    $or: rule.fields.map((field) => ({ [field]: { $regex: pattern, $options: 'i' } })),
  };

  if (rule.membershipField) {
    const match = await Model.findOne(fileFilter)
      .select(rule.membershipField)
      .lean();
    if (!match || !match[rule.membershipField]) return false;

    const UserOrganization = require('../models/UserOrganization');
    const membership = await UserOrganization.exists({
      userId: match[rule.membershipField],
      organizationId: { $in: organizationIds },
      isActive: true,
    });
    return Boolean(membership);
  }

  return Boolean(
    await Model.exists({
      ...fileFilter,
      [rule.orgField]: { $in: organizationIds },
    })
  );
}

async function isLegacyKeyOwnedByOrganizations(key, organizationIds) {
  const folder = String(folderForKey(key) || '').toLowerCase();
  const basename = basenameForKey(key);
  if (!basename || basename.length < MIN_LEGACY_BASENAME_LENGTH) return false;

  const cacheKey = `${organizationIds.slice().sort().join(',')}|${folder}|${basename}`;
  const cached = legacyOwnershipCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.allowed;
  }

  const rules = FOLDER_RULES[folder] || DEFAULT_RULES;
  let allowed = false;
  for (const rule of rules) {
    try {
      if (await matchesRule(rule, basename, organizationIds)) {
        allowed = true;
        break;
      }
    } catch (error) {
      // Fail closed: an ownership lookup that cannot run is not a licence to
      // serve the file.
      logger.error('File ownership lookup failed', {
        model: rule.model,
        folder,
        error: error.message,
      });
    }
  }

  if (legacyOwnershipCache.size >= LEGACY_CACHE_MAX_ENTRIES) {
    legacyOwnershipCache.clear();
  }
  legacyOwnershipCache.set(cacheKey, {
    allowed,
    expiresAt: Date.now() + LEGACY_CACHE_TTL_MS,
  });

  return allowed;
}

/**
 * Authorize a private file key for the authenticated caller.
 *
 * @returns {Promise<{allowed: boolean, status?: number, code?: string}>}
 */
async function authorizePrivateFileAccess(req, key) {
  const normalized = normalizeKey(key);
  if (!normalized || normalized.split('/').includes('..')) {
    return { allowed: false, status: 400, code: 'INVALID_FILE_PATH' };
  }

  const organizationIds = await callerOrganizationIds(req);
  if (organizationIds.length === 0) {
    return { allowed: false, status: 403, code: 'ORG_CONTEXT_REQUIRED' };
  }

  const keyOrganizationId = extractOrganizationScope(normalized);
  if (keyOrganizationId) {
    const allowed = organizationIds.includes(keyOrganizationId);
    if (!allowed) {
      logger.security('Cross-organization file access blocked', {
        userId: req.user ? req.user.userId : 'unknown',
        keyOrganizationId,
        callerOrganizationIds: organizationIds,
        path: req.originalUrl || req.path,
      });
    }
    return allowed
      ? { allowed: true }
      : { allowed: false, status: 403, code: 'FILE_ORG_MISMATCH' };
  }

  const allowed = await isLegacyKeyOwnedByOrganizations(normalized, organizationIds);
  if (!allowed) {
    logger.security('Unattributed legacy file access blocked', {
      userId: req.user ? req.user.userId : 'unknown',
      key: normalized,
      callerOrganizationIds: organizationIds,
      path: req.originalUrl || req.path,
    });
  }
  return allowed
    ? { allowed: true }
    : { allowed: false, status: 403, code: 'FILE_NOT_OWNED' };
}

function denyFileAccess(res, outcome) {
  return res.status(outcome.status || 403).json({
    success: false,
    code: outcome.code || 'FILE_ACCESS_DENIED',
    message:
      outcome.code === 'INVALID_FILE_PATH'
        ? 'Invalid file path'
        : 'You do not have access to this file',
  });
}

// Exported for tests.
function clearLegacyOwnershipCache() {
  legacyOwnershipCache.clear();
}

module.exports = {
  authorizePrivateFileAccess,
  callerOrganizationIds,
  denyFileAccess,
  isLegacyKeyOwnedByOrganizations,
  clearLegacyOwnershipCache,
};
