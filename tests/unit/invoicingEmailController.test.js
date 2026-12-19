/**
 * Invoicing email setup endpoints: detail add/re-configure, key save, and the
 * gate check used by the app's invoice workflows.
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
const mockDetailCreate = jest.fn();
const mockDetailUpdateOne = jest.fn();
jest.mock('../../models/InvoicingEmailDetail', () => ({
  findOne: (...args) => mockDetailFindOne(...args),
  create: (...args) => mockDetailCreate(...args),
  updateOne: (...args) => mockDetailUpdateOne(...args),
}));

const mockKeyFindOne = jest.fn();
const mockKeyFindOneAndUpdate = jest.fn();
jest.mock('../../models/InvoicingEmailKey', () => ({
  findOne: (...args) => mockKeyFindOne(...args),
  findOneAndUpdate: (...args) => mockKeyFindOneAndUpdate(...args),
}));

const mockStartWorkflow = jest.fn();
jest.mock('../../core/TemporalManager', () => ({
  startWorkflow: (...args) => mockStartWorkflow(...args),
}));

const mockResolveOrgMail = jest.fn();
jest.mock('../../services/orgMailService', () => ({
  resolveOrgMailCredentials: (...args) => mockResolveOrgMail(...args),
}));

const controller = require('../../controllers/invoicingEmailController');

function mockRes() {
  const res = {};
  res.status = jest.fn().mockReturnValue(res);
  res.json = jest.fn().mockReturnValue(res);
  return res;
}

const leanChain = (value) => ({ lean: async () => value });

describe('invoicingEmailController.addUpdateInvoicingEmailDetail', () => {
  beforeEach(() => jest.clearAllMocks());

  test('creates details for a new org mailbox', async () => {
    mockDetailFindOne.mockReturnValue(leanChain(null));
    mockDetailCreate.mockResolvedValue({});
    const res = mockRes();
    await controller.addUpdateInvoicingEmailDetail(
      {
        organizationContext: { organizationId: 'org1' },
        body: {
          userEmail: 'Admin@Example.com',
          invoicingBusinessName: 'Care Co',
          email: 'Care.Co@Gmail.com',
          encryptedPassword: 'v2:abc',
        },
      },
      res,
    );
    expect(mockDetailCreate).toHaveBeenCalledWith({
      userEmail: 'admin@example.com',
      organizationId: 'org1',
      invoicingBusinessName: 'Care Co',
      email: 'care.co@gmail.com',
      encryptedPassword: 'v2:abc',
      isActive: true,
    });
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ success: true }),
    );
  });

  test('re-configures existing details instead of returning a dead-end 409', async () => {
    mockDetailFindOne.mockReturnValue(leanChain({ _id: 'd1' }));
    mockDetailUpdateOne.mockResolvedValue({ modifiedCount: 1 });
    const res = mockRes();
    await controller.addUpdateInvoicingEmailDetail(
      {
        organizationContext: { organizationId: 'org1' },
        body: {
          userEmail: 'admin@example.com',
          invoicingBusinessName: 'Care Co',
          email: 'new.mailbox@gmail.com',
          encryptedPassword: 'v2:new',
        },
      },
      res,
    );
    expect(mockDetailUpdateOne).toHaveBeenCalledWith(
      { _id: 'd1' },
      {
        $set: expect.objectContaining({
          email: 'new.mailbox@gmail.com',
          encryptedPassword: 'v2:new',
          isActive: true,
        }),
      },
    );
    expect(mockDetailCreate).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ success: true }),
    );
  });

  test('rejects missing organization context', async () => {
    const res = mockRes();
    await controller.addUpdateInvoicingEmailDetail(
      {
        body: {
          userEmail: 'a@b.co',
          email: 'c@d.co',
          encryptedPassword: 'v2:x',
        },
      },
      res,
    );
    expect(res.status).toHaveBeenCalledWith(400);
  });
});

describe('invoicingEmailController.setInvoicingEmailDetailKey', () => {
  beforeEach(() => jest.clearAllMocks());

  test('requires an existing detail row so key-only setups cannot pass the gate', async () => {
    mockDetailFindOne.mockReturnValue(leanChain(null));
    const res = mockRes();
    await controller.setInvoicingEmailDetailKey(
      {
        organizationContext: { organizationId: 'org1' },
        body: {
          userEmail: 'admin@example.com',
          invoicingBusinessKey: 'secret',
        },
      },
      res,
    );
    expect(res.status).toHaveBeenCalledWith(409);
    expect(mockKeyFindOneAndUpdate).not.toHaveBeenCalled();
  });

  test('wraps and upserts the key when details exist', async () => {
    mockDetailFindOne.mockReturnValue(leanChain({ _id: 'd1' }));
    mockKeyFindOneAndUpdate.mockResolvedValue({});
    const res = mockRes();
    await controller.setInvoicingEmailDetailKey(
      {
        organizationContext: { organizationId: 'org1' },
        body: {
          userEmail: 'admin@example.com',
          invoicingBusinessKey: 'secret',
        },
      },
      res,
    );
    expect(mockKeyFindOneAndUpdate).toHaveBeenCalledWith(
      { userEmail: 'admin@example.com', organizationId: 'org1' },
      {
        $set: expect.objectContaining({
          userEmail: 'admin@example.com',
          organizationId: 'org1',
          invoicingBusinessKey: expect.stringMatching(/^w2:/),
        }),
      },
      expect.objectContaining({ upsert: true, new: true }),
    );
    expect(res.status).toHaveBeenCalledWith(200);
  });
});

describe('invoicingEmailController.checkInvoicingEmailKey', () => {
  beforeEach(() => jest.clearAllMocks());

  test('reports found only when both detail and key exist', async () => {
    mockKeyFindOne.mockReturnValue(leanChain({ invoicingBusinessKey: 'w2:x' }));
    mockDetailFindOne.mockReturnValue(leanChain({ _id: 'd1' }));
    const res = mockRes();
    await controller.checkInvoicingEmailKey(
      {
        organizationContext: { organizationId: 'org1' },
        query: { email: 'admin@example.com' },
      },
      res,
    );
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'Invoicing email key found', hasKey: true }),
    );
  });

  test('reports missing when the key exists but details were never saved', async () => {
    mockKeyFindOne.mockReturnValue(leanChain({ invoicingBusinessKey: 'w2:x' }));
    mockDetailFindOne.mockReturnValue(leanChain(null));
    const res = mockRes();
    await controller.checkInvoicingEmailKey(
      {
        organizationContext: { organizationId: 'org1' },
        query: { email: 'admin@example.com' },
      },
      res,
    );
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'No invoicing email key found' }),
    );
  });
});

describe('invoicingEmailController.sendInvoiceEmail', () => {
  const pdfBase64 = Buffer.from('%PDF-1.4 fake').toString('base64');
  const originalEnv = { ...process.env };

  beforeEach(() => {
    jest.clearAllMocks();
    mockResolveOrgMail.mockResolvedValue(null);
    mockStartWorkflow.mockResolvedValue(undefined);
    delete process.env.SMTP_ADMIN_EMAIL;
    delete process.env.SMTP_PASSWORD;
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  test('returns 409 EMAIL_SETTINGS_MISSING when neither org nor server SMTP is configured', async () => {
    const res = mockRes();
    await controller.sendInvoiceEmail(
      {
        organizationContext: { organizationId: 'org1' },
        user: { email: 'admin@example.com' },
        body: {
          recipientEmail: 'client@example.com',
          subject: 'Invoice',
          pdfBase64,
          fileName: 'invoice.pdf',
        },
      },
      res,
    );
    expect(res.status).toHaveBeenCalledWith(409);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ success: false, code: 'EMAIL_SETTINGS_MISSING' }),
    );
    expect(mockStartWorkflow).not.toHaveBeenCalled();
  });

  test('enqueues delivery with the organisation mailbox context (no secrets in workflow args)', async () => {
    mockResolveOrgMail.mockResolvedValue({
      email: 'org.mailbox@gmail.com',
      password: 'app-password',
    });
    const res = mockRes();
    await controller.sendInvoiceEmail(
      {
        organizationContext: { organizationId: 'org1' },
        user: { email: 'admin@example.com' },
        body: {
          userEmail: 'admin@example.com',
          recipientEmail: 'client@example.com',
          subject: 'Invoice',
          pdfBase64,
          fileName: 'invoice.pdf',
        },
      },
      res,
    );
    expect(mockResolveOrgMail).toHaveBeenCalledWith({
      organizationId: 'org1',
      userEmail: 'admin@example.com',
    });
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ success: true }),
    );
    expect(mockStartWorkflow).toHaveBeenCalledTimes(1);
    const [name, opts] = mockStartWorkflow.mock.calls[0];
    expect(name).toBe('SendInvoiceEmailWorkflow');
    const args = opts.args[0];
    expect(args).toMatchObject({
      organizationId: 'org1',
      userEmail: 'admin@example.com',
      to: 'client@example.com',
    });
    expect(JSON.stringify(args)).not.toContain('app-password');
    expect(res.status).toHaveBeenCalledWith(200);
  });

  test('works when passed unbound as an Express route handler', async () => {
    mockResolveOrgMail.mockResolvedValue({
      email: 'org.mailbox@gmail.com',
      password: 'app-password',
    });
    const res = mockRes();
    const handler = controller.sendInvoiceEmail;
    await handler(
      {
        organizationContext: { organizationId: 'org1' },
        user: { email: 'admin@example.com' },
        body: {
          userEmail: 'admin@example.com',
          recipientEmail: 'client@example.com',
          subject: 'Invoice',
          pdfBase64,
          fileName: 'invoice.pdf',
        },
      },
      res,
    );
    expect(res.status).toHaveBeenCalledWith(200);
    expect(mockStartWorkflow).toHaveBeenCalledTimes(1);
  });

  test('rejects a missing PDF payload', async () => {
    mockResolveOrgMail.mockResolvedValue({ email: 'a@gmail.com', password: 'x' });
    const res = mockRes();
    await controller.sendInvoiceEmail(
      {
        organizationContext: { organizationId: 'org1' },
        user: { email: 'admin@example.com' },
        body: { recipientEmail: 'client@example.com', pdfBase64: '' },
      },
      res,
    );
    expect(res.status).toHaveBeenCalledWith(400);
    expect(mockStartWorkflow).not.toHaveBeenCalled();
  });
});
