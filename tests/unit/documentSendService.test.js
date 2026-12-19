/**
 * Unified document send: recipient resolution, attachments, transport,
 * dedupe, audit stamps, and honest failure mapping.
 */

jest.mock('../../config/logger', () => ({
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  security: jest.fn(),
  business: jest.fn(),
  debug: jest.fn(),
}));

const mockInvoiceFindOne = jest.fn();
const mockInvoiceUpdateOne = jest.fn().mockResolvedValue({ modifiedCount: 1 });
jest.mock('../../models/Invoice', () => ({
  Invoice: {
    findOne: (...args) => mockInvoiceFindOne(...args),
    updateOne: (...args) => mockInvoiceUpdateOne(...args),
  },
}));

const mockClientFindOne = jest.fn();
jest.mock('../../models/Client', () => ({
  findOne: (...args) => mockClientFindOne(...args),
}));

const mockOrgFindById = jest.fn();
jest.mock('../../models/Organization', () => ({
  findById: (...args) => mockOrgFindById(...args),
}));

const mockPayslipFindOne = jest.fn();
const mockPayslipUpdateOne = jest.fn().mockResolvedValue({ modifiedCount: 1 });
jest.mock('../../models/Payslip', () => ({
  findOne: (...args) => mockPayslipFindOne(...args),
  updateOne: (...args) => mockPayslipUpdateOne(...args),
}));

const mockPayrollExportFindOne = jest.fn();
jest.mock('../../models/PayrollExport', () => ({
  findOne: (...args) => mockPayrollExportFindOne(...args),
}));

const mockClaimBatchFindOne = jest.fn();
jest.mock('../../models/ClaimBatch', () => ({
  findOne: (...args) => mockClaimBatchFindOne(...args),
}));

const mockSendOrgMail = jest.fn();
jest.mock('../../services/orgMailService', () => ({
  sendOrgMail: (...args) => mockSendOrgMail(...args),
}));

const mockClaim = jest.fn();
const mockMarkSent = jest.fn().mockResolvedValue(undefined);
const mockRelease = jest.fn().mockResolvedValue(undefined);
jest.mock('../../services/invoiceEmailDeliveryLog', () => ({
  claim: (...args) => mockClaim(...args),
  markSent: (...args) => mockMarkSent(...args),
  release: (...args) => mockRelease(...args),
}));

const mockResolveBillingRecipient = jest.fn();
jest.mock('../../services/billingRoutingService', () => ({
  resolveBillingRecipient: (...args) => mockResolveBillingRecipient(...args),
}));

const mockGetInvoicePdf = jest.fn();
jest.mock('../../services/invoiceManagementService', () => ({
  InvoiceManagementService: {
    getInvoicePdf: (...args) => mockGetInvoicePdf(...args),
  },
}));

const documentSendService = require('../../services/documentSendService');

const PDF_BASE64 = Buffer.from('%PDF-1.4 fake invoice').toString('base64');
const lean = (value) => ({ lean: async () => value, select: () => lean(value) });

const invoiceDoc = {
  _id: 'inv1',
  organizationId: 'org1',
  invoiceNumber: 'INV-1001',
  clientId: 'c1',
  clientEmail: 'client@example.com',
  clientName: 'Ada Nguyen',
  financialSummary: { totalAmount: 805, subtotal: 805, dueDate: new Date('2027-01-15T00:00:00Z') },
  metadata: { servicePeriod: { from: new Date('2026-12-14T00:00:00Z'), to: new Date('2026-12-27T00:00:00Z') } },
  billing: { fundingType: 'plan_managed', recipientType: 'plan_manager', recipientDetails: { email: '' } },
  workflow: { status: 'generated' },
};

