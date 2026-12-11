/**
 * SIL quote "email the client" action.
 *
 * The explicit send goes through the organisation's own Gmail account
 * (Email Settings credentials, decrypted server-side). Missing settings or a
 * client without email must surface as honest, distinct errors — and the
 * crypto helpers must round-trip exactly what the mobile app mints.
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

const mockClientFindById = jest.fn();
jest.mock('../../models/Client', () => ({
  findById: (...args) => mockClientFindById(...args),
}));

const mockOrgFindById = jest.fn();
jest.mock('../../models/Organization', () => ({
  findById: (...args) => mockOrgFindById(...args),
}));

const mockSendOrgMail = jest.fn();
jest.mock('../../services/orgMailService', () => ({
  sendOrgMail: (...args) => mockSendOrgMail(...args),
}));

const silQuoteService = require('../../services/silQuoteService');
// orgMailService is mocked above for the send path; pull the real crypto
// helpers through requireActual so the envelope tests exercise production code.
const { decryptAppPassword } = jest.requireActual(
  '../../services/orgMailService',
);
const { wrap, unwrap } = require('../../utils/invoicingKeyWrap');

const ORG = '507f1f77bcf86cd799439011';
const QUOTE_ID = '507f1f77bcf86cd799439012';
const CLIENT_ID = '507f1f77bcf86cd799439013';

function quoteDoc() {
  return {
    _id: QUOTE_ID,
    clientId: CLIENT_ID,
    organizationId: ORG,
    status: 'sent',
    lines: [
      {
        supportNumber: '01_002_0107_1_1',
        supportName: 'Assistance - Daily Activities',
        hoursPerWeek: 7,
        unitPrice: 60,
      },
    ],
    totals: { weeklyAmount: 420 },
  };
}

describe('silQuoteService.emailQuoteToClient', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockOrgFindById.mockResolvedValue({ name: 'QA Provider' });
  });

  test('sends through the org mail account with the client address', async () => {
    mockQuoteFindOne.mockResolvedValue(quoteDoc());
    mockClientFindById.mockResolvedValue({
      clientEmail: 'participant@example.com',
    });
    mockSendOrgMail.mockResolvedValue(true);

    const result = await silQuoteService.emailQuoteToClient(
      ORG,
      QUOTE_ID,
      'admin@example.com',
    );

    expect(result).toEqual({ to: 'participant@example.com' });
    expect(mockSendOrgMail).toHaveBeenCalledTimes(1);
    const args = mockSendOrgMail.mock.calls[0][0];
    expect(args.organizationId).toBe(ORG);
    expect(args.userEmail).toBe('admin@example.com');
    expect(args.to).toBe('participant@example.com');
    expect(args.subject).toContain('SIL quote');
    expect(args.html).toContain('01_002_0107_1_1');
    expect(args.html).toContain('client portal');
  });

  test('throws NOT_FOUND for an unknown quote', async () => {
    mockQuoteFindOne.mockResolvedValue(null);
    await expect(
      silQuoteService.emailQuoteToClient(ORG, QUOTE_ID, 'a@b.com'),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(mockSendOrgMail).not.toHaveBeenCalled();
  });

  test('throws CLIENT_EMAIL_MISSING when the client has no email', async () => {
    mockQuoteFindOne.mockResolvedValue(quoteDoc());
    mockClientFindById.mockResolvedValue({ clientEmail: '' });
    await expect(
      silQuoteService.emailQuoteToClient(ORG, QUOTE_ID, 'a@b.com'),
    ).rejects.toMatchObject({ code: 'CLIENT_EMAIL_MISSING' });
    expect(mockSendOrgMail).not.toHaveBeenCalled();
  });

  test('propagates EMAIL_SETTINGS_MISSING when no Gmail account is configured', async () => {
    mockQuoteFindOne.mockResolvedValue(quoteDoc());
    mockClientFindById.mockResolvedValue({
      clientEmail: 'participant@example.com',
    });
    const err = new Error('Email Settings not configured for this organisation');
    err.code = 'EMAIL_SETTINGS_MISSING';
    mockSendOrgMail.mockRejectedValue(err);

    await expect(
      silQuoteService.emailQuoteToClient(ORG, QUOTE_ID, 'a@b.com'),
    ).rejects.toMatchObject({ code: 'EMAIL_SETTINGS_MISSING' });
  });
});

describe('org mail crypto helpers', () => {
  test('wrap/unwrap round-trips and rejects garbage', () => {
    const raw = 'client-secret-abc123';
    const wrapped = wrap(raw);
    expect(wrapped.startsWith('w2:')).toBe(true);
    expect(unwrap(wrapped)).toBe(raw);
    expect(unwrap('w2:not-a-real-envelope')).toBe('');
    expect(unwrap('')).toBe('');
    // Legacy plaintext values pass through untouched.
    expect(unwrap('plain-old-key')).toBe('plain-old-key');
  });

  test('decryptAppPassword reads the v2 ChaCha20-Poly1305 envelope', () => {
    const crypto = require('crypto');
    const secret = 'client-secret-abc123';
    const key = crypto.createHash('sha256').update(secret).digest();
    const pt = 'AppPass!2026';

    // Envelope shape the mobile app mints: nonce(12) || ct || mac(16).
    // Node keeps the poly1305 tag out of final() — getAuthTag() supplies it.
    const nonce = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('chacha20-poly1305', key, nonce);
    const ct = Buffer.concat([cipher.update(pt), cipher.final()]);
    const tag = cipher.getAuthTag();
    const envelope = Buffer.concat([nonce, ct, tag]);

    expect(
      decryptAppPassword('v2:' + envelope.toString('base64url'), secret),
    ).toBe(pt);
    // Tampered ciphertext fails auth instead of returning garbage.
    const bad = Buffer.from(envelope);
    bad[bad.length - 1] ^= 0xff;
    expect(
      decryptAppPassword('v2:' + bad.toString('base64url'), secret),
    ).toBe('');
    // Wrong key fails auth.
    expect(
      decryptAppPassword('v2:' + envelope.toString('base64url'), 'wrong'),
    ).toBe('');
  });

  test('decryptAppPassword reads the legacy zero-IV ChaCha20 blob', () => {
    const crypto = require('crypto');
    const secret = 'legacy-secret';
    const key = crypto.createHash('sha256').update(secret).digest();
    const cipher = crypto.createCipheriv('chacha20', key, Buffer.alloc(16, 0));
    const hex = Buffer.concat([cipher.update('OldAppPass'), cipher.final()]).toString('hex');
    expect(decryptAppPassword(hex, secret)).toBe('OldAppPass');
    // Legacy ChaCha20 carries no MAC: a wrong key yields garbage, not ''.
    expect(decryptAppPassword(hex, 'wrong')).not.toBe('OldAppPass');
  });
});