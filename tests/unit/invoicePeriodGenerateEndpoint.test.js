/**
 * POST /api/invoice/period-generate endpoint handler: organization comes from
 * the authenticated context, booleans are normalised, and service validation
 * failures map to 400 while unexpected failures map to 500.
 */

jest.mock('../../config/logger', () => ({
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  security: jest.fn(),
  business: jest.fn(),
  debug: jest.fn(),
}));

const mockGeneratePeriodInvoices = jest.fn();
jest.mock('../../services/clientInvoicePeriodService', () => ({
  generatePeriodInvoices: (...args) => mockGeneratePeriodInvoices(...args),
}));

const { generatePeriodInvoices } = require('../../endpoints/invoice_management_endpoints');

function mockRes() {
  const res = {};
  res.status = jest.fn().mockReturnValue(res);
  res.json = jest.fn().mockReturnValue(res);
  return res;
}

describe('generatePeriodInvoices endpoint', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('uses the organization from the auth context and passes options through', async () => {
    mockGeneratePeriodInvoices.mockResolvedValue({
      success: true,
      invoices: [],
      summary: {},
      warnings: [],
    });
    const req = {
      organizationContext: { organizationId: 'org-ctx' },
      user: { email: 'admin@example.com', organizationId: 'org-user' },
      body: {
        organizationId: 'org-body',
        from: '2026-12-14',
        to: '2026-12-20',
        clientEmails: ['ada@example.com'],
        persist: false,
        allowBlockedItems: true,
        overrideReason: 'Approved by director',
      },
    };
    const res = mockRes();
    await generatePeriodInvoices(req, res);

    expect(mockGeneratePeriodInvoices).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: 'org-ctx',
        from: '2026-12-14',
        to: '2026-12-20',
        clientEmails: ['ada@example.com'],
        persist: false,
        allowBlockedItems: true,
        overrideReason: 'Approved by director',
        actor: 'admin@example.com',
      }),
    );
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ success: true }));
  });

  test('maps service validation errors to 400', async () => {
    mockGeneratePeriodInvoices.mockResolvedValue({
      success: false,
      errorCode: 'INVALID_PERIOD',
      error: 'Invalid period',
    });
    const res = mockRes();
    await generatePeriodInvoices(
      {
        organizationContext: { organizationId: 'org-ctx' },
        user: { email: 'admin@example.com' },
        body: { from: '2026-12-20', to: '2026-12-14' },
      },
      res,
    );
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ errorCode: 'INVALID_PERIOD' }));
  });

  test('returns 400 when no organization context is available', async () => {
    const res = mockRes();
    await generatePeriodInvoices({ user: {}, body: { from: 'a', to: 'b' } }, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(mockGeneratePeriodInvoices).not.toHaveBeenCalled();
  });

  test('returns 500 when the service throws', async () => {
    mockGeneratePeriodInvoices.mockRejectedValue(new Error('boom'));
    const res = mockRes();
    await generatePeriodInvoices(
      {
        organizationContext: { organizationId: 'org-ctx' },
        user: { email: 'admin@example.com' },
        body: { from: '2026-12-14', to: '2026-12-20' },
      },
      res,
    );
    expect(res.status).toHaveBeenCalledWith(500);
  });
});
