/**
 * P0 regression tests for private file tenancy.
 *
 * `/api/files/download` only checked that the caller was authenticated and
 * `/uploads` static serving only checked for a bearer token, so any member of
 * any organisation could stream another organisation's receipts, compliance
 * certificates and identity documents.
 */
const mockS3Send = jest.fn();

jest.mock('@aws-sdk/client-s3', () => ({
  S3Client: jest.fn().mockImplementation(() => ({ send: mockS3Send })),
  GetObjectCommand: jest.fn((params) => params),
  PutObjectCommand: jest.fn((params) => params),
}));

jest.mock('../../models/UserOrganization', () => ({
  find: jest.fn(() => ({
    select: jest.fn(() => ({ lean: jest.fn().mockResolvedValue([]) })),
  })),
  exists: jest.fn().mockResolvedValue(false),
}));

jest.mock('../../models/User', () => ({
  exists: jest.fn().mockResolvedValue(false),
  findOne: jest.fn(),
}));

jest.mock('../../models/Expense', () => ({
  exists: jest.fn().mockResolvedValue(false),
}));

jest.mock('../../models/EmployeeDocument', () => ({
  exists: jest.fn().mockResolvedValue(false),
}));

jest.mock('../../models/Certification', () => ({
  findOne: jest.fn(() => ({
    select: jest.fn(() => ({ lean: jest.fn().mockResolvedValue(null) })),
  })),
  exists: jest.fn().mockResolvedValue(false),
}));

jest.mock('../../models/ClaimBatch', () => ({ exists: jest.fn().mockResolvedValue(false) }));
jest.mock('../../models/ServiceAgreement', () => ({ exists: jest.fn().mockResolvedValue(false) }));
jest.mock('../../models/Note', () => ({ exists: jest.fn().mockResolvedValue(false) }));
jest.mock('../../models/LeaveRequest', () => ({ exists: jest.fn().mockResolvedValue(false) }));
jest.mock('../../models/Client', () => ({ exists: jest.fn().mockResolvedValue(false) }));

jest.mock('../../config/logger', () => ({
  info: jest.fn(),
  error: jest.fn(),
  warn: jest.fn(),
  debug: jest.fn(),
  security: jest.fn(),
  business: jest.fn(),
}));

const Expense = require('../../models/Expense');
const User = require('../../models/User');
const {
  authorizePrivateFileAccess,
  clearLegacyOwnershipCache,
} = require('../../services/fileTenantAccessService');
const {
  organizationScopedKey,
  extractOrganizationScope,
} = require('../../utils/fileTenantScope');
const { downloadFile } = require('../../controllers/fileController');

function mockRes() {
  const res = {};
  res.statusCode = 200;
  res.payload = null;
  res.headers = {};
  res.status = jest.fn((code) => {
    res.statusCode = code;
    return res;
  });
  res.json = jest.fn((payload) => {
    res.payload = payload;
    return res;
  });
  res.setHeader = jest.fn((key, value) => {
    res.headers[key] = value;
  });
  return res;
}

function requestFor({ contextOrgId, userId = 'u-1' }) {
  return {
    user: { userId, email: 'user@example.com' },
    organizationContext: contextOrgId ? { organizationId: contextOrgId } : undefined,
    originalUrl: '/api/files/download',
    ip: '127.0.0.1',
  };
}

// catchAsync handlers are fire-and-forget, so direct invocations need the
// microtask queue to drain before assertions.
const flush = () => new Promise((resolve) => setTimeout(resolve, 20));

const R2_HOST = 'https://acct.r2.cloudflarestorage.com';
const BUCKET = 'test-bucket';

describe('file tenant scope helpers', () => {
  test('inserts the organization after the environment prefix', () => {
    expect(organizationScopedKey('dev/receipts/a.jpg', 'org-a')).toBe(
      'dev/org/org-a/receipts/a.jpg'
    );
  });

  test('extracts the organization from new and legacy-shaped keys', () => {
    expect(extractOrganizationScope('dev/org/org-a/receipts/a.jpg')).toBe('org-a');
    expect(extractOrganizationScope('org/org-a/receipts/a.jpg')).toBe('org-a');
    expect(extractOrganizationScope('dev/receipts/a.jpg')).toBeNull();
  });
});

