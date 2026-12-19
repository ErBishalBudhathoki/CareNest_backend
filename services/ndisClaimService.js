const crypto = require('crypto');
const ClaimBatch = require('../models/ClaimBatch');
const ClaimLine = require('../models/ClaimLine');
const Client = require('../models/Client');
const Organization = require('../models/Organization');
const { Invoice } = require('../models/Invoice');
const { priceValidationService } = require('./priceValidationService');
const planBudgetService = require('./planBudgetService');
// Milestone 5.2: Multi-route support and BPRF reconciliation
const billingRoutingService = require('./billingRoutingService');
const ndisClaimResultsService = require('./ndisClaimResultsService');
const { uploadBufferToR2, isR2Configured } = require('../utils/cloudFunctionsUpload');
const {
  formatBprDate,
  BPR_DATE_FORMAT,
  BPR_DATE_PATTERN,
  normalizeToIsoDate,
} = require('../utils/dateHelpers');
const { scopePath } = require('../utils/envScope');
const logger = require('../config/logger');

/**
 * NDIS Bulk Payment Request (BPR) generation (Phase 6).
 * See docs/NDIS_DEPTH_ROADMAP.md section 5.
 *
 * Column layout follows the myplace provider portal 2026-27 template exactly
 * (16 columns, fixed order). A missing column, wrong header, or wrong date
 * format rejects the whole file.
 *
 * Only NDIA-managed claims are batched. There is no public NDIA API: this
 * produces the CSV the provider uploads to the myplace/PACE portal.
 */

// Exact 2026-27 myplace BPR header order. Do not reorder.
const BPR_HEADERS = [
  'RegistrationNumber',
  'NDISNumber',
  'SupportsDeliveredFrom',
  'SupportsDeliveredTo',
  'SupportNumber',
  'ClaimReference',
  'Quantity',
  'Hours',
  'UnitPrice',
  'GSTCode',
  'AuthorisedBy',
  'ParticipantApproved',
  'InKindFundingProgramCode',
  'ClaimType',
  'CancellationReason',
  'ABN',
];

const GST_CODES = ['P1', 'P2'];
const CLAIM_TYPES = ['STANDARD', 'CANCELLATION', 'REPORT'];
const CANCELLATION_REASONS = ['NSCC', 'NSDH'];
const ABN_WEIGHTS = [10, 1, 3, 5, 7, 9, 11, 13, 15, 17, 19];

/**
 * Milestone 5.2: Normalize claim type for NDIA BPR export.
 * Maps irregular_sil to STANDARD and handles case-insensitivity.
 */
function normalizeOrgState(raw) {
  const value = String(raw || '').trim().toUpperCase();
  if (!value) return null;
  const stripped = value.startsWith('AU-') ? value.slice(3) : value;
  return /^[A-Z]{2,3}$/.test(stripped) ? stripped : null;
}

function normalizeClaimType(raw) {
  if (!raw) return 'STANDARD';
  const s = String(raw).trim().toUpperCase();
  if (s === 'IRREGULAR_SIL' || s === 'IRREGULAR') return 'STANDARD';
  if (s === 'CANCELLATION') return 'CANCELLATION';
  if (s === 'REPORT') return 'REPORT';
  if (s === 'STANDARD') return 'STANDARD';
  return s;
}

/**
 * Format a date for the BPR CSV.
 *
 * The date order is the app-wide canonical display format (DD/MM/YYYY) — see
 * `utils/dateHelpers.BPR_DATE_FORMAT`. It is defined in one place so it can be
 * changed without touching the CSV builder.
 */
function formatNdisDate(value) {
  return formatBprDate(value);
}

/**
 * Normalise a stored service date to a UTC-midnight Date.
 *
 * `lineItems[].date` and `metadata.silPeriod.*` are Date-typed in the current
 * schema, but `.lean()` returns legacy documents verbatim: those can carry
 * strings, including the app's canonical DD/MM/YYYY display format.
 * `new Date('01/04/2026')` is 4 January in Node (not 1 April) and
 * `new Date('31/12/2026')` is Invalid Date — the latter used to throw a
 * RangeError in `.toISOString()` and abort the whole batch. Both would also
 * put the wrong SupportsDeliveredFrom/To into the myplace BPR CSV.
 *
 * Returns null for unparseable values so the caller can skip the line instead
 * of exporting a NaN date or crashing batch generation.
 *
 * @param {Date|string|number|null} value
 * @returns {Date|null}
 */
function toServiceDate(value) {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    // Keep the UTC calendar day, which is what formatBprDate reads.
    return new Date(`${value.toISOString().slice(0, 10)}T00:00:00.000Z`);
  }

  const iso = normalizeToIsoDate(value);
  if (!iso) return null;
  const d = new Date(`${iso}T00:00:00.000Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}

function round2(value) {
  return Math.round((Number(value) || 0) * 100) / 100;
}

/** Escape a CSV field (RFC 4180). */
function csvEscape(value) {
  const s = value === null || value === undefined ? '' : String(value);
  if (/[",\n\r]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

/** True when a support item's unit is hourly (Hours column) vs per-each (Quantity). */
function isHourlyUnit(unit) {
  if (!unit) return false;
  const u = String(unit).trim().toLowerCase();
  return u === 'h' || u === 'hr' || u === 'hour' || u === 'hours' || u.includes('hour');
}

/** ATO ABN checksum validation (11 digits). */
function isValidAbn(abn) {
  const digits = String(abn || '').replace(/\s/g, '');
  if (!/^\d{11}$/.test(digits)) return false;
  const nums = digits.split('').map((d) => parseInt(d, 10));
  nums[0] -= 1;
  const sum = nums.reduce((acc, n, i) => acc + n * ABN_WEIGHTS[i], 0);
  return sum % 89 === 0;
}

class NDISClaimService {
  /**
   * Generate a claim batch for NDIA-managed clients in a period.
   *
   * @param {string} organizationId
   * @param {Object} opts - { from, to, allowInvalid }
   * @param {string} actor
   */
  async generateBatch(organizationId, opts = {}, actor = '') {
    // Never `new Date(userString)`: Node reads a slash date as US MM/DD, which
    // silently claims the wrong period. Also make `to` inclusive of the whole
    // final day — a bare ISO date is midnight, which used to drop every claim
    // line dated later on the last day of the period.
    const fromIso = normalizeToIsoDate(opts.from);
    const toIso = normalizeToIsoDate(opts.to);
    const from = fromIso ? new Date(`${fromIso}T00:00:00.000Z`) : new Date(NaN);
    const to = toIso ? new Date(`${toIso}T23:59:59.999Z`) : new Date(NaN);
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || to < from) {
      const err = new Error('Invalid period: from/to are required and to >= from.');
      err.statusCode = 400;
      throw err;
    }

    // Milestone 7.1: Idempotency token check for BPR batch generation
    if (opts.idempotencyKey) {
      const existingBatch = await ClaimBatch.findOne({
        organizationId,
        idempotencyKey: opts.idempotencyKey,
      });
      if (existingBatch) {
        const existingLines = await ClaimLine.find({ batchId: existingBatch._id }).lean();
        return {
          batch: existingBatch,
          csv: null,
          validation: { errors: [], warnings: [] },
          lineCount: existingLines.length,
          isIdempotentReplay: true,
        };
      }
    }

    const org = await Organization.findOne({
      $or: [{ _id: this._objectIdOrNull(organizationId) }, { organizationCode: organizationId }],
    });
    // NDIS claiming is only open to registered providers. 'applying' is not
    // registered yet; an org with no explicit status keeps the legacy
    // registered default used by the pricing service.
    const regDoc = org?.ndisRegistration || {};
    const regStatus = ['registered', 'unregistered', 'applying'].includes(regDoc.status)
      ? regDoc.status
      : regDoc.isRegistered === false
        ? 'unregistered'
        : 'registered';
    if (org && regStatus !== 'registered') {
      const err = new Error(
        `NDIS claiming requires an NDIS-registered organisation (current status: ${regStatus}).`,
      );
      err.statusCode = 403;
      err.code = 'CLAIM_REQUIRES_REGISTERED_ORG';
      throw err;
    }
    const registrationNumber = regDoc.registrationNumber || '';
    const abn = org?.abn || '';
    const orgState = normalizeOrgState(org?.address?.state) || 'NSW';

    // Milestone 5.2: Query NDIA-managed and combination participants.
    // Combination participants have Core/SIL lines routed to NDIA.
    const clients = await Client.find({
      organizationId,
      fundingType: { $in: ['ndia_managed', 'combination'] },
    }).lean();
    const clientById = new Map(clients.map((c) => [c._id.toString(), c]));
    const clientIds = clients.map((c) => c._id);

    let lines = [];
    if (clientIds.length > 0) {
      const invoices = await Invoice.find({
        organizationId,
        clientId: { $in: clientIds.map((id) => id.toString()) },
      }).lean();

      // Milestone 7.1: Duplicate Claim Prevention (Deduping)
      // Query existing active claim lines (status != 'rejected') for this organization and invoices
      // to ensure no line item is double-batched into myplace BPR exports.
      const invoiceIds = invoices.map((inv) => inv._id);
      const claimQuery = ClaimLine.find({
        organizationId,
        invoiceId: { $in: invoiceIds },
        status: { $in: ['pending', 'accepted', 'reconciled'] },
      });
      const selectedClaim = claimQuery && typeof claimQuery.select === 'function'
        ? claimQuery.select('invoiceId supportNumber serviceDate')
        : claimQuery;
      const activeClaimedLines = (selectedClaim && typeof selectedClaim.lean === 'function'
        ? await selectedClaim.lean()
        : await selectedClaim) || [];

      const claimedSet = new Set(
        activeClaimedLines
          .map((cl) => {
            const claimedDate = toServiceDate(cl.serviceDate);
            return claimedDate
              ? `${cl.invoiceId}_${cl.supportNumber}_${claimedDate.toISOString().slice(0, 10)}`
              : null;
          })
          .filter(Boolean),
      );

      for (const invoice of invoices) {
        // Phase 6 alignment: only claim invoices that are routed to the claim
        // path. Invoices stamped by the routing service carry `billing.artifact`
        // ('claim_csv' for NDIA-managed, 'invoice_pdf' for plan/self-managed).
        // A participant whose funding type later changed to/from NDIA-managed
        // must not have a work item both claimed AND invoiced: legacy invoices
        // without a billing block fall back to the client's funding type, which
        // is what gated this query in the first place.
        const artifact = invoice.billing?.artifact;
        const client = clientById.get(String(invoice.clientId));

        // For non-combination clients: skip if stamped as non-claim artifact
        if (client?.fundingType !== 'combination' && artifact && artifact !== 'claim_csv') {
          continue;
        }

        for (const item of invoice.lineItems || []) {
          // Milestone 5.2: For combination-funded participants, filter to NDIA-routed line items
          if (client?.fundingType === 'combination') {
            const route = item.fundingRoute || (artifact === 'claim_csv' ? 'ndia_managed' : null);
            if (route !== 'ndia_managed') {
              continue;
            }
          }

          // SIL invoices prefer silPeriod.from if item.date is missing.
          // Never `new Date(storedString)`: a DD/MM/YYYY legacy value is read
          // as US MM/DD and silently claims the wrong period (or is Invalid
          // Date, which throws in toISOString()).
          const rawServiceDate =
            item.date || invoice.metadata?.silPeriod?.from || invoice.createdAt || from;
          const d = toServiceDate(rawServiceDate);
          if (!d) {
            logger.warn('[ndis-claim] skipped line with unparseable service date', {
              organizationId,
              invoiceId: String(invoice._id),
              supportNumber: item.supportItemNumber || '',
              serviceDate: String(rawServiceDate),
            });
            continue;
          }
          if (d < from || d > to) continue;

          // Milestone 7.1: Duplicate Claim Prevention - skip if this line item has already been batched in an active claim line
          const lineDedupKey = `${invoice._id}_${item.supportItemNumber || ''}_${d.toISOString().slice(0, 10)}`;
          if (claimedSet.has(lineDedupKey)) {
            continue;
          }

          const serviceEndDate = item.endDate || invoice.metadata?.silPeriod?.to || null;
          const endD = serviceEndDate ? toServiceDate(serviceEndDate) : null;

          const hourly = isHourlyUnit(item.unit);
          const quantity = round2(item.quantity);

          // Milestone 5.2: Map internal claim types (e.g. irregular_sil) to NDIA-compliant values
          // NDIA myplace 16-column template strictly requires STANDARD, CANCELLATION, or REPORT
          const rawClaimType = normalizeClaimType(item.claimType || 'STANDARD');

          lines.push({
            clientId: invoice.clientId,
            invoiceId: invoice._id,
            ndisNumber: client?.ndisNumber || '',
            supportNumber: item.supportItemNumber || '',
            serviceDate: d,
            serviceEndDate: endD && !Number.isNaN(endD.getTime()) ? endD : null,
            unit: item.unit || '',
            isHourly: hourly,
            quantity: hourly ? 0 : quantity,
            hours: hourly ? quantity : 0,
            unitPrice: round2(item.price),
            gstCode: item.gstCode || 'P2',
            providerType: item.providerType || 'standard',
            state: normalizeOrgState(client?.clientState) || orgState,
            claimType: rawClaimType,
            cancellationReason: rawClaimType === 'CANCELLATION' ? (item.cancellationReason || '') : '',
            authorisedBy: item.authorisedBy || '',
            participantApproved: item.participantApproved || 'Y',
            inKindFundingProgramCode: item.inKindFundingProgramCode || '',
            requestedAmount: round2(
              item.totalPrice != null
                ? item.totalPrice
                : (item.quantity || 0) * (item.price || 0),
            ),
          });
        }
      }
    }

    const batchHash = crypto.randomBytes(4).toString('hex');
    const shortOrg = String(organizationId).slice(-6);

    // NDIS plan-budget gate: never submit a claim that would push a
    // participant beyond their plan. Invoices are already gated at creation;
    // this also catches legacy invoices or plans edited after invoicing.
    if (lines.length > 0) {
      const affectedClientIds = Array.from(
        new Set(lines.map((line) => String(line.clientId))),
      );
      const planFailures = [];
      for (const clientId of affectedClientIds) {
        const check = await planBudgetService.validateInvoiceAgainstPlan({
          organizationId,
          clientId,
          amount: 0, // spend is already recorded by the issued invoices
          serviceStart: from,
          serviceEnd: to,
          invoiceType: 'client',
          allowOverride: opts.allowPlanOverride === true,
          overrideReason: opts.planOverrideReason || '',
        });
        if (!check.ok) {
          const client = clientById.get(clientId);
          planFailures.push({
            clientId,
            clientName: client
              ? `${client.clientFirstName || ''} ${client.clientLastName || ''}`.trim()
              : '',
            ...check,
          });
        }
      }

      if (planFailures.length > 0) {
        const err = new Error(
          'One or more participants cannot be claimed because their NDIS plan budget is missing, expired, or exhausted.',
        );
        err.statusCode = 422;
        err.code = 'PLAN_BUDGET_GATE';
        err.details = { failures: planFailures };
        throw err;
      }
    }

    // Assign unique claim references (checked against existing lines).
    const existingRefs = new Set(
      (await ClaimLine.find({ organizationId }, 'claimReference').lean()).map(
        (l) => l.claimReference,
      ),
    );
    lines = lines.map((line, index) => {
      let ref;
      let seq = index + 1;
      do {
        ref = `CN-${shortOrg}-${batchHash}-${String(seq).padStart(6, '0')}`;
        seq += 1000000; // bump until unique
      } while (existingRefs.has(ref));
      existingRefs.add(ref);
      return { ...line, claimReference: ref };
    });

    const validation = await this.validateLines(lines, { registrationNumber, abn, organizationId, orgState });

    if (validation.errors.length > 0 && !opts.allowInvalid) {
      const err = new Error('Claim batch failed pre-export validation.');
      err.statusCode = 422;
      err.code = 'CLAIM_VALIDATION_FAILED';
      err.validation = validation;
      throw err;
    }

    const totalAmount = round2(lines.reduce((sum, l) => sum + l.requestedAmount, 0));

    let batch;
    try {
      batch = await ClaimBatch.create({
        organizationId,
        period: { from, to },
        status: 'generated',
        fundingType: 'ndia_managed',
        registrationNumber,
        abn,
        totals: { lines: lines.length, amount: totalAmount },
        generatedBy: actor,
        generatedAt: new Date(),
        createdBy: actor,
        // Milestone 7.1: Stamp idempotency key on batch
        idempotencyKey: opts.idempotencyKey || null,
      });
    } catch (createErr) {
      if (createErr.code === 11000 && opts.idempotencyKey) {
        // Race recovery: return winning batch
        const winningBatch = await ClaimBatch.findOne({
          organizationId,
          idempotencyKey: opts.idempotencyKey,
        });
        if (winningBatch) {
          const winningLines = await ClaimLine.find({ batchId: winningBatch._id }).lean();
          return {
            batch: winningBatch,
            csv: null,
            validation: { errors: [], warnings: [] },
            lineCount: winningLines.length,
            isIdempotentReplay: true,
          };
        }
      }
      throw createErr;
    }

    if (lines.length > 0) {
      await ClaimLine.insertMany(
        lines.map((l) => ({
          batchId: batch._id,
          organizationId,
          clientId: l.clientId,
          ndisNumber: l.ndisNumber,
          invoiceId: l.invoiceId,
          supportNumber: l.supportNumber,
          serviceDate: l.serviceDate,
          quantity: l.quantity,
          hours: l.hours,
          unitPrice: l.unitPrice,
          gstCode: l.gstCode,
          claimType: l.claimType,
          cancellationReason: l.cancellationReason,
          authorisedBy: l.authorisedBy,
          participantApproved: l.participantApproved,
          inKindFundingProgramCode: l.inKindFundingProgramCode,
          claimReference: l.claimReference,
          requestedAmount: l.requestedAmount,
        })),
      );
    }

    const csv = this.buildCsv(lines, { registrationNumber, abn });
    await this._storeCsv(batch, csv, organizationId);
    await batch.save();

    logger.business('NDIS Claim Batch Generated', {
      event: 'ndis_claim_batch_generated',
      organizationId,
      batchId: batch._id.toString(),
      lines: lines.length,
      amount: totalAmount,
    });

    return { batch, csv, validation, lineCount: lines.length };
  }

  /**
   * Pre-export validation gate (mirrors the portal's reject reasons).
   * @returns {{ errors: Array, warnings: Array }}
   */
  async validateLines(lines, { registrationNumber, abn, organizationId, orgState } = {}) {
    const errors = [];
    const warnings = [];

    // Batch-level (provider) checks.
    if (registrationNumber !== undefined) {
      const reg = String(registrationNumber).trim();
      if (!/^\d{6,9}$/.test(reg)) {
        errors.push({
          claimReference: '',
          field: 'RegistrationNumber',
          message: 'RegistrationNumber must be 6–9 digits.',
        });
      }
    }
    if (abn !== undefined) {
      if (!isValidAbn(abn)) {
        errors.push({
          claimReference: '',
          field: 'ABN',
          message: 'ABN must be 11 digits and pass the ATO checksum.',
        });
      }
    }

    const seenRefs = new Set();
    for (const line of lines) {
      const ref = line.claimReference;

      if (!/^\d{9}$/.test(String(line.ndisNumber || '').trim())) {
        errors.push({ claimReference: ref, field: 'NDISNumber', message: 'NDISNumber must be 9 digits.' });
      }
      if (!line.supportNumber) {
        errors.push({ claimReference: ref, field: 'SupportNumber', message: 'Missing support item number.' });
      }
      if (ref && String(ref).length > 50) {
        errors.push({ claimReference: ref, field: 'ClaimReference', message: 'ClaimReference exceeds 50 characters.' });
      }
      if (seenRefs.has(ref)) {
        errors.push({ claimReference: ref, field: 'ClaimReference', message: 'Duplicate claim reference.' });
      }
      seenRefs.add(ref);

      if (!GST_CODES.includes(line.gstCode || 'P2')) {
        errors.push({ claimReference: ref, field: 'GSTCode', message: 'GSTCode must be P1 or P2.' });
      }

      // Milestone 5.2: Normalize and validate ClaimType
      let claimType = String(line.claimType || 'STANDARD').trim().toUpperCase();
      if (claimType === 'IRREGULAR_SIL') {
        claimType = 'STANDARD';
      }
      if (!CLAIM_TYPES.includes(claimType)) {
        errors.push({ claimReference: ref, field: 'ClaimType', message: 'ClaimType must be STANDARD, CANCELLATION or REPORT.' });
      }

      const reason = String(line.cancellationReason || '').trim();
      if (claimType === 'CANCELLATION') {
        if (!CANCELLATION_REASONS.includes(reason)) {
          errors.push({ claimReference: ref, field: 'CancellationReason', message: 'CancellationReason must be NSCC or NSDH for a CANCELLATION claim.' });
        }
      } else if (reason) {
        errors.push({ claimReference: ref, field: 'CancellationReason', message: 'CancellationReason is only allowed for CANCELLATION claims.' });
      }

      // Quantity and Hours are mutually exclusive: exactly one must be present.
      const hasQty = Number(line.quantity) > 0;
      const hasHours = Number(line.hours) > 0;
      if (hasQty && hasHours) {
        errors.push({ claimReference: ref, field: 'Quantity/Hours', message: 'Quantity and Hours are mutually exclusive.' });
      } else if (!hasQty && !hasHours) {
        errors.push({ claimReference: ref, field: 'Quantity/Hours', message: 'Provide either Quantity or Hours.' });
      }

      if (line.participantApproved && !['Y', 'N'].includes(line.participantApproved)) {
        errors.push({ claimReference: ref, field: 'ParticipantApproved', message: 'ParticipantApproved must be Y or N.' });
      }

      // §5.7: RequestedAmount must reconcile to the billable quantity × unit
      // price (skipped for cancellations, whose amount is a fee, not qty×rate).
      if (claimType !== 'CANCELLATION' && line.requestedAmount != null) {
        const billable = Number(line.quantity) > 0 ? Number(line.quantity) : Number(line.hours);
        const expected = round2(billable * (Number(line.unitPrice) || 0));
        if (Math.abs(expected - round2(line.requestedAmount)) > 0.001) {
          errors.push({
            claimReference: ref,
            field: 'RequestedAmount',
            message: 'RequestedAmount does not equal Quantity/Hours × UnitPrice.',
          });
        }
      }

      // §5.7: every service date must render in the configured BPR date format.
      if (!BPR_DATE_PATTERN.test(formatNdisDate(line.serviceDate))) {
        errors.push({
          claimReference: ref,
          field: 'SupportsDeliveredFrom',
          message: `Service date is not in the required ${BPR_DATE_FORMAT} format.`,
        });
      }

      // Price cap + catalogue existence check — tolerant when the catalog is
      // unavailable.
      if (line.supportNumber && line.unitPrice >= 0) {
        try {
          const result = await priceValidationService.validatePrice(
            line.supportNumber,
            line.unitPrice,
            normalizeOrgState(line.state) || normalizeOrgState(orgState) || 'NSW',
            line.providerType || 'standard',
            line.serviceDate ? new Date(line.serviceDate) : new Date(),
            { organizationId },
          );
          if (result && result.status === 'invalid_item') {
            errors.push({
              claimReference: ref,
              field: 'SupportNumber',
              message: `Support item not in the NDIS catalogue: ${line.supportNumber}.`,
            });
          } else if (result && result.isValid === false) {
            errors.push({ claimReference: ref, field: 'UnitPrice', message: result.message || 'Unit price exceeds the NDIS cap.' });
          }
        } catch (_) {
          warnings.push({ claimReference: ref, message: 'Price cap not verified (catalog unavailable).' });
        }
      }
    }

    return { errors, warnings };
  }

  /**
   * Build the 16-column BPR CSV (UTF-8, DD/MM/YYYY), exactly per the myplace
   * 2026-27 template. The date order comes from `BPR_DATE_FORMAT`.
   */
  buildCsv(lines, { registrationNumber, abn }) {
    const rows = [BPR_HEADERS.join(',')];
    for (const line of lines) {
      const fromDate = formatNdisDate(line.serviceDate);
      const toDate = line.serviceEndDate ? formatNdisDate(line.serviceEndDate) : fromDate;
      const hourly = line.isHourly !== undefined ? line.isHourly : Number(line.hours) > 0;
      rows.push(
        [
          registrationNumber,
          line.ndisNumber,
          fromDate,
          toDate,
          line.supportNumber,
          line.claimReference,
          hourly ? '' : round2(line.quantity).toFixed(2),
          hourly ? round2(line.hours).toFixed(2) : '',
          round2(line.unitPrice).toFixed(2),
          line.gstCode || 'P2',
          line.authorisedBy || '',
          line.participantApproved || 'Y',
          line.inKindFundingProgramCode || '',
          normalizeClaimType(line.claimType || 'STANDARD'),
          line.cancellationReason || '',
          abn,
        ]
          .map(csvEscape)
          .join(','),
      );
    }
    return rows.join('\r\n');
  }

  async listBatches(organizationId) {
    return ClaimBatch.find({ organizationId }).sort({ createdAt: -1 });
  }

  /**
   * Record that the generated BPR was uploaded to the portal.
   * The portal has no public API, so this is the human/automation evidence
   * that the batch left the building, plus the portal receipt reference.
   */
  async submitBatch(organizationId, batchId, opts = {}, actor = '') {
    const batch = await ClaimBatch.findOne({ _id: batchId, organizationId });
    if (!batch) return { notFound: true };

    if (!['generated', 'partial', 'failed'].includes(batch.status)) {
      return { invalidState: true, status: batch.status };
    }

    const submittedAt = opts.submittedAt ? new Date(opts.submittedAt) : new Date();
    if (Number.isNaN(submittedAt.getTime())) {
      const err = new Error('submittedAt must be a valid date.');
      err.statusCode = 400;
      err.code = 'INVALID_SUBMITTED_AT';
      throw err;
    }

    batch.status = 'submitted';
    batch.submittedBy = actor || '';
    batch.submittedAt = submittedAt;
    batch.portalReference = String(opts.portalReference || '').slice(0, 120);
    await batch.save();

    logger.business('NDIS Claim Batch Submitted', {
      event: 'ndis_claim_batch_submitted',
      organizationId,
      batchId: String(batch._id),
      portalReference: batch.portalReference,
    });

    return { batch };
  }

  /**
   * Record a remittance/payment against a submitted batch.
   * `paidAmount` is the amount actually paid by the NDIA for this batch.
   */
  async recordRemittance(organizationId, batchId, opts = {}, actor = '') {
    const batch = await ClaimBatch.findOne({ _id: batchId, organizationId });
    if (!batch) return { notFound: true };

    if (!['submitted', 'reconciled', 'partial', 'failed', 'paid'].includes(batch.status)) {
      return { invalidState: true, status: batch.status };
    }

    const paidAmount = round2(opts.paidAmount);
    if (!Number.isFinite(paidAmount) || paidAmount < 0) {
      const err = new Error('paidAmount must be a non-negative number.');
      err.statusCode = 400;
      err.code = 'INVALID_PAID_AMOUNT';
      throw err;
    }

    const paidAt = opts.paidAt ? new Date(opts.paidAt) : new Date();
    if (Number.isNaN(paidAt.getTime())) {
      const err = new Error('paidAt must be a valid date.');
      err.statusCode = 400;
      err.code = 'INVALID_PAID_AT';
      throw err;
    }

    const total = round2(batch.totals?.amount);
    const status =
      paidAmount >= total - 0.01 && total > 0
        ? 'paid'
        : paidAmount > 0
          ? 'part_paid'
          : 'unpaid';

    batch.remittance = {
      ...(batch.remittance?.toObject?.() || batch.remittance || {}),
      status,
      paidAmount,
      paidAt,
      reference: String(opts.reference || '').slice(0, 120),
      notes: String(opts.notes || '').slice(0, 1000),
      importedBy: actor || '',
      importedAt: new Date(),
    };

    if (status === 'paid') {
      batch.status = 'paid';
    } else if (batch.status !== 'failed') {
      batch.status = 'partial';
    }
    await batch.save();

    logger.business('NDIS Claim Remittance Recorded', {
      event: 'ndis_claim_remittance_recorded',
      organizationId,
      batchId: String(batch._id),
      paidAmount,
      status,
    });

    return {
      batch,
      outstanding: round2(Math.max(0, total - paidAmount)),
    };
  }

  /**
   * Create a replacement batch from rejected lines, with fresh claim
   * references. The original rejected lines are linked to the new batch so the
   * same rejection cannot be resubmitted twice.
   */
  async resubmitRejected(organizationId, batchId, actor = '') {
    const original = await ClaimBatch.findOne({ _id: batchId, organizationId });
    if (!original) return { notFound: true };
    if (original.resubmittedBatchId) {
      return {
        alreadyResubmitted: true,
        batchId: original.resubmittedBatchId.toString(),
      };
    }

    const rejected = await ClaimLine.find({
      batchId: original._id,
      organizationId,
      status: 'rejected',
    }).lean();
    if (rejected.length === 0) return { noRejected: true };

    const batchHash = crypto.randomBytes(4).toString('hex');
    const shortOrg = String(organizationId).slice(-6);
    const existingRefs = new Set(
      (await ClaimLine.find({ organizationId }, 'claimReference').lean()).map(
        (l) => l.claimReference,
      ),
    );

    let seq = 1;
    const lines = rejected.map((line) => {
      let ref;
      do {
        ref = `CN-${shortOrg}-${batchHash}-R${String(seq).padStart(5, '0')}`;
        seq += 1;
      } while (existingRefs.has(ref));
      existingRefs.add(ref);
      return {
        clientId: line.clientId,
        ndisNumber: line.ndisNumber,
        invoiceId: line.invoiceId,
        shiftId: line.shiftId,
        supportNumber: line.supportNumber,
        serviceDate: line.serviceDate,
        quantity: line.quantity,
        hours: line.hours,
        unitPrice: line.unitPrice,
        gstCode: line.gstCode,
        claimType: line.claimType,
        cancellationReason: line.cancellationReason,
        authorisedBy: line.authorisedBy,
        participantApproved: line.participantApproved,
        inKindFundingProgramCode: line.inKindFundingProgramCode,
        claimReference: ref,
        requestedAmount: line.requestedAmount,
        isHourly: Number(line.hours) > 0,
      };
    });

    const validation = await this.validateLines(lines, {
      registrationNumber: original.registrationNumber,
      abn: original.abn,
      organizationId,
    });
    if (validation.errors.length > 0) {
      const err = new Error('Rejected-line resubmission failed pre-export validation.');
      err.statusCode = 422;
      err.code = 'CLAIM_VALIDATION_FAILED';
      err.validation = validation;
      throw err;
    }

    const totalAmount = round2(
      lines.reduce((sum, line) => sum + line.requestedAmount, 0),
    );

    const batch = await ClaimBatch.create({
      organizationId,
      period: original.period,
      status: 'generated',
      fundingType: 'ndia_managed',
      registrationNumber: original.registrationNumber,
      abn: original.abn,
      totals: { lines: lines.length, amount: totalAmount },
      generatedBy: actor,
      generatedAt: new Date(),
      createdBy: actor,
      resubmissionOf: original._id,
    });

    await ClaimLine.insertMany(
      lines.map((line) => ({
        batchId: batch._id,
        organizationId,
        clientId: line.clientId,
        ndisNumber: line.ndisNumber,
        invoiceId: line.invoiceId,
        shiftId: line.shiftId,
        supportNumber: line.supportNumber,
        serviceDate: line.serviceDate,
        quantity: line.quantity,
        hours: line.hours,
        unitPrice: line.unitPrice,
        gstCode: line.gstCode,
        claimType: line.claimType,
        cancellationReason: line.cancellationReason,
        authorisedBy: line.authorisedBy,
        participantApproved: line.participantApproved,
        inKindFundingProgramCode: line.inKindFundingProgramCode,
        claimReference: line.claimReference,
        requestedAmount: line.requestedAmount,
      })),
    );

    const csv = this.buildCsv(lines, {
      registrationNumber: original.registrationNumber,
      abn: original.abn,
    });
    await this._storeCsv(batch, csv, organizationId);
    await batch.save();

    await ClaimLine.updateMany(
      { _id: { $in: rejected.map((line) => line._id) } },
      { $set: { resubmittedInBatchId: batch._id } },
    );
    original.resubmittedBatchId = batch._id;
    await original.save();

    logger.business('NDIS Claim Rejected Lines Resubmitted', {
      event: 'ndis_claim_resubmitted',
      organizationId,
      originalBatchId: String(original._id),
      newBatchId: String(batch._id),
      lines: lines.length,
    });

    return { batch, csv, lineCount: lines.length, validation };
  }

  async getBatch(organizationId, batchId) {
    const batch = await ClaimBatch.findOne({ _id: batchId, organizationId });
    if (!batch) return null;
    const lines = await ClaimLine.find({ batchId: batch._id, organizationId });
    return { batch, lines };
  }

  /**
   * Persist the generated CSV to the shared Cloudflare R2 storage pipeline and
   * record a storage reference on the batch (F6.4).
   *
   * Falls back to an inline base64 payload when R2 is not configured or the
   * upload fails, so batch generation never fails on a storage outage.
   */
  async _storeCsv(batch, csv, organizationId) {
    // Deterministic AND environment-scoped: a retry overwrites the same
    // object, and a dev batch can never overwrite a prod claim CSV.
    const key = scopePath(`claimBatches/${this._sanitizeKeySegment(organizationId)}/${batch._id}.csv`);

    if (isR2Configured()) {
      try {
        const { key: storedKey, location } = await uploadBufferToR2({
          buffer: Buffer.from(csv, 'utf8'),
          key,
          contentType: 'text/csv',
        });
        batch.fileRef = storedKey;
        batch.fileUrl = location;
        batch.storageProvider = 'r2';
        return;
      } catch (error) {
        logger.warn('NDIS claim CSV upload to R2 failed; storing inline', {
          error: error.message,
          batchId: batch._id?.toString?.(),
        });
      }
    }

    batch.fileRef = Buffer.from(csv, 'utf8').toString('base64');
    batch.fileUrl = '';
    batch.storageProvider = 'inline';
  }

  _sanitizeKeySegment(value) {
    return String(value ?? '')
      .replace(/[^a-zA-Z0-9_-]/g, '')
      .slice(0, 64) || 'unknown';
  }

  _objectIdOrNull(value) {
    const mongoose = require('mongoose');
    return mongoose.Types.ObjectId.isValid(value) ? value : null;
  }

  /**
   * Milestone 5.2: Import BPRF and reconcile claim batch, updating lines and cascading
   * payment/rejection statuses to Invoice models and their audit trails.
   */
  async reconcileBPRF(organizationId, batchId, fileContent, actor = '') {
    const result = await ndisClaimResultsService.importResults(
      organizationId,
      batchId,
      fileContent,
      actor,
    );
    if (result.notFound) return result;

    await this.reconcileInvoicesForBatch(organizationId, batchId, actor);
    return result;
  }

  /**
   * Milestone 5.2: Update invoice payment status, balance due, payment transactions, and
   * audit trail change history for all invoices linked to this batch.
   */
  async reconcileInvoicesForBatch(organizationId, batchId, actor = '') {
    const claimLines = await ClaimLine.find({ batchId, organizationId }).lean();
    if (!claimLines || !claimLines.length) return;

    const linesByInvoice = new Map();
    for (const line of claimLines) {
      if (!line.invoiceId) continue;
      const invId = String(line.invoiceId);
      if (!linesByInvoice.has(invId)) linesByInvoice.set(invId, []);
      linesByInvoice.get(invId).push(line);
    }

    for (const [invId, lines] of linesByInvoice.entries()) {
      const invoice = await Invoice.findOne({ _id: invId, organizationId });
      if (!invoice) continue;

      const totalPaidOnBatch = round2(
        lines.reduce(
          (sum, l) =>
            sum +
            (l.status === 'reconciled' || l.status === 'accepted'
              ? Number(l.paidAmount) || Number(l.requestedAmount) || 0
              : 0),
          0,
        ),
      );
      const hasRejections = lines.some((l) => l.status === 'rejected');
      const allRejected = lines.every((l) => l.status === 'rejected');

      const invoiceTotal = round2(invoice.financialSummary?.totalAmount || 0);
      const priorPaid = round2(invoice.payment?.paidAmount || 0);
      const newPaidAmount = round2(priorPaid + totalPaidOnBatch);
      const balanceDue = round2(Math.max(0, invoiceTotal - newPaidAmount));

      if (totalPaidOnBatch > 0) {
        invoice.payment = invoice.payment || {};
        invoice.payment.paidAmount = newPaidAmount;
        invoice.payment.balanceDue = balanceDue;
        invoice.payment.status = balanceDue <= 0.01 ? 'paid' : 'partial';
        if (balanceDue <= 0.01) {
          invoice.payment.paidDate = new Date();
          invoice.workflow = invoice.workflow || {};
          invoice.workflow.status = 'paid';
        }

        invoice.payment.transactions = invoice.payment.transactions || [];
        invoice.payment.transactions.push({
          date: new Date(),
          amount: totalPaidOnBatch,
          method: 'ndia_bulk_claim',
          reference: lines[0]?.remittanceReference || `BPR-${batchId}`,
          status: 'success',
          notes: `NDIS BPRF payment reconciliation for batch ${batchId}`,
        });
      }

      invoice.auditTrail = invoice.auditTrail || { changeHistory: [] };
      invoice.auditTrail.changeHistory = invoice.auditTrail.changeHistory || [];
      invoice.auditTrail.updatedAt = new Date();
      invoice.auditTrail.updatedBy = actor || 'system';

      if (totalPaidOnBatch > 0) {
        invoice.auditTrail.changeHistory.push({
          timestamp: new Date(),
          userId: actor || 'system',
          action: 'ndis_claim_paid',
          reason: `Reconciled payment from NDIS Claim Batch ${batchId}`,
          changes: { paidAmount: totalPaidOnBatch, newTotalPaid: newPaidAmount, balanceDue, status: invoice.payment.status },
        });
      }

      if (hasRejections) {
        const rejections = lines
          .filter((l) => l.status === 'rejected')
          .map((l) => ({ ref: l.claimReference, reason: l.rejectionReason, amount: l.requestedAmount }));
        invoice.auditTrail.changeHistory.push({
          timestamp: new Date(),
          userId: actor || 'system',
          action: 'ndis_claim_rejected',
          reason: `NDIA rejected ${rejections.length} line(s) in Claim Batch ${batchId}`,
          changes: { rejections, allRejected },
        });
      }

      if (typeof invoice.save === 'function') {
        await invoice.save();
      }
    }
  }
}

module.exports = new NDISClaimService();
module.exports.formatNdisDate = formatNdisDate;
module.exports.isValidAbn = isValidAbn;
module.exports.isHourlyUnit = isHourlyUnit;
module.exports.BPR_HEADERS = BPR_HEADERS;
