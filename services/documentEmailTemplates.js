/**
 * Default document email templates.
 *
 * One default template per document type (invoice, payslip, payroll_export,
 * claim_batch, timesheet, generic). Templates are organisation-agnostic: they
 * never contain hard-coded organisation names, addresses or any tenant data.
 * The only organisation data that appears in a rendered email is the name of
 * the organisation that owns the document being sent (resolved by the caller
 * from that organisation's own record) — nothing from any other tenant.
 *
 * Every interpolated value is HTML-escaped.
 */

const DEFAULT_BRAND = 'CareNest';

function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function clean(value) {
  return String(value == null ? '' : value).trim();
}

function textValue(value) {
  return value === undefined || value === null ? '' : String(value).trim();
}

const TEMPLATES = {
  invoice: {
    title: (d) => `Invoice ${clean(d.invoiceNumber)}`,
    subject: (d) =>
      `Invoice ${clean(d.invoiceNumber)}${
        clean(d.clientName) ? ` for ${clean(d.clientName)}` : ''
      }`,
    intro: (d) =>
      `Please find invoice ${clean(d.invoiceNumber)}${
        clean(d.clientName) ? ` for ${clean(d.clientName)}` : ''
      } attached.`,
    rows: (d) => [
      ['Invoice number', d.invoiceNumber],
      ['Client', d.clientName],
      ['Billing period', d.periodText],
      ['Total amount', d.totalText],
      ['Due date', d.dueDateText],
      ['Funding', d.fundingLabel],
    ],
  },

  payslip: {
    title: (d) => `Payslip ${clean(d.periodText)}`.trim(),
    subject: (d) =>
      `Payslip ${clean(d.periodText)}${clean(d.employeeName) ? ` - ${clean(d.employeeName)}` : ''}`.trim(),
    intro: (d) =>
      `Please find your payslip for ${clean(d.periodText)} attached.`,
    rows: (d) => [
      ['Employee', d.employeeName],
      ['Pay period', d.periodText],
      ['Pay date', d.payDateText],
      ['Gross pay', d.grossText],
      ['PAYG tax', d.taxText],
      ['Net pay', d.netText],
    ],
  },

  payroll_export: {
    title: (d) => `Payroll export ${clean(d.periodText)}`.trim(),
    subject: (d) => `Payroll export ${clean(d.periodText)}`.trim(),
    intro: (d) =>
      `Please find the payroll export for ${clean(d.periodText)} attached.`,
    rows: (d) => [
      ['Period', d.periodText],
      ['Pay frequency', d.payFrequency],
      ['Pay date', d.payDate],
      ['Format', d.format],
      ['Employees', d.employees],
      ['Total gross pay', d.totalGrossText],
      ['Total net pay', d.totalNetText],
    ],
  },

  claim_batch: {
    title: (d) => `NDIS claim batch ${clean(d.batchLabel)}`.trim(),
    subject: (d) =>
      `NDIS claim batch ${clean(d.batchLabel)}${
        clean(d.periodText) ? ` (${clean(d.periodText)})` : ''
      }`,
    intro: (d) =>
      `Please find the NDIS Bulk Payment Request CSV for batch ${clean(d.batchLabel)}${
        clean(d.periodText) ? ` (${clean(d.periodText)})` : ''
      } attached.`,
    rows: (d) => [
      ['Batch', d.batchLabel],
      ['Period', d.periodText],
      ['Claim lines', d.lines],
      ['Total amount', d.totalText],
      ['Registration number', d.registrationNumber],
    ],
  },

  timesheet: {
    title: (d) => `Timesheet ${clean(d.periodText)}`.trim() || 'Timesheet',
    subject: (d) =>
      `Timesheet${clean(d.periodText) ? ` ${clean(d.periodText)}` : ''}${
        clean(d.employeeName) ? ` - ${clean(d.employeeName)}` : ''
      }`,
    intro: (d) =>
      `Please find the timesheet${clean(d.employeeName) ? ` for ${clean(d.employeeName)}` : ''}${
        clean(d.periodText) ? ` (${clean(d.periodText)})` : ''
      } attached.`,
    rows: (d) => [
      ['Employee', d.employeeName],
      ['Period', d.periodText],
      ['Total hours', d.totalHours],
    ],
  },

  generic: {
    title: (d) => clean(d.subject),
    subject: (d) => clean(d.subject),
    intro: (d) =>
      clean(d.intro) || 'Please find the requested document attached.',
    rows: (d) => (Array.isArray(d.rows) ? d.rows : []),
  },
};

