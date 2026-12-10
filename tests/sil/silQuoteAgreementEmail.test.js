/**
 * SIL service-agreement email dispatch.
 *
 * Clients do not use the app, so the signed ServiceAgreement auto-generated
 * on quote acceptance must reach them by email. Dispatch is best-effort: a
 * mail failure must never roll back an acceptance.
 */

jest.mock('../../config/logger', () => ({
  warn: jest.fn(),
  error: jest.fn(),
  info: jest.fn(),
  business: jest.fn(),
}));

const mockQuoteFindOne = jest.fn();
jest.mock('../../models/SILQuote', () => ({
  findOne: (...args) => mockQuoteFindOne(...args),
}));

const mockAgreementCreate = jest.fn();
jest.mock('../../models/ServiceAgreement', () => ({
  create: (...args) => mockAgreementCreate(...args),
}));

const mockClientFindById = jest.fn();
jest.mock('../../models/Client', () => ({
  findById: (...args) => mockClientFindById(...args),
}));

const mockOrgFindById = jest.fn();
jest.mock('../../models/Organization', () => ({
  findById: (...args) => mockOrgFindById(...args),
}));

const mockSendEmail = jest.fn();
jest.mock('../../services/emailService', () => ({
  sendEmail: (...args) => mockSendEmail(...args),
}));

const logger = require('../../config/logger');
const silQuoteService = require('../../services/silQuoteService');

function quoteDoc() {
  return {
    _id: 'quote123',
    organizationId: 'org1',
    clientId: 'client123',
    propertyId: 'prop123',
    status: 'sent',
    lines: [
      {
        supportNumber: '01_801_0115_1_1',
        supportName: 'Assistance - Daily Activities',
        hoursPerWeek: 7,
        unitPrice: 60,
        priceValidation: { passed: true },
      },
    ],
    signature: null,
    save: jest.fn().mockResolvedValue(true),
  };
}

describe('SIL service agreement email dispatch', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockClientFindById.mockResolvedValue({
      clientEmail: 'client@example.com',
    });
    mockOrgFindById.mockResolvedValue({ name: 'Test SIL Org' });
    mockAgreementCreate.mockResolvedValue({
      _id: 'agreement456',
      agreementNumber: 'SA-SIL-TEST-1234',
      status: 'active',
    });
  });

  test('emails the signed agreement to the client on acceptance', async () => {
    mockQuoteFindOne.mockResolvedValue(quoteDoc());
    mockSendEmail.mockResolvedValue(undefined);

    const result = await silQuoteService.acceptQuote('org1', 'quote123', {
      signedBy: 'Sarah Connor',
    });

    expect(result.agreement).toBeTruthy();
    expect(mockSendEmail).toHaveBeenCalledTimes(1);
    const [to, subject, html] = mockSendEmail.mock.calls[0];
    expect(to).toBe('client@example.com');
    expect(subject).toContain('SA-SIL-TEST-1234');
    expect(html).toContain('01_801_0115_1_1');
    expect(html).toContain('Test SIL Org');
  });

  test('acceptance succeeds even when the email fails', async () => {
    mockQuoteFindOne.mockResolvedValue(quoteDoc());
    mockSendEmail.mockRejectedValue(new Error('smtp down'));

    const result = await silQuoteService.acceptQuote('org1', 'quote123', {
      signedBy: 'Sarah Connor',
    });

    expect(result.quote).toBeTruthy();
    expect(result.agreement).toBeTruthy();
    expect(logger.warn).toHaveBeenCalled();
  });

  test('skips email when the client has no address', async () => {
    mockQuoteFindOne.mockResolvedValue(quoteDoc());
    mockClientFindById.mockResolvedValue({ clientEmail: null });

    const result = await silQuoteService.acceptQuote('org1', 'quote123', {
      signedBy: 'Sarah Connor',
    });

    expect(result.agreement).toBeTruthy();
    expect(mockSendEmail).not.toHaveBeenCalled();
  });
});