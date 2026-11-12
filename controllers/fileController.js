const { S3Client, GetObjectCommand } = require('@aws-sdk/client-s3');
const {
  scopePath,
  readCandidatePaths,
  isKeyForCurrentScope,
  isObjectNotFoundError,
} = require('../utils/envScope');
const path = require('path');
const fs = require('fs');
const logger = require('../config/logger');
const catchAsync = require('../utils/catchAsync');
const {
  authorizePrivateFileAccess,
  denyFileAccess,
} = require('../services/fileTenantAccessService');

let r2Client = null;

function getR2Client() {
  if (r2Client) return r2Client;
  if (
    !process.env.R2_ACCOUNT_ID ||
    !process.env.R2_ACCESS_KEY_ID ||
    !process.env.R2_SECRET_ACCESS_KEY
  ) {
    return null;
  }

  r2Client = new S3Client({
    region: 'auto',
    endpoint: `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
    credentials: {
      accessKeyId: process.env.R2_ACCESS_KEY_ID,
      secretAccessKey: process.env.R2_SECRET_ACCESS_KEY
    }
  });

  return r2Client;
}

function isR2ApiHost(hostname) {
  return /\.r2\.cloudflarestorage\.com$/i.test(hostname);
}

// Legacy rows may store the bucket's custom public domain instead of the
// R2 API host. Both address the same object key, so the proxy accepts
// either — this keeps old records working after the bucket goes private.
function r2CustomDomain() {
  const raw = String(process.env.R2_PUBLIC_DOMAIN || '')
    .replace(/^https?:\/\//i, '')
    .replace(/\/+$/, '')
    .toLowerCase();
  return raw || null;
}

function isAllowedR2Host(hostname) {
  if (isR2ApiHost(hostname)) return true;
  const custom = r2CustomDomain();
  return !!custom && String(hostname || '').toLowerCase() === custom;
}

/**
 * Normalize an R2 object key from a URL pathname.
 * Handles virtual-hosted form (`/key…`), path-style form
 * (`/<bucket>/key…`) and custom-domain form (`/key…`).
 */
function extractR2Key(pathname, bucket) {
  let key = String(pathname || '').replace(/^\/+/, '');
  if (bucket && key.toLowerCase().startsWith(`${String(bucket).toLowerCase()}/`)) {
    key = key.slice(String(bucket).length + 1);
  }
  return key;
}

/**
 * Fetch an object written after env-scoping, falling back to the legacy
 * unscoped key for rows created before the migration. A key that explicitly
 * names a different environment is never readable (see the caller guards).
 */
async function getR2Object(client, bucket, rawKey) {
  let lastError;
  for (const candidate of readCandidatePaths(rawKey)) {
    try {
      const object = await client.send(
        new GetObjectCommand({ Bucket: bucket, Key: candidate })
      );
      return { object, key: candidate };
    } catch (error) {
      if (!isObjectNotFoundError(error)) throw error;
      lastError = error;
    }
  }
  throw lastError || new Error('R2 object not found');
}

/**
 * Build the authenticated backend URL for an R2/local file URL.
 * Emitters must return THIS (never raw public URLs) so files stay behind
 * auth after the bucket goes private. Works with absolute backend
 * requests (uses req.protocol/host, proxy-aware via trust proxy).
 */
function buildFileProxyUrl(req, sourceUrl) {
  const protocol = req.protocol || 'https';
  const host = req.get('host');
  return `${protocol}://${host}/api/files/download?url=${encodeURIComponent(sourceUrl)}`;
}

/**
 * Build the PUBLIC backend URL for an organization logo.
 * Logos are branding by design (login screens, emails, pre-login views)
 * and stay reachable without credentials — but ONLY keys under logos/.
 */
function buildPublicLogoUrl(req, sourceUrl) {
  const protocol = req.protocol || 'https';
  const host = req.get('host');
  return `${protocol}://${host}/api/files/public?url=${encodeURIComponent(sourceUrl)}`;
}

/**
 * Public logo handler (NO auth). Streams only objects whose key starts
 * with `logos/` — anything else is rejected so this cannot be abused as
 * an open proxy for private files. Long cache: logo uploads mint fresh
 * timestamped keys, so objects are effectively immutable.
 */
const downloadPublicLogo = catchAsync(async (req, res) => {
  const sourceUrl = String(req.query.url || '').trim();
  const parsed = parseDownloadUrl(sourceUrl);
  if (!parsed || !['http:', 'https:'].includes(parsed.protocol)) {
    return res.status(400).json({ success: false, message: 'Invalid file URL' });
  }
  if (!isAllowedR2Host(parsed.hostname)) {
    return res.status(400).json({ success: false, message: 'Unsupported file host' });
  }
  const key = extractR2Key(parsed.pathname, process.env.R2_BUCKET_NAME);
  // Reject a URL pointing at the other environment's namespace outright.
  if (!isKeyForCurrentScope(key)) {
    return res.status(400).json({ success: false, message: 'Invalid file URL' });
  }
  const scopedLogoPrefix = scopePath('logos/').toLowerCase();
  const lowerKey = key.toLowerCase();
  if (!lowerKey.startsWith('logos/') && !lowerKey.startsWith(scopedLogoPrefix)) {
    return res.status(400).json({
      success: false,
      message: 'Only organization logos are publicly accessible',
    });
  }
  const bucket = process.env.R2_BUCKET_NAME;
  const client = getR2Client();
  if (!client || !bucket) {
    return res.status(500).json({ success: false, message: 'Storage not configured' });
  }
  try {
    const { object, key: resolvedKey } = await getR2Object(client, bucket, key);
    setDownloadHeaders(res, resolvedKey.split('/').pop() || 'logo', object.ContentType, object.ContentLength);
    res.setHeader('Cache-Control', 'public, max-age=86400');
    if (!object.Body || typeof object.Body.pipe !== 'function') {
      return res.status(500).json({ success: false, message: 'Unexpected storage response' });
    }
    object.Body.pipe(res);
  } catch (error) {
    logger.error('Public logo fetch failed', { error: error.message, bucket, key });
    return res.status(404).json({ success: false, message: 'Logo not found' });
  }
});

function parseDownloadUrl(rawUrl) {
  try {
    return new URL(rawUrl);
  } catch {
    return null;
  }
}

function setDownloadHeaders(res, fileName, contentType, contentLength) {
  if (contentType) {
    res.setHeader('Content-Type', contentType);
  } else {
    res.setHeader('Content-Type', 'application/octet-stream');
  }
  if (contentLength != null) {
    res.setHeader('Content-Length', String(contentLength));
  }
  // Inline so images open naturally in browser/PDF viewers.
  res.setHeader(
    'Content-Disposition',
    `inline; filename="${fileName.replace(/"/g, '')}"`
  );
}

exports.downloadFile = catchAsync(async (req, res) => {
  const sourceUrl = String(req.query.url || '').trim();
  if (!sourceUrl) {
    return res.status(400).json({
      success: false,
      message: 'Missing required query parameter: url'
    });
  }

  const parsed = parseDownloadUrl(sourceUrl);
  if (!parsed || !['http:', 'https:'].includes(parsed.protocol)) {
    return res.status(400).json({
      success: false,
      message: 'Invalid download URL'
    });
  }

  const fileName = decodeURIComponent(path.basename(parsed.pathname || 'file')) || 'file';

  // Local uploads support. Tenant ownership is verified before the file is
  // touched — a bearer token alone must not unlock another org's uploads.
  if (parsed.pathname.startsWith('/uploads/')) {
    const relativePath = parsed.pathname.replace(/^\/uploads\//, '');
    let decodedRelativePath = relativePath;
    try {
      decodedRelativePath = decodeURIComponent(relativePath);
    } catch {
      return res.status(400).json({ success: false, message: 'Invalid file path' });
    }

    const localAccess = await authorizePrivateFileAccess(req, decodedRelativePath);
    if (!localAccess.allowed) {
      return denyFileAccess(res, localAccess);
    }

    const localPath = path.join(__dirname, '..', 'uploads', decodedRelativePath);
    if (!localPath.startsWith(path.join(__dirname, '..', 'uploads'))) {
      return res.status(400).json({ success: false, message: 'Invalid file path' });
    }
    if (!fs.existsSync(localPath)) {
      return res.status(404).json({ success: false, message: 'File not found' });
    }
    return res.sendFile(localPath);
  }

  // Private R2 endpoint support (requires server-side credentials).
  // Accepts both the R2 API host and the legacy custom public domain.
  if (isAllowedR2Host(parsed.hostname)) {
    const client = getR2Client();
    if (!client) {
      return res.status(500).json({
        success: false,
        message: 'R2 credentials are not configured on server'
      });
    }

    const key = extractR2Key(parsed.pathname, process.env.R2_BUCKET_NAME);
    if (!key) {
      return res.status(400).json({ success: false, message: 'Invalid R2 object key' });
    }
    // A dev URL must never be usable to read a prod object (shared bucket).
    if (!isKeyForCurrentScope(key)) {
      return res.status(400).json({ success: false, message: 'Invalid R2 object key' });
    }

    // Tenant boundary: org-scoped keys must belong to the caller's org, and
    // legacy keys must be referenced by a record owned by the caller's org.
    const fileAccess = await authorizePrivateFileAccess(req, key);
    if (!fileAccess.allowed) {
      return denyFileAccess(res, fileAccess);
    }

    const bucket = process.env.R2_BUCKET_NAME;
    if (!bucket) {
      return res.status(500).json({
        success: false,
        message: 'R2 bucket is not configured on server'
      });
    }

    try {
      const { object } = await getR2Object(client, bucket, key);

      setDownloadHeaders(
        res,
        fileName,
        object.ContentType,
        object.ContentLength
      );

      if (!object.Body || typeof object.Body.pipe !== 'function') {
        return res.status(500).json({
          success: false,
          message: 'Unexpected R2 response stream'
        });
      }

      object.Body.pipe(res);
      return;
    } catch (error) {
      logger.error('Failed to fetch R2 object via files/download proxy', {
        error: error.message,
        bucket,
        key
      });
      return res.status(404).json({
        success: false,
        message: 'File not found or inaccessible'
      });
    }
  }

  return res.status(400).json({
    success: false,
    message: 'Unsupported file host for download proxy'
  });
});

module.exports = {
  downloadFile: exports.downloadFile,
  downloadPublicLogo,
  buildFileProxyUrl,
  buildPublicLogoUrl,
  extractR2Key,
  isAllowedR2Host,
  isR2ApiHost,
};