function defaultTemplateFor(type) {
  return TEMPLATES[String(type || '').toLowerCase()] || TEMPLATES.generic;
}

function buildEmailHtml({
  title,
  intro,
  rows = [],
  note,
  attachmentName,
  organizationName,
}) {
  const orgLabel = clean(organizationName);
  const rowHtml = rows
    .filter(([, value]) => value !== undefined && value !== null && String(value).trim() !== '')
    .map(
      ([label, value]) =>
        `<tr><td style="padding:6px 10px;color:#555;border:1px solid #ddd;">${escapeHtml(label)}</td>` +
        `<td style="padding:6px 10px;border:1px solid #ddd;"><strong>${escapeHtml(value)}</strong></td></tr>`,
    )
    .join('');
  const noteHtml = note
    ? `<p style="margin:16px 0 0;padding:12px;background:#f5f5f5;border-left:3px solid #f2b705;">${escapeHtml(note)}</p>`
    : '';
  const headerHtml = orgLabel
    ? `<p style="margin:0 0 12px;font-size:12px;font-weight:bold;letter-spacing:0.5px;color:#555;text-transform:uppercase;">${escapeHtml(orgLabel)}</p>`
    : '';
  const footerHtml = `<p style="margin:24px 0 0;font-size:11px;color:#777;">Sent via ${escapeHtml(DEFAULT_BRAND)}.</p>`;

  return `
    <div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#222;line-height:1.45;">
      ${headerHtml}
      <h2 style="margin:0 0 8px;">${escapeHtml(title)}</h2>
      <p style="margin:0 0 16px;">${escapeHtml(intro)}</p>
      ${rowHtml ? `<table style="border-collapse:collapse;margin:0 0 16px;">${rowHtml}</table>` : ''}
      ${noteHtml}
      <p style="margin:16px 0 0;">The document is attached as <strong>${escapeHtml(attachmentName)}</strong>.</p>
      ${footerHtml}
    </div>
  `.trim();
}

function buildEmailText({
  title,
  intro,
  rows = [],
  note,
  attachmentName,
  organizationName,
}) {
  const orgLabel = clean(organizationName);
  const lines = [];
  if (orgLabel) lines.push(orgLabel, '');
  lines.push(title, '', intro);
  for (const [label, value] of rows) {
    if (value !== undefined && value !== null && String(value).trim() !== '') {
      lines.push(`${label}: ${value}`);
    }
  }
  if (note) lines.push('', note);
  lines.push('', `Attached: ${attachmentName}`, '', `Sent via ${DEFAULT_BRAND}.`);
  return lines.join('\n');
}

/**
 * Render the default email for a document type.
 *
 * @param {Object} params
 * @param {string} params.type - document type key
 * @param {Object} params.data - type-specific fields (no tenant identifiers
 *   other than the document's own details)
 * @param {string} [params.organizationName] - the sending organisation's own
 *   name (resolved from its own record)
 * @param {string} [params.note] - optional admin note
 * @param {string} params.attachmentName - attachment file name
 * @param {Object} [params.overrides] - { subject, intro, rows } overrides
 * @returns {{ title: string, subject: string, intro: string, rows: Array, html: string, text: string }}
 */
function renderDocumentEmail({
  type,
  data = {},
  organizationName = '',
  note = '',
  attachmentName = 'document',
  overrides = {},
}) {
  const template = defaultTemplateFor(type);
  const title = template.title(data);
  const subject = clean(overrides.subject) || template.subject(data);
  const intro = clean(overrides.intro) || template.intro(data);
  const rows = Array.isArray(overrides.rows)
    ? overrides.rows
    : template.rows(data);

  const html = buildEmailHtml({
    title,
    intro,
    rows,
    note,
    attachmentName,
    organizationName,
  });
  const text = buildEmailText({
    title,
    intro,
    rows,
    note,
    attachmentName,
    organizationName,
  });

  return { title, subject, intro, rows, html, text };
}

module.exports = {
  TEMPLATES,
  DEFAULT_BRAND,
  defaultTemplateFor,
  renderDocumentEmail,
  buildEmailHtml,
  buildEmailText,
  escapeHtml,
};
