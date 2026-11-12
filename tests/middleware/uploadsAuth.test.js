/**
 * Uploads static-serving authorization tests.
 *
 * /uploads/logos/* stays public (org branding); every other path under
 * /uploads requires a valid bearer token AND must belong to an organization
 * the caller is an active member of. Filenames are predictable
 * (fieldname-timestamp-random), so authentication alone would let any tenant
 * read another tenant's documents.
 */
const fs = require('fs');
const path = require('path');
const request = require('supertest');

const mockVerifyIdToken = jest.fn();
jest.mock('../../firebase-admin-config', () => ({
  auth: () => ({
    verifyIdToken: mockVerifyIdToken,
  }),
}));

const mockFindOne = jest.fn();
jest.mock('../../models/User', () => ({
  findOne: mockFindOne,
}));

// The tenant guard resolves the caller's active memberships when no
// organization context is present (image loads only send a bearer token).
jest.mock('../../models/UserOrganization', () => ({
  find: jest.fn(() => ({
    select: () => ({
      lean: async () => [{ organizationId: 'org-id' }],
    }),
  })),
  exists: jest.fn().mockResolvedValue(false),
}));

jest.mock('../../services/jwtKeyRotationService', () => ({
  getValidKeys: jest.fn().mockReturnValue([]),
}));

// Mirror the real shape of utils/logger, which is the default logger object with
// `Logger` and `createLogger` attached. Mocking only `createLogger` leaves
// consumers that import the module as a logger (e.g.
// services/assignmentVoiceAgentService.js) calling `.warn` on undefined, which
// fires at import time because that module instantiates itself on require.
jest.mock('../../utils/logger', () => {
  const logger = {
    info: jest.fn(),
    error: jest.fn(),
    warn: jest.fn(),
    debug: jest.fn(),
    security: jest.fn(),
  };
  return {
    ...logger,
    Logger: jest.fn(),
    createLogger: () => ({ ...logger }),
  };
});

// The app module has no side effects beyond route registration (DB connects
// in server.js), so requiring it in tests is safe.
const app = require('../../app');

const uploadsDir = path.join(__dirname, '..', '..', 'uploads');
const logosDir = path.join(uploadsDir, 'logos');
const publicFixture = path.join(logosDir, '__auth_test_logo.txt');
const legacyFixture = path.join(uploadsDir, '__auth_test_private.txt');
const ownOrgDir = path.join(uploadsDir, 'org', 'org-id');
const otherOrgDir = path.join(uploadsDir, 'org', 'other-org');
const ownOrgFixture = path.join(ownOrgDir, '__auth_test_owned.txt');
const otherOrgFixture = path.join(otherOrgDir, '__auth_test_other.txt');

describe('uploads static authorization', () => {
  const originalEnv = { ...process.env };

  beforeAll(() => {
    process.env.NODE_ENV = 'test';
    fs.mkdirSync(logosDir, { recursive: true });
    fs.mkdirSync(ownOrgDir, { recursive: true });
    fs.mkdirSync(otherOrgDir, { recursive: true });
    fs.writeFileSync(publicFixture, 'public-logo-fixture');
    fs.writeFileSync(legacyFixture, 'private-fixture');
    fs.writeFileSync(ownOrgFixture, 'owned-fixture');
    fs.writeFileSync(otherOrgFixture, 'other-tenant-fixture');

    mockVerifyIdToken.mockResolvedValue({
      uid: 'test-uid',
      email: 'test@example.com',
    });
    mockFindOne.mockResolvedValue({
      _id: 'user-id',
      email: 'test@example.com',
      roles: ['admin'],
      organizationId: 'org-id',
    });
  });

  afterAll(() => {
    process.env = { ...originalEnv };
    for (const f of [publicFixture, legacyFixture, ownOrgFixture, otherOrgFixture]) {
      if (fs.existsSync(f)) fs.unlinkSync(f);
    }
    jest.clearAllMocks();
  });

  test('serves logos without authentication', async () => {
    const res = await request(app).get('/uploads/logos/__auth_test_logo.txt');
    expect(res.status).toBe(200);
    expect(res.text).toBe('public-logo-fixture');
  });

  test('rejects anonymous reads of non-logo uploads with 401', async () => {
    const res = await request(app).get('/uploads/__auth_test_private.txt');
    expect(res.status).toBe(401);
  });

  test('serves an org-scoped upload owned by the caller organization', async () => {
    const res = await request(app)
      .get('/uploads/org/org-id/__auth_test_owned.txt')
      .set('Authorization', 'Bearer valid-test-token');
    expect(res.status).toBe(200);
    expect(res.text).toBe('owned-fixture');
  });

  test('blocks an org-scoped upload owned by another organization', async () => {
    const res = await request(app)
      .get('/uploads/org/other-org/__auth_test_other.txt')
      .set('Authorization', 'Bearer valid-test-token');
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ code: 'FILE_ORG_MISMATCH' });
  });

  test('blocks a legacy unscoped upload that no caller-org record references', async () => {
    const res = await request(app)
      .get('/uploads/__auth_test_private.txt')
      .set('Authorization', 'Bearer valid-test-token');
    expect(res.status).toBe(403);
  });

  test('rejects malformed bearer tokens with 401', async () => {
    const res = await request(app)
      .get('/uploads/__auth_test_private.txt')
      .set('Authorization', 'not-a-bearer-token');
    expect(res.status).toBe(401);
  });

  test('blocks path traversal outside uploads', async () => {
    const res = await request(app).get('/uploads/../app.js');
    expect([400, 403, 404]).toContain(res.status);
  });
});
