/**
 * Unified document delivery.
 *
 * Emails an organisation's documents (invoices, payslips, payroll exports,
 * NDIS claim CSVs, timesheets, ad-hoc PDF/CSV attachments) through the
 * organisation's Gmail mailbox (Email Settings: Gmail address + app password).
 *
 * Recipient resolution is server-authoritative per document type (with an
 * explicit, validated override), attachments are size/type checked, delivery
 * is deduplicated through the invoiceEmailDeliveryLog ledger, and the source
 * document is stamped with the send audit trail only after SMTP accepted the
 * message.
 */

const crypto = require('crypto');
const { Invoice } = require('../models/Invoice');
const Client = require('../models/Client');
const Payslip = require('../models/Payslip');
const PayrollExport = require('../models/PayrollExport');
const ClaimBatch = require('../models/ClaimBatch');
const orgMailService = require('./orgMailService');
const deliveryLog = require('./invoiceEmailDeliveryLog');
const billingRoutingService = require('./billingRoutingService');
const logger = require('../config/logger');

const ALLOWED_TYPES = [
  'invoice',
  'payslip',
  'payroll_export',
  'claim_batch',
  'timesheet',
  'generic',
];

const MAX_ATTACHMENT_BYTES = 15 * 1024 * 1024;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ALLOWED_EXTENSIONS = ['pdf', 'csv'];

function fail(statusCode, errorCode, error, extra = {}) {
  return { success: false, statusCode, errorCode, error, ...extra };
}

function normalizeEmail(value) {
  return String(value || '').trim().toLowerCase();
}

function isValidEmail(value) {
  return EMAIL_RE.test(normalizeEmail(value));
}

function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function round2(value) {
  return Math.round((Number(value) || 0) * 100) / 100;
}

