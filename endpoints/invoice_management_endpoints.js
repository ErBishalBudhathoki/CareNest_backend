/**
 * Invoice Management Endpoints
 * Provides API endpoints for managing generated invoices
 * Supports listing, viewing, sharing, and deleting invoices with organization-based access control
 */

const { InvoiceManagementService: invoiceManagementService } = require('../services/invoiceManagementService');
const { invoiceArtifactService } = require('../services/invoiceArtifactService');
const stripePaymentLinkService = require('../services/billing/stripePaymentLinkService');
const { Invoice } = require('../models/Invoice');
const logger = require('../config/logger');

// Service is already instantiated in the module export

/**
 * Get paginated list of invoices for an organization
 * @param {Object} req - Express request object
 * @param {Object} res - Express response object
 */
async function getInvoicesList(req, res) {
  try {
    const {
      organizationId,
      page = 1,
      limit = 20,
      status,
      clientEmail,
      paymentStatus,
      invoiceType,
      dateFrom,
      dateTo,
      sortBy = 'auditTrail.createdAt',
      sortOrder = 'desc',
      searchTerm
    } = req.query;

    // Validate organization access
    if (!organizationId) {
      return res.status(400).json({
        success: false,
        error: 'Organization ID is required'
      });
    }

    // Prepare filters and pagination
    const filters = {
      status,
      clientEmail,
      paymentStatus,
      invoiceType,
      dateFrom,
      dateTo,
      searchTerm
    };

    const pagination = {
      page: parseInt(page),
      limit: parseInt(limit),
      sortBy,
      sortOrder: sortOrder === 'desc' ? -1 : 1
    };

    // Use service to get invoices list
    const result = await invoiceManagementService.getInvoicesList(
      organizationId,
      filters,
      pagination
    );

    if (!result.success) {
      return res.status(500).json(result);
    }

    // Log access for audit trail
    logger.info(`Invoice list accessed for organization: ${organizationId}`, {
      organizationId,
      page,
      limit,
      totalCount: result.data.pagination.totalCount,
      filters
    });

    res.json(result);

  } catch (error) {
    logger.error('Error getting invoices list:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to retrieve invoices list',
      details: error.message
    });
  }
}

/**
 * Get detailed view of a specific invoice
 * @param {Object} req - Express request object
 * @param {Object} res - Express response object
 */
async function getInvoiceDetails(req, res) {
  try {
    const { invoiceId } = req.params;
    const { organizationId } = req.query;

    if (!invoiceId || !organizationId) {
      return res.status(400).json({
        success: false,
        error: 'Invoice ID and Organization ID are required'
      });
    }

    // Use service to get invoice details
    const result = await invoiceManagementService.getInvoiceDetails(
      invoiceId,
      organizationId
    );

    if (!result.success) {
      const statusCode = result.error.includes('not found') ? 404 : 500;
      return res.status(statusCode).json(result);
    }

    res.json(result);

  } catch (error) {
    logger.error('Error getting invoice details:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to retrieve invoice details',
      details: error.message
    });
  }
}

/**
 * Share an invoice with external parties
 * @param {Object} req - Express request object
 * @param {Object} res - Express response object
 */
