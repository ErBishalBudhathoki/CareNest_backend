/**
 * POST /api/documents/send controller: organization context, payload
 * forwarding, and error status mapping.
 */

jest.mock('../../config/logger', () => ({
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  security: jest.fn(),
  business: jest.fn(),
  debug: jest.fn(),
}));

const mockSendDocument = jest.fn();
jest.mock('../../services/documentSendService', () => ({
  sendDocument: (...args) => mockSendDocument(...args),
}));

const documentController = require('../../controllers/documentController');

function mockRes() {
  const res = {};
  res.status = jest.fn().mockReturnValue(res);
  res.json = jest.fn().mockReturnValue(res);
  return res;
}

describe('documentController.sendDocument', () => {
  beforeEach(() => jest.clearAllMocks());

  test('forwards the organization from the auth context and the document payload', async () => {
    mockSendDocument.mockResolvedValue({
      success: true,
      data: { sentTo: 'client@example.com' },
      message: 'Sent to client@example.com',
    });
    const res = mockRes();
    await documentController.sendDocument(
      {
        organizationContext: { organizationId: 'org-ctx' },
        user: { email: 'admin@example.com' },
        body: {
          organizationId: 'org-body',
          type: 'invoice',
          documentId: 'inv1',
          recipientEmail: 'client@example.com',
          message: 'Hi',
          pdfBase64: 'JVBERi0=',
        },
      },
      res,
    );
    expect(mockSendDocument).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: 'org-ctx',
        userEmail: 'admin@example.com',
        type: 'invoice',
        documentId: 'inv1',
        recipientEmail: 'client@example.com',
        message: 'Hi',
        pdfBase64: 'JVBERi0=',
      }),
    );
    expect(res.status).toHaveBeenCalledWith(200);
  });

  test('maps service failures to their status code', async () => {
    mockSendDocument.mockResolvedValue({
      success: false,
      statusCode: 409,
      errorCode: 'EMAIL_SETTINGS_MISSING',
      error: 'Email Settings are not configured',
    });
    const res = mockRes();
    await documentController.sendDocument(
      {
        organizationContext: { organizationId: 'org1' },
        user: { email: 'admin@example.com' },
        body: { type: 'payslip', documentId: 'slip1', pdfBase64: 'JVBERi0=' },
      },
      res,
    );
    expect(res.status).toHaveBeenCalledWith(409);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        success: false,
        errorCode: 'EMAIL_SETTINGS_MISSING',
      }),
    );
  });

  test('returns 400 when no organization context is available', async () => {
    const res = mockRes();
    await documentController.sendDocument({ user: {}, body: { type: 'invoice' } }, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(mockSendDocument).not.toHaveBeenCalled();
  });

  test('is bound for use as an unbound Express handler', async () => {
    mockSendDocument.mockResolvedValue({ success: true, data: {} });
    const res = mockRes();
    const handler = documentController.sendDocument;
    await handler(
      {
        organizationContext: { organizationId: 'org1' },
        user: { email: 'admin@example.com' },
        body: { type: 'generic', subject: 'x', recipientEmail: 'a@b.co' },
      },
      res,
    );
    expect(res.status).toHaveBeenCalledWith(200);
  });
});

describe('document routes', () => {
  test('registers POST /send', () => {
    const router = require('../../routes/documentRoutes');
    const stack = router.stack
      .filter((layer) => layer.route)
      .map((layer) => `${Object.keys(layer.route.methods).join(',')} ${layer.route.path}`);
    expect(stack).toContain('post /send');
  });
});