function formatMoney(value) {
  const amount = Number(value);
  if (!Number.isFinite(amount)) return '';
  const formatted = amount.toLocaleString('en-AU', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return `$${formatted}`;
}

function formatDate(value) {
  if (!value) return '';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toISOString().slice(0, 10);
}

function sanitizeFileName(raw, fallbackBase, ext) {
  const cleaned = String(raw || '')
    .replace(/[\\/:*?"<>|\r\n]+/g, '_')
    .trim();
  const base = (cleaned || fallbackBase || 'document').replace(/\.(pdf|csv)$/i, '');
  const finalExt = (ext || cleaned.split('.').pop() || 'pdf').toLowerCase();
  return `${base}.${ALLOWED_EXTENSIONS.includes(finalExt) ? finalExt : 'pdf'}`;
}

function decodeBase64(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const stripped = value.replace(/^data:[^;]+;base64,/, '').trim();
  if (!/^[A-Za-z0-9+/=\s_-]+$/.test(stripped)) return null;
  try {
    const normalized = stripped.replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');
    const buffer = Buffer.from(normalized, 'base64');
    return buffer.length > 0 ? buffer : null;
  } catch (_) {
    return null;
  }
}

function attachmentError(buffer) {
  if (!buffer || buffer.length === 0) {
    return fail(422, 'ATTACHMENT_REQUIRED', 'There is no document content to send.');
  }
  if (buffer.length > MAX_ATTACHMENT_BYTES) {
    return fail(
      413,
      'ATTACHMENT_TOO_LARGE',
      'The document is too large to email (maximum 15 MB).',
    );
  }
  return null;
}

function buildEmailHtml({ title, intro, rows = [], note, attachmentName }) {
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
  return `
    <div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#222;line-height:1.45;">
      <h2 style="margin:0 0 8px;">${escapeHtml(title)}</h2>
      <p style="margin:0 0 16px;">${escapeHtml(intro)}</p>
      ${rowHtml ? `<table style="border-collapse:collapse;margin:0 0 16px;">${rowHtml}</table>` : ''}
      ${noteHtml}
      <p style="margin:16px 0 0;">The document is attached as <strong>${escapeHtml(attachmentName)}</strong>.</p>
    </div>
  `.trim();
}

function buildEmailText({ title, intro, rows = [], note, attachmentName }) {
  const lines = [title, '', intro];
  for (const [label, value] of rows) {
    if (value !== undefined && value !== null && String(value).trim() !== '') {
      lines.push(`${label}: ${value}`);
    }
  }
  if (note) lines.push('', note);
  lines.push('', `Attached: ${attachmentName}`);
  return lines.join('\n');
}

async function resolveInvoiceRecipient(invoice, client) {
  const fromBilling = normalizeEmail(invoice?.billing?.recipientDetails?.email);
  if (fromBilling) {
    return {
      email: fromBilling,
      name: invoice.billing.recipientDetails.name || '',
      recipientType: invoice.billing.recipientDetails.type || '',
    };
  }
  if (client) {
    try {
      const routed = await billingRoutingService.resolveBillingRecipient(client);
      if (routed?.email) {
        return {
          email: normalizeEmail(routed.email),
          name: routed.name || '',
          recipientType: routed.type || '',
        };
      }
    } catch (error) {
      logger.warn('Document send: billing recipient resolution failed', {
        error: error.message,
        invoiceId: String(invoice?._id || ''),
      });
    }
    const clientEmail = normalizeEmail(client.clientEmail);
    if (clientEmail) {
      const name = [client.clientFirstName, client.clientLastName]
        .filter(Boolean)
        .join(' ')
        .trim();
      return { email: clientEmail, name, recipientType: 'participant' };
    }
  }
  const fallback = normalizeEmail(invoice?.clientEmail);
  if (fallback) {
    return { email: fallback, name: invoice?.clientName || '', recipientType: 'participant' };
  }
  return null;
}

async function buildInvoiceDocument({ organizationId, documentId, body }) {
  const invoice = await Invoice.findOne({
    _id: documentId,
    organizationId: String(organizationId),
    'deletion.isDeleted': { $ne: true },
  }).lean();
  if (!invoice) return { error: fail(404, 'DOCUMENT_NOT_FOUND', 'Invoice not found.') };

  let client = null;
  if (invoice.clientId) {
    try {
      client = await Client.findOne({ _id: invoice.clientId, organizationId: String(organizationId) })
        .select('clientEmail clientFirstName clientLastName fundingType stakeholders')
        .lean();
    } catch (_) {
      client = null;
    }
  }
  const resolved = body.hasOverride ? null : await resolveInvoiceRecipient(invoice, client);
  if (!body.hasOverride && !resolved) {
    return {
      error: fail(
        400,
        'RECIPIENT_REQUIRED',
        'This invoice has no client or plan-manager email on file. Enter a recipient address.',
      ),
    };
  }

  let pdfBuffer = decodeBase64(body.pdfBase64);
  if (!pdfBuffer) {
    const { InvoiceManagementService: invoiceManagementService } = require('./invoiceManagementService');
    try {
      const pdf = await invoiceManagementService.getInvoicePdf(documentId, organizationId);
      if (pdf?.success && pdf.data?.pdfData) {
        pdfBuffer = decodeBase64(pdf.data.pdfData);
      }
    } catch (error) {
      logger.warn('Document send: stored invoice PDF lookup failed', {
        invoiceId: String(documentId),
        error: error.message,
      });
    }
  }

  const period = invoice.metadata?.servicePeriod || invoice.metadata?.silPeriod || {};
  const firstLineDate = Array.isArray(invoice.lineItems) && invoice.lineItems.length > 0
    ? invoice.lineItems[0].date
    : null;
  const periodFrom = period.from || firstLineDate;
  const periodTo = period.to || period.from || firstLineDate;
  const periodText =
    periodFrom && periodTo
      ? `${formatDate(periodFrom)} to ${formatDate(periodTo)}`
      : '';
  const total = invoice.financialSummary?.totalAmount ?? invoice.financialSummary?.subtotal;
  const invoiceNumber = invoice.invoiceNumber || String(invoice._id);
  const clientName =
    [client?.clientFirstName, client?.clientLastName].filter(Boolean).join(' ').trim() ||
    invoice.clientName ||
    '';
  const fundingLabel =
    invoice.billing?.fundingType === 'ndia_managed'
      ? 'NDIA-managed (claim CSV)'
      : invoice.billing?.fundingType === 'plan_managed'
        ? 'Plan-managed'
        : invoice.billing?.fundingType === 'self_managed'
          ? 'Self-managed'
          : '';

  return {
    document: {
      type: 'invoice',
      documentId: String(invoice._id),
      title: `Invoice ${invoiceNumber}`,
      intro: `Please find invoice ${invoiceNumber}${clientName ? ` for ${clientName}` : ''} attached.`,
      subject:
        String(body.subject || '').trim() ||
        `Invoice ${invoiceNumber}${clientName ? ` for ${clientName}` : ''}`,
      rows: [
        ['Invoice number', invoiceNumber],
        ['Client', clientName],
        ['Billing period', periodText],
        ['Total amount', formatMoney(total)],
        ['Due date', invoice.financialSummary?.dueDate ? formatDate(invoice.financialSummary.dueDate) : ''],
        ['Funding', fundingLabel],
      ],
      buffer: pdfBuffer,
      extension: 'pdf',
      fallbackFileName: `invoice_${invoiceNumber}`,
      resolvedRecipient: resolved,
      afterSend: async (sent) => {
        const now = new Date();
        await Invoice.updateOne(
          { _id: invoice._id, organizationId: String(organizationId) },
          {
            $set: {
              ...(invoice.workflow?.status === 'generated' ? { 'workflow.status': 'sent' } : {}),
              'metadata.lastEmailedAt': now,
              'metadata.lastEmailedTo': sent.to,
              'billing.recipientDetails.dispatchedAt': now,
              'billing.recipientDetails.dispatchedBy': sent.actor || '',
              'billing.recipientDetails.dispatchMethod': 'email',
              'auditTrail.updatedAt': now,
              'auditTrail.updatedBy': sent.actor || '',
            },
            $push: {
              'auditTrail.changeHistory': {
                timestamp: now,
                userId: sent.actor || 'system',
                action: 'emailed',
                changes: { recipient: sent.to, fileName: sent.fileName },
                reason: `Invoice emailed to ${sent.to}`,
              },
            },
          },
        ).catch((error) => {
          logger.warn('Document send: invoice audit update failed', {
            invoiceId: String(invoice._id),
            error: error.message,
          });
        });
      },
    },
  };
}

async function buildPayslipDocument({ organizationId, documentId, body }) {
  if (!documentId) {
    return { error: fail(400, 'DOCUMENT_ID_REQUIRED', 'A payslip id is required.') };
  }
  const payslip = await Payslip.findOne({ _id: documentId, organizationId: String(organizationId) }).lean();
  if (!payslip) return { error: fail(404, 'DOCUMENT_NOT_FOUND', 'Payslip not found.') };

  const employeeName =
    [payslip.firstName, payslip.lastName].filter(Boolean).join(' ').trim() ||
    payslip.employeeEmail ||
    '';
  const periodText = `${formatDate(payslip.periodStart)} to ${formatDate(payslip.periodEnd)}`;
  const buffer = decodeBase64(body.pdfBase64);

  return {
    document: {
      type: 'payslip',
      documentId: String(payslip._id),
      title: `Payslip ${periodText}`,
      intro: `Please find your payslip for ${periodText} attached.`,
      subject: String(body.subject || '').trim() || `Payslip ${periodText} - ${employeeName}`,
      rows: [
        ['Employee', employeeName],
        ['Pay period', periodText],
        ['Pay date', formatDate(payslip.payDate)],
        ['Gross pay', formatMoney(payslip.grossPay)],
        ['PAYG tax', formatMoney(payslip.paygTax)],
        ['Net pay', formatMoney(payslip.netPay)],
      ],
      buffer,
      extension: 'pdf',
      fallbackFileName: `payslip_${(payslip.periodKey || periodText).replace(/[^A-Za-z0-9_-]+/g, '_')}`,
      resolvedRecipient: normalizeEmail(payslip.employeeEmail)
        ? { email: normalizeEmail(payslip.employeeEmail), name: employeeName, recipientType: 'employee' }
        : null,
      afterSend: async (sent) => {
        await Payslip.updateOne(
          { _id: payslip._id, organizationId: String(organizationId) },
          {
            $set: {
              'delivery.lastSentAt': new Date(),
              'delivery.lastSentTo': sent.to,
            },
            $inc: { 'delivery.sentCount': 1 },
          },
        ).catch((error) => {
          logger.warn('Document send: payslip delivery stamp failed', {
            payslipId: String(payslip._id),
            error: error.message,
          });
        });
      },
    },
  };
}

async function buildPayrollExportDocument({ organizationId, documentId, body, userEmail }) {
  if (!documentId) {
    return { error: fail(400, 'DOCUMENT_ID_REQUIRED', 'A payroll export id is required.') };
  }
  const record = await PayrollExport.findOne({ _id: documentId, organizationId: String(organizationId) }).lean();
  if (!record) return { error: fail(404, 'DOCUMENT_NOT_FOUND', 'Payroll export not found.') };

  const csv = typeof body.csvContent === 'string' && body.csvContent.trim()
    ? body.csvContent
    : record.csv || '';
  const buffer = csv ? Buffer.from(csv, 'utf8') : null;
  const periodText = `${record.periodStart} to ${record.periodEnd}`;

  return {
    document: {
      type: 'payroll_export',
      documentId: String(record._id),
      title: `Payroll export ${periodText}`,
      intro: `Please find the payroll export for ${periodText} attached.`,
      subject: String(body.subject || '').trim() || `Payroll export ${periodText}`,
      rows: [
        ['Period', periodText],
        ['Pay frequency', record.payFrequency || ''],
        ['Pay date', record.payDate || ''],
        ['Format', record.format || 'standard'],
        ['Employees', record.summary?.employees ?? record.totals?.employees ?? ''],
        ['Total gross pay', record.summary?.totalGrossPay != null ? formatMoney(record.summary.totalGrossPay) : ''],
        ['Total net pay', record.summary?.totalNetPay != null ? formatMoney(record.summary.totalNetPay) : ''],
      ],
      buffer,
      extension: 'csv',
      fallbackFileName: (record.filename || `payroll_export_${record.periodStart}_${record.periodEnd}`).replace(/\.csv$/i, ''),
      resolvedRecipient: normalizeEmail(userEmail)
        ? { email: normalizeEmail(userEmail), name: '', recipientType: 'admin' }
        : null,
    },
  };
}

async function buildClaimBatchDocument({ organizationId, documentId, body, userEmail }) {
  if (!documentId) {
    return { error: fail(400, 'DOCUMENT_ID_REQUIRED', 'A claim batch id is required.') };
  }
  const batch = await ClaimBatch.findOne({ _id: documentId, organizationId: String(organizationId) }).lean();
  if (!batch) return { error: fail(404, 'DOCUMENT_NOT_FOUND', 'Claim batch not found.') };

  let csv = typeof body.csvContent === 'string' && body.csvContent.trim() ? body.csvContent : '';
  if (!csv && batch.storageProvider === 'inline' && batch.fileRef) {
    const decoded = decodeBase64(batch.fileRef);
    if (decoded) csv = decoded.toString('utf8');
  }
  const buffer = csv ? Buffer.from(csv, 'utf8') : null;
  const periodText =
    batch.period?.from && batch.period?.to
      ? `${formatDate(batch.period.from)} to ${formatDate(batch.period.to)}`
      : '';
  const batchLabel = String(batch._id).slice(-8);

  return {
    document: {
      type: 'claim_batch',
      documentId: String(batch._id),
      title: `NDIS claim batch ${batchLabel}`,
      intro: `Please find the NDIS Bulk Payment Request CSV for batch ${batchLabel}${periodText ? ` (${periodText})` : ''} attached.`,
      subject:
        String(body.subject || '').trim() ||
        `NDIS claim batch ${batchLabel}${periodText ? ` (${periodText})` : ''}`,
      rows: [
        ['Batch', batchLabel],
        ['Period', periodText],
        ['Claim lines', batch.totals?.lines ?? ''],
        ['Total amount', batch.totals?.amount != null ? formatMoney(batch.totals.amount) : ''],
        ['Registration number', batch.registrationNumber || ''],
      ],
      buffer,
      extension: 'csv',
      fallbackFileName: `claim_batch_${batchLabel}`,
      resolvedRecipient: normalizeEmail(userEmail)
        ? { email: normalizeEmail(userEmail), name: '', recipientType: 'admin' }
        : null,
    },
  };
}

function buildTimesheetDocument({ body, userEmail }) {
  const meta = body.meta && typeof body.meta === 'object' ? body.meta : {};
  const employeeName = String(meta.employeeName || '').trim();
  const periodText =
    meta.periodStart && meta.periodEnd
      ? `${meta.periodStart} to ${meta.periodEnd}`
      : String(meta.period || '').trim();
  const buffer = decodeBase64(body.pdfBase64);
  return {
    document: {
      type: 'timesheet',
      documentId: String(body.documentId || ''),
      title: `Timesheet ${periodText}`.trim(),
      intro: `Please find the timesheet${employeeName ? ` for ${employeeName}` : ''}${periodText ? ` (${periodText})` : ''} attached.`,
      subject:
        String(body.subject || '').trim() ||
        `Timesheet${periodText ? ` ${periodText}` : ''}${employeeName ? ` - ${employeeName}` : ''}`,
      rows: [
        ['Employee', employeeName],
        ['Period', periodText],
        ['Total hours', meta.totalHours != null ? String(meta.totalHours) : ''],
      ],
      buffer,
      extension: 'pdf',
      fallbackFileName: `timesheet${periodText ? `_${periodText.replace(/[^A-Za-z0-9_-]+/g, '_')}` : ''}`,
      resolvedRecipient: normalizeEmail(userEmail)
        ? { email: normalizeEmail(userEmail), name: '', recipientType: 'admin' }
        : null,
    },
  };
}

function buildGenericDocument({ body }) {
  const buffer = decodeBase64(body.contentBase64) || decodeBase64(body.pdfBase64);
  const requestedExt = String(body.fileName || '').toLowerCase().endsWith('.csv') ? 'csv' : 'pdf';
  const subject = String(body.subject || '').trim();
  if (!subject) {
    return { error: fail(400, 'SUBJECT_REQUIRED', 'A subject is required for a generic document.') };
  }
  return {
    document: {
      type: 'generic',
      documentId: String(body.documentId || ''),
      title: subject,
      intro: String(body.intro || '').trim() || 'Please find the requested document attached.',
      subject,
      rows: Array.isArray(body.rows)
        ? body.rows
            .filter((row) => Array.isArray(row) && row.length === 2)
            .slice(0, 20)
            .map(([label, value]) => [String(label), String(value)])
        : [],
      buffer,
      extension: requestedExt,
      fallbackFileName: 'document',
      resolvedRecipient: null,
    },
  };
}

async function sendDocument({
  organizationId,
  userEmail,
  type,
  documentId = null,
  recipientEmail = null,
  recipientName = null,
  subject = null,
  message = null,
  fileName = null,
  pdfBase64 = null,
  csvContent = null,
  contentBase64 = null,
  meta = null,
  intro = null,
  rows = null,
  actor = null,
} = {}) {
  try {
    if (!organizationId) {
      return fail(400, 'ORGANIZATION_REQUIRED', 'Organization context is required.');
    }
    const normalizedType = String(type || '').trim().toLowerCase();
    if (!ALLOWED_TYPES.includes(normalizedType)) {
      return fail(400, 'INVALID_DOCUMENT_TYPE', `Unsupported document type: ${type || '(none)'}.`);
    }

    const override = normalizeEmail(recipientEmail);
    const body = {
      hasOverride: Boolean(override),
      recipientEmail,
      recipientName,
      subject,
      message,
      fileName,
      pdfBase64,
      csvContent,
      contentBase64,
      meta,
      intro,
      rows,
    };

    let built;
    switch (normalizedType) {
      case 'invoice':
        if (!documentId) return fail(400, 'DOCUMENT_ID_REQUIRED', 'An invoice id is required.');
        built = await buildInvoiceDocument({ organizationId, documentId, body });
        break;
      case 'payslip':
        built = await buildPayslipDocument({ organizationId, documentId, body });
        break;
      case 'payroll_export':
        built = await buildPayrollExportDocument({ organizationId, documentId, body, userEmail });
        break;
      case 'claim_batch':
        built = await buildClaimBatchDocument({ organizationId, documentId, body, userEmail });
        break;
      case 'timesheet':
        built = buildTimesheetDocument({ body, userEmail });
        break;
      default:
        built = buildGenericDocument({ body });
        break;
    }
    if (built.error) return built.error;
    const doc = built.document;

    if (override && !isValidEmail(override)) {
      return fail(400, 'INVALID_RECIPIENT', 'Enter a valid recipient email address.');
    }
    const recipient = override
      ? {
          email: override,
          name: String(recipientName || doc.resolvedRecipient?.name || '').trim(),
          recipientType: doc.resolvedRecipient?.recipientType || 'custom',
        }
      : doc.resolvedRecipient;
    if (!recipient || !recipient.email) {
      return fail(
        400,
        'RECIPIENT_REQUIRED',
        'No recipient email address is available for this document. Enter one to send.',
      );
    }
    if (!isValidEmail(recipient.email)) {
      return fail(400, 'INVALID_RECIPIENT', 'The recipient email address is not valid.');
    }

    const attachmentProblem = attachmentError(doc.buffer);
    if (attachmentProblem) return attachmentProblem;

    if (fileName && String(fileName).includes('.')) {
      const requestedExt = String(fileName).split('.').pop().toLowerCase();
      if (!ALLOWED_EXTENSIONS.includes(requestedExt)) {
        return fail(400, 'UNSUPPORTED_ATTACHMENT', 'Only PDF and CSV documents can be emailed.');
      }
    }
    const resolvedFileName = sanitizeFileName(
      fileName || doc.fallbackFileName,
      doc.fallbackFileName,
      doc.extension,
    );
    const extension = resolvedFileName.split('.').pop().toLowerCase();
    if (!ALLOWED_EXTENSIONS.includes(extension)) {
      return fail(400, 'UNSUPPORTED_ATTACHMENT', 'Only PDF and CSV documents can be emailed.');
    }
    const contentType = extension === 'csv' ? 'text/csv' : 'application/pdf';

    const note = String(message || '').trim();
    const html = buildEmailHtml({
      title: doc.title,
      intro: doc.intro,
      rows: doc.rows,
      note,
      attachmentName: resolvedFileName,
    });
    const text = buildEmailText({
      title: doc.title,
      intro: doc.intro,
      rows: doc.rows,
      note,
      attachmentName: resolvedFileName,
    });

    const deliveryKey = crypto
      .createHash('sha256')
      .update(`${normalizedType}|${doc.documentId || ''}|${recipient.email}|${resolvedFileName}|`)
      .update(doc.buffer)
      .digest('hex')
      .slice(0, 48);

    const claim = await deliveryLog.claim(deliveryKey);
    if (claim.deduped) {
      return {
        success: true,
        data: {
          type: normalizedType,
          documentId: doc.documentId || null,
          sentTo: recipient.email,
          recipientName: recipient.name || '',
          recipientType: recipient.recipientType || '',
          subject: doc.subject,
          fileName: resolvedFileName,
          sizeBytes: doc.buffer.length,
          messageId: claim.messageId || null,
          duplicate: true,
        },
        message: `This document was already emailed to ${recipient.email}.`,
      };
    }

    let mailResult;
    try {
      mailResult = await orgMailService.sendOrgMail({
        organizationId: String(organizationId),
        userEmail: normalizeEmail(userEmail) || null,
        to: recipient.email,
        subject: doc.subject,
        html,
        text,
        attachments: [
          {
            filename: resolvedFileName,
            content: doc.buffer,
            contentType,
          },
        ],
      });
    } catch (error) {
      await deliveryLog.release(deliveryKey);
      if (error && error.code === 'EMAIL_SETTINGS_MISSING') {
        return fail(
          409,
          'EMAIL_SETTINGS_MISSING',
          'Email Settings are not configured for this organisation. Add the Gmail address and app password in Email Settings.',
        );
      }
      logger.warn('Document send failed', {
        organizationId: String(organizationId),
        type: normalizedType,
        documentId: doc.documentId || null,
        error: error.message,
      });
      return fail(
        502,
        'EMAIL_SEND_FAILED',
        `The email could not be delivered: ${error.message || 'unknown SMTP error'}`,
      );
    }

    const messageId = (mailResult && mailResult.messageId) || null;
    await deliveryLog.markSent(deliveryKey, messageId);

    if (typeof doc.afterSend === 'function') {
      try {
        await doc.afterSend({ to: recipient.email, actor: actor || userEmail, fileName: resolvedFileName });
      } catch (error) {
        logger.warn('Document send: post-send stamping failed', {
          type: normalizedType,
          documentId: doc.documentId || null,
          error: error.message,
        });
      }
    }

    logger.business('Document emailed', {
      event: 'document_emailed',
      organizationId: String(organizationId),
      type: normalizedType,
      documentId: doc.documentId || null,
      sentTo: recipient.email,
      fileName: resolvedFileName,
      actor: actor || userEmail || 'system',
    });

    return {
      success: true,
      data: {
        type: normalizedType,
        documentId: doc.documentId || null,
        sentTo: recipient.email,
        recipientName: recipient.name || '',
        recipientType: recipient.recipientType || '',
        subject: doc.subject,
        fileName: resolvedFileName,
        sizeBytes: doc.buffer.length,
        messageId,
        duplicate: false,
      },
      message: `Sent to ${recipient.email}`,
    };
  } catch (error) {
    logger.error('Document send failed unexpectedly', {
      organizationId,
      type,
      documentId,
      error: error.message,
      stack: error.stack,
    });
    return fail(500, 'DOCUMENT_SEND_FAILED', error.message);
  }
}

module.exports = {
  sendDocument,
  ALLOWED_TYPES,
  MAX_ATTACHMENT_BYTES,
  _internal: {
    sanitizeFileName,
    decodeBase64,
    buildEmailHtml,
    buildEmailText,
    resolveInvoiceRecipient,
    isValidEmail,
  },
};