async function shareInvoice(req, res) {
  try {
    const { invoiceId } = req.params;
    const {
      organizationId,
      shareMethod,
      recipientEmail,
      userEmail,
      message,
      expiryDays = 30
    } = req.body;

    // Check if this is a PDF sharing request
    const isPdfRequest = req.path.includes('/share/pdf');

    if (isPdfRequest) {
      // Handle PDF sharing request
      const result = await invoiceManagementService.getInvoicePdf(
        invoiceId,
        organizationId
      );

      if (!result.success) {
        const statusCode = result.error.includes('not found') ? 404 : 500;
        return res.status(statusCode).json(result);
      }

      // Return PDF data as base64
      logger.info('Invoice PDF share source resolved', {
        invoiceId,
        organizationId,
        source: result?.data?.source || 'unknown',
        event: 'invoice_pdf_source_resolved',
      });

      return res.json({
        success: true,
        data: {
          pdfData: result.data.pdfData,
          filename: result.data.filename || `invoice-${invoiceId}.pdf`,
          mimeType: 'application/pdf',
          source: result.data.source || 'unknown',
        }
      });
    }

    if (!invoiceId || !organizationId) {
      return res.status(400).json({
        success: false,
        error: 'Invoice ID and Organization ID are required'
      });
    }

    if (!shareMethod || !['email', 'link'].includes(shareMethod)) {
      return res.status(400).json({
        success: false,
        error: 'Valid share method is required (email or link)'
      });
    }

    // Email sharing sends the actual invoice PDF through the organisation's
    // Gmail mailbox (Email Settings); link sharing mints a share token.
    if (shareMethod === 'email') {
      const documentSendService = require('../services/documentSendService');
      const emailResult = await documentSendService.sendDocument({
        organizationId: String(organizationId),
        userEmail: userEmail || req.user?.email || '',
        actor: userEmail || req.user?.email || 'system',
        type: 'invoice',
        documentId: invoiceId,
        recipientEmail: recipientEmail || null,
        message: message || null,
      });
      if (!emailResult.success) {
        const { statusCode, ...payload } = emailResult;
        return res.status(Number(statusCode) || 500).json(payload);
      }
      return res.json({
        success: true,
        message: emailResult.message || 'Invoice emailed',
        data: emailResult.data,
      });
    }

    // Link sharing
    const shareOptions = {
      sharedWith: recipientEmail ? [recipientEmail] : [],
      permissions: 'view',
      expiryDays,
      sharedBy: userEmail || req.user?.email || '',
      shareMethod,
      recipientEmail,
      message,
    };

    const result = await invoiceManagementService.shareInvoice(
      invoiceId,
      organizationId,
      shareOptions
    );

    if (!result.success) {
      const statusCode = result.error.includes('not found') ? 404 : 500;
      return res.status(statusCode).json(result);
    }

    res.json(result);

  } catch (error) {
    logger.error('Error sharing invoice:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to share invoice',
      details: error.message
    });
  }
}

/**
 * Delete an invoice (soft delete with audit trail)
 * @param {Object} req - Express request object
 * @param {Object} res - Express response object
 */
async function deleteInvoice(req, res) {
  try {
    const { invoiceId } = req.params;
    const { organizationId, userEmail, reason } = req.body;

    if (!invoiceId || !organizationId) {
      return res.status(400).json({
        success: false,
        error: 'Invoice ID and Organization ID are required'
      });
    }

    // Prepare delete options
    const deleteOptions = {
      userEmail,
      reason
    };

    // Use service to delete invoice
    const result = await invoiceManagementService.deleteInvoice(
      invoiceId,
      organizationId,
      deleteOptions
    );

    if (!result.success) {
      const statusCode = result.error.includes('not found') ? 404 : 500;
      return res.status(statusCode).json(result);
    }

    res.json(result);

  } catch (error) {
    logger.error('Error deleting invoice:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to delete invoice',
      details: error.message
    });
  }
}

/**
 * Get invoice statistics for an organization
 * GET /api/invoices/stats/:organizationId
 */
// Removed duplicate getInvoiceStats function - using the service-based implementation below

function toNumber(value) {
  if (value === null || value === undefined) return 0;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const normalized = value.trim();
    if (!normalized) return 0;
    const parsed = Number(normalized);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

function normalizeString(value) {
  if (value === null || value === undefined) return '';
  return String(value).trim();
}

function parseDateLike(value) {
  if (!value) return null;

  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value;
  }

  if (typeof value === 'number') {
    const fromNumber = new Date(value);
    return Number.isNaN(fromNumber.getTime()) ? null : fromNumber;
  }

  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;

    const asIso = new Date(trimmed);
    if (!Number.isNaN(asIso.getTime())) return asIso;

    const ddmmyyyy = trimmed.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
    if (ddmmyyyy) {
      const day = Number(ddmmyyyy[1]);
      const month = Number(ddmmyyyy[2]);
      const year = Number(ddmmyyyy[3]);
      const parsed = new Date(Date.UTC(year, month - 1, day));
      return Number.isNaN(parsed.getTime()) ? null : parsed;
    }
  }

  return null;
}

function normalizeLineItems(rawLineItems, organizationId) {
  if (!Array.isArray(rawLineItems)) return [];

  return rawLineItems
    .map((item) => {
      if (!item || typeof item !== 'object') return null;

      const supportItemNumber = normalizeString(
        item.supportItemNumber ||
        item.itemCode ||
        item.ndisItemNumber ||
        item.ndisItem?.itemNumber
      );

      const supportItemName = normalizeString(
        item.supportItemName ||
        item.itemName ||
        item.description ||
        item.ndisItemName ||
        item.ndisItem?.itemName ||
        'Payroll Item'
      );

      const quantity = toNumber(item.quantity ?? item.hours ?? item.totalHours);
      const price = toNumber(item.price ?? item.rate ?? item.unitPrice);
      let totalPrice = toNumber(
        item.totalPrice ?? item.amount ?? item.total ?? item.lineTotal
      );

      if (totalPrice <= 0 && quantity > 0 && price > 0) {
        totalPrice = quantity * price;
      }

      const parsedDate = parseDateLike(item.date ?? item.serviceDate);

      return {
        supportItemNumber,
        supportItemName,
        price: price > 0 ? price : 0,
        quantity: quantity > 0 ? quantity : (totalPrice > 0 ? 1 : 0),
        unit: normalizeString(item.unit) || (item.hours != null ? 'hour' : 'unit'),
        totalPrice: totalPrice > 0 ? totalPrice : 0,
        date: parsedDate || undefined,
        organizationId,
        providerType: normalizeString(item.providerType) || undefined,
        serviceLocationPostcode:
          normalizeString(item.serviceLocationPostcode) || undefined,
        pricingMetadata: item.pricingMetadata && typeof item.pricingMetadata === 'object'
          ? item.pricingMetadata
          : undefined
      };
    })
    .filter((item) => item && (item.totalPrice > 0 || item.quantity > 0));
}