describe('documentSendService.sendDocument', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockOrgFindById.mockReturnValue(lean({ name: 'Care Co', tradingName: '' }));
    mockInvoiceFindOne.mockReturnValue(lean(invoiceDoc));
    mockClientFindOne.mockReturnValue(
      lean({
        clientEmail: 'client@example.com',
        clientFirstName: 'Ada',
        clientLastName: 'Nguyen',
        fundingType: 'plan_managed',
      }),
    );
    mockResolveBillingRecipient.mockResolvedValue({
      type: 'plan_manager',
      name: 'MyPlan Manager',
      email: 'accounts@myplan.com.au',
    });
    mockGetInvoicePdf.mockResolvedValue({ success: false });
    mockClaim.mockResolvedValue({ deduped: false, durable: true });
    mockSendOrgMail.mockResolvedValue({ success: true, messageId: '<mid@test>' });
  });

  test('invoice: resolves the plan-manager recipient and attaches the PDF with context', async () => {
    const result = await documentSendService.sendDocument({
      organizationId: 'org1',
      userEmail: 'admin@example.com',
      type: 'invoice',
      documentId: 'inv1',
      pdfBase64: PDF_BASE64,
      message: 'Please process by Friday.',
    });

    expect(result.success).toBe(true);
    expect(result.data.sentTo).toBe('accounts@myplan.com.au');
    expect(result.data.fileName).toBe('invoice_INV-1001.pdf');
    expect(mockSendOrgMail).toHaveBeenCalledTimes(1);
    const mail = mockSendOrgMail.mock.calls[0][0];
    expect(mail).toMatchObject({
      organizationId: 'org1',
      to: 'accounts@myplan.com.au',
      subject: 'Invoice INV-1001 for Ada Nguyen',
    });
    expect(mail.html).toContain('INV-1001');
    expect(mail.html).toContain('$805.00');
    expect(mail.html).toContain('2026-12-14 to 2026-12-27');
    expect(mail.html).toContain('Please process by Friday.');
    expect(mail.attachments).toHaveLength(1);
    expect(mail.attachments[0]).toMatchObject({
      filename: 'invoice_INV-1001.pdf',
      contentType: 'application/pdf',
    });
    expect(mail.attachments[0].content.toString('utf8')).toBe('%PDF-1.4 fake invoice');
    expect(mockMarkSent).toHaveBeenCalledWith(expect.any(String), '<mid@test>');
    expect(mockInvoiceUpdateOne).toHaveBeenCalledWith(
      expect.objectContaining({ _id: 'inv1' }),
      expect.objectContaining({
        $set: expect.objectContaining({
          'workflow.status': 'sent',
          'metadata.lastEmailedTo': 'accounts@myplan.com.au',
        }),
        $push: expect.objectContaining({ 'auditTrail.changeHistory': expect.any(Object) }),
      }),
    );
  });

  test('invoice: falls back to the stored PDF artifact when no local PDF is supplied', async () => {
    mockGetInvoicePdf.mockResolvedValue({ success: true, data: { pdfData: PDF_BASE64 } });
    const result = await documentSendService.sendDocument({
      organizationId: 'org1',
      userEmail: 'admin@example.com',
      type: 'invoice',
      documentId: 'inv1',
    });
    expect(result.success).toBe(true);
    expect(mockGetInvoicePdf).toHaveBeenCalledWith('inv1', 'org1');
    expect(mockSendOrgMail).toHaveBeenCalledTimes(1);
  });

  test('invoice: explicit recipient override wins and is validated', async () => {
    const ok = await documentSendService.sendDocument({
      organizationId: 'org1',
      userEmail: 'admin@example.com',
      type: 'invoice',
      documentId: 'inv1',
      recipientEmail: 'Billing@Client.com',
      pdfBase64: PDF_BASE64,
    });
    expect(ok.success).toBe(true);
    expect(ok.data.sentTo).toBe('billing@client.com');
    expect(mockResolveBillingRecipient).not.toHaveBeenCalled();

    const bad = await documentSendService.sendDocument({
      organizationId: 'org1',
      userEmail: 'admin@example.com',
      type: 'invoice',
      documentId: 'inv1',
      recipientEmail: 'not-an-email',
      pdfBase64: PDF_BASE64,
    });
    expect(bad).toMatchObject({ success: false, statusCode: 400, errorCode: 'INVALID_RECIPIENT' });
    expect(mockSendOrgMail).toHaveBeenCalledTimes(1);
  });

  test('invoice: missing recipient is rejected rather than silently emailed to admin', async () => {
    mockInvoiceFindOne.mockReturnValue(lean({ ...invoiceDoc, clientEmail: '', clientName: '' }));
    mockClientFindOne.mockReturnValue(lean(null));
    const result = await documentSendService.sendDocument({
      organizationId: 'org1',
      userEmail: 'admin@example.com',
      type: 'invoice',
      documentId: 'inv1',
      pdfBase64: PDF_BASE64,
    });
    expect(result).toMatchObject({ success: false, statusCode: 400, errorCode: 'RECIPIENT_REQUIRED' });
    expect(mockSendOrgMail).not.toHaveBeenCalled();
  });

  test('invoice: cross-org or deleted invoice is not found', async () => {
    mockInvoiceFindOne.mockReturnValue(lean(null));
    const result = await documentSendService.sendDocument({
      organizationId: 'org2',
      userEmail: 'admin@example.com',
      type: 'invoice',
      documentId: 'inv1',
      pdfBase64: PDF_BASE64,
    });
    expect(result).toMatchObject({ success: false, statusCode: 404, errorCode: 'DOCUMENT_NOT_FOUND' });
  });

  test('invoice: missing PDF gives ATTACHMENT_REQUIRED', async () => {
    const result = await documentSendService.sendDocument({
      organizationId: 'org1',
      userEmail: 'admin@example.com',
      type: 'invoice',
      documentId: 'inv1',
    });
    expect(result).toMatchObject({ success: false, statusCode: 422, errorCode: 'ATTACHMENT_REQUIRED' });
  });

  test('EMAIL_SETTINGS_MISSING maps to 409 and releases the delivery claim', async () => {
    const err = new Error('Email Settings not configured for this organisation');
    err.code = 'EMAIL_SETTINGS_MISSING';
    mockSendOrgMail.mockRejectedValue(err);
    const result = await documentSendService.sendDocument({
      organizationId: 'org1',
      userEmail: 'admin@example.com',
      type: 'invoice',
      documentId: 'inv1',
      pdfBase64: PDF_BASE64,
    });
    expect(result).toMatchObject({ success: false, statusCode: 409, errorCode: 'EMAIL_SETTINGS_MISSING' });
    expect(mockRelease).toHaveBeenCalledTimes(1);
    expect(mockMarkSent).not.toHaveBeenCalled();
    expect(mockInvoiceUpdateOne).not.toHaveBeenCalled();
  });

  test('SMTP failure maps to 502, releases the claim and does not stamp the invoice', async () => {
    mockSendOrgMail.mockRejectedValue(new Error('Invalid login: 535 BadCredentials'));
    const result = await documentSendService.sendDocument({
      organizationId: 'org1',
      userEmail: 'admin@example.com',
      type: 'invoice',
      documentId: 'inv1',
      pdfBase64: PDF_BASE64,
    });
    expect(result).toMatchObject({ success: false, statusCode: 502, errorCode: 'EMAIL_SEND_FAILED' });
    expect(result.error).toContain('535 BadCredentials');
    expect(mockRelease).toHaveBeenCalledTimes(1);
    expect(mockInvoiceUpdateOne).not.toHaveBeenCalled();
  });

  test('duplicate delivery is reported without sending again', async () => {
    mockClaim.mockResolvedValue({ deduped: true, durable: true, messageId: '<original@test>' });
    const result = await documentSendService.sendDocument({
      organizationId: 'org1',
      userEmail: 'admin@example.com',
      type: 'invoice',
      documentId: 'inv1',
      pdfBase64: PDF_BASE64,
    });
    expect(result.success).toBe(true);
    expect(result.data.duplicate).toBe(true);
    expect(result.data.messageId).toBe('<original@test>');
    expect(mockSendOrgMail).not.toHaveBeenCalled();
    expect(mockInvoiceUpdateOne).not.toHaveBeenCalled();
  });

  test('attachment size limit and extension checks', async () => {
    const big = Buffer.alloc(documentSendService.MAX_ATTACHMENT_BYTES + 10, 1).toString('base64');
    const tooBig = await documentSendService.sendDocument({
      organizationId: 'org1',
      userEmail: 'admin@example.com',
      type: 'invoice',
      documentId: 'inv1',
      pdfBase64: big,
    });
    expect(tooBig).toMatchObject({ success: false, statusCode: 413, errorCode: 'ATTACHMENT_TOO_LARGE' });

    const badExt = await documentSendService.sendDocument({
      organizationId: 'org1',
      userEmail: 'admin@example.com',
      type: 'invoice',
      documentId: 'inv1',
      pdfBase64: PDF_BASE64,
      fileName: 'payload.exe',
    });
    expect(badExt).toMatchObject({ success: false, statusCode: 400, errorCode: 'UNSUPPORTED_ATTACHMENT' });
    expect(mockSendOrgMail).not.toHaveBeenCalled();
  });

  test('payslip: emails the employee and stamps delivery', async () => {
    mockPayslipFindOne.mockReturnValue(
      lean({
        _id: 'slip1',
        organizationId: 'org1',
        employeeEmail: 'grace@example.com',
        firstName: 'Grace',
        lastName: 'Hopper',
        periodStart: new Date('2026-12-14T00:00:00Z'),
        periodEnd: new Date('2026-12-27T00:00:00Z'),
        payDate: new Date('2026-12-31T00:00:00Z'),
        periodKey: '2026-12-14_2026-12-27',
        grossPay: 1300,
        paygTax: 150,
        netPay: 1150,
      }),
    );
    const result = await documentSendService.sendDocument({
      organizationId: 'org1',
      userEmail: 'admin@example.com',
      type: 'payslip',
      documentId: 'slip1',
      pdfBase64: PDF_BASE64,
    });
    expect(result.success).toBe(true);
    expect(result.data.sentTo).toBe('grace@example.com');
    expect(result.data.fileName).toBe('payslip_2026-12-14_2026-12-27.pdf');
    const mail = mockSendOrgMail.mock.calls[0][0];
    expect(mail.subject).toContain('Payslip 2026-12-14 to 2026-12-27');
    expect(mail.html).toContain('$1,150.00');
    expect(mockPayslipUpdateOne).toHaveBeenCalledWith(
      { _id: 'slip1', organizationId: 'org1' },
      expect.objectContaining({
        $set: expect.objectContaining({ 'delivery.lastSentTo': 'grace@example.com' }),
        $inc: { 'delivery.sentCount': 1 },
      }),
    );
  });

  test('payslip: requires the client-rendered PDF', async () => {
    mockPayslipFindOne.mockReturnValue(
      lean({ _id: 'slip1', organizationId: 'org1', employeeEmail: 'grace@example.com' }),
    );
    const result = await documentSendService.sendDocument({
      organizationId: 'org1',
      userEmail: 'admin@example.com',
      type: 'payslip',
      documentId: 'slip1',
    });
    expect(result).toMatchObject({ success: false, statusCode: 422, errorCode: 'ATTACHMENT_REQUIRED' });
  });

  test('payroll export: attaches the stored CSV and defaults to the acting admin', async () => {
    mockPayrollExportFindOne.mockReturnValue(
      lean({
        _id: 'exp1',
        organizationId: 'org1',
        filename: 'payroll_export_2026-12-14_2026-12-27_standard.csv',
        format: 'standard',
        periodStart: '2026-12-14',
        periodEnd: '2026-12-27',
        payFrequency: 'fortnightly',
        payDate: '2026-12-27',
        summary: { employees: 3, totalGrossPay: 5747, totalNetPay: 4930 },
        csv: 'Employee,Gross\nGrace,1300\n',
      }),
    );
    const result = await documentSendService.sendDocument({
      organizationId: 'org1',
      userEmail: 'admin@example.com',
      type: 'payroll_export',
      documentId: 'exp1',
    });
    expect(result.success).toBe(true);
    expect(result.data.sentTo).toBe('admin@example.com');
    expect(result.data.fileName).toBe('payroll_export_2026-12-14_2026-12-27_standard.csv');
    const mail = mockSendOrgMail.mock.calls[0][0];
    expect(mail.attachments[0].contentType).toBe('text/csv');
    expect(mail.attachments[0].content.toString('utf8')).toContain('Grace,1300');
    expect(mail.html).toContain('$5,747.00');
  });

  test('claim batch: attaches supplied CSV and defaults to the acting admin', async () => {
    mockClaimBatchFindOne.mockReturnValue(
      lean({
        _id: 'batch12345678',
        organizationId: 'org1',
        period: { from: new Date('2026-12-14T00:00:00Z'), to: new Date('2026-12-27T00:00:00Z') },
        totals: { lines: 12, amount: 7581.25 },
        registrationNumber: '93940595',
        storageProvider: 'r2',
        fileRef: 'dev/claimBatches/org1/batch12345678.csv',
      }),
    );
    const result = await documentSendService.sendDocument({
      organizationId: 'org1',
      userEmail: 'admin@example.com',
      type: 'claim_batch',
      documentId: 'batch12345678',
      csvContent: 'RegistrationNumber,NDISNumber\n93940595,430123456\n',
    });
    expect(result.success).toBe(true);
    expect(result.data.sentTo).toBe('admin@example.com');
    expect(result.data.fileName).toBe('claim_batch_12345678.csv');
    expect(mockSendOrgMail.mock.calls[0][0].html).toContain('$7,581.25');
  });

  test('claim batch: r2-only batch without supplied CSV gives ATTACHMENT_REQUIRED', async () => {
    mockClaimBatchFindOne.mockReturnValue(
      lean({
        _id: 'batch12345678',
        organizationId: 'org1',
        period: {},
        totals: {},
        storageProvider: 'r2',
        fileRef: 'dev/claimBatches/org1/batch12345678.csv',
      }),
    );
    const result = await documentSendService.sendDocument({
      organizationId: 'org1',
      userEmail: 'admin@example.com',
      type: 'claim_batch',
      documentId: 'batch12345678',
    });
    expect(result).toMatchObject({ success: false, statusCode: 422, errorCode: 'ATTACHMENT_REQUIRED' });
  });

  test('timesheet: explicit recipient + PDF; missing recipient is rejected', async () => {
    const ok = await documentSendService.sendDocument({
      organizationId: 'org1',
      userEmail: 'admin@example.com',
      type: 'timesheet',
      recipientEmail: 'worker@example.com',
      pdfBase64: PDF_BASE64,
      meta: { employeeName: 'Roi Raker', periodStart: '2026-12-14', periodEnd: '2026-12-20', totalHours: 38 },
    });
    expect(ok.success).toBe(true);
    expect(ok.data.sentTo).toBe('worker@example.com');
    expect(mockSendOrgMail.mock.calls[0][0].subject).toContain('Timesheet 2026-12-14 to 2026-12-20');

    const missing = await documentSendService.sendDocument({
      organizationId: 'org1',
      userEmail: '',
      type: 'timesheet',
      pdfBase64: PDF_BASE64,
    });
    expect(missing).toMatchObject({ success: false, statusCode: 400, errorCode: 'RECIPIENT_REQUIRED' });
  });

  test('generic: requires subject and supports csv attachments', async () => {
    const noSubject = await documentSendService.sendDocument({
      organizationId: 'org1',
      userEmail: 'admin@example.com',
      type: 'generic',
      recipientEmail: 'client@example.com',
      contentBase64: Buffer.from('a,b\n1,2').toString('base64'),
      fileName: 'report.csv',
    });
    expect(noSubject).toMatchObject({ success: false, statusCode: 400, errorCode: 'SUBJECT_REQUIRED' });

    const ok = await documentSendService.sendDocument({
      organizationId: 'org1',
      userEmail: 'admin@example.com',
      type: 'generic',
      recipientEmail: 'client@example.com',
      subject: 'Service agreement',
      contentBase64: Buffer.from('a,b\n1,2').toString('base64'),
      fileName: 'report.csv',
      rows: [['Reference', 'AG-1']],
    });
    expect(ok.success).toBe(true);
    expect(ok.data.fileName).toBe('report.csv');
    expect(mockSendOrgMail.mock.calls[0][0].attachments[0].contentType).toBe('text/csv');
  });

  test('rejects invalid document type and missing organization', async () => {
    const badType = await documentSendService.sendDocument({
      organizationId: 'org1',
      userEmail: 'admin@example.com',
      type: 'secret',
    });
    expect(badType).toMatchObject({ success: false, statusCode: 400, errorCode: 'INVALID_DOCUMENT_TYPE' });

    const noOrg = await documentSendService.sendDocument({ type: 'invoice' });
    expect(noOrg).toMatchObject({ success: false, statusCode: 400, errorCode: 'ORGANIZATION_REQUIRED' });
  });
});
