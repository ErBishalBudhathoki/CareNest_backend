/**
 * Custom service agreements — client-portal view/sign + send-for-signature.
 */

jest.mock('../../config/logger', () => ({
  warn: jest.fn(),
  error: jest.fn(),
  info: jest.fn(),
  business: jest.fn(),
}));

const mockAgreementFindOne = jest.fn();
const mockAgreementFind = jest.fn();
jest.mock('../../models/ServiceAgreement', () => ({
  findOne: (...args) => mockAgreementFindOne(...args),
  find: (...args) => mockAgreementFind(...args),
}));

const mockClientFindOne = jest.fn();
jest.mock('../../models/Client', () => ({
  findOne: (...args) => mockClientFindOne(...args),
}));

const mockOrgFindById = jest.fn();
jest.mock('../../models/Organization', () => ({
  findById: (...args) => mockOrgFindById(...args),
}));

const mockResolveClientContext = jest.fn();
jest.mock('../../services/clientPortalService', () => ({
  resolveClientContext: (...args) => mockResolveClientContext(...args),
}));

const mockSendOrgMail = jest.fn();
jest.mock('../../services/orgMailService', () => ({
  sendOrgMail: (...args) => mockSendOrgMail(...args),
}));

const mockSendEmail = jest.fn();
jest.mock('../../services/emailService', () => ({
  sendEmail: (...args) => mockSendEmail(...args),
}));

const serviceAgreementService = require('../../services/serviceAgreementService');

const AUTH_USER = { email: 'nadia@example.com', roles: ['client'] };
const CLIENT = {
  _id: 'client123',
  clientEmail: 'nadia@example.com',
  clientFirstName: 'Nadia',
  clientLastName: 'Nguyen',
  organizationId: 'org1',
};

function agreementDoc(overrides = {}) {
  return {
    _id: 'sa1',
    organizationId: 'org1',
    clientId: 'client123',
    agreementNumber: 'SA-2026-001',
    status: 'pending_signature',
    custom: {
      source: 'built',
      sections: [{ key: 'parties', title: 'Parties', body: 'x' }],
      history: [],
    },
    save: jest.fn().mockResolvedValue(true),
    ...overrides,
  };
}

function leanChain(value) {
  return {
    sort: () => ({ lean: async () => value }),
    lean: async () => value,
  };
}

describe('service agreements — send for signature', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockClientFindOne.mockReturnValue({
      select: () => ({
        lean: async () => CLIENT,
      }),
      lean: async () => CLIENT,
    });
    mockOrgFindById.mockReturnValue({
      select: () => ({
        lean: async () => ({ name: 'CareNest SIL', address: { state: 'NSW' } }),
      }),
      lean: async () => ({ name: 'CareNest SIL', address: { state: 'NSW' } }),
    });
    mockSendOrgMail.mockResolvedValue(undefined);
  });

  test('sets pending_signature, records history, and emails through org Email Settings', async () => {
    const agreement = agreementDoc({ status: 'draft' });
    mockAgreementFindOne.mockResolvedValue(agreement);

    const result = await serviceAgreementService.sendForSignature(
      'org1',
      'sa1',
      'admin@org.com',
    );

    expect(result.agreement.status).toBe('pending_signature');
    expect(result.emailedTo).toBe('nadia@example.com');
    expect(mockSendOrgMail).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: 'org1',
        userEmail: 'admin@org.com',
        to: 'nadia@example.com',
        subject: expect.stringContaining('SA-2026-001'),
      }),
    );
    expect(agreement.custom.history).toEqual([
      expect.objectContaining({ by: 'admin@org.com', action: 'sent_for_signature' }),
    ]);
    expect(agreement.save).toHaveBeenCalledTimes(1);
  });

  test('falls back to the shared transport when Email Settings are missing; email failure is non-fatal', async () => {
    const agreement = agreementDoc({ status: 'draft' });
    mockAgreementFindOne.mockResolvedValue(agreement);
    const missing = new Error('no settings');
    missing.code = 'EMAIL_SETTINGS_MISSING';
    mockSendOrgMail.mockRejectedValue(missing);

    const result = await serviceAgreementService.sendForSignature('org1', 'sa1', 'admin@org.com');
    expect(result.agreement.status).toBe('pending_signature');
    expect(mockSendEmail).toHaveBeenCalledWith(
      'nadia@example.com',
      expect.any(String),
      expect.any(String),
    );

    mockSendOrgMail.mockRejectedValue(new Error('smtp down'));
    const second = await serviceAgreementService.sendForSignature('org1', 'sa1', 'admin@org.com');
    expect(second.agreement.status).toBe('pending_signature');
    expect(second.emailedTo).toBe('');
  });

  test('refuses to send an already signed agreement', async () => {
    mockAgreementFindOne.mockResolvedValue(agreementDoc({ status: 'signed' }));
    await expect(
      serviceAgreementService.sendForSignature('org1', 'sa1', 'admin@org.com'),
    ).rejects.toMatchObject({ statusCode: 409, code: 'AGREEMENT_ALREADY_SIGNED' });
  });

  test('returns null when agreement does not exist', async () => {
    mockAgreementFindOne.mockResolvedValue(null);
    await expect(
      serviceAgreementService.sendForSignature('org1', 'missing', 'admin@org.com'),
    ).resolves.toBeNull();
  });
});