function normalizeObject(value, fallback = null) {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value
    : fallback;
}

function ensureInvoiceNumberInRenderPayload(renderPayload, invoiceNumber) {
  if (!renderPayload || typeof renderPayload !== 'object') return;
  const normalizedNumber = normalizeString(invoiceNumber);
  if (!normalizedNumber) return;

  renderPayload.invoiceNumber = normalizedNumber;
  if (Array.isArray(renderPayload.clients)) {
    renderPayload.clients = renderPayload.clients.map((client, index) => {
      if (!client || typeof client !== 'object') return client;
      if (index === 0) {
        return {
          ...client,
          invoiceNumber: normalizedNumber,
        };
      }
      return client;
    });
  }
}

function buildPdfRenderSnapshot({
  providedSnapshot,
  invoiceNumber,
  calculatedPayloadData,
  pdfGenerationParams,
  pdfArtifact,
  financialSummary,
  metadata,
  invoiceType,
  issuer,
  billedTo,
  lineItems,
  expenses,
  recurrence,
}) {
  const nowIso = new Date().toISOString();
  const normalizedNumber = normalizeString(invoiceNumber);
  const renderPayload = normalizeObject(calculatedPayloadData, null);
  const renderParams = normalizeObject(pdfGenerationParams, {});
  const safePdfArtifact = normalizeObject(pdfArtifact, null);
  const sourceMetadata = normalizeObject(metadata, {});
  const safeIssuer = normalizeObject(issuer, {});
  const safeBilledTo = normalizeObject(billedTo, {});
  const safeRecurrence = normalizeObject(recurrence, null);
  const safeSummary = normalizeObject(financialSummary, {});
  const safeLineItems = Array.isArray(lineItems) ? lineItems : [];
  const safeExpenses = Array.isArray(expenses) ? expenses : [];

  if (renderPayload) {
    ensureInvoiceNumberInRenderPayload(renderPayload, normalizedNumber);
  }

  if (providedSnapshot && typeof providedSnapshot === 'object') {
    const merged = {
      ...providedSnapshot,
      version: providedSnapshot.version || 'invoice-render-snapshot:v1',
      capturedAt: providedSnapshot.capturedAt || nowIso,
      invoiceNumber:
        normalizeString(providedSnapshot.invoiceNumber) || normalizedNumber,
      renderPayload:
        normalizeObject(providedSnapshot.renderPayload, null) || renderPayload,
      renderParams: {
        ...renderParams,
        ...(normalizeObject(providedSnapshot.renderParams, {}) || {}),
      },
      financialSummary:
        normalizeObject(providedSnapshot.financialSummary, null) || safeSummary,
    };

    ensureInvoiceNumberInRenderPayload(merged.renderPayload, normalizedNumber);
    return merged;
  }

  return {
    version: 'invoice-render-snapshot:v1',
    capturedAt: nowIso,
    invoiceNumber: normalizedNumber,
    renderPayload,
    renderParams,
    financialSummary: safeSummary,
    sourceContext: {
      invoiceType: normalizeString(invoiceType),
      metadata: sourceMetadata,
      issuer: safeIssuer,
      billedTo: safeBilledTo,
      lineItems: safeLineItems,
      expenses: safeExpenses,
      recurrence: safeRecurrence,
      pdfArtifact: safePdfArtifact,
    },
  };
}

