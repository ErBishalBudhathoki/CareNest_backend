/**
 * Regression tests for logout push-token cleanup.
 *
 * Signing out used to leave the device's FCM token registered, so a shared
 * device kept receiving the previous account's notifications (and the next
 * user could see the previous user's invoice/emergency pushes).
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

// catchAsync is fire-and-forget, so flush the microtask queue before asserting.
const flush = () => new Promise((resolve) => setTimeout(resolve, 20));

const CALLER = { userId: 'u-1', email: 'owner@example.com', organizationId: 'org-a' };

describe('logout revokes the caller device push token', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    User.updateOne.mockResolvedValue({});
    FcmToken.deleteOne.mockResolvedValue({ deletedCount: 1 });
  });

  test('deletes only the token belonging to the authenticated caller', async () => {
    const res = mockRes();

    await controller.logout(
      {
        user: CALLER,
        body: { fcmToken: 'fcm-token-abc' },
        ip: '127.0.0.1',
      },
      res,
      jest.fn()
    );
    await flush();

    expect(FcmToken.deleteOne).toHaveBeenCalledWith({
      fcmToken: 'fcm-token-abc',
      userEmail: 'owner@example.com',
    });
    expect(User.updateOne).toHaveBeenCalledWith(
      { email: 'owner@example.com' },
      { $unset: { fcmToken: '' } }
    );
    expect(res.status).toHaveBeenCalledWith(200);
  });

  test('without a token in the body it does not delete another device token', async () => {
    const res = mockRes();

    await controller.logout({ user: CALLER, body: {}, ip: '127.0.0.1' }, res, jest.fn());
    await flush();

    expect(FcmToken.deleteOne).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(200);
  });

  test('logout still succeeds when token cleanup fails', async () => {
    const res = mockRes();
    FcmToken.deleteOne.mockRejectedValueOnce(new Error('mongo unavailable'));

    await controller.logout(
      { user: CALLER, body: { fcmToken: 'fcm-token-abc' }, ip: '127.0.0.1' },
      res,
      jest.fn()
    );
    await flush();

    expect(res.status).toHaveBeenCalledWith(200);
  });
});
