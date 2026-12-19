/**
 * Client invoice period run.
 *
 * Turns a period's worked times into NDIS client invoices:
 *  - each shift is split into NDIS time-band segments (weekday day/evening/night,
 *    Saturday, Sunday, Public Holiday) in Australia/Sydney, with unpaid breaks
 *    deducted;
 *  - each segment is billed against the band-specific support item sibling
 *    (same item stem, band suffix in the catalogue name);
 *  - the unit price is the approved client/org custom price or fallback base
 *    rate when configured, otherwise the NDIS cap for the client's state and
 *    service postcode; prices above the cap are clamped;
 *  - registration rules apply (unregistered orgs: modifier categories clamped
 *    to cap × factor, blocked categories skipped unless explicitly overridden
 *    with a reason);
 *  - SIL clients (active roster of care) delegate to silBillingService.
 *
 * Runs are idempotent per client + period via metadata.periodKey, and
 * persist:false returns a preview without writing anything.
 */

const Organization = require('../models/Organization');
const Client = require('../models/Client');
const ClientAssignment = require('../models/ClientAssignment');
const WorkedTime = require('../models/WorkedTime');
const SupportItem = require('../models/SupportItem');
const SILRosterOfCare = require('../models/SILRosterOfCare');
const { Invoice } = require('../models/Invoice');
const holidayService = require('./holidayService');
const ndisTimeBandService = require('./ndisTimeBandService');
const ndisRegistrationPricingService = require('./ndisRegistrationPricingService');
const { priceValidationService } = require('./priceValidationService');
const invoiceGenerationService = require('./invoiceGenerationService');
const { InvoiceManagementService: invoiceManagementService } = require('./invoiceManagementService');
const silBillingService = require('./silBillingService');
const billingRoutingService = require('./billingRoutingService');
const schadsService = require('./schadsService');
const { createLogger } = require('../utils/logger');

const logger = createLogger('ClientInvoicePeriodService');

const { TIME_ZONE, BAND_LABELS, splitShiftIntoBands, stripBandSuffix } = ndisTimeBandService;
const { zonedWallClockToUtc } = schadsService._internal;
const MS_PER_DAY = 24 * 60 * 60 * 1000;
const MS_PER_MIN = 60 * 1000;

function round2(value) {
  return Math.round((Number(value) || 0) * 100) / 100;
}

function parseDateOnly(value) {
  if (!value) return null;
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    return new Date(Date.UTC(value.getUTCFullYear(), value.getUTCMonth(), value.getUTCDate()));
  }
  const s = String(value).trim();
  const match = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (match) return new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  const parsed = new Date(s);
  if (Number.isNaN(parsed.getTime())) return null;
  return new Date(Date.UTC(parsed.getUTCFullYear(), parsed.getUTCMonth(), parsed.getUTCDate()));
}

function dateKeyOf(date) {
  return date.toISOString().slice(0, 10);
}

/** Parse "HH:mm", "HH:mm:ss", "h:mm am/pm" → { h, min } or null. */
function parseClock(value) {
  if (!value) return null;
  const s = String(value).trim();
  const ampm = s.match(/^(\d{1,2}):(\d{2})(?::\d{2})?\s*([AaPp][Mm])$/);
  if (ampm) {
    let h = Number(ampm[1]) % 12;
    if (ampm[3].toLowerCase() === 'pm') h += 12;
    return { h, min: Number(ampm[2]) };
  }
  const hm = s.match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
  if (hm) {
    const h = Number(hm[1]);
    const min = Number(hm[2]);
    if (h > 23 || min > 59) return null;
    return { h, min };
  }
  return null;
}

function breakMinutesFromShift(workedTime) {
  if (!workedTime) return 0;
  const direct = Number(workedTime.breakDuration ?? workedTime.breakMinutes);
  if (Number.isFinite(direct) && direct > 0) return direct;
  const raw = workedTime.shiftBreak;
  if (raw == null || raw === '' || raw === false) return 0;
  if (typeof raw === 'number') return raw > 0 ? raw : 0;
  if (typeof raw === 'object') {
    const candidate = Number(raw.durationMinutes ?? raw.minutes ?? raw.totalMinutes ?? raw.duration);
    if (Number.isFinite(candidate) && candidate > 0) return candidate;
    if (raw.start && raw.end) {
      const start = new Date(raw.start);
      const end = new Date(raw.end);
      if (!Number.isNaN(start.getTime()) && !Number.isNaN(end.getTime()) && end > start) {
        return Math.round((end.getTime() - start.getTime()) / MS_PER_MIN);
      }
    }
    return 0;
  }
  const str = String(raw).trim();
  if (/^(no|none|false|0)$/i.test(str)) return 0;
  if (/^\d+(\.\d+)?$/.test(str)) return Number(str);
  const hm = str.match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
  if (hm) return Number(hm[1]) * 60 + Number(hm[2]);
  const anyNumber = str.match(/(\d+(?:\.\d+)?)/);
  return anyNumber ? Number(anyNumber[1]) : 0;
}

