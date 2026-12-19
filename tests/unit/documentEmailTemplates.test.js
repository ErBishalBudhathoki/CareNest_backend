/**
 * Default document email templates: one per document type, organisation-
 * agnostic (only the sending organisation's own name is injected), HTML-safe.
 */

const {
  TEMPLATES,
  renderDocumentEmail,
  escapeHtml,
} = require('../../services/documentEmailTemplates');
const { ALLOWED_TYPES } = require('../../services/documentSendService');

const sampleData = {
  invoice: {
    invoiceNumber: 'INV-1001',
    clientName: 'Ada Nguyen',
    periodText: '2026-12-14 to 2026-12-27',
    totalText: '$805.00',
    dueDateText: '2027-01-15',
    fundingLabel: 'Plan-managed',
  },
  payslip: {
    employeeName: 'Grace Hopper',
    periodText: '2026-12-14 to 2026-12-27',
    payDateText: '2026-12-31',
    grossText: '$1,300.00',
    taxText: '$150.00',
    netText: '$1,150.00',
  },
  payroll_export: {
    periodText: '2026-12-14 to 2026-12-27',
    payFrequency: 'fortnightly',
    payDate: '2026-12-31',
    format: 'standard',
    employees: 3,
    totalGrossText: '$5,747.00',
    totalNetText: '$4,930.00',
  },
  claim_batch: {
    batchLabel: '12345678',
    periodText: '2026-12-14 to 2026-12-27',
    lines: 12,
    totalText: '$7,581.25',
    registrationNumber: '93940595',
  },
  timesheet: {
    employeeName: 'Roi Raker',
    periodText: '2026-12-14 to 2026-12-20',
    totalHours: '38',
  },
  generic: {
    subject: 'Service agreement AG-1',
    intro: 'Please find the agreement attached.',
    rows: [['Reference', 'AG-1']],
  },
};

