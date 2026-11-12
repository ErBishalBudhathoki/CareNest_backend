/**
 * P0 regression tests for FCM token binding.
 *
 * `/api/auth/register-fcm-token` used to be on the public bypass list and
 * trusted the email in the request body. Any internet caller could bind their
 * device to a victim's account (intercepting emergency/billing pushes) or
 * displace the victim's token (notification denial of service).
 */
jest.mock('../../models/User', () => ({
  findOne: jest.fn(),
  updateMany: jest.fn(),
  updateOne: jest.fn(),
}));

jest.mock('../../models/FcmToken', () => ({
  findOne: jest.fn(),
  deleteOne: jest.fn(),
  updateOne: jest.fn(),
}));

jest.mock('../../models/UserOrganization', () => ({
  findOne: jest.fn(),
}));

jest.mock('../../models/Organization', () => ({}));

jest.mock('../../services/authService', () => ({}));
jest.mock('../../services/emailService', () => ({}));

jest.mock('../../firebase-admin-config', () => ({
  admin: {},
  messaging: {},
}));

jest.mock('../../services/jwtKeyRotationService', () => ({
  getValidKeys: jest.fn().mockReturnValue([]),
}));

jest.mock('../../utils/firebasePasswordVerifier', () => ({
  verifyFirebaseCredentials: jest.fn(),
}));

jest.mock('../../config/logger', () => ({
  info: jest.fn(),
  error: jest.fn(),
  warn: jest.fn(),
  debug: jest.fn(),
  security: jest.fn(),
  business: jest.fn(),
}));

const User = require('../../models/User');
const FcmToken = require('../../models/FcmToken');
const controller = require('../../controllers/secureAuthController');
const apiAccessPolicy = require('../../middleware/apiAccessPolicy');

function mockRes() {
  const res = {};
  res.statusCode = 200;
  res.payload = null;
  res.status = jest.fn((code) => {
    res.statusCode = code;
    return res;
  });
  res.json = jest.fn((payload) => {
    res.payload = payload;
    return res;
  });
  return res;
}

function requestFor({ user, body }) {
  return {
    user,
    body,
    ip: '127.0.0.1',
    originalUrl: '/api/auth/register-fcm-token',
    path: '/api/auth/register-fcm-token',
  };
}

// catchAsync is fire-and-forget (`fn(req, res, next).catch(next)` with no
// returned promise), so direct handler invocations must flush the microtask
// queue before asserting.
const flush = () => new Promise((resolve) => setTimeout(resolve, 20));

const VALID_BODY = {
  email: 'auth@example.com',
  organizationId: 'org-a',
  fcmToken: 'fcm-token-abc',
  deviceId: 'device-1',
};

describe('register-fcm-token is not public', () => {
  test('App Check / bearer gate does not bypass the endpoint', () => {
    expect(apiAccessPolicy.shouldBypassApiSecurity('/api/auth/register-fcm-token', 'POST')).toBe(
      false
    );
  });

  test('authenticateUser no longer treats the endpoint as public auth', () => {
    expect(apiAccessPolicy.isPublicAuthPath('/api/auth/register-fcm-token')).toBe(false);
  });
});

describe('registerFcmToken binds the token to the authenticated caller', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    User.findOne.mockReturnValue({
      select: jest.fn().mockResolvedValue({ email: 'auth@example.com', organizationId: 'org-a' }),
    });
    User.updateMany.mockResolvedValue({});
    User.updateOne.mockResolvedValue({});
    FcmToken.findOne.mockResolvedValue(null);
    FcmToken.deleteOne.mockResolvedValue({});
    FcmToken.updateOne.mockResolvedValue({});
  });

  test('rejects callers with no verified identity', async () => {
    const res = mockRes();

    await controller.registerFcmToken(requestFor({ user: undefined, body: VALID_BODY }), res, jest.fn());
    await flush();

    expect(res.status).toHaveBeenCalledWith(401);
    expect(FcmToken.updateOne).not.toHaveBeenCalled();
  });

  test('rejects binding a token to somebody else\'s email', async () => {
    const res = mockRes();

    await controller.registerFcmToken(
      requestFor({
        user: { userId: 'u-1', email: 'attacker@example.com', organizationId: 'org-a' },
        body: { ...VALID_BODY, email: 'victim@example.com' },
      }),
      res,
      jest.fn()
    );
    await flush();

    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.payload).toMatchObject({ code: 'EMAIL_MISMATCH' });
    expect(FcmToken.updateOne).not.toHaveBeenCalled();
    expect(User.updateOne).not.toHaveBeenCalled();
  });

  test('ignores a body-supplied organization and stores the server org', async () => {
    const res = mockRes();

    await controller.registerFcmToken(
      requestFor({
        user: { userId: 'u-1', email: 'auth@example.com', organizationId: 'org-real' },
        body: { ...VALID_BODY, organizationId: 'org-victim' },
      }),
      res,
      jest.fn()
    );
    await flush();

    expect(res.status).toHaveBeenCalledWith(200);
    expect(User.findOne).toHaveBeenCalledWith({ email: 'auth@example.com' });
    expect(FcmToken.updateOne).toHaveBeenCalledWith(
      { userEmail: 'auth@example.com' },
      expect.objectContaining({
        $set: expect.objectContaining({
          fcmToken: 'fcm-token-abc',
          organizationId: 'org-real',
        }),
      }),
      { upsert: true }
    );
  });

  test('accepts a matching body email for backwards compatibility', async () => {
    const res = mockRes();

    await controller.registerFcmToken(
      requestFor({
        user: { userId: 'u-1', email: 'auth@example.com', organizationId: 'org-a' },
        body: VALID_BODY,
      }),
      res,
      jest.fn()
    );
    await flush();

    expect(res.status).toHaveBeenCalledWith(200);
    expect(FcmToken.updateOne).toHaveBeenCalledWith(
      { userEmail: 'auth@example.com' },
      expect.any(Object),
      { upsert: true }
    );
  });
});