/**
 * Resolve a worked-time record to concrete shift start/end instants.
 * Prefers stored Date fields, then Sydney wall-clock fields
 * (shiftDate + shiftStartTime/shiftEndTime), rolling the end past midnight
 * when it is not after the start.
 */
function resolveShiftWindow(workedTime, timeZone = TIME_ZONE) {
  const wt = workedTime || {};
  const storedStart = wt.startTime ? new Date(wt.startTime) : null;
  const storedEnd = wt.endTime ? new Date(wt.endTime) : null;
  const validStart = storedStart && !Number.isNaN(storedStart.getTime()) ? storedStart : null;
  const validEnd = storedEnd && !Number.isNaN(storedEnd.getTime()) ? storedEnd : null;

  if (validStart) {
    if (validEnd && validEnd.getTime() > validStart.getTime()) {
      return { start: validStart, end: validEnd };
    }
    return { start: validStart, end: null };
  }

  let dateKey = null;
  if (typeof wt.shiftDate === 'string' && /^\d{4}-\d{2}-\d{2}/.test(wt.shiftDate)) {
    dateKey = wt.shiftDate.slice(0, 10);
  } else if (wt.workDate) {
    const workDate = new Date(wt.workDate);
    if (!Number.isNaN(workDate.getTime())) dateKey = workDate.toISOString().slice(0, 10);
  } else if (wt.date) {
    const date = new Date(wt.date);
    if (!Number.isNaN(date.getTime())) dateKey = date.toISOString().slice(0, 10);
  }

  const startClock = parseClock(wt.shiftStartTime);
  if (!dateKey || !startClock) return { start: null, end: null };

  const [year, month, day] = dateKey.split('-').map(Number);
  const start = zonedWallClockToUtc(year, month, day, startClock.h, startClock.min, timeZone);
  const endClock = parseClock(wt.shiftEndTime);
  if (!endClock) return { start, end: null };

  let end = zonedWallClockToUtc(year, month, day, endClock.h, endClock.min, timeZone);
  if (end.getTime() <= start.getTime()) {
    const next = new Date(Date.UTC(year, month - 1, day + 1));
    end = zonedWallClockToUtc(
      next.getUTCFullYear(),
      next.getUTCMonth() + 1,
      next.getUTCDate(),
      endClock.h,
      endClock.min,
      timeZone,
    );
  }
  return { start, end };
}

