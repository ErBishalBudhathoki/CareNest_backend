/**
 * SIL shift-assignment fix tests.
 *
 * Pins three things introduced by the assignment-flow fix:
 *  1. silRosterService.staffRosterEntry — the SIL-owned staffing seam writes
 *     Shift.employeeId and returns the recomputed roster (org-scoped, with
 *     membership + ownership checks).
 *  2. clientService.assignClientToUser — with a silContext the submitted
 *     schedule is mirrored into the Shift store inside a transaction
 *     (idempotent per RoC/employee/client/startTime); without one the legacy
 *     single-writer path is untouched.
 *  3. POST /api/assignClientToUser — SIL submissions are gated on a
 *     registered organisation (403) and high-intensity entries must carry a
 *     high-intensity NDIS item (422), server-side.
 */

jest.mock('../../firebase-admin-config', () => ({
  auth: () => ({
    verifyIdToken: jest.fn().mockRejectedValue(new Error('not a firebase token')),
  }),
}));
const TEST_JWT_SECRET = 'sil-assignment-fix-secret';
jest.mock('../../services/jwtKeyRotationService', () => ({
  getValidKeys: jest
    .fn()
    .mockResolvedValue([{ keyId: 'test-key', secret: 'sil-assignment-fix-secret' }]),
}));

jest.mock('ioredis', () => require('ioredis-mock'));
jest.mock('bullmq', () => ({
  Queue: jest.fn().mockImplementation(() => ({ add: jest.fn(), on: jest.fn() })),
  Worker: jest.fn().mockImplementation(() => ({ on: jest.fn(), close: jest.fn() })),
  QueueEvents: jest.fn().mockImplementation(() => ({ on: jest.fn(), close: jest.fn() })),
}));

jest.mock('rate-limit-redis', () => ({
  RedisStore: jest.fn().mockImplementation(() => ({
    init: jest.fn(),
    increment: jest.fn().mockResolvedValue({ totalHits: 1, resetTime: new Date() }),
    decrement: jest.fn(),
    resetKey: jest.fn(),
  })),
}));

jest.mock('../../config/redis', () => ({
  call: jest.fn(),
  on: jest.fn(),
  status: 'ready',
  quit: jest.fn().mockResolvedValue(undefined),
  disconnect: jest.fn().mockResolvedValue(undefined),
  duplicate: jest.fn().mockReturnThis(),
  subscribe: jest.fn(),
  publish: jest.fn(),
}));

jest.mock('../../utils/securityMonitor', () => ({
  securityMonitor: {
    recordAuthFailure: jest.fn(),
    recordAuthSuccess: jest.fn(),
    logSecurityEvent: jest.fn(),
    getMetrics: jest.fn().mockReturnValue({}),
  },
}));

jest.mock('../../models/SILRoster');
jest.mock('../../models/Shift');
jest.mock('../../models/User');
jest.mock('../../models/UserOrganization');
jest.mock('../../models/Client');
jest.mock('../../models/ClientAssignment');
jest.mock('../../models/Organization');

jest.mock('../../services/ndisRegistrationPricingService', () => ({
  getRegistrationStatus: jest.fn(),
}));

const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
const SILRoster = require('../../models/SILRoster');
const Shift = require('../../models/Shift');
const User = require('../../models/User');
const UserOrganization = require('../../models/UserOrganization');
const Client = require('../../models/Client');
const ClientAssignment = require('../../models/ClientAssignment');
const ndisRegistrationPricingService = require('../../services/ndisRegistrationPricingService');
const silRosterService = require('../../services/silRosterService');
const clientService = require('../../services/clientService');

const ORG = '507f1f77bcf86cd7994390aa';
const ROSTER_ID = '507f1f77bcf86cd7994390c1';
const SHIFT_ID = '507f1f77bcf86cd7994390c2';
const ROC_ID = '507f1f77bcf86cd7994390c3';