function resolveEmployeeContext({
  employeeContext,
  metadata,
  billedTo,
  calculatedPayloadData
}) {
  const firstClient = Array.isArray(calculatedPayloadData?.clients)
    ? calculatedPayloadData.clients[0]
    : null;
  const employeeDetails = firstClient?.employeeDetails || {};

  const resolved = {
    employeeId: normalizeString(
      employeeContext?.employeeId ||
      metadata?.employeeId ||
      employeeDetails?.employeeId ||
      employeeDetails?.id
    ),
    employeeEmail: normalizeString(
      employeeContext?.employeeEmail ||
      metadata?.employeeEmail ||
      billedTo?.email ||
      firstClient?.employeeEmail ||
      employeeDetails?.email
    ).toLowerCase(),
    employeeName: normalizeString(
      employeeContext?.employeeName ||
      metadata?.employeeName ||
      billedTo?.name ||
      firstClient?.employeeName ||
      employeeDetails?.name
    )
  };

  return resolved;
}

function isDuplicateInvoiceNumberError(result = {}) {
  const combined = [
    result.error,
    result.message,
    result.details
  ]
    .filter((value) => value !== null && value !== undefined)
    .map((value) => String(value).toLowerCase())
    .join(' ');

  if (result.duplicateKey === true || result.errorCode === 11000) {
    return true;
  }

  return combined.includes('e11000') &&
    (combined.includes('invoice') || combined.includes('invoicenumber'));
}

/**
 * Create a new invoice
 * @param {Object} req - Express request object
 * @param {Object} res - Express response object
 */