describe('authorizePrivateFileAccess', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    clearLegacyOwnershipCache();
    Expense.exists.mockResolvedValue(false);
    User.exists.mockResolvedValue(false);
  });

  test('allows an org-scoped key owned by the caller organization', async () => {
    const outcome = await authorizePrivateFileAccess(
      requestFor({ contextOrgId: 'org-a' }),
      'dev/org/org-a/receipts/receipt-1.jpg'
    );

    expect(outcome).toEqual({ allowed: true });
  });

  test('denies an org-scoped key owned by another organization', async () => {
    const outcome = await authorizePrivateFileAccess(
      requestFor({ contextOrgId: 'org-a' }),
      'dev/org/org-b/receipts/receipt-1.jpg'
    );

    expect(outcome).toMatchObject({ allowed: false, status: 403, code: 'FILE_ORG_MISMATCH' });
  });

  test('allows a legacy key when an expense in the caller org references it', async () => {
    Expense.exists.mockResolvedValue({ _id: 'exp-1' });

    const outcome = await authorizePrivateFileAccess(
      requestFor({ contextOrgId: 'org-a' }),
      'dev/receipts/receipt-1.jpg'
    );

    expect(outcome).toEqual({ allowed: true });
    expect(Expense.exists).toHaveBeenCalledWith(
      expect.objectContaining({ organizationId: { $in: ['org-a'] } })
    );
  });

  test('allows a legacy profile photo owned by a member of the caller org', async () => {
    User.exists.mockResolvedValue({ _id: 'user-owner' });

    const outcome = await authorizePrivateFileAccess(
      requestFor({ contextOrgId: 'org-a' }),
      'dev/profileImage/photo-1751234567890-123456789.jpg'
    );

    expect(outcome).toEqual({ allowed: true });
    expect(User.exists).toHaveBeenCalledWith(
      expect.objectContaining({ organizationId: { $in: ['org-a'] } })
    );
  });

  test('denies a legacy key that no caller-org record references', async () => {
    const outcome = await authorizePrivateFileAccess(
      requestFor({ contextOrgId: 'org-a' }),
      'dev/receipts/unknown.jpg'
    );

    expect(outcome).toMatchObject({ allowed: false, status: 403, code: 'FILE_NOT_OWNED' });
  });

  test('denies traversal attempts', async () => {
    const outcome = await authorizePrivateFileAccess(
      requestFor({ contextOrgId: 'org-a' }),
      '../app.js'
    );

    expect(outcome).toMatchObject({ allowed: false, status: 400 });
  });
});

describe('downloadFile tenant boundary', () => {
  const originalEnv = { ...process.env };

  beforeAll(() => {
    process.env.R2_ACCOUNT_ID = 'acct';
    process.env.R2_ACCESS_KEY_ID = 'key';
    process.env.R2_SECRET_ACCESS_KEY = 'secret';
    process.env.R2_BUCKET_NAME = BUCKET;

    async function* chunks() {
      yield Buffer.from('file-bytes');
    }
    mockS3Send.mockResolvedValue({
      ContentType: 'image/jpeg',
      ContentLength: 10,
      Body: { pipe: jest.fn(), [Symbol.asyncIterator]: chunks },
    });
  });

  afterAll(() => {
    process.env = { ...originalEnv };
  });

  beforeEach(() => {
    jest.clearAllMocks();
    clearLegacyOwnershipCache();
  });

  function downloadRequest(url, contextOrgId) {
    return {
      ...requestFor({ contextOrgId }),
      query: { url },
      protocol: 'https',
      get: () => 'api.example.com',
      path: '/api/files/download',
    };
  }

  test('blocks another organization\'s R2 object before touching storage', async () => {
    const res = mockRes();
    const next = jest.fn();

    await downloadFile(
      downloadRequest(`${R2_HOST}/${BUCKET}/dev/org/org-b/receipts/r.jpg`, 'org-a'),
      res,
      next
    );
    await flush();

    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.payload).toMatchObject({ code: 'FILE_ORG_MISMATCH' });
    expect(mockS3Send).not.toHaveBeenCalled();
  });

  test('streams an R2 object owned by the caller organization', async () => {
    const res = mockRes();

    await downloadFile(
      downloadRequest(`${R2_HOST}/${BUCKET}/dev/org/org-a/receipts/r.jpg`, 'org-a'),
      res,
      jest.fn()
    );
    await flush();

    expect(res.status).not.toHaveBeenCalledWith(403);
    expect(mockS3Send).toHaveBeenCalledTimes(1);
  });
});