describe('silRosterService.staffRosterEntry', () => {
  beforeEach(() => jest.clearAllMocks());

  test('404s when the roster is outside the org', async () => {
    SILRoster.findOne.mockResolvedValue(null);
    const result = await silRosterService.staffRosterEntry(ORG, ROSTER_ID, {
      shiftId: SHIFT_ID,
      employeeEmail: 'staff@example.com',
    });
    expect(result).toEqual({ notFound: true });
  });

  test('404s when the shift is outside the org', async () => {
    SILRoster.findOne.mockResolvedValue({
      _id: ROSTER_ID,
      propertyId: 'p1',
      weekStarting: new Date('2026-12-07'),
    });
    Shift.findOne.mockResolvedValue(null);
    const result = await silRosterService.staffRosterEntry(ORG, ROSTER_ID, {
      shiftId: SHIFT_ID,
      employeeEmail: 'staff@example.com',
    });
    expect(result).toEqual({ shiftNotFound: true });
  });

  test('422s when the employee is not an org member', async () => {
    SILRoster.findOne.mockResolvedValue({
      _id: ROSTER_ID,
      propertyId: 'p1',
      weekStarting: new Date('2026-12-07'),
    });
    Shift.findOne.mockResolvedValue({ _id: SHIFT_ID, save: jest.fn() });
    User.findOne.mockReturnValue({
      session: jest.fn().mockReturnThis(),
      lean: jest.fn().mockResolvedValue({ _id: 'u1', email: 'staff@example.com' }),
    });
    UserOrganization.findOne.mockResolvedValue(null);
    const result = await silRosterService.staffRosterEntry(ORG, ROSTER_ID, {
      shiftId: SHIFT_ID,
      employeeEmail: 'staff@example.com',
    });
    expect(result).toEqual({ employeeNotInOrg: true });
  });

  test('writes Shift.employeeId and returns the recomputed roster', async () => {
    const save = jest.fn().mockResolvedValue(undefined);
    SILRoster.findOne.mockResolvedValue({
      _id: ROSTER_ID,
      propertyId: 'p1',
      weekStarting: new Date('2026-12-07'),
    });
    Shift.findOne.mockResolvedValue({ _id: SHIFT_ID, save });
    User.findOne.mockReturnValue({
      session: jest.fn().mockReturnThis(),
      lean: jest.fn().mockResolvedValue({ _id: 'u1', email: 'staff@example.com' }),
    });
    UserOrganization.findOne.mockResolvedValue({ _id: 'm1', isActive: true });
    const build = jest
      .spyOn(silRosterService, 'buildRoster')
      .mockResolvedValue({ _id: ROSTER_ID, entries: [{ assignedStaff: 1 }] });

    const result = await silRosterService.staffRosterEntry(ORG, ROSTER_ID, {
      shiftId: SHIFT_ID,
      employeeEmail: 'staff@example.com',
    });

    expect(result.roster.entries[0].assignedStaff).toBe(1);
    expect(build).toHaveBeenCalledWith(ORG, {
      propertyId: 'p1',
      weekStarting: expect.any(Date),
    });
    build.mockRestore();
  });
});

describe('clientService.assignClientToUser SIL branch', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    Client.findOne.mockResolvedValue({
      _id: 'c1',
      clientEmail: 'client@example.com',
      isActive: true,
      organizationId: ORG,
    });
    Client.updateOne.mockResolvedValue(undefined);
    ClientAssignment.findOne.mockResolvedValue(null);
    ClientAssignment.create.mockResolvedValue({ _id: 'a1' });
    User.findOne.mockReturnValue({
      session: jest.fn().mockReturnThis(),
      lean: jest.fn().mockResolvedValue({ _id: 'u1', email: 'staff@example.com' }),
    });
    Shift.findOneAndUpdate.mockResolvedValue({ _id: 's1' });
    mongoose.startSession = jest.fn().mockResolvedValue({
      withTransaction: jest.fn(async (cb) => cb()),
      endSession: jest.fn(),
    });
  });

  const baseBody = {
    userEmail: 'staff@example.com',
    clientEmail: 'client@example.com',
    dateList: ['2026-10-05'],
    startTimeList: ['09:00'],
    endTimeList: ['11:00'],
    breakList: [false],
    highIntensityList: [true],
    scheduleWithNdisItems: [
      { ndisItem: { itemNumber: '01_0104_0124_1_1', itemName: 'High intensity supporting' } },
    ],
  };

  test('mirrors the schedule into Shifts inside a transaction', async () => {
    const result = await clientService.assignClientToUser({
      ...baseBody,
      silContext: { propertyId: 'p1', rosterOfCareId: ROC_ID },
    });
    expect(result.success).toBe(true);
    expect(mongoose.startSession).toHaveBeenCalled();
    expect(Shift.findOneAndUpdate).toHaveBeenCalledTimes(1);
    const [filter, update, opts] = Shift.findOneAndUpdate.mock.calls[0];
    expect(filter.silRosterOfCareId).toBe(ROC_ID);
    expect(filter.startTime).toEqual(new Date(Date.UTC(2026, 9, 5, 9, 0)));
    expect(update.$set.highIntensity).toBe(true);
    expect(opts.upsert).toBe(true);
  });

  test('leaves the legacy path untouched without silContext', async () => {
    const result = await clientService.assignClientToUser({ ...baseBody });
    expect(result.success).toBe(true);
    expect(mongoose.startSession).not.toHaveBeenCalled();
    expect(Shift.findOneAndUpdate).not.toHaveBeenCalled();
    expect(ClientAssignment.create).toHaveBeenCalled();
  });

  test('re-submitting the same pair updates instead of duplicating', async () => {
    await clientService.assignClientToUser({
      ...baseBody,
      silContext: { propertyId: 'p1', rosterOfCareId: ROC_ID },
    });
    await clientService.assignClientToUser({
      ...baseBody,
      silContext: { propertyId: 'p1', rosterOfCareId: ROC_ID },
    });
    // Idempotency key is (RoC, employee, client, startTime): the same filter
    // every time, so Mongo upserts the same document.
    const calls = Shift.findOneAndUpdate.mock.calls;
    expect(calls.length).toBe(2);
    expect(JSON.stringify(calls[0][0])).toBe(JSON.stringify(calls[1][0]));
  });
});