async function createInvoice(req, res) {
  try {
    const requestBodyForLog = { ...(req.body || {}) };
    if (typeof requestBodyForLog.pdfBase64 === 'string') {
      requestBodyForLog.pdfBase64 = `[base64:${requestBodyForLog.pdfBase64.length} chars]`;
    }
    console.log('=== CREATE INVOICE REQUEST ===');
    console.log('Request body:', JSON.stringify(requestBodyForLog, null, 2));
    console.log('Request headers:', req.headers);

    const {
      organizationId,
      clientId,
      clientEmail,
      clientName,
      lineItems,
      expenses = [],
      financialSummary,
      metadata = {},
      pdfPath,
      userEmail,
      calculatedPayloadData,
      pdfGenerationParams,
      pdfRenderSnapshot,
      pdfArtifact,
      pdfBase64,
      invoiceNumber: providedInvoiceNumber,
      invoiceType,
      issuer,
      billedTo,
      employeeContext,
      recurrence
    } = req.body;

    const normalizedLineItems = normalizeLineItems(lineItems, organizationId);
    const hasExpenses = Array.isArray(expenses) && expenses.length > 0;
    const headerKey = typeof req.get === 'function'
      ? req.get('x-idempotency-key')
      : (req.headers && (req.headers['x-idempotency-key'] || req.headers['X-Idempotency-Key']));
    const rawIdempotencyKey = headerKey || metadata?.idempotencyKey;
    const requestIdempotencyKey =
      typeof rawIdempotencyKey === 'string' && rawIdempotencyKey.trim()
        ? rawIdempotencyKey.trim().slice(0, 200)
        : null;

    // Validate required fields
    if (!organizationId || !clientEmail || (!normalizedLineItems.length && !hasExpenses)) {
      return res.status(400).json({
        success: false,
        error: 'Missing required fields: organizationId, clientEmail, and at least one payable line item/expense'
      });
    }
    // Validate invoiceType and header entities
    if (!invoiceType || !['client', 'employee'].includes(String(invoiceType))) {
      return res.status(400).json({
        success: false,
        error: 'invoiceType must be either "client" or "employee"'
      });
    }
    if (!issuer || !issuer.businessName || !issuer.businessAddress || !issuer.contactEmail || !issuer.contactPhone) {
      return res.status(400).json({
        success: false,
        error: 'issuer (admin profile) is required with businessName, businessAddress, contactEmail and contactPhone'
      });
    }
    if (!billedTo || !billedTo.name) {
      return res.status(400).json({
        success: false,
        error: 'billedTo entity is required'
      });
    }

    const resolvedEmployeeContext = resolveEmployeeContext({
      employeeContext,
      metadata,
      billedTo,
      calculatedPayloadData
    });
    const lineItemsTotal = normalizedLineItems.reduce(
      (sum, item) => sum + (item.totalPrice || 0),
      0
    );

    // Prepare invoice data according to schema
    const invoiceData = {
      invoiceNumber: providedInvoiceNumber || '',
      organizationId,
      clientId,
      clientEmail,
      clientName,
      lineItems: normalizedLineItems,
      expenses: hasExpenses ? expenses : [],
      financialSummary: {
        subtotal: financialSummary?.subtotal || lineItemsTotal,
        taxAmount: financialSummary?.taxAmount || 0,
        discountAmount: financialSummary?.discountAmount || 0,
        expenseAmount: financialSummary?.expenseAmount || 0,
        totalAmount: financialSummary?.totalAmount || lineItemsTotal,
        currency: financialSummary?.currency || 'AUD',
        exchangeRate: financialSummary?.exchangeRate || 1.0,
        paymentTerms: financialSummary?.paymentTerms || 30,
        dueDate: financialSummary?.dueDate || new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)
      },
      metadata: {
        invoiceType: invoiceType,
        generationMethod: metadata.generationMethod || 'automatic',
        templateUsed: metadata.templateUsed || 'default',
        customizations: metadata.customizations || [],
        tags: metadata.tags || [],
        category: metadata.category || 'standard',
        priority: metadata.priority || 'normal',
        internalNotes: metadata.internalNotes || '',
        pdfPath: pdfPath || null,
        pdfArtifactUrl: normalizeObject(pdfArtifact, null)?.url || metadata?.pdfArtifactUrl || null,
        // Only set when the caller supplied a real key; never store null (B54).
        ...(requestIdempotencyKey ? { idempotencyKey: requestIdempotencyKey } : {}),
        // Documented registration-policy overrides (blocked item + reason),
        // persisted so wage invoices keep the audit trail of the decision.
        ...(Array.isArray(metadata?.registrationOverrides) &&
        metadata.registrationOverrides.length > 0
          ? { registrationOverrides: metadata.registrationOverrides }
          : {}),
      },
      header: {
        issuer,
        billedTo,
      },
      calculatedPayloadData: calculatedPayloadData || null,
      pdfGenerationParams: normalizeObject(pdfGenerationParams, {}) || {},
      pdfArtifact: normalizeObject(pdfArtifact, null),
      pdfRenderSnapshot: buildPdfRenderSnapshot({
        providedSnapshot: normalizeObject(pdfRenderSnapshot, null),
        invoiceNumber: providedInvoiceNumber || '',
        calculatedPayloadData,
        pdfGenerationParams,
        pdfArtifact,
        financialSummary,
        metadata,
        invoiceType,
        issuer,
        billedTo,
        lineItems: normalizedLineItems,
        expenses: hasExpenses ? expenses : [],
        recurrence: normalizeObject(recurrence, null),
      }),
      employeeContext: resolvedEmployeeContext,
      recurrence: normalizeObject(recurrence, null),
      compliance: {
        ndisCompliant: true, // Will be validated
        validationPassed: true,
        validationErrors: [],
        auditRequired: false,
        complianceNotes: '',
        lastComplianceCheck: new Date(),
        complianceOfficer: userEmail || ''
      },
      delivery: {
        method: 'email',
        status: 'pending',
        recipientEmail: clientEmail,
        deliveryAttempts: 0,
        deliveryNotes: ''
      },
      payment: {
        status: 'pending',
        method: '',
        paidAmount: 0,
        paymentNotes: '',
        remindersSent: 0,
        writeOffAmount: 0,
        writeOffReason: ''
      },
      workflow: {
        status: 'generated',
        approvalRequired: false,
        workflowNotes: '',
        currentStep: 'generated',
        nextAction: 'send'
      },
      auditTrail: {
        createdBy: userEmail || 'system',
        createdAt: new Date(),
        updatedBy: userEmail || 'system',
        updatedAt: new Date(),
        version: 1,
        changeHistory: [{
          timestamp: new Date(),
          userId: userEmail || 'system',
          action: 'created',
          changes: { status: 'Invoice created' },
          reason: 'Invoice generation completed'
        }]
      },
      sharing: {
        isShared: false,
        sharedWith: [],
        shareToken: '',
        sharePermissions: 'view',
        shareHistory: []
      },
      deletion: {
        isDeleted: false,
        canRestore: true
      }
    };

    console.log('HEADER VALIDATION:', { invoiceType, issuer, billedTo });
    console.log('METADATA AFTER BUILD:', invoiceData.metadata);

    // Create the invoice with duplicate number retry.
    // If frontend-provided invoiceNumber collides, backend regenerates and retries.
    const maxCreateAttempts = 4;
    let attempt = 0;
    let result = null;
    let invoiceNumber = normalizeString(providedInvoiceNumber);

    while (attempt < maxCreateAttempts) {
      attempt += 1;

      if (!invoiceNumber) {
        invoiceNumber = await invoiceManagementService.generateInvoiceNumber(
          organizationId,
          {
            clientId,
            clientName,
            clientEmail,
          }
        );
      }

      invoiceData.invoiceNumber = invoiceNumber;
      if (invoiceData.pdfRenderSnapshot && typeof invoiceData.pdfRenderSnapshot === 'object') {
        invoiceData.pdfRenderSnapshot.invoiceNumber = invoiceNumber;
        if (normalizeObject(invoiceData.pdfRenderSnapshot.renderPayload, null)) {
          ensureInvoiceNumberInRenderPayload(
            invoiceData.pdfRenderSnapshot.renderPayload,
            invoiceNumber
          );
        }
      }
      if (normalizeObject(invoiceData.calculatedPayloadData, null)) {
        ensureInvoiceNumberInRenderPayload(
          invoiceData.calculatedPayloadData,
          invoiceNumber
        );
      }

      console.log('=== INVOICE NUMBER HANDLING ===');
      console.log('Attempt:', attempt);
      console.log('Provided invoice number:', providedInvoiceNumber);
      console.log('Final invoice number for attempt:', invoiceNumber);
      console.log('================================');

      result = await invoiceManagementService.createInvoice(invoiceData);
      if (result.success) {
        break;
      }

      if (!isDuplicateInvoiceNumberError(result) || attempt >= maxCreateAttempts) {
        break;
      }

      logger.warn('Invoice number collision detected, retrying with new number', {
        organizationId,
        clientEmail,
        attemptedInvoiceNumber: invoiceNumber,
        attempt,
      });

      invoiceNumber = '';
    }

    if (result.success) {
      const resolvedArtifactPayload = normalizeObject(pdfArtifact, null);
      const hasBackendUploadPayload =
        typeof pdfBase64 === 'string' && pdfBase64.trim().length > 0;
      const hasClientArtifactOnly = resolvedArtifactPayload && !hasBackendUploadPayload;

      if (hasBackendUploadPayload || hasClientArtifactOnly) {
        try {
          let artifactToPersist = resolvedArtifactPayload;

          if (hasBackendUploadPayload) {
            artifactToPersist = await invoiceArtifactService.uploadPdfBase64({
              pdfBase64,
              organizationId,
              clientEmail,
              invoiceNumber: result.data.invoiceNumber,
            });
          }

          if (artifactToPersist) {
            const attachResult = await invoiceManagementService.attachPdfArtifact(
              result.data._id,
              organizationId,
              artifactToPersist
            );

            if (!attachResult.success) {
              logger.warn('Invoice created but failed to attach PDF artifact', {
                invoiceId: result.data._id,
                organizationId,
                reason: attachResult.error,
              });
            }
          }
        } catch (artifactError) {
          logger.warn('Invoice created but PDF artifact upload failed', {
            invoiceId: result.data._id,
            organizationId,
            error: artifactError.message,
          });
        }
      }

      // Funding/billing routing (Phase 6) — stamped on the invoice by
      // billingRoutingService at save time. Drives which billing artefact the
      // client should produce (claim CSV vs plan-manager/participant PDF).
      const billing = result.data.billing || null;
      const isClaimInvoice = billing?.artifact === 'claim_csv';

      // Create an online payment link on the organization's connected Stripe
      // account so the generated client invoice can be paid by link. Employee
      // invoices are not paid by the client, so they are skipped. An
      // NDIA-managed (claim) invoice is billed through a Bulk Payment Request,
      // never by a participant payment link, so no link is created for it.
      // Best-effort: a failure here must not fail invoice creation.
      let paymentLinkUrl = null;
      let paymentLinkReason = null;
      let paymentLinkDetail = null;
      const isClientInvoice =
        String(invoiceType || '').toLowerCase() === 'client';
      if (isClaimInvoice) {
        paymentLinkReason = 'ndia_claim';
      } else if (isClientInvoice) {
        try {
          const linkResult = await stripePaymentLinkService.createInvoicePaymentLink({
            organizationId,
            invoiceId: result.data._id,
          });
          if (linkResult && !linkResult.skipped) {
            paymentLinkUrl = linkResult.url || null;
          } else if (linkResult?.skipped) {
            paymentLinkReason = linkResult.reason || 'unknown';
            paymentLinkDetail = linkResult.disabledReason || null;
            logger.info('Invoice payment link skipped', {
              invoiceId: result.data._id,
              organizationId,
              reason: linkResult.reason,
              disabledReason: linkResult.disabledReason,
              currentlyDue: linkResult.currentlyDue,
            });
          }
        } catch (paymentLinkError) {
          paymentLinkReason = 'error';
          paymentLinkDetail = paymentLinkError.message;
          logger.warn('Invoice created but payment link creation failed', {
            invoiceId: result.data._id,
            organizationId,
            error: paymentLinkError.message,
          });
        }
      } else {
        paymentLinkReason = 'not_a_client_invoice';
      }

      // Resolve the billing recipient for a plan-managed invoice so the client
      // can address the PDF to the plan manager rather than the participant.
      let billingRecipient = null;
      if (
        billing &&
        billing.recipientType === 'plan_manager' &&
        billing.planManagerStakeholderId
      ) {
        try {
          const Stakeholder = require('../models/Stakeholder');
          const pm = await Stakeholder.findOne({
            _id: billing.planManagerStakeholderId,
            organizationId,
          })
            .select('name email company type')
            .lean();
          if (pm) {
            billingRecipient = {
              type: 'plan_manager',
              name: pm.name || pm.company || '',
              company: pm.company || '',
              email: pm.email || '',
            };
          }
        } catch (recipientError) {
          logger.warn('Invoice created but billing recipient lookup failed', {
            invoiceId: result.data._id,
            organizationId,
            error: recipientError.message,
          });
        }
      }

      // A plan-managed invoice is payable by the plan manager, so record that
      // recipient on the stored header too — keeping the persisted document and
      // the rendered PDF consistent. The participant remains the service
      // recipient; only the billing addressee changes. Best-effort.
      if (billingRecipient) {
        try {
          const existingBilledTo = result.data.header?.billedTo || {};
          await Invoice.updateOne(
            { _id: result.data._id, organizationId },
            {
              $set: {
                'header.billedTo': {
                  ...existingBilledTo,
                  name: billingRecipient.name,
                  email: billingRecipient.email,
                  businessName: billingRecipient.company || existingBilledTo.businessName,
                  recipientType: 'plan_manager',
                },
              },
            },
          );
        } catch (headerError) {
          logger.warn('Invoice created but plan-manager header update failed', {
            invoiceId: result.data._id,
            organizationId,
            error: headerError.message,
          });
        }
      }

      logger.info('Invoice created successfully', {
        invoiceId: result.data._id,
        invoiceNumber: result.data.invoiceNumber,
        organizationId,
        clientEmail,
        totalAmount: invoiceData.financialSummary.totalAmount,
        createdBy: userEmail
      });

      res.status(201).json({
        success: true,
        message: 'Invoice created successfully',
        data: {
          invoiceId: result.data._id,
          invoiceNumber: result.data.invoiceNumber,
          totalAmount: result.data.financialSummary.totalAmount,
          status: result.data.workflow.status,
          createdAt: result.data.auditTrail.createdAt,
          paymentLinkUrl,
          paymentLinkReason,
          paymentLinkDetail,
          // Funding/billing routing (Phase 6). The client (Flutter) reads this
          // to decide what artifact to produce:
          //   billing.artifact === 'claim_csv'  → NDIA claim (suppress PDF)
          //   billing.artifact === 'invoice_pdf' → generate PDF
          //   billing.recipientType === 'plan_manager' → address PDF to the
          //   plan-manager stakeholder, not the participant.
          billing,
          billingRecipient,
        }
      });
    } else {
      console.log('=== CREATE INVOICE FAILED ===');
      console.log('Service result:', result);
      res.status(result.statusCode || (isDuplicateInvoiceNumberError(result) ? 409 : 500)).json({
        success: false,
        error: result.error || 'Failed to create invoice',
        ...(result.errorCode ? { code: result.errorCode } : {}),
        ...(result.planValidation ? { planValidation: result.planValidation } : {}),
      });
    }

  } catch (error) {
    console.log('=== CREATE INVOICE ERROR ===');
    console.log('Error:', error);
    logger.error('Error creating invoice:', error);
    res.status(500).json({
      success: false,
      error: 'Internal server error while creating invoice'
    });
  }
}