describe('service agreements — client portal', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockResolveClientContext.mockResolvedValue({
      authEmail: 'nadia@example.com',
      client: CLIENT,
    });
  });

  test('listAgreementsForClient returns only the participant own agreements with sections + snapshot', async () => {
    mockAgreementFind.mockReturnValue(
      leanChain([
        {
          _id: 'sa1',
          agreementNumber: 'SA-1',
          status: 'pending_signature',
          effectiveFrom: new Date('2026-01-05T00:00:00.000Z'),
          effectiveTo: null,
          signedAt: null,
          signedBy: null,
          custom: {
            source: 'built',
            sections: [{ key: 'parties', title: 'Parties', body: 'Party text' }],
            calculation: {
              state: 'NSW',
              period: { from: '2026-01-05', to: '2026-01-11' },
              totals: { weeklyAmount: 735.8, periodAmount: 915.56 },
              lines: [{ supportNumber: '01_801_0138_1_1' }],
              phOccurrences: [{ date: '2026-01-07' }],
            },
          },
        },
      ]),
    );

    const rows = await serviceAgreementService.listAgreementsForClient(AUTH_USER);

    expect(mockAgreementFind).toHaveBeenCalledWith({ clientId: 'client123' });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: 'sa1',
      agreementNumber: 'SA-1',
      status: 'pending_signature',
      source: 'built',
      effectiveFrom: '2026-01-05T00:00:00.000Z',
      calculation: {
        state: 'NSW',
        totals: { periodAmount: 915.56 },
        phOccurrences: [{ date: '2026-01-07' }],
      },
    });
    expect(rows[0].sections).toHaveLength(1);
  });

  test('participant signs a pending agreement: status signed + signature recorded', async () => {
    const agreement = agreementDoc({ status: 'pending_signature' });
    mockAgreementFindOne.mockResolvedValue(agreement);

    const signed = await serviceAgreementService.signAgreementForClient(
      AUTH_USER,
      'sa1',
      {
        signedBy: 'Nadia Nguyen',
        signatoryRole: 'participant',
        signatureData: 'Nadia Nguyen',
      },
      '10.0.0.1',
    );

    expect(signed.status).toBe('signed');
    expect(signed.signedAt).toBeInstanceOf(Date);
    expect(signed.signedBy).toMatchObject({
      name: 'Nadia Nguyen',
      role: 'participant',
      signatureData: 'Nadia Nguyen',
      ipAddress: '10.0.0.1',
    });
    expect(signed.custom.history).toEqual([
      expect.objectContaining({ action: 'signed_by_participant' }),
    ]);
    expect(signed.save).toHaveBeenCalledTimes(1);

    // Consent gate accepts the signed status.
    mockAgreementFindOne.mockReturnValueOnce({
      sort: () => Promise.resolve(signed),
    });
    const gate = await serviceAgreementService.checkActiveAgreement('org1', 'client123');
    expect(gate.hasActiveAgreement).toBe(true);
  });

  test('cannot sign another participant agreement (403)', async () => {
    mockAgreementFindOne.mockResolvedValue(
      agreementDoc({ status: 'pending_signature', clientId: 'other999' }),
    );
    await expect(
      serviceAgreementService.signAgreementForClient(AUTH_USER, 'sa1', {
        signedBy: 'Nadia Nguyen',
      }),
    ).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });
  });

  test('cannot sign an agreement that was not sent for signature (409)', async () => {
    mockAgreementFindOne.mockResolvedValue(agreementDoc({ status: 'draft' }));
    await expect(
      serviceAgreementService.signAgreementForClient(AUTH_USER, 'sa1', {
        signedBy: 'Nadia Nguyen',
      }),
    ).rejects.toMatchObject({ statusCode: 409, code: 'INVALID_STATUS' });
  });

  test('signature requires a name (422) and supports guardian role', async () => {
    const agreement = agreementDoc({ status: 'pending_signature' });
    mockAgreementFindOne.mockResolvedValue(agreement);
    await expect(
      serviceAgreementService.signAgreementForClient(AUTH_USER, 'sa1', { signedBy: '  ' }),
    ).rejects.toMatchObject({ statusCode: 422, code: 'SIGNATORY_REQUIRED' });

    const signed = await serviceAgreementService.signAgreementForClient(AUTH_USER, 'sa1', {
      signedBy: 'Guardian Person',
      signatoryRole: 'guardian',
    });
    expect(signed.signedBy.role).toBe('guardian');
  });

  test('signing a missing agreement returns 404', async () => {
    mockAgreementFindOne.mockResolvedValue(null);
    await expect(
      serviceAgreementService.signAgreementForClient(AUTH_USER, 'missing', {
        signedBy: 'Nadia Nguyen',
      }),
    ).rejects.toMatchObject({ statusCode: 404, code: 'NOT_FOUND' });
  });
});
