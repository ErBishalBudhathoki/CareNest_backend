/**
 * Payslip persistence: payroll export rows (SCHADS engine, PAYG, SG, leave,
 * YTD) are mapped to persisted payslip records, listed per organisation and
 * readable by the owning employee or an admin only.
 */

jest.mock('../../config/logger', () => ({
  warn: jest.fn(),
  error: jest.fn(),
  info: jest.fn(),
  business: jest.fn(),
}));

const mockBuildExport = jest.fn();
jest.mock('../../services/payrollExportService', () => ({
  buildExport: (...args) => mockBuildExport(...args),
}));

const mockOrgFindById = jest.fn();
jest.mock('../../models/Organization', () => ({
  findById: (...args) => mockOrgFindById(...args),
}));

const mockOnboardingFind = jest.fn();
jest.mock('../../models/OnboardingRecord', () => ({
  find: (...args) => mockOnboardingFind(...args),
}));

const mockUserFind = jest.fn();
jest.mock('../../models/User', () => ({
  find: (...args) => mockUserFind(...args),
}));

const mockPayslipFindOneAndUpdate = jest.fn();
const mockPayslipFind = jest.fn();
const mockPayslipFindOne = jest.fn();
jest.mock('../../models/Payslip', () => ({
  findOneAndUpdate: (...args) => mockPayslipFindOneAndUpdate(...args),
  find: (...args) => mockPayslipFind(...args),
  findOne: (...args) => mockPayslipFindOne(...args),
}));

const payslipService = require('../../services/payslipService');

const chain = (value) => ({
  select: () => chain(value),
  sort: () => chain(value),
  lean: async () => value,
  then: (resolve) => Promise.resolve(value).then(resolve),
});

const row = (overrides = {}) => ({
  employeeId: 'emp1',
  firstName: 'Grace',
  lastName: 'Hopper',
  email: 'grace@example.com',
  employmentType: 'part_time',
  baseRate: 32.5,
  periodStart: '2026-12-14',
  periodEnd: '2026-12-27',
  payDate: '2026-12-31',
  payFrequency: 'fortnightly',
  ordinaryHours: 40,
  ordinaryPay: 1300,
  afternoonHours: 4,
  afternoonPay: 140,
  nightHours: 0,
  nightPay: 0,
  saturdayHours: 8,
  saturdayPay: 280,
  sundayHours: 0,
  sundayPay: 0,
  publicHolidayHours: 0,
  publicHolidayPay: 0,
  overtime15Hours: 0,
  overtime15Pay: 0,
  overtime20Hours: 0,
  overtime20Pay: 0,
  weeklyOvertimeHours: 0,
  weeklyOvertimePay: 0,
  mealAllowance: 15,
  sleepoverAllowance: 0,
  firstAidAllowance: 5,
  totalAllowances: 20,
  grossPay: 1740,
  paygTax: 240,
  superannuation: 209.5,
  netPay: 1500,
  annualLeaveTaken: 7.6,
  personalLeaveTaken: 0,
  annualLeaveAccrued: 3.08,
  personalLeaveAccrued: 3.08,
  annualLeaveBalance: 71.5,
  personalLeaveBalance: 38,
  ytdGross: 5200,
  ytdTax: 720,
  ytdSuper: 626.5,
  anomalies: '',
  ...overrides,
});

function setup({ rows = [row()], onboarding = [], users = [] } = {}) {
  mockBuildExport.mockResolvedValue({
    metadata: {
      periodStart: '2026-12-14',
      periodEnd: '2026-12-27',
      payDate: '2026-12-31',
      payFrequency: 'fortnightly',
    },
    rows,
    totals: { employees: rows.length },
  });
  mockOrgFindById.mockReturnValue(
    chain({ name: 'Care Co', businessName: 'Care Co', abn: '51824753556' }),
  );
  mockOnboardingFind.mockReturnValue({
    lean: async () => onboarding,
  });
  mockUserFind.mockReturnValue(chain(users));
  mockPayslipFindOneAndUpdate.mockImplementation(async (filter, update) => ({
    _id: 'slip1',
    ...update.$set,
  }));
  mockPayslipFind.mockReturnValue(chain([]));
  mockPayslipFindOne.mockReturnValue(chain(null));
}