describe('documentEmailTemplates', () => {
  test('defines a default template for every allowed document type', () => {
    for (const type of ALLOWED_TYPES) {
      const template = TEMPLATES[type];
      expect(template).toBeDefined();
      const email = renderDocumentEmail({
        type,
        data: sampleData[type],
        attachmentName: 'document.pdf',
      });
      expect(email.title.trim()).not.toBe('');
      expect(email.subject.trim()).not.toBe('');
      expect(email.intro.trim()).not.toBe('');
      expect(email.html).toContain('document.pdf');
      expect(email.text).toContain('document.pdf');
    }
  });

  test('renders the document context per type', () => {
    const invoice = renderDocumentEmail({
      type: 'invoice',
      data: sampleData.invoice,
      organizationName: 'Care Co',
      attachmentName: 'invoice_INV-1001.pdf',
    });
    expect(invoice.subject).toBe('Invoice INV-1001 for Ada Nguyen');
    expect(invoice.html).toContain('INV-1001');
    expect(invoice.html).toContain('$805.00');
    expect(invoice.html).toContain('2026-12-14 to 2026-12-27');
    expect(invoice.html).toContain('Care Co');
    expect(invoice.text).toContain('Due date: 2027-01-15');

    const payslip = renderDocumentEmail({
      type: 'payslip',
      data: sampleData.payslip,
      attachmentName: 'payslip.pdf',
    });
    expect(payslip.subject).toBe('Payslip 2026-12-14 to 2026-12-27 - Grace Hopper');
    expect(payslip.html).toContain('$1,150.00');

    const payroll = renderDocumentEmail({
      type: 'payroll_export',
      data: sampleData.payroll_export,
      attachmentName: 'payroll.csv',
    });
    expect(payroll.subject).toBe('Payroll export 2026-12-14 to 2026-12-27');
    expect(payroll.html).toContain('$5,747.00');

    const claim = renderDocumentEmail({
      type: 'claim_batch',
      data: sampleData.claim_batch,
      attachmentName: 'claim.csv',
    });
    expect(claim.subject).toBe('NDIS claim batch 12345678 (2026-12-14 to 2026-12-27)');
    expect(claim.html).toContain('$7,581.25');

    const timesheet = renderDocumentEmail({
      type: 'timesheet',
      data: sampleData.timesheet,
      attachmentName: 'timesheet.pdf',
    });
    expect(timesheet.subject).toBe('Timesheet 2026-12-14 to 2026-12-20 - Roi Raker');
    expect(timesheet.html).toContain('38');

    const generic = renderDocumentEmail({
      type: 'generic',
      data: sampleData.generic,
      attachmentName: 'agreement.pdf',
    });
    expect(generic.subject).toBe('Service agreement AG-1');
    expect(generic.html).toContain('AG-1');
  });

  test('is organisation-agnostic: only the sending org name is injected', () => {
    const orgA = renderDocumentEmail({
      type: 'invoice',
      data: sampleData.invoice,
      organizationName: 'Alpha Care Pty Ltd',
      attachmentName: 'invoice.pdf',
    });
    const orgB = renderDocumentEmail({
      type: 'invoice',
      data: sampleData.invoice,
      organizationName: 'Beta Supports',
      attachmentName: 'invoice.pdf',
    });
    const noOrg = renderDocumentEmail({
      type: 'invoice',
      data: sampleData.invoice,
      attachmentName: 'invoice.pdf',
    });

    expect(orgA.html).toContain('Alpha Care Pty Ltd');
    expect(orgA.html).not.toContain('Beta Supports');
    expect(orgB.html).toContain('Beta Supports');
    expect(orgB.html).not.toContain('Alpha Care Pty Ltd');
    // Without an organisation name the template still renders a valid email
    // with no placeholder or hard-coded tenant branding.
    expect(noOrg.html).not.toContain('Alpha Care');
    expect(noOrg.html).toContain('Invoice INV-1001');
    expect(noOrg.text).not.toContain('undefined');
    expect(noOrg.html).not.toContain('undefined');
  });

  test('escapes HTML in org name, note and document fields', () => {
    const email = renderDocumentEmail({
      type: 'invoice',
      data: {
        ...sampleData.invoice,
        clientName: '<b>Ada</b> & "Co"',
      },
      organizationName: '<script>alert(1)</script>',
      note: 'Pay <now> & thanks',
      attachmentName: 'invoice.pdf',
    });
    expect(email.html).not.toContain('<script>alert(1)</script>');
    expect(email.html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(email.html).toContain('&lt;b&gt;Ada&lt;/b&gt; &amp; &quot;Co&quot;');
    expect(email.html).toContain('Pay &lt;now&gt; &amp; thanks');
    expect(escapeHtml(`<>&"'`)).toBe('&lt;&gt;&amp;&quot;&#39;');
  });

  test('honours subject and intro overrides', () => {
    const email = renderDocumentEmail({
      type: 'payslip',
      data: sampleData.payslip,
      attachmentName: 'payslip.pdf',
      overrides: {
        subject: 'Custom subject',
        intro: 'Custom intro text',
      },
    });
    expect(email.subject).toBe('Custom subject');
    expect(email.intro).toBe('Custom intro text');
    expect(email.html).toContain('Custom intro text');
  });

  test('falls back to the generic template for unknown types', () => {
    const email = renderDocumentEmail({
      type: 'unknown-type',
      data: { subject: 'Hello', intro: 'Body', rows: [['A', 'B']] },
      attachmentName: 'doc.pdf',
    });
    expect(email.subject).toBe('Hello');
    expect(email.html).toContain('Body');
    expect(email.html).toContain('Hello');
  });

  test('omits empty rows', () => {
    const email = renderDocumentEmail({
      type: 'invoice',
      data: { ...sampleData.invoice, dueDateText: '', fundingLabel: '' },
      attachmentName: 'invoice.pdf',
    });
    expect(email.html).not.toContain('Due date');
    expect(email.html).not.toContain('Funding');
  });
});