describe('POST /api/assignClientToUser SIL gates', () => {
  const request = require('supertest');
  const app = require('../../app');
  let server;
  let baseUrl;
  const originalSecret = process.env.JWT_SECRET;

  beforeAll((done) => {
    process.env.JWT_SECRET = TEST_JWT_SECRET;
    server = app.listen(0, '127.0.0.1', () => {
      baseUrl = `http://127.0.0.1:${server.address().port}`;
      done();
    });
  });

  afterAll((done) => {
    process.env.JWT_SECRET = originalSecret;
    server.close(done);
  });

  const token = () =>
    jwt.sign(
      {
        userId: '507f1f77bcf86cd799439011',
        email: 'admin@example.com',
        roles: ['admin'],
        organizationId: ORG,
      },
      process.env.JWT_SECRET,
      { issuer: 'invoice-app', audience: 'invoice-app-users', expiresIn: '1h' },
    );

  beforeEach(() => {
    jest.clearAllMocks();
    UserOrganization.findOne.mockResolvedValue({ _id: 'm1', isActive: true });
    User.findById.mockResolvedValue({ _id: '507f1f77bcf86cd799439011' });
    Client.findOne.mockResolvedValue({
      _id: 'c1',
      clientEmail: 'client@example.com',
      isActive: true,
      organizationId: ORG,
    });
  });

  test('403s for an unregistered organisation', async () => {
    ndisRegistrationPricingService.getRegistrationStatus.mockResolvedValue({
      found: true,
      status: 'unregistered',
    });
    const res = await request(baseUrl)
      .post('/api/assignClientToUser')
      .set('Authorization', `Bearer ${token()}`)
      .set('x-organization-id', ORG)
      .send({
        userEmail: 'staff@example.com',
        clientEmail: 'client@example.com',
        dateList: ['2026-10-05'],
        startTimeList: ['09:00'],
        endTimeList: ['11:00'],
        breakList: [false],
        highIntensityList: [false],
        scheduleWithNdisItems: [],
        silContext: { propertyId: 'p1', rosterOfCareId: ROC_ID },
      });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('SIL_REQUIRES_REGISTERED_ORG');
  });

  test('422s when a high-intensity entry carries a normal item', async () => {
    ndisRegistrationPricingService.getRegistrationStatus.mockResolvedValue({
      found: true,
      status: 'registered',
    });
    const res = await request(baseUrl)
      .post('/api/assignClientToUser')
      .set('Authorization', `Bearer ${token()}`)
      .set('x-organization-id', ORG)
      .send({
        userEmail: 'staff@example.com',
        clientEmail: 'client@example.com',
        dateList: ['2026-10-05'],
        startTimeList: ['09:00'],
        endTimeList: ['11:00'],
        breakList: [false],
        highIntensityList: [true],
        scheduleWithNdisItems: [
          { ndisItem: { itemNumber: '01_002_0107_1_1', itemName: 'Normal support' } },
        ],
        silContext: { propertyId: 'p1', rosterOfCareId: ROC_ID },
      });
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('HIGH_INTENSITY_ITEM_REQUIRED');
  });

  test('passes the gates for a registered org with a high-intensity item', async () => {
    ndisRegistrationPricingService.getRegistrationStatus.mockResolvedValue({
      found: true,
      status: 'registered',
    });
    ClientAssignment.findOne.mockResolvedValue(null);
    ClientAssignment.create.mockResolvedValue({ _id: 'a1' });
    User.findOne.mockReturnValue({
      session: jest.fn().mockReturnThis(),
      lean: jest.fn().mockResolvedValue({ _id: 'u1', email: 'staff@example.com' }),
    });
    Shift.findOneAndUpdate.mockResolvedValue({ _id: 's1' });
    const res = await request(baseUrl)
      .post('/api/assignClientToUser')
      .set('Authorization', `Bearer ${token()}`)
      .set('x-organization-id', ORG)
      .send({
        userEmail: 'staff@example.com',
        clientEmail: 'client@example.com',
        dateList: ['2026-10-05'],
        startTimeList: ['09:00'],
        endTimeList: ['11:00'],
        breakList: [false],
        highIntensityList: [true],
        scheduleWithNdisItems: [
          { ndisItem: { itemNumber: '01_0104_0124_1_1', itemName: 'High intensity supporting' } },
        ],
        silContext: { propertyId: 'p1', rosterOfCareId: ROC_ID },
      });
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
  });
});