/**
 * Get business statistics for an organization
 * @param {Object} req - Express request object
 * @param {Object} res - Express response object
 */
async function getInvoiceStats(req, res) {
  try {
    const { organizationId } = req.params;

    if (!organizationId) {
      return res.status(400).json({
        success: false,
        error: 'Organization ID is required'
      });
    }

    // Use service to get business statistics
    const result = await invoiceManagementService.getBusinessStatistics(organizationId);

    if (!result.success) {
      return res.status(500).json(result);
    }

    // Log access for audit trail
    logger.info(`Business statistics accessed for organization: ${organizationId}`, {
      organizationId,
      statistics: result.data
    });

    res.json(result);

  } catch (error) {
    logger.error('Error getting business statistics:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to retrieve business statistics',
      details: error.message
    });
  }
}

/**
 * Update invoice payment status
 * @param {Object} req - Express request object
 * @param {Object} res - Express response object
 */
async function updatePaymentStatus(req, res) {
  try {
    const { invoiceId } = req.params;
    const { organizationId, status, notes, paidAmount, updatedBy } = req.body;

    if (!invoiceId || !organizationId || !status) {
      return res.status(400).json({
        success: false,
        error: 'Invoice ID, Organization ID, and Status are required'
      });
    }

    const result = await invoiceManagementService.updatePaymentStatus(
      invoiceId,
      organizationId,
      status,
      { notes, paidAmount, updatedBy }
    );

    if (!result.success) {
      return res.status(result.error === 'Invoice not found' ? 404 : 500).json(result);
    }

    // Log action
    logger.info(`Payment status updated for invoice ${invoiceId} to ${status}`);

    res.json(result);

  } catch (error) {
    logger.error('Error updating payment status:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to update payment status',
      details: error.message
    });
  }
}

/**
 * Replace an invoice's stored PDF artifact.
 * Used after the app regenerates a PDF that embeds the online payment link.
 * @param {Object} req - Express request object
 * @param {Object} res - Express response object
 */
async function attachInvoicePdf(req, res) {
  try {
    const { invoiceId } = req.params;
    const { organizationId, pdfBase64 } = req.body || {};

    if (!invoiceId || !organizationId) {
      return res.status(400).json({
        success: false,
        error: 'invoiceId and organizationId are required'
      });
    }

    if (typeof pdfBase64 !== 'string' || !pdfBase64.trim()) {
      return res.status(400).json({
        success: false,
        error: 'pdfBase64 is required'
      });
    }

    const invoice = await Invoice.findOne({
      _id: invoiceId,
      organizationId,
      'deletion.isDeleted': { $ne: true }
    }).select('clientEmail invoiceNumber');

    if (!invoice) {
      return res.status(404).json({
        success: false,
        error: 'Invoice not found'
      });
    }

    const artifact = await invoiceArtifactService.uploadPdfBase64({
      pdfBase64,
      organizationId,
      clientEmail: invoice.clientEmail,
      invoiceNumber: invoice.invoiceNumber
    });

    if (!artifact) {
      return res.status(500).json({
        success: false,
        error: 'Failed to upload invoice PDF'
      });
    }

    const attachResult = await invoiceManagementService.attachPdfArtifact(
      invoiceId,
      organizationId,
      artifact
    );

    if (!attachResult.success) {
      return res.status(500).json(attachResult);
    }

    logger.info('Invoice PDF artifact replaced', {
      invoiceId,
      organizationId,
      invoiceNumber: invoice.invoiceNumber
    });

    res.json({
      success: true,
      message: 'Invoice PDF updated',
      data: { invoiceId }
    });
  } catch (error) {
    logger.error('Error attaching invoice PDF:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to attach invoice PDF',
      details: error.message
    });
  }
}


