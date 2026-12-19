/**
 * Leave balance normalisation: display labels from the app ("Annual Leave",
 * "Personal / Carer's Leave") map to stored enum values, and personal/carer's
 * leave draws from the combined personal + sick pool.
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

const mockBalanceFindOne = jest.fn();
const mockBalanceFind = jest.fn();
const mockBalanceInsertMany = jest.fn();
const mockBalanceCtor = jest.fn((doc) => ({
  ...doc,
  save: jest.fn().mockResolvedValue(true),
}));
mockBalanceCtor.findOne = (...args) => mockBalanceFindOne(...args);
mockBalanceCtor.find = (...args) => mockBalanceFind(...args);
mockBalanceCtor.insertMany = (...args) => mockBalanceInsertMany(...args);
jest.mock('../../models/LeaveBalance', () => mockBalanceCtor);

const service = require('../../services/leaveBalanceService');

const row = (leaveType, currentBalance, extra = {}) => ({
  leaveType,
  currentBalance,
  accruedHours: 0,
  usedHours: 0,
  save: jest.fn().mockResolvedValue(true),
  ...extra,
});

describe('leaveBalanceService.normalizeLeaveType', () => {
  test('maps stored enum values and app display labels', () => {
    expect(service.normalizeLeaveType('annual')).toBe('annual');
    expect(service.normalizeLeaveType('Annual Leave')).toBe('annual');
    expect(service.normalizeLeaveType("Personal / Carer's Leave")).toBe('personal');
    expect(service.normalizeLeaveType('Personal Leave')).toBe('personal');
    expect(service.normalizeLeaveType('Sick Leave')).toBe('sick');
    expect(service.normalizeLeaveType('Long Service Leave')).toBe('longService');
    expect(service.normalizeLeaveType('Unpaid Leave')).toBeNull();
    expect(service.normalizeLeaveType('Compassionate Leave')).toBeNull();
    expect(service.normalizeLeaveType('')).toBeNull();
  });
});

describe('leaveBalanceService.updateBalance', () => {
  beforeEach(() => jest.clearAllMocks());

  test('deducts an "Annual Leave" label from the annual balance', async () => {
    mockUserFindOne.mockResolvedValue({ _id: 'u1', email: 'grace@example.com' });
    const annual = row('annual', 20, { accruedHours: 20 });
    mockBalanceFindOne.mockResolvedValue(annual);

    await service.updateBalance('grace@example.com', 'Annual Leave', -8, 'approved');

    expect(mockBalanceFindOne).toHaveBeenCalledWith({ userId: 'u1', leaveType: 'annual' });
    expect(annual.currentBalance).toBe(12);
    expect(annual.usedHours).toBe(8);
    expect(annual.save).toHaveBeenCalled();
  });

  test("deducts Personal / Carer's Leave from the combined personal + sick pool", async () => {
    mockUserFindOne.mockResolvedValue({ _id: 'u1', email: 'grace@example.com' });
    const personal = row('personal', 4);
    const sick = row('sick', 10);
    mockBalanceFind.mockResolvedValue([personal, sick]);

    await service.updateBalance('grace@example.com', "Personal / Carer's Leave", -8, 'approved');

    expect(mockBalanceFind).toHaveBeenCalledWith({
      userId: 'u1',
      leaveType: { $in: ['personal', 'sick'] },
    });
    expect(personal.currentBalance).toBe(0);
    expect(personal.usedHours).toBe(4);
    expect(sick.currentBalance).toBe(6);
    expect(sick.usedHours).toBe(4);
  });

  test('rejects a deduction larger than the combined personal + sick balance', async () => {
    mockUserFindOne.mockResolvedValue({ _id: 'u1', email: 'grace@example.com' });
    mockBalanceFind.mockResolvedValue([row('personal', 2), row('sick', 3)]);
    await expect(
      service.updateBalance('grace@example.com', "Personal / Carer's Leave", -6, 'approved'),
    ).rejects.toThrow('Insufficient');
  });

  test('rejects an unsupported leave type', async () => {
    mockUserFindOne.mockResolvedValue({ _id: 'u1', email: 'grace@example.com' });
    await expect(
      service.updateBalance('grace@example.com', 'Unpaid Leave', -2, 'approved'),
    ).rejects.toThrow('Unsupported leave type');
  });
});

describe('leaveBalanceService.checkBalance', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockUserFindOne.mockResolvedValue({ _id: 'u1', email: 'grace@example.com' });
    mockBalanceFind.mockResolvedValue([
      row('annual', 10),
      row('sick', 5),
      row('personal', 2),
      row('longService', 0),
    ]);
  });

  test('uses the combined personal + sick pool for personal/carer leave', async () => {
    await expect(
      service.checkBalance('grace@example.com', "Personal / Carer's Leave", 7),
    ).resolves.toBe(true);
    await expect(
      service.checkBalance('grace@example.com', "Personal / Carer's Leave", 8),
    ).resolves.toBe(false);
  });

  test('checks annual leave against the annual balance', async () => {
    await expect(service.checkBalance('grace@example.com', 'Annual Leave', 10)).resolves.toBe(true);
    await expect(service.checkBalance('grace@example.com', 'Annual Leave', 11)).resolves.toBe(false);
  });

  test('unpaid leave needs no balance', async () => {
    await expect(service.checkBalance('grace@example.com', 'Unpaid Leave', 100)).resolves.toBe(true);
  });
});
