'use strict';

/**
 * Tenant guard for the local `/uploads` static mount.
 *
 * Local filenames are predictable and, before this guard, any authenticated
 * user could stream another organisation's receipts, certifications or ID
 * documents by guessing/passing a URL. `/uploads/logos/*` stays public
 * branding and is served by its own mount before this middleware runs.
 */
const {
  authorizePrivateFileAccess,
  denyFileAccess,
} = require('../services/fileTenantAccessService');
const { createLogger } = require('../utils/logger');

const logger = createLogger('UploadsTenantScope');

async function requireUploadTenantAccess(req, res, next) {
  try {
    let key = req.path || '';
    try {
      key = decodeURIComponent(key);
    } catch {
      return res.status(400).json({
        success: false,
        code: 'INVALID_FILE_PATH',
        message: 'Invalid file path',
      });
    }

    key = key.replace(/^\/+/, '');
    if (!key) return next();

    // Organisation logos are public by design.
    if (key === 'logos' || key.startsWith('logos/')) return next();

    const outcome = await authorizePrivateFileAccess(req, key);
    if (!outcome.allowed) {
      return denyFileAccess(res, outcome);
    }

    return next();
  } catch (error) {
    logger.error('Uploads tenant check failed', {
      error: error.message,
      path: req.originalUrl || req.path,
      userId: req.user ? req.user.userId : 'unknown',
    });
    // Fail closed.
    return res.status(403).json({
      success: false,
      code: 'FILE_ACCESS_DENIED',
      message: 'You do not have access to this file',
    });
  }
}

module.exports = { requireUploadTenantAccess };