const generate = (overrides = {}) =>
  payslipService.generatePayslips({
    organizationId: 'org1',
    startDate: '2026-12-14',
    endDate: '2026-12-27',
    payFrequency: 'fortnightly',
    payDate: '2026-12-31',
    actor: 'admin@example.com',
    ...overrides,
  });

describe('payslipService.generatePayslips', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    setup();
  });

  test('maps payroll export rows to payslip records and upserts them', async () => {
    const result = await generate();
    expect(result.success).toBe(true);
    expect(result.payslips).toHaveLength(1);
    expect(mockPayslipFindOneAndUpdate).toHaveBeenCalledTimes(1);
    const [filter, update, options] = mockPayslipFindOneAndUpdate.mock.calls[0];
    expect(filter).toMatchObject({
      organizationId: 'org1',
      employeeId: 'emp1',
      periodStart: new Date('2026-12-14T00:00:00.000Z'),
      periodEnd: new Date('2026-12-27T00:00:00.000Z'),
    });
    expect(options).toMatchObject({ upsert: true, new: true });

    const doc = update.$set;
    expect(doc.employeeEmail).toBe('grace@example.com');
    expect(doc.employer).toEqual({ name: 'Care Co', abn: '51824753556' });
    expect(doc.earnings).toMatchObject({
      ordinaryHours: 40,
      ordinaryPay: 1300,
      afternoonHours: 4,
      afternoonPay: 140,
      saturdayHours: 8,
      saturdayPay: 280,
      totalHours: 52,
      grossPay: 1740,
    });
    expect(doc.allowances).toEqual({ meal: 15, sleepover: 0, firstAid: 5, total: 20 });
    expect(doc.grossPay).toBe(1740);
    expect(doc.paygTax).toBe(240);
    expect(doc.superannuation).toBe(209.5);
    expect(doc.netPay).toBe(1500);
    expect(doc.ytd).toEqual({ gross: 5200, tax: 720, super: 626.5 });
    expect(doc.leave).toMatchObject({
      annualTaken: 7.6,
      annualAccrued: 3.08,
      annualBalance: 71.5,
    });
    expect(doc.periodKey).toBe('2026-12-14_2026-12-27');
    expect(doc.status).toBe('issued');
    expect(doc.generatedBy).toBe('admin@example.com');
    expect(result.summary).toMatchObject({
      employees: 1,
      payslipsGenerated: 1,
      totalGrossPay: 1740,
      totalTax: 240,
      totalSuper: 209.5,
      totalNetPay: 1500,
    });
  });

  test('loads super fund details from onboarding records scoped to the organisation', async () => {
    setup({
      onboarding: [
        {
          userId: 'emp1',
          organizationId: 'org1',
          steps: { superannuation: { fundName: 'AustralianSuper', memberNumber: '12345678' } },
        },
      ],
    });
    const result = await generate();
    expect(mockOnboardingFind).toHaveBeenCalledWith(
      expect.objectContaining({ organizationId: 'org1' }),
    );
    expect(result.payslips[0].superFund).toBe('AustralianSuper');
    expect(result.payslips[0].superMemberNumber).toBe('12345678');
  });

  test('skips employees with no hours, pay, or leave activity', async () => {
    setup({
      rows: [
        row(),
        row({
          employeeId: 'emp2',
          email: 'idle@example.com',
          ordinaryHours: 0,
          ordinaryPay: 0,
          afternoonHours: 0,
          afternoonPay: 0,
          saturdayHours: 0,
          saturdayPay: 0,
          mealAllowance: 0,
          firstAidAllowance: 0,
          totalAllowances: 0,
          grossPay: 0,
          paygTax: 0,
          superannuation: 0,
          netPay: 0,
          annualLeaveTaken: 0,
          personalLeaveTaken: 0,
        }),
      ],
    });
    const result = await generate();
    expect(result.payslips).toHaveLength(1);
    expect(result.summary.skipped).toBe(1);
    expect(mockPayslipFindOneAndUpdate).toHaveBeenCalledTimes(1);
  });

  test('forwards employeeEmails to the payroll export', async () => {
    await generate({ employeeEmails: ['grace@example.com'] });
    expect(mockBuildExport).toHaveBeenCalledWith(
      expect.objectContaining({ employeeEmails: ['grace@example.com'] }),
    );
  });

  test('rejects missing organisation or dates', async () => {
    const missingOrg = await payslipService.generatePayslips({ startDate: '2026-12-14', endDate: '2026-12-27' });
    expect(missingOrg.success).toBe(false);
    expect(missingOrg.errorCode).toBe('ORGANIZATION_REQUIRED');
    const missingDates = await payslipService.generatePayslips({ organizationId: 'org1' });
    expect(missingDates.success).toBe(false);
    expect(missingDates.errorCode).toBe('INVALID_PERIOD');
    expect(mockBuildExport).not.toHaveBeenCalled();
  });
});

describe('payslipService.listPayslips', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    setup();
  });

  test('lists org payslips filtered by employee email and period', async () => {
    mockPayslipFind.mockReturnValue(chain([{ _id: 's1' }]));
    const result = await payslipService.listPayslips({
      organizationId: 'org1',
      employeeEmail: 'Grace@Example.com',
      from: '2026-12-01',
      to: '2026-12-31',
    });
    expect(result.success).toBe(true);
    expect(result.payslips).toHaveLength(1);
    const query = mockPayslipFind.mock.calls[0][0];
    expect(query.organizationId).toBe('org1');
    expect(query.employeeEmail).toBe('grace@example.com');
    expect(query.periodStart.$lte).toEqual(new Date('2026-12-31T23:59:59.999Z'));
    expect(query.periodEnd.$gte).toEqual(new Date('2026-12-01T00:00:00.000Z'));
  });
});

describe('payslipService.getPayslip', () => {
  const slip = {
    _id: 'slip1',
    organizationId: 'org1',
    employeeId: 'emp1',
    employeeEmail: 'grace@example.com',
  };

  beforeEach(() => {
    jest.clearAllMocks();
    setup();
    mockPayslipFindOne.mockReturnValue(chain(slip));
  });

  test('allows the owning employee', async () => {
    const result = await payslipService.getPayslip({
      organizationId: 'org1',
      payslipId: 'slip1',
      requester: { userId: 'emp1', email: 'grace@example.com', roles: ['employee'] },
    });
    expect(result.success).toBe(true);
    expect(result.payslip._id).toBe('slip1');
  });

  test('allows an admin of the organisation', async () => {
    const result = await payslipService.getPayslip({
      organizationId: 'org1',
      payslipId: 'slip1',
      requester: { userId: 'admin1', email: 'admin@example.com', roles: ['admin'] },
    });
    expect(result.success).toBe(true);
  });

  test('refuses another employee', async () => {
    const result = await payslipService.getPayslip({
      organizationId: 'org1',
      payslipId: 'slip1',
      requester: { userId: 'emp2', email: 'other@example.com', roles: ['employee'] },
    });
    expect(result.forbidden).toBe(true);
    expect(result.success).toBeUndefined();
  });

  test('returns notFound when the payslip belongs to another organisation', async () => {
    mockPayslipFindOne.mockReturnValue(chain(null));
    const result = await payslipService.getPayslip({
      organizationId: 'org2',
      payslipId: 'slip1',
      requester: { userId: 'emp1', email: 'grace@example.com', roles: ['employee'] },
    });
    expect(result.notFound).toBe(true);
    expect(mockPayslipFindOne.mock.calls[0][0]).toMatchObject({ _id: 'slip1', organizationId: 'org2' });
  });
});
