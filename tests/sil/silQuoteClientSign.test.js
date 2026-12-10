/**
 * Client-portal SIL quote self-signing.
 *
 * A participant signs their own quote from the client portal: identity is
 * resolved from the authenticated account, the quote must belong to that
 * client, and signing reuses the acceptance flow (cap validation +
 * e-signature + auto-linked active ServiceAgreement).
 */

jest.mock('../../config/logger', () => ({
  warn: jest.fn(),
  error: jest.fn(),
  info: jest.fn(),
  business: jest.fn(),
}));

const mockQuoteFindOne = jest.fn();
const mockQuoteFind = jest.fn();
jest.mock('../../models/SILQuote', () => ({
  findOne: (...args) => mockQuoteFindOne(...args),
  find: (...args) => mockQuoteFind(...args),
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

jest.mock('../../services/emailService', () => ({
  sendEmail: jest.fn().mockResolvedValue(undefined),
}));

const mockResolveClientContext = jest.fn();
jest.mock('../../services/clientPortalService', () => ({
  resolveClientContext: (...args) => mockResolveClientContext(...args),
}));

const silQuoteService = require('../../services/silQuoteService');

const AUTH_USER = { email: 'client@example.com', roles: ['client'] };
const CLIENT = {
  _id: 'client123',
  clientEmail: 'client@example.com',
  organizationId: 'org1',
};

function quoteDoc(overrides = {}) {
  return {
    _id: 'quote123',
    organizationId: 'org1',
    clientId: 'client123',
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
    ...overrides,
  };
}

describe('client-portal SIL quote self-signing', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockResolveClientContext.mockResolvedValue({
      authEmail: 'client@example.com',
      client: CLIENT,
    });
    mockAgreementCreate.mockResolvedValue({
      _id: 'agreement456',
      agreementNumber: 'SA-SIL-TEST-1',
      status: 'active',
    });
    mockClientFindById.mockResolvedValue({ clientEmail: 'client@example.com' });
    mockOrgFindById.mockResolvedValue({ name: 'Test Org' });
  });

  test('client signs their own quote: accepted + active agreement', async () => {
    mockQuoteFindOne.mockResolvedValue(quoteDoc());

    const result = await silQuoteService.signQuoteForClient(
      AUTH_USER,
      'quote123',
      { signedBy: 'Client Person', signatoryRole: 'participant' },
      '10.0.0.1',
    );

    expect(result.quote.status).toBe('accepted');
    expect(result.quote.signature.signedBy).toBe('Client Person');
    expect(result.agreement.status).toBe('active');
  });

  test('cannot sign a quote addressed to another client', async () => {
    mockQuoteFindOne.mockResolvedValue(quoteDoc({ clientId: 'other999' }));

    await expect(
      silQuoteService.signQuoteForClient(AUTH_USER, 'quote123', {
        signedBy: 'Client Person',
      }),
    ).rejects.toMatchObject({ statusCode: 403 });
  });

  test('cannot sign a quote that is not awaiting signature', async () => {
    mockQuoteFindOne.mockResolvedValue(quoteDoc({ status: 'accepted' }));

    await expect(
      silQuoteService.signQuoteForClient(AUTH_USER, 'quote123', {
        signedBy: 'Client Person',
      }),
    ).rejects.toMatchObject({ statusCode: 409 });
  });

  test('signature requires a signatory name', async () => {
    mockQuoteFindOne.mockResolvedValue(quoteDoc());

    await expect(
      silQuoteService.signQuoteForClient(AUTH_USER, 'quote123', {
        signedBy: '  ',
      }),
    ).rejects.toMatchObject({ statusCode: 422 });
  });

  test('listQuotesForClient returns only the client\'s own quotes', async () => {
    mockQuoteFind.mockReturnValue({
      sort: jest.fn().mockReturnValue({
        lean: jest.fn().mockResolvedValue([
          {
            _id: 'quote123',
            status: 'sent',
            fundingType: 'plan_managed',
            totals: { weeklyAmount: 420 },
            lines: [
              {
                supportNumber: '01_801_0115_1_1',
                supportName: 'Assistance',
                hoursPerWeek: 7,
                unitPrice: 60,
                days: ['Mon'],
                startTime: '09:00',
                endTime: '15:00',
              },
            ],
            signature: null,
          },
        ]),
      }),
    });

    const quotes = await silQuoteService.listQuotesForClient(AUTH_USER);

    expect(quotes).toHaveLength(1);
    expect(mockQuoteFind).toHaveBeenCalledWith({ clientId: CLIENT._id });
    expect(quotes[0].status).toBe('sent');
    expect(quotes[0].lines[0].supportNumber).toBe('01_801_0115_1_1');
  });
});