/**
 * Admin superannuation endpoints: organisation-scoped read/update of an
 * employee's super details.
 */

jest.mock('../../config/logger', () => ({
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  security: jest.fn(),
  business: jest.fn(),
  debug: jest.fn(),
}));

const mockUserFindOne = jest.fn();
jest.mock('../../models/User', () => ({
  findOne: (...args) => mockUserFindOne(...args),
}));

const mockGetOnboardingStatus = jest.fn();
const mockUpdateStep = jest.fn();
jest.mock('../../services/onboardingService', () => ({
  getOnboardingStatus: (...args) => mockGetOnboardingStatus(...args),
  updateStep: (...args) => mockUpdateStep(...args),
}));

const OnboardingController = require('../../controllers/onboardingController');

function mockRes() {
  const res = {};
  res.status = jest.fn().mockReturnValue(res);
  res.json = jest.fn().mockReturnValue(res);
  return res;
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

const leanChain = (value) => ({
  select: () => ({ lean: async () => value }),
  lean: async () => value,
});

const req = (overrides = {}) => ({
  headers: { 'x-organization-id': 'org1' },
  user: { userId: 'admin1', email: 'admin@example.com', organizationId: 'org1' },
  params: { userId: 'emp1' },
  body: {},
  next: jest.fn(),
  ...overrides,
});

describe('OnboardingController.getEmployeeSuperannuation', () => {
  beforeEach(() => jest.clearAllMocks());

  test('returns the employee super step for an admin of the same org', async () => {
    mockUserFindOne.mockReturnValue(
      leanChain({
        _id: 'emp1',
        email: 'grace@example.com',
        firstName: 'Grace',
        lastName: 'Hopper',
        role: 'employee',
      }),
    );
    mockGetOnboardingStatus.mockResolvedValue({
      steps: {
        superannuation: {
          status: 'completed',
          fundName: 'AustralianSuper',
          memberNumber: '12345678',
        },
      },
    });
    const r = req();
    const res = mockRes();
    await OnboardingController.getEmployeeSuperannuation(r, res);
    await flush();
    expect(r.next).not.toHaveBeenCalled();

    expect(mockUserFindOne).toHaveBeenCalledWith(
      expect.objectContaining({ _id: 'emp1', organizationId: 'org1' }),
    );
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        success: true,
        data: expect.objectContaining({
          userId: 'emp1',
          email: 'grace@example.com',
          superannuation: expect.objectContaining({ fundName: 'AustralianSuper' }),
        }),
      }),
    );
  });

  test('returns 404 when the user is not in the admin organisation', async () => {
    mockUserFindOne.mockReturnValue(leanChain(null));
    const res = mockRes();
    await OnboardingController.getEmployeeSuperannuation(req(), res);
    await flush();
    expect(res.status).toHaveBeenCalledWith(404);
    expect(mockGetOnboardingStatus).not.toHaveBeenCalled();
  });

  test('requires organisation context', async () => {
    const res = mockRes();
    await OnboardingController.getEmployeeSuperannuation(
      req({ headers: {}, user: { userId: 'admin1' } }),
      res,
    );
    await flush();
    expect(res.status).toHaveBeenCalledWith(400);
  });
});

describe('OnboardingController.updateEmployeeSuperannuation', () => {
  beforeEach(() => jest.clearAllMocks());

  test('updates only allow-listed super fields for an employee in the org', async () => {
    mockUserFindOne.mockReturnValue(leanChain({ _id: 'emp1' }));
    mockGetOnboardingStatus.mockResolvedValue({ userId: 'emp1' });
    mockUpdateStep.mockResolvedValue({
      steps: { superannuation: { fundName: 'Rest Super', memberNumber: 'NEW123' } },
    });
    const res = mockRes();
    await OnboardingController.updateEmployeeSuperannuation(
      req({
        body: {
          fundType: 'apra',
          fundName: 'Rest Super',
          fundAbn: '51824753556',
          usi: 'STA0100AU',
          memberNumber: 'NEW123',
          employeeName: 'Grace Hopper',
          currentStep: 2,
          isAdmin: true,
        },
      }),
      res,
    );
    await flush();

    expect(mockGetOnboardingStatus).toHaveBeenCalledWith('emp1', 'org1');
    expect(mockUpdateStep).toHaveBeenCalledWith('emp1', 'superannuation', {
      fundType: 'apra',
      fundName: 'Rest Super',
      fundAbn: '51824753556',
      usi: 'STA0100AU',
      memberNumber: 'NEW123',
      employeeName: 'Grace Hopper',
    });
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        success: true,
        data: { superannuation: expect.objectContaining({ fundName: 'Rest Super' }) },
      }),
    );
  });

  test('refuses to update a user from another organisation', async () => {
    mockUserFindOne.mockReturnValue(leanChain(null));
    const res = mockRes();
    await OnboardingController.updateEmployeeSuperannuation(
      req({ body: { fundName: 'X' } }),
      res,
    );
    await flush();
    expect(res.status).toHaveBeenCalledWith(404);
    expect(mockUpdateStep).not.toHaveBeenCalled();
  });

  // Regression: .lean() returns raw ObjectId instances, and
  // OnboardingService.toSafeString maps an object to '' — which then fails
  // OnboardingRecord's ObjectId cast with "Invalid ID format".
  test('passes a string userId to OnboardingService when the doc has an ObjectId _id', async () => {
    const { Types } = require('mongoose');
    const oid = new Types.ObjectId();
    mockUserFindOne.mockReturnValue(leanChain({ _id: oid }));
    mockGetOnboardingStatus.mockResolvedValue({ userId: String(oid) });
    mockUpdateStep.mockResolvedValue({
      steps: { superannuation: { fundName: 'Rest Super' } },
    });

    const r = req();
    await OnboardingController.getEmployeeSuperannuation(r, mockRes());
    await flush();
    expect(mockGetOnboardingStatus).toHaveBeenCalledWith(String(oid), 'org1');
    expect(typeof mockGetOnboardingStatus.mock.calls[0][0]).toBe('string');

    await OnboardingController.updateEmployeeSuperannuation(
      req({ body: { fundName: 'Rest Super' } }),
      mockRes(),
    );
    await flush();
    expect(mockUpdateStep).toHaveBeenCalledWith(
      String(oid),
      'superannuation',
      { fundName: 'Rest Super' },
    );
    expect(typeof mockUpdateStep.mock.calls[0][0]).toBe('string');
  });
});