/** Run a mongoose query (chainable) or a plain promise; always returns a value. */
async function runQuery(query, sortBy) {
  let q = query;
  if (q && sortBy && typeof q.sort === 'function') q = q.sort(sortBy);
  if (q && typeof q.lean === 'function') q = await q.lean();
  else q = await q;
  return q || null;
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function findEffectiveSupportItem({ supportItemNumber, supportItemName, serviceDate }) {
  const effectiveQuery = {
    isActive: { $ne: false },
    startDate: { $lte: serviceDate },
    $or: [{ endDate: null }, { endDate: { $gte: serviceDate } }],
  };
  if (supportItemNumber) effectiveQuery.supportItemNumber = supportItemNumber;
  if (supportItemName) {
    effectiveQuery.supportItemName = {
      $regex: `^${escapeRegExp(supportItemName)}$`,
      $options: 'i',
    };
  }
  let item = await runQuery(SupportItem.findOne(effectiveQuery), { startDate: -1 });
  if (item) return item;

  const fallbackQuery = { isActive: { $ne: false } };
  if (supportItemNumber) fallbackQuery.supportItemNumber = supportItemNumber;
  if (supportItemName) {
    fallbackQuery.supportItemName = {
      $regex: `^${escapeRegExp(supportItemName)}$`,
      $options: 'i',
    };
  }
  item = await runQuery(SupportItem.findOne(fallbackQuery), { startDate: -1 });
  return item;
}

/**
 * Resolve the support item for a time band.
 * Returns { item, supportItemNumber, resolved, reason }.
 *  - Band-priced item (name ends with a band suffix): find the sibling with
 *    the same stem and the band label (High Intensity stem for high-intensity
 *    work). Falls back to the base item with resolved:false + warning.
 *  - Unbanded item (e.g. sleepover): returns the base item, resolved:true.
 */
async function resolveBandItem(baseNumber, band, { providerType = 'standard', serviceDate, cache } = {}) {
  const dateKey = dateKeyOf(serviceDate instanceof Date ? serviceDate : new Date(serviceDate));
  const baseCacheKey = `${baseNumber}|${dateKey}`;
  let baseItem = cache?.baseItems.get(baseCacheKey);
  if (baseItem === undefined) {
    baseItem = await findEffectiveSupportItem({ supportItemNumber: baseNumber, serviceDate });
    cache?.baseItems.set(baseCacheKey, baseItem);
  }
  if (!baseItem) {
    return { item: null, supportItemNumber: baseNumber, resolved: false, reason: 'item_missing' };
  }

  const stem = stripBandSuffix(baseItem.supportItemName);
  if (!stem) {
    return {
      item: baseItem,
      supportItemNumber: baseItem.supportItemNumber,
      resolved: true,
      reason: 'not_band_priced',
    };
  }

  let targetStem = stem;
  if (providerType === 'highIntensity' && !/high intensity$/i.test(stem)) {
    targetStem = stem.replace(/\s-\sStandard$/i, ' - High Intensity');
  }
  const targetName = `${targetStem} - ${BAND_LABELS[band]}`;
  const siblingCacheKey = `${targetName}|${dateKey}`;
  let sibling = cache?.bandItems.get(siblingCacheKey);
  if (sibling === undefined) {
    sibling = await findEffectiveSupportItem({ supportItemName: targetName, serviceDate });
    cache?.bandItems.set(siblingCacheKey, sibling);
  }
  if (sibling) {
    return {
      item: sibling,
      supportItemNumber: sibling.supportItemNumber,
      resolved: true,
      reason: 'band_sibling',
    };
  }
  return {
    item: baseItem,
    supportItemNumber: baseItem.supportItemNumber,
    resolved: false,
    reason: 'sibling_missing',
  };
}

function providerTypeFor(workedTime, assignment) {
  if (workedTime.highIntensity || assignment?.highIntensity) return 'highIntensity';
  return String(workedTime.providerType || '').toLowerCase() === 'highintensity'
    ? 'highIntensity'
    : 'standard';
}

function serviceStateFor(workedTime, client, org) {
  const raw = workedTime.state || client.clientState || org?.address?.state || 'NSW';
  const value = String(raw).trim().toUpperCase();
  return value.startsWith('AU-') ? value.slice(3) : value;
}

function servicePostcodeFor(workedTime, client, org) {
  return (
    workedTime.serviceLocationPostcode ||
    workedTime.postcode ||
    client.clientZip ||
    org?.address?.postcode ||
    null
  );
}

/**
 * Price one band segment. Returns
 *  { lineItem } | { skip: 'missing_price' | 'blocked_category', ... }.
 */
async function priceSegment({
  item,
  supportItemNumber,
  resolvedFrom,
  bandItemResolved,
  segment,
  workedTime,
  client,
  organizationId,
  registration,
  providerType,
  state,
  servicePostcode,
  allowBlockedItems,
  overrideReason,
  warnings,
}) {
  // The service day is the Sydney calendar date of the segment (NDIS claims
  // and BPR export read the UTC calendar day of line.date, so it must be the
  // local service date, not the UTC instant of midnight Sydney).
  const serviceDate = new Date(`${segment.date}T00:00:00.000Z`);

  let pricing = null;
  try {
    pricing = await invoiceGenerationService.getPricingForItem(
      supportItemNumber,
      organizationId,
      client._id,
      state,
      providerType,
      servicePostcode,
    );
  } catch (error) {
    logger.warn('Custom pricing lookup failed during period run', {
      supportItemNumber,
      error: error.message,
    });
  }
  const rawPrice = Number(pricing?.price);
  const customPrice = Number.isFinite(rawPrice) && rawPrice > 0 ? rawPrice : null;

  let validation = null;
  try {
    validation = await priceValidationService.validatePrice(
      supportItemNumber,
      customPrice ?? 0,
      state,
      providerType,
      serviceDate,
      { servicePostcode },
    );
  } catch (error) {
    validation = { isValid: false, status: 'validation_error', priceCap: null, message: error.message };
  }

  const status = validation?.status;
  const capValue = Number(validation?.priceCap);
  const cap = validation?.priceCap != null && Number.isFinite(capValue) ? capValue : null;

  let unitPrice;
  let pricingSource;
  if (status === 'quotable_support') {
    if (customPrice == null) {
      warnings.push({
        code: 'missing_price',
        message: `No quote price configured for quotable item ${supportItemNumber}`,
        clientEmail: client.clientEmail,
        clientId: String(client._id),
        supportItemNumber,
        serviceDate: dateKeyOf(serviceDate),
      });
      return { skip: 'missing_price' };
    }
    unitPrice = customPrice;
    pricingSource = pricing?.source || 'custom';
  } else if (status === 'invalid_item' || status === 'invalid_date' || status === 'no_cap_found' || status === 'invalid_state' || status === 'invalid_input' || status === 'validation_error' || status === 'invalid_region') {
    warnings.push({
      code: 'missing_price',
      message: `Cannot price ${supportItemNumber} on ${dateKeyOf(serviceDate)}: ${validation?.message || status}`,
      clientEmail: client.clientEmail,
      clientId: String(client._id),
      supportItemNumber,
      serviceDate: dateKeyOf(serviceDate),
      reason: status,
    });
    return { skip: 'missing_price' };
  } else if (cap != null) {
    const proposed = customPrice ?? cap;
    if (proposed > cap + 0.005) {
      unitPrice = cap;
      pricingSource = 'ndis_cap_clamped';
      warnings.push({
        code: 'price_capped',
        message: `Price ${round2(proposed)} for ${supportItemNumber} exceeded the NDIS cap ${cap} and was clamped`,
        clientEmail: client.clientEmail,
        clientId: String(client._id),
        supportItemNumber,
        serviceDate: dateKeyOf(serviceDate),
        proposedPrice: round2(proposed),
        priceCap: cap,
      });
    } else {
      unitPrice = proposed;
      pricingSource = customPrice != null ? pricing?.source || 'custom' : 'ndis_cap';
    }
  } else {
    if (customPrice == null) {
      warnings.push({
        code: 'missing_price',
        message: `No price or NDIS cap available for ${supportItemNumber}`,
        clientEmail: client.clientEmail,
        clientId: String(client._id),
        supportItemNumber,
        serviceDate: dateKeyOf(serviceDate),
      });
      return { skip: 'missing_price' };
    }
    unitPrice = customPrice;
    pricingSource = pricing?.source || 'custom';
  }

  const unit = String(item.unit || 'H').toUpperCase();
  const hours = round2(segment.hours);
  const quantity = unit === 'H' ? hours : 1;
  const price = unit === 'H' ? round2(unitPrice) : round2(unitPrice * hours);

  const lineItem = {
    supportItemNumber,
    ndisItemNumber: supportItemNumber,
    supportItemName: item.supportItemName,
    ndisItemName: item.supportItemName,
    description: `${supportItemNumber} - ${item.supportItemName || ''}`.trim(),
    price,
    unitPrice: price,
    quantity,
    unit: item.unit || 'H',
    totalPrice: round2(price * quantity),
    date: serviceDate,
    organizationId,
    clientId: String(client._id),
    clientEmail: client.clientEmail,
    providerType,
    serviceLocationPostcode: servicePostcode || null,
    gstCode: 'P2',
    priceCap: cap,
    exceedsPriceCap: false,
    pricingMetadata: {
      timeBand: segment.bandLabel,
      band: segment.band,
      segmentStart: segment.start.toISOString(),
      segmentEnd: segment.end.toISOString(),
      hours,
      workedTimeId: String(workedTime._id || ''),
      employeeEmail: workedTime.userEmail || '',
      pricingSource,
      isCustomPricing: Boolean(pricing?.isCustom),
      basePrice: customPrice != null ? round2(customPrice) : price,
      priceCapApplied: cap,
      priceCapBase: validation?.validationDetails?.priceCapBase ?? cap,
      mmmRating: validation?.validationDetails?.mmmRating ?? null,
      mmmMultiplier: validation?.validationDetails?.mmmMultiplier ?? 1,
      servicePostcode: servicePostcode || null,
      resolvedFrom,
      bandItemResolved,
    },
  };

  // Registration rules (unregistered orgs): blocked categories are excluded
  // unless explicitly overridden; modifier categories are clamped to cap × factor.
  const supportItemForRule =
    cap != null && ndisRegistrationPricingService.capOf(item) == null
      ? { ...item, priceCaps: { ...(item.priceCaps || {}), national: cap } }
      : item;
  const ruleResult = ndisRegistrationPricingService.applyRuleToLine(lineItem, {
    status: registration,
    supportItem: supportItemForRule,
    serviceDate,
    allowBlockedItems,
    overrideReason,
  });

  if (!ruleResult.include) {
    warnings.push({
      code: 'blocked_category',
      message: `Category ${ruleResult.rule?.category} (${ruleResult.rule?.key}) cannot be invoiced by an unregistered provider — ${supportItemNumber} on ${dateKeyOf(serviceDate)} skipped`,
      clientEmail: client.clientEmail,
      clientId: String(client._id),
      supportItemNumber,
      serviceDate: dateKeyOf(serviceDate),
      rule: ruleResult.rule?.key,
      category: ruleResult.rule?.category,
    });
    return { skip: 'blocked_category', rule: ruleResult.rule };
  }

  lineItem.totalPrice = round2(lineItem.unitPrice * lineItem.quantity);
  const adjustment = lineItem.pricingMetadata?.registrationAdjustment;
  if (
    ruleResult.rule?.kind === 'modifier' &&
    adjustment &&
    adjustment.adjustedFrom != null &&
    lineItem.unitPrice < adjustment.adjustedFrom
  ) {
    warnings.push({
      code: 'registration_clamped',
      message: `Unregistered provider price for ${supportItemNumber} clamped to $${lineItem.unitPrice} (cap $${adjustment.cap} × ${adjustment.factor})`,
      clientEmail: client.clientEmail,
      clientId: String(client._id),
      supportItemNumber,
      serviceDate: dateKeyOf(serviceDate),
      rule: adjustment.key,
      adjustedFrom: adjustment.adjustedFrom,
      threshold: lineItem.unitPrice,
    });
  }

  return { lineItem };
}

async function buildLineItemsForShift({
  workedTime,
  assignment,
  client,
  org,
  registration,
  holidaySet,
  allowBlockedItems,
  overrideReason,
  warnings,
  cache,
}) {
  const baseNumber =
    assignment?.assignedNdisItemNumber ||
    workedTime.ndisItem?.itemNumber ||
    workedTime.ndisItem?.supportItemNumber ||
    workedTime.ndisItemNumber ||
    null;
  if (!baseNumber) {
    warnings.push({
      code: 'missing_support_item',
      message: 'Worked time has no assigned NDIS support item',
      clientEmail: client.clientEmail,
      clientId: String(client._id),
      workedTimeId: String(workedTime._id || ''),
    });
    return [];
  }

  const providerType = providerTypeFor(workedTime, assignment);
  const state = serviceStateFor(workedTime, client, org);
  const servicePostcode = servicePostcodeFor(workedTime, client, org);
  const window = resolveShiftWindow(workedTime);
  if (!window.start) {
    warnings.push({
      code: 'invalid_shift_time',
      message: 'Worked time has no usable start/end time',
      clientEmail: client.clientEmail,
      clientId: String(client._id),
      workedTimeId: String(workedTime._id || ''),
    });
    return [];
  }

  const segments = splitShiftIntoBands({
    startTime: window.start,
    endTime: window.end,
    totalHours: workedTime.totalHours,
    breakMinutes: breakMinutesFromShift(workedTime),
    holidaySet,
  });
  if (segments.length === 0) {
    warnings.push({
      code: 'zero_hours_shift',
      message: 'Worked time has no paid hours',
      clientEmail: client.clientEmail,
      clientId: String(client._id),
      workedTimeId: String(workedTime._id || ''),
    });
    return [];
  }

  const lineItems = [];
  for (const segment of segments) {
    const resolved = await resolveBandItem(baseNumber, segment.band, {
      providerType,
      serviceDate: new Date(`${segment.date}T00:00:00.000Z`),
      cache,
    });
    if (!resolved.item) {
      warnings.push({
        code: 'missing_price',
        message: `Support item ${baseNumber} not found in the NDIS catalogue`,
        clientEmail: client.clientEmail,
        clientId: String(client._id),
        supportItemNumber: baseNumber,
        serviceDate: segment.date,
      });
      continue;
    }
    if (!resolved.resolved && resolved.reason === 'sibling_missing') {
      warnings.push({
        code: 'unresolved_band_item',
        message: `No ${segment.bandLabel} variant of ${baseNumber} (${resolved.item.supportItemName}) found — billed against the base item`,
        clientEmail: client.clientEmail,
        clientId: String(client._id),
        supportItemNumber: baseNumber,
        serviceDate: segment.date,
        band: segment.band,
      });
    }

    const priced = await priceSegment({
      item: resolved.item,
      supportItemNumber: resolved.supportItemNumber,
      resolvedFrom: baseNumber,
      bandItemResolved: resolved.resolved,
      segment,
      workedTime,
      client,
      organizationId: String(client.organizationId || org?._id || ''),
      registration,
      providerType,
      state,
      servicePostcode,
      allowBlockedItems,
      overrideReason,
      warnings,
    });
    if (priced.lineItem) lineItems.push(priced.lineItem);
  }
  return lineItems;
}

function clientDisplayName(client) {
  return (
    [client.clientFirstName, client.clientLastName].filter(Boolean).join(' ').trim() ||
    [client.firstName, client.lastName].filter(Boolean).join(' ').trim() ||
    client.businessName ||
    ''
  );
}

function buildInvoicePayload({ organizationId, client, lineItems, fromDate, toDate, periodKey, overrideReason, overrides, allowBlockedItems, invoiceNumber }) {
  const clientName = clientDisplayName(client);
  const clientEmail = client.clientEmail || client.email || '';
  const subtotal = round2(lineItems.reduce((sum, item) => sum + (Number(item.totalPrice) || 0), 0));
  const dueDate = new Date(toDate.getTime() + 30 * MS_PER_DAY);

  return {
    organizationId,
    invoiceNumber,
    clientId: String(client._id),
    clientEmail,
    clientName,
    lineItems,
    billing: {
      ...billingRoutingService.buildInvoiceBilling(client),
    },
    financialSummary: {
      subtotal,
      taxAmount: 0,
      discountAmount: 0,
      expenseAmount: 0,
      totalAmount: subtotal,
      currency: 'AUD',
      exchangeRate: 1.0,
      paymentTerms: 30,
      dueDate,
    },
    metadata: {
      invoiceType: 'client',
      generationMethod: 'period_run',
      category: 'NDIS',
      periodKey,
      servicePeriod: { from: fromDate, to: toDate },
      serviceStart: fromDate,
      serviceEnd: toDate,
      internalNotes: `Period invoice run ${periodKey}`,
      ...(overrides.length > 0 ? { registrationOverrides: overrides } : {}),
      ...(allowBlockedItems && overrideReason ? { registrationOverrideReason: overrideReason.trim() } : {}),
    },
    workflow: {
      status: 'generated',
      approvalRequired: false,
      currentStep: 'generated',
      nextAction: 'send',
    },
    auditTrail: {
      createdBy: 'period_run',
      createdAt: new Date(),
      updatedBy: 'period_run',
      updatedAt: new Date(),
      version: 1,
      changeHistory: [
        {
          timestamp: new Date(),
          userId: 'period_run',
          action: 'created',
          changes: { source: 'period_run', periodKey },
          reason: 'Client invoice period run',
        },
      ],
    },
    deletion: { isDeleted: false, canRestore: true },
  };
}

function collectRegistrationOverrides(lineItems) {
  const overrides = [];
  for (const item of lineItems) {
    const blocked = item?.pricingMetadata?.registrationBlocked;
    if (blocked?.overridden) {
      overrides.push({
        item: item.supportItemNumber || item.ndisItemNumber || '',
        key: blocked.key,
        category: blocked.category,
        reason: blocked.overrideReason || '',
        timestamp: new Date().toISOString(),
      });
    }
  }
  return overrides;
}

async function generatePeriodInvoices({
  organizationId,
  from,
  to,
  clientEmails = null,
  persist = true,
  allowBlockedItems = false,
  overrideReason = '',
  actor = 'system',
  silMode = 'roc_quota',
} = {}) {
  if (!organizationId) {
    return { success: false, errorCode: 'ORGANIZATION_REQUIRED', error: 'organizationId is required' };
  }
  const fromDate = parseDateOnly(from);
  const toDate = parseDateOnly(to);
  if (!fromDate || !toDate || toDate.getTime() < fromDate.getTime()) {
    return {
      success: false,
      errorCode: 'INVALID_PERIOD',
      error: 'Invalid period: from and to are required and to must be on or after from.',
    };
  }
  const reasonText = String(overrideReason || '').trim();
  if (allowBlockedItems && reasonText.length < 10) {
    return {
      success: false,
      errorCode: 'OVERRIDE_REASON_REQUIRED',
      error: 'overrideReason of at least 10 characters is required to invoice blocked categories.',
    };
  }

  const fromKey = dateKeyOf(fromDate);
  const toKey = dateKeyOf(toDate);
  const periodKey = `${fromKey}_${toKey}`;
  const endExclusive = new Date(toDate.getTime() + MS_PER_DAY);
  const warnings = [];
  const invoices = [];

  try {
    const org = await runQuery(Organization.findById(organizationId).select('name abn address organizationCode'));
    const registration = await ndisRegistrationPricingService.getRegistrationStatus(organizationId);
    const holidaySet = await holidayService.getHolidayDateKeys(organizationId, {
      startDate: fromDate,
      endDate: toDate,
    });

    const clients = (await runQuery(Client.find({ organizationId, isActive: { $ne: false }, deletedAt: null }))) || [];

    const requestedEmails = Array.isArray(clientEmails) && clientEmails.length > 0
      ? new Set(clientEmails.map((email) => String(email || '').trim().toLowerCase()).filter(Boolean))
      : null;
    const clientsByEmail = new Map();
    for (const client of clients) {
      const email = String(client.clientEmail || client.email || '').trim().toLowerCase();
      if (email) clientsByEmail.set(email, client);
    }
    if (requestedEmails) {
      for (const email of requestedEmails) {
        if (!clientsByEmail.has(email)) {
          warnings.push({
            code: 'client_not_found',
            message: `No active client found for ${email}`,
            clientEmail: email,
          });
        }
      }
    }
    const scopedClients = requestedEmails
      ? clients.filter((client) => requestedEmails.has(String(client.clientEmail || client.email || '').trim().toLowerCase()))
      : clients;

    const assignments = (await runQuery(ClientAssignment.find({ organizationId, isActive: { $ne: false } }))) || [];
    const assignmentsById = new Map();
    const assignmentsByEmail = new Map();
    for (const assignment of assignments) {
      if (assignment._id) assignmentsById.set(String(assignment._id), assignment);
      const email = String(assignment.clientEmail || '').trim().toLowerCase();
      if (!email) continue;
      if (!assignmentsByEmail.has(email)) assignmentsByEmail.set(email, assignment);
    }

    const rocs = (await runQuery(SILRosterOfCare.find({ organizationId, status: { $in: ['active', 'under_review'] } }))) || [];
    const rocsByClientId = new Map();
    for (const roc of rocs) {
      const clientId = String(roc.clientId || '');
      if (!clientId) continue;
      if (!rocsByClientId.has(clientId)) rocsByClientId.set(clientId, []);
      rocsByClientId.get(clientId).push(roc);
    }

    // Widen the workDate query by a day each side (workDate may carry a
    // time-of-day, and Sydney local dates can differ from the UTC date), then
    // filter by the shift's Sydney start date.
    const workedTimes =
      (await runQuery(
        WorkedTime.find({
          organizationId,
          isActive: true,
          workDate: {
            $gte: new Date(fromDate.getTime() - MS_PER_DAY),
            $lt: new Date(endExclusive.getTime() + MS_PER_DAY),
          },
        }),
      )) || [];

    const shiftsByEmail = new Map();
    for (const wt of workedTimes) {
      const email = String(wt.clientEmail || '').trim().toLowerCase();
      if (!email) continue;
      const window = resolveShiftWindow(wt);
      let shiftKey;
      if (window.start) {
        const parts = schadsService._internal.getZonedParts(window.start, TIME_ZONE);
        shiftKey = parts.dateKey;
      } else if (typeof wt.shiftDate === 'string' && /^\d{4}-\d{2}-\d{2}/.test(wt.shiftDate)) {
        shiftKey = wt.shiftDate.slice(0, 10);
      } else if (wt.workDate) {
        shiftKey = dateKeyOf(new Date(wt.workDate));
      }
      if (!shiftKey || shiftKey < fromKey || shiftKey > toKey) continue;
      if (!shiftsByEmail.has(email)) shiftsByEmail.set(email, []);
      shiftsByEmail.get(email).push(wt);
    }

    const cache = { baseItems: new Map(), bandItems: new Map() };

    for (const client of scopedClients) {
      const clientEmail = String(client.clientEmail || client.email || '').trim().toLowerCase();
      const clientId = String(client._id);
      const clientName = clientDisplayName(client);
      const clientWarningsStart = warnings.length;

      const clientRocs = rocsByClientId.get(clientId) || [];
      if (clientRocs.length > 0) {
        const silOverrideAllowed = allowBlockedItems && reasonText.length >= 10;
        if (!registration.isRegistered && !silOverrideAllowed) {
          warnings.push({
            code: 'sil_blocked_unregistered',
            message: `SIL billing requires NDIS registration — ${clientEmail || clientName} skipped`,
            clientEmail,
            clientId,
          });
          continue;
        }
        for (const roc of clientRocs) {
          const effFrom = roc.effectiveFrom ? new Date(roc.effectiveFrom) : null;
          const effTo = roc.effectiveTo ? new Date(roc.effectiveTo) : null;
          if (effTo && effTo.getTime() < fromDate.getTime()) continue;
          if (effFrom && effFrom.getTime() >= endExclusive.getTime()) continue;

          if (!persist) {
            invoices.push({
              kind: 'sil',
              status: 'preview',
              clientId,
              clientEmail,
              clientName,
              rosterOfCareId: String(roc._id),
              lineItems: [],
              subtotal: 0,
              totalAmount: 0,
              warningCount: warnings.length - clientWarningsStart,
            });
            continue;
          }

          try {
            const result = await silBillingService.generateInvoiceFromRosterOfCare(
              organizationId,
              roc._id,
              { from: fromKey, to: toKey, mode: silMode },
              actor,
            );
            if (result?.invoice) {
              const invoice = result.invoice;
              invoices.push({
                kind: 'sil',
                status: result.isIdempotentReplay ? 'existing' : 'generated',
                clientId,
                clientEmail,
                clientName,
                rosterOfCareId: String(roc._id),
                invoiceId: String(invoice._id || ''),
                invoiceNumber: invoice.invoiceNumber || null,
                lineItems: [],
                subtotal: round2(invoice.financialSummary?.subtotal ?? invoice.financialSummary?.totalAmount ?? 0),
                totalAmount: round2(invoice.financialSummary?.totalAmount ?? 0),
                warningCount: warnings.length - clientWarningsStart,
              });
            } else if (result?.conflict) {
              invoices.push({
                kind: 'sil',
                status: 'existing',
                clientId,
                clientEmail,
                clientName,
                rosterOfCareId: String(roc._id),
                invoiceId: result.existingInvoiceId ? String(result.existingInvoiceId) : null,
                invoiceNumber: null,
                lineItems: [],
                subtotal: 0,
                totalAmount: 0,
                warningCount: warnings.length - clientWarningsStart,
              });
            } else {
              const message =
                result?.message ||
                (result?.invalidState
                  ? `Roster of care is ${result.status || 'not active'}`
                  : 'Roster of care could not be billed for this period');
              warnings.push({
                code: 'sil_skipped',
                message: `${message} (${clientEmail || clientName})`,
                clientEmail,
                clientId,
                rosterOfCareId: String(roc._id),
              });
            }
          } catch (error) {
            logger.error('SIL invoice generation failed during period run', {
              organizationId,
              rosterOfCareId: String(roc._id),
              error: error.message,
            });
            warnings.push({
              code: 'sil_failed',
              message: `SIL invoice failed for ${clientEmail || clientName}: ${error.message}`,
              clientEmail,
              clientId,
              rosterOfCareId: String(roc._id),
            });
          }
        }
        continue;
      }

      const clientShifts = shiftsByEmail.get(clientEmail) || [];
      if (clientShifts.length === 0) continue;

      const lineItems = [];
      for (const wt of clientShifts) {
        const assignment =
          (wt.assignedClientId && assignmentsById.get(String(wt.assignedClientId))) ||
          assignmentsByEmail.get(clientEmail) ||
          null;
        const items = await buildLineItemsForShift({
          workedTime: wt,
          assignment,
          client,
          org,
          registration,
          holidaySet,
          allowBlockedItems,
          overrideReason: reasonText,
          warnings,
          cache,
        });
        lineItems.push(...items);
      }
      if (lineItems.length === 0) continue;

      const subtotal = round2(lineItems.reduce((sum, item) => sum + (Number(item.totalPrice) || 0), 0));

      if (!persist) {
        invoices.push({
          kind: 'ndis',
          status: 'preview',
          clientId,
          clientEmail,
          clientName,
          lineItems,
          subtotal,
          totalAmount: subtotal,
          warningCount: warnings.length - clientWarningsStart,
        });
        continue;
      }

      const existing = await runQuery(
        Invoice.findOne({
          organizationId,
          $or: [{ clientId }, { clientEmail }],
          'metadata.periodKey': periodKey,
          'deletion.isDeleted': { $ne: true },
        }).select('_id invoiceNumber financialSummary'),
      );
      if (existing) {
        invoices.push({
          kind: 'ndis',
          status: 'existing',
          clientId,
          clientEmail,
          clientName,
          invoiceId: String(existing._id || ''),
          invoiceNumber: existing.invoiceNumber || null,
          lineItems,
          subtotal,
          totalAmount: round2(existing.financialSummary?.totalAmount ?? subtotal),
          warningCount: warnings.length - clientWarningsStart,
        });
        continue;
      }

      try {
        const invoiceNumber = await invoiceManagementService.generateInvoiceNumber(organizationId, {
          clientId,
          clientName,
          clientEmail,
        });
        const payload = buildInvoicePayload({
          organizationId,
          client,
          lineItems,
          fromDate,
          toDate,
          periodKey,
          overrideReason: reasonText,
          overrides: collectRegistrationOverrides(lineItems),
          allowBlockedItems,
          invoiceNumber,
        });
        try {
          payload.billing.recipientDetails = await billingRoutingService.resolveBillingRecipient(client);
        } catch (recipientError) {
          logger.warn('Billing recipient lookup failed during period run', {
            clientEmail,
            error: recipientError.message,
          });
        }
        const result = await invoiceManagementService.createInvoice(payload);
        if (result?.success) {
          const created = result.data || {};
          invoices.push({
            kind: 'ndis',
            status: 'generated',
            clientId,
            clientEmail,
            clientName,
            invoiceId: String(created._id || created.id || ''),
            invoiceNumber: created.invoiceNumber || invoiceNumber,
            lineItems,
            subtotal,
            totalAmount: subtotal,
            warningCount: warnings.length - clientWarningsStart,
          });
        } else {
          const errorCode = result?.errorCode || null;
          const errorMessage = result?.error || 'Invoice creation failed';
          warnings.push({
            code: 'invoice_failed',
            message: `Invoice for ${clientEmail || clientName} failed: ${errorMessage}`,
            clientEmail,
            clientId,
            errorCode,
          });
          invoices.push({
            kind: 'ndis',
            status: 'failed',
            clientId,
            clientEmail,
            clientName,
            invoiceId: null,
            invoiceNumber: null,
            lineItems,
            subtotal,
            totalAmount: subtotal,
            error: errorMessage,
            errorCode,
            warningCount: warnings.length - clientWarningsStart,
          });
        }
      } catch (error) {
        logger.error('Invoice creation threw during period run', {
          organizationId,
          clientEmail,
          error: error.message,
        });
        warnings.push({
          code: 'invoice_failed',
          message: `Invoice for ${clientEmail || clientName} failed: ${error.message}`,
          clientEmail,
          clientId,
        });
        invoices.push({
          kind: 'ndis',
          status: 'failed',
          clientId,
          clientEmail,
          clientName,
          invoiceId: null,
          invoiceNumber: null,
          lineItems,
          subtotal,
          totalAmount: subtotal,
          error: error.message,
          errorCode: null,
          warningCount: warnings.length - clientWarningsStart,
        });
      }
    }

    const summary = {
      clientsConsidered: scopedClients.length,
      clientsWithInvoices: invoices.length,
      invoicesGenerated: invoices.filter((inv) => inv.status === 'generated').length,
      invoicesExisting: invoices.filter((inv) => inv.status === 'existing').length,
      invoicesFailed: invoices.filter((inv) => inv.status === 'failed').length,
      invoicesPreview: invoices.filter((inv) => inv.status === 'preview').length,
      silInvoices: invoices.filter((inv) => inv.kind === 'sil' && inv.status !== 'preview').length,
      lineItems: invoices.reduce((sum, inv) => sum + (inv.lineItems?.length || 0), 0),
      subtotal: round2(invoices.reduce((sum, inv) => sum + (Number(inv.subtotal) || 0), 0)),
      totalAmount: round2(invoices.reduce((sum, inv) => sum + (Number(inv.totalAmount) || 0), 0)),
      warnings: warnings.length,
    };

    return {
      success: true,
      organizationId: String(organizationId),
      period: { from: fromKey, to: toKey, periodKey },
      preview: !persist,
      registration: {
        status: registration.status,
        isRegistered: registration.isRegistered,
      },
      invoices,
      summary,
      warnings,
    };
  } catch (error) {
    logger.error('Period invoice run failed', {
      organizationId,
      from: fromKey,
      to: toKey,
      error: error.message,
      stack: error.stack,
    });
    return {
      success: false,
      errorCode: 'PERIOD_RUN_FAILED',
      error: error.message,
    };
  }
}

module.exports = {
  generatePeriodInvoices,
  _internal: {
    resolveShiftWindow,
    breakMinutesFromShift,
    resolveBandItem,
    parseClock,
    parseDateOnly,
  },
};
