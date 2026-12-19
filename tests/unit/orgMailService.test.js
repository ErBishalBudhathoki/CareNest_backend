/**
 * orgMailService credential resolution: decrypts the org's stored app password
 * and strips Gmail's display whitespace ("abcd efgh ijkl mnop").
 */

jest.mock('../../config/logger', () => ({
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  security: jest.fn(),
  business: jest.fn(),
  debug: jest.fn(),
}));

const mockDetailFindOne = jest.fn();
jest.mock('../../models/InvoicingEmailDetail', () => ({
  findOne: (...args) => mockDetailFindOne(...args),
}));

const mockKeyFindOne = jest.fn();
jest.mock('../../models/InvoicingEmailKey', () => ({
  findOne: (...args) => mockKeyFindOne(...args),
}));

const crypto = require('crypto');
const { wrap } = require('../../utils/invoicingKeyWrap');
const orgMailService = require('../../services/orgMailService');

function encryptV2(password, clientSecret) {
  const key = crypto.createHash('sha256').update(clientSecret, 'utf8').digest();
  const nonce = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('chacha20-poly1305', key, nonce);
  const ct = Buffer.concat([cipher.update(password, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return 'v2:' + Buffer.concat([nonce, ct, tag]).toString('base64url');
}

const lean = (value) => ({ lean: async () => value });

describe('orgMailService.resolveOrgMailCredentials', () => {
  beforeEach(() => jest.clearAllMocks());

  test('decrypts the stored app password and strips whitespace', async () => {
    const secret = crypto.randomBytes(32).toString('base64url');
    const stored = encryptV2('abcd efgh ijkl mnop', secret);
    mockDetailFindOne.mockReturnValue(
      lean({
        email: 'org.mailbox@gmail.com',
        encryptedPassword: stored,
      }),
    );
    mockKeyFindOne.mockReturnValue(lean({ invoicingBusinessKey: wrap(secret) }));

    const creds = await orgMailService.resolveOrgMailCredentials({
      organizationId: 'org1',
      userEmail: 'admin@example.com',
    });
    expect(creds).toEqual({
      email: 'org.mailbox@gmail.com',
      password: 'abcdefghijklmnop',
    });
  });

  test('keeps a password without spaces unchanged', async () => {
    const secret = crypto.randomBytes(32).toString('base64url');
    mockDetailFindOne.mockReturnValue(
      lean({
        email: 'org.mailbox@gmail.com',
        encryptedPassword: encryptV2('abcdefghijklmnop', secret),
      }),
    );
    mockKeyFindOne.mockReturnValue(lean({ invoicingBusinessKey: wrap(secret) }));
    const creds = await orgMailService.resolveOrgMailCredentials({
      organizationId: 'org1',
      userEmail: 'admin@example.com',
    });
    expect(creds.password).toBe('abcdefghijklmnop');
  });

  test('returns null when details or key are missing', async () => {
    mockDetailFindOne.mockReturnValue(lean(null));
    mockKeyFindOne.mockReturnValue(lean(null));
    const creds = await orgMailService.resolveOrgMailCredentials({
      organizationId: 'org1',
      userEmail: 'admin@example.com',
    });
    expect(creds).toBeNull();
  });

  test('returns null when the ciphertext cannot be decrypted', async () => {
    const secret = crypto.randomBytes(32).toString('base64url');
    mockDetailFindOne.mockReturnValue(
      lean({ email: 'org.mailbox@gmail.com', encryptedPassword: 'v2:not-valid' }),
    );
    mockKeyFindOne.mockReturnValue(lean({ invoicingBusinessKey: wrap(secret) }));
    const creds = await orgMailService.resolveOrgMailCredentials({
      organizationId: 'org1',
      userEmail: 'admin@example.com',
    });
    expect(creds).toBeNull();
  });
});

