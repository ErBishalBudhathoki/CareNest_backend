/**
 * Payslip endpoints: admin generates and lists organisation payslips;
 * employees only ever see their own; get is self-or-admin.
 */

jest.mock('../../config/logger', () => ({
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  security: jest.fn(),
  business: jest.fn(),
  debug: jest.fn(),
}));

const mockGenerate = jest.fn();
const mockList = jest.fn();
const mockGet = jest.fn();
jest.mock('../../services/payslipService', () => ({
  generatePayslips: (...args) => mockGenerate(...args),
  listPayslips: (...args) => mockList(...args),
  getPayslip: (...args) => mockGet(...args),
}));

const payslipController = require('../../controllers/payslipController');

function mockRes() {
  const res = {};
  res.status = jest.fn().mockReturnValue(res);
  res.json = jest.fn().mockReturnValue(res);
  return res;
}

describe('payslipController.generate', () => {
  beforeEach(() => jest.clearAllMocks());

  test('generates payslips for the caller organisation', async () => {
    mockGenerate.mockResolvedValue({
      success: true,
      period: { periodKey: '2026-12-14_2026-12-27' },
      payslips: [{ _id: 's1' }],
      summary: { payslipsGenerated: 1 },
    });
    const res = mockRes();
    await payslipController.generate(
      {
        user: { email: 'admin@example.com', organizationId: 'org1', roles: ['admin'] },
        body: {
          startDate: '2026-12-14',
          endDate: '2026-12-27',
          payFrequency: 'fortnightly',
          payDate: '2026-12-31',
        },
      },
      res,
    );
    expect(mockGenerate).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: 'org1',
        startDate: '2026-12-14',
        endDate: '2026-12-27',
        payFrequency: 'fortnightly',
        payDate: '2026-12-31',
        actor: 'admin@example.com',
      }),
    );
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ success: true, code: 'PAYSLIPS_GENERATED' }),
    );
  });

  test('maps invalid period to 400', async () => {
    mockGenerate.mockResolvedValue({
      success: false,
      errorCode: 'INVALID_PERIOD',
      error: 'bad dates',
    });
    const res = mockRes();
    await payslipController.generate(
      { user: { organizationId: 'org1' }, body: { startDate: 'x', endDate: 'y' } },
      res,
    );
    expect(res.status).toHaveBeenCalledWith(400);
  });
});

describe('payslipController.list', () => {
  beforeEach(() => jest.clearAllMocks());

  test('employees are forced to their own email regardless of query params', async () => {
    mockList.mockResolvedValue({ success: true, payslips: [] });
    const res = mockRes();
    await payslipController.list(
      {
        user: { email: 'grace@example.com', organizationId: 'org1', roles: ['employee'] },
        query: { employeeEmail: 'someone-else@example.com' },
      },
      res,
    );
    expect(mockList).toHaveBeenCalledWith(
      expect.objectContaining({ organizationId: 'org1', employeeEmail: 'grace@example.com' }),
    );
  });

  test('admins can filter by employee email', async () => {
    mockList.mockResolvedValue({ success: true, payslips: [] });
    const res = mockRes();
    await payslipController.list(
      {
        user: { email: 'admin@example.com', organizationId: 'org1', roles: ['admin'] },
        query: { employeeEmail: 'grace@example.com', from: '2026-12-01', to: '2026-12-31' },
      },
      res,
    );
    expect(mockList).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: 'org1',
        employeeEmail: 'grace@example.com',
        from: '2026-12-01',
        to: '2026-12-31',
      }),
    );
  });
});

describe('payslipController.get', () => {
  beforeEach(() => jest.clearAllMocks());

  test('maps notFound to 404 and forbidden to 403', async () => {
    mockGet.mockResolvedValueOnce({ notFound: true });
    const res404 = mockRes();
    await payslipController.get(
      { user: { userId: 'u1', email: 'a@b.c', organizationId: 'org1' }, params: { id: 'x' } },
      res404,
    );
    expect(res404.status).toHaveBeenCalledWith(404);

    mockGet.mockResolvedValueOnce({ forbidden: true });
    const res403 = mockRes();
    await payslipController.get(
      { user: { userId: 'u1', email: 'a@b.c', organizationId: 'org1' }, params: { id: 'x' } },
      res403,
    );
    expect(res403.status).toHaveBeenCalledWith(403);
  });

  test('returns the payslip for the owning employee', async () => {
    mockGet.mockResolvedValue({ success: true, payslip: { _id: 's1' } });
    const res = mockRes();
    await payslipController.get(
      {
        user: { userId: 'emp1', email: 'grace@example.com', organizationId: 'org1', roles: ['employee'] },
        params: { id: 's1' },
      },
      res,
    );
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ success: true, data: { payslip: { _id: 's1' } } }),
    );
  });
});

describe('payroll routes — payslip endpoints registered', () => {
  test('registers generate, list and get payslip routes', () => {
    const router = require('../../routes/payrollRoutes');
    const stack = router.stack
      .filter((layer) => layer.route)
      .map((layer) => `${Object.keys(layer.route.methods).join(',')} ${layer.route.path}`);
    expect(stack).toContain('post /payslips/generate');
    expect(stack).toContain('get /payslips');
    expect(stack).toContain('get /payslips/:id');
  });
});