/**
 * Generate client invoices for a billing period (worked times → NDIS time-band
 * segments → band-specific support items, plus SIL rosters of care).
 * Body: { from, to, clientEmails?, persist?, allowBlockedItems?, overrideReason?, silMode? }
 */
async function generatePeriodInvoices(req, res) {
  try {
    const organizationId =
      req.organizationContext?.organizationId ||
      req.user?.organizationId ||
      req.body?.organizationId;
    if (!organizationId) {
      return res.status(400).json({
        success: false,
        errorCode: 'ORG_CONTEXT_REQUIRED',
        error: 'Organization context is required'
      });
    }
    const {
      from,
      to,
      clientEmails,
      persist = true,
      allowBlockedItems = false,
      overrideReason = '',
      silMode
    } = req.body || {};

    const clientInvoicePeriodService = require('../services/clientInvoicePeriodService');
    const result = await clientInvoicePeriodService.generatePeriodInvoices({
      organizationId,
      from,
      to,
      clientEmails: Array.isArray(clientEmails) ? clientEmails : null,
      persist: persist !== false,
      allowBlockedItems: allowBlockedItems === true,
      overrideReason,
      actor: req.user?.email || 'period_run',
      ...(silMode ? { silMode } : {})
    });

    if (!result.success) {
      const clientError = ['INVALID_PERIOD', 'OVERRIDE_REASON_REQUIRED', 'ORGANIZATION_REQUIRED'].includes(
        result.errorCode
      );
      return res.status(clientError ? 400 : 500).json(result);
    }
    return res.json(result);
  } catch (error) {
    logger.error('Error generating period invoices:', error);
    return res.status(500).json({
      success: false,
      error: 'Failed to generate period invoices',
      details: error.message
    });
  }
}

module.exports = {
  getInvoicesList,
  getInvoiceDetails,
  shareInvoice,
  deleteInvoice,
  getInvoiceStats,
  createInvoice,
  updatePaymentStatus,
  attachInvoicePdf,
  generatePeriodInvoices
};
