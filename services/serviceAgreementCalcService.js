/**
 * Custom service-agreement calculation engine (SIL).
 *
 * Pure, deterministic calculation of agreement totals from priced support
 * lines plus an optional effective period and a public-holiday date set.
 * Design + decisions: docs/SIL_SERVICE_AGREEMENT_RESEARCH.md §4.
 *
 * Key rules:
 *  - Public holidays are billing-rate substitutions, not absences. A
 *    scheduled occurrence on a holiday date (weekday OR weekend) is priced at
 *    the NDIS Public Holiday support item (phUnitPrice), never removed.
 *  - NDIS supports are GST-free (gstCode defaults 'P2'); no tax is added.
 *  - 52-week baseline is shown, but when a period is supplied the period
 *    calculation follows the actual dates/weeks in that period (partial
 *    weeks prorated by scheduled dates) and annualisation scales from it.
 *  - Sleepovers are a fixed fee per shift; they use the same fee on a holiday
 *    unless the catalogue provides a PH sleepover rate.
 *  - Lines without a weekly pattern (days[]) cannot be date-matched, so they
 *    are treated as weekly recurring amounts prorated by period weeks and are
 *    flagged `unscheduled` (no PH substitution).
 */

const { normalizeToIsoDate } = require('../utils/dateHelpers');
const clauseLibrary = require('../config/serviceAgreementClauses');

const MS_PER_DAY = 24 * 60 * 60 * 1000;
const WEEKDAY_KEYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const ALL_DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const DEFAULT_GST_CODE = 'P2';
const BAND_SUFFIX_RE =
  /\s*-\s*(Weekday Daytime|Weekday Evening|Weekday Night|Weekday|Saturday|Sunday)\s*$/i;

function round2(value) {
  const n = Number(value) || 0;
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function round4(value) {
  const n = Number(value) || 0;
  return Math.round((n + Number.EPSILON) * 10000) / 10000;
}

function makeError(message, statusCode, code, details) {
  const err = new Error(message);
  err.statusCode = statusCode;
  err.code = code;
  if (details) err.details = details;
  return err;
}

function toIsoKey(value) {
  const iso = normalizeToIsoDate(value);
  if (iso) return iso;
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value.toISOString().slice(0, 10);
  }
  return '';
}

function keyToUtcMs(key) {
  const [y, m, d] = key.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
}

function msToKey(ms) {
  const dt = new Date(ms);
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dt.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function inclusiveDays(fromKey, toKey) {
  return Math.round((keyToUtcMs(toKey) - keyToUtcMs(fromKey)) / MS_PER_DAY) + 1;
}

function enumerateDateKeys(fromKey, toKey) {
  const keys = [];
  const start = keyToUtcMs(fromKey);
  const end = keyToUtcMs(toKey);
  for (let ms = start; ms <= end; ms += MS_PER_DAY) {
    keys.push(msToKey(ms));
  }
  return keys;
}

function weekdayOfKey(key) {
  return WEEKDAY_KEYS[new Date(keyToUtcMs(key)).getUTCDay()];
}

function normalizeDays(days) {
  if (!Array.isArray(days)) return [];
  const seen = new Set();
  const out = [];
  for (const raw of days) {
    const key = String(raw || '').trim();
    const match = ALL_DAYS.find((d) => d.toLowerCase() === key.toLowerCase());
    if (match && !seen.has(match)) {
      seen.add(match);
      out.push(match);
    }
  }
  return ALL_DAYS.filter((d) => seen.has(d));
}

/** Normalise a holiday input (Set, array of keys or holiday rows) into a Set of ISO keys. */
function normalizeHolidaySet(holidays) {
  const set = new Set();
  if (!holidays) return set;
  const iterable = holidays instanceof Set ? holidays : Array.isArray(holidays) ? holidays : [];
  for (const item of iterable) {
    const raw =
      item && typeof item === 'object'
        ? item.Date ?? item.date ?? item.holidayDate ?? item.key
        : item;
    const key = toIsoKey(raw);
    if (key) set.add(key);
  }
  return set;
}

/**
 * Derive the NDIS Public Holiday sibling support-item name for a banded name.
 * e.g. "Supported Independent Living - Standard - Weekday Daytime"
 *   -> "Supported Independent Living - Standard - Public Holiday".
 * Returns null for names without a weekday/Sat/Sun band suffix (sleepover,
 * weekly, already a PH item, or non-banded items).
 */
function phSupportNameFor(supportName) {
  const name = String(supportName || '').trim();
  if (!name || /public holiday/i.test(name)) return null;
  if (!BAND_SUFFIX_RE.test(name)) return null;
  return `${name.replace(BAND_SUFFIX_RE, '')} - Public Holiday`;
}

function pickCatalogPrice(row, region = 'national') {
  if (!row) return null;
  const price = Number(row.price);
  if (Number.isFinite(price) && price > 0) return price;
  const caps = row.priceCaps || {};
  const candidates = [caps[region], caps.national];
  for (const candidate of candidates) {
    const parsed = Number(candidate);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return null;
}

/**
 * Pure agreement calculation.
 *
 * @param {object} input
 * @param {Array} input.lines priced lines (see design doc §4.2)
 * @param {{from:string|Date, to:string|Date}|null} [input.period]
 * @param {Set<string>|string[]} [input.holidays] holiday date keys
 * @param {number} [input.boardAndLodgingWeekly]
 * @param {string} [input.paymentFrequency]
 * @param {string} [input.state]
 * @returns {object} snapshot: lines, totals, phOccurrences etc.
 */
function calculateAgreement(input = {}) {
  const rawLines = Array.isArray(input.lines) ? input.lines : [];
  const holidaySet = normalizeHolidaySet(input.holidays);
  const hasPeriod = Boolean(input.period && input.period.from && input.period.to);

  let fromKey = '';
  let toKey = '';
  let periodDays = 0;
  let periodWeeksExact = 52;
  let dateKeys = [];

  if (hasPeriod) {
    fromKey = toIsoKey(input.period.from);
    toKey = toIsoKey(input.period.to);
    if (!fromKey || !toKey) {
      throw makeError('Agreement period dates are invalid.', 400, 'INVALID_PERIOD');
    }
    periodDays = inclusiveDays(fromKey, toKey);
    if (periodDays <= 0) {
      throw makeError('Agreement period end must not precede start.', 400, 'INVALID_PERIOD');
    }
    periodWeeksExact = periodDays / 7;
    dateKeys = enumerateDateKeys(fromKey, toKey);
  }

  const holidaysInPeriod = hasPeriod ? dateKeys.filter((k) => holidaySet.has(k)) : [];

  const lines = rawLines.map((rawLine) => {
    const line = rawLine || {};
    const shiftType = String(line.shiftType || 'day').toLowerCase();
    const isSleepover = shiftType === 'sleepover';
    const days = normalizeDays(line.days);
    const scheduled = days.length > 0;
    const hoursPerWeek = Number(line.hoursPerWeek) || 0;
    const unitPrice = Number(line.unitPrice) || 0;
    const phPriceProvided = Number(line.phUnitPrice);
    const hasPhPrice = Number.isFinite(phPriceProvided) && phPriceProvided > 0;
    const phUnitPrice = hasPhPrice ? phPriceProvided : unitPrice;
    const gstCode = line.gstCode || DEFAULT_GST_CODE;

    // Baseline weekly quantities/amounts (full unprorated week).
    const shiftsPerWeek = isSleepover
      ? scheduled
        ? days.length
        : Math.max(1, Math.round(hoursPerWeek / 8))
      : 0;
    const weeklyHours = isSleepover ? 0 : hoursPerWeek;
    const weeklyAmount = round2(
      isSleepover ? shiftsPerWeek * unitPrice : hoursPerWeek * unitPrice,
    );

    const lineResult = {
      supportNumber: line.supportNumber || '',
      supportName: line.supportName || '',
      shiftType,
      isSleepover,
      days,
      hoursPerWeek,
      unitPrice,
      phSupportNumber: line.phSupportNumber || null,
      phSupportName: line.phSupportName || null,
      phUnitPrice: hasPhPrice ? phUnitPrice : null,
      phPriceSource: line.phPriceSource || null,
      gstCode,
      gstFree: true,
      weeklyHours,
      shiftsPerWeek: isSleepover ? shiftsPerWeek : 0,
      weeklyAmount,
      scheduled,
      unscheduled: !scheduled,
      baseOccurrences: 0,
      phOccurrences: 0,
      baseHours: 0,
      phHours: 0,
      baseAmount: 0,
      phAmount: 0,
      periodAmount: 0,
      annualisedAmount: 0,
      phFallback: false,
      phRated: false,
      overrideSource: line.overrideSource || line.priceSource || null,
    };

    if (!scheduled) {
      // No weekly pattern → weekly recurring amount prorated by period weeks.
      const amount = round2(weeklyAmount * periodWeeksExact);
      lineResult.periodAmount = hasPeriod ? amount : round2(weeklyAmount * 52);
      lineResult.annualisedAmount = round2(weeklyAmount * 52);
      lineResult.baseOccurrences = hasPeriod ? round4(periodWeeksExact) : 52;
      lineResult.baseHours = round4(periodWeeksExact * hoursPerWeek);
      lineResult.baseAmount = lineResult.periodAmount;
      return lineResult;
    }

    const daySet = new Set(days);
    const perOccurrenceHours = isSleepover ? 0 : hoursPerWeek / days.length;

    if (!hasPeriod) {
      // 52-week baseline projection (no dates available for holiday rating).
      const annual = round2(weeklyAmount * 52);
      lineResult.periodAmount = annual;
      lineResult.annualisedAmount = annual;
      lineResult.baseOccurrences = 52 * (isSleepover ? shiftsPerWeek : days.length);
      if (!isSleepover) lineResult.baseHours = round4(52 * hoursPerWeek);
      lineResult.baseAmount = annual;
      return lineResult;
    }

    const linePhOccurrences = [];
    let baseOccurrences = 0;
    let phOccurrences = 0;
    let baseHours = 0;
    let phHours = 0;
    let baseAmount = 0;
    let phAmount = 0;
    let phFallback = false;

    for (const key of dateKeys) {
      if (!daySet.has(weekdayOfKey(key))) continue;
      const isPh = holidaySet.has(key);
      const occurrenceHours = isSleepover ? 0 : perOccurrenceHours;
      if (!isPh) {
        baseOccurrences += 1;
        baseHours += occurrenceHours;
        baseAmount += isSleepover ? unitPrice : occurrenceHours * unitPrice;
      } else {
        phOccurrences += 1;
        phHours += occurrenceHours;
        const usesPh = hasPhPrice;
        if (!usesPh) phFallback = true;
        phAmount += isSleepover
          ? phUnitPrice
          : occurrenceHours * phUnitPrice;
        linePhOccurrences.push({
          date: key,
          supportNumber: lineResult.supportNumber,
          supportName: lineResult.supportName,
          phSupportNumber: lineResult.phSupportNumber,
          baseUnitPrice: unitPrice,
          phUnitPrice,
          hours: round4(occurrenceHours),
          shifts: isSleepover ? 1 : 0,
          phFallback: !usesPh,
        });
      }
    }

    const periodAmount = round2(baseAmount + phAmount);
    lineResult.baseOccurrences = baseOccurrences;
    lineResult.phOccurrences = phOccurrences;
    lineResult.baseHours = round4(baseHours);
    lineResult.phHours = round4(phHours);
    lineResult.baseAmount = round2(baseAmount);
    lineResult.phAmount = round2(phAmount);
    lineResult.periodAmount = periodAmount;
    lineResult.phFallback = phFallback;
    lineResult.phRated = phOccurrences > 0 && hasPhPrice;
    lineResult.annualisedAmount =
      periodWeeksExact > 0 ? round2((periodAmount / periodWeeksExact) * 52) : 0;
    lineResult._phOccurrenceDetails = linePhOccurrences;
    return lineResult;
  });

  const phOccurrences = [];
  for (const line of lines) {
    if (line._phOccurrenceDetails) {
      phOccurrences.push(...line._phOccurrenceDetails);
      delete line._phOccurrenceDetails;
    }
  }
  phOccurrences.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));

  const weeklyHours = round2(lines.reduce((sum, l) => sum + l.weeklyHours, 0));
  const weeklyAmount = round2(lines.reduce((sum, l) => sum + l.weeklyAmount, 0));
  const periodAmount = round2(lines.reduce((sum, l) => sum + l.periodAmount, 0));
  const baselineAnnualisedAmount = round2(weeklyAmount * 52);
  const annualisedAmount = hasPeriod
    ? periodWeeksExact > 0
      ? round2((periodAmount / periodWeeksExact) * 52)
      : 0
    : baselineAnnualisedAmount;
  const boardAndLodgingWeekly = Number(input.boardAndLodgingWeekly) || 0;

  return {
    state: input.state || null,
    partialWeekPolicy: 'prorata',
    period: hasPeriod
      ? { from: fromKey, to: toKey }
      : null,
    holidays: Array.from(holidaySet).sort(),
    holidaysInPeriod,
    lines,
    phOccurrences,
    totals: {
      weeklyHours,
      weeklyAmount,
      periodDays: hasPeriod ? periodDays : 364,
      periodWeeks: hasPeriod ? round2(periodWeeksExact) : 52,
      periodWeeksExact: round4(periodWeeksExact),
      years: round4((hasPeriod ? periodDays : 364) / 365.25),
      periodAmount,
      annualisedAmount,
      baselineAnnualisedAmount,
      gstAmount: 0,
      gstFree: true,
      phOccurrences: phOccurrences.length,
      boardAndLodgingWeekly: round2(boardAndLodgingWeekly),
      boardAndLodgingPeriod: round2(
        boardAndLodgingWeekly * periodWeeksExact,
      ),
      paymentFrequency: input.paymentFrequency || 'fortnightly',
    },
  };
}

async function queryLeanOne(model, filter, sortSpec) {
  if (!model || typeof model.findOne !== 'function') return null;
  const query = model.findOne(filter);
  if (!query) return null;
  let result = query;
  if (typeof query.sort === 'function') result = query.sort(sortSpec);
  if (result && typeof result.lean === 'function') result = await result.lean();
  else result = await result;
  return result || null;
}

function activeSupportItemFilter(extra = {}, asOf = new Date()) {
  const effective = asOf instanceof Date ? asOf : new Date(asOf);
  return {
    ...extra,
    isActive: { $ne: false },
    isLegacy: { $ne: true },
    startDate: { $lte: effective },
    $or: [{ endDate: null }, { endDate: { $gte: effective } }],
  };
}

async function findEffectiveSupportItem(SupportItem, extra, asOf) {
  const effective = asOf instanceof Date ? asOf : new Date(asOf);
  const primary = await queryLeanOne(
    SupportItem,
    activeSupportItemFilter(extra, effective),
    { startDate: -1 },
  );
  if (primary) return primary;
  // Fall back without the legacy exclusion for catalogues missing isLegacy flags.
  const legacyFilter = activeSupportItemFilter(extra, effective);
  delete legacyFilter.isLegacy;
  return queryLeanOne(SupportItem, legacyFilter, { startDate: -1 });
}

function overridePriceFromLookup(lookup) {
  if (!lookup) return null;
  if (lookup.source !== 'client_specific' && lookup.source !== 'organization') return null;
  const price = Number(lookup.price);
  return Number.isFinite(price) && price > 0 ? price : null;
}

/** Collect client/org override info from pricingService keyed by support item. */
async function lookupOverridePricing(pricingService, organizationId, supportItemNumber, clientId, asOf) {
  if (!pricingService || typeof pricingService.getPricingLookup !== 'function') return null;
  if (!organizationId || !supportItemNumber) return null;
  try {
    const lookup = await pricingService.getPricingLookup(
      organizationId,
      supportItemNumber,
      clientId ?? null,
    );
    const price = overridePriceFromLookup(lookup);
    if (price === null) return null;
    return {
      price,
      source: lookup.source,
      pricingType: lookup.pricingType || null,
      asOf,
    };
  } catch {
    return null;
  }
}

/**
 * Resolve the PH sibling support item + PH/client/org price for one line.
 * Precedence for the public-holiday unit price:
 *   1. client-specific / org override on the PH support item
 *   2. client-specific / org override on the scheduled base support item
 *   3. effective-dated catalogue price of the PH support item
 *   4. base unit price with `phFallback: true`
 * Sleepovers and weekly-priced items without a PH sibling keep their base
 * price on holidays (`phUnitPrice: null`).
 */
async function resolveLinePricing(line, options = {}) {
  const {
    organizationId,
    clientId = null,
    asOf = new Date(),
    pricingService = null,
    SupportItem = null,
  } = options;
  const base = { ...(line || {}) };
  const supportNumber = base.supportNumber || '';
  const shiftType = String(base.shiftType || 'day').toLowerCase();

  const baseRow = supportNumber
    ? await findEffectiveSupportItem(SupportItem, { supportItemNumber: supportNumber }, asOf)
    : null;
  const supportName = base.supportName || baseRow?.supportItemName || '';
  if (!base.supportName && supportName) base.supportName = supportName;

  let unitPrice = Number(base.unitPrice);
  if (!Number.isFinite(unitPrice) || unitPrice <= 0) {
    const catalogPrice = pickCatalogPrice(baseRow);
    const baseOverride = await lookupOverridePricing(
      pricingService,
      organizationId,
      supportNumber,
      clientId,
      asOf,
    );
    unitPrice = baseOverride?.price ?? catalogPrice ?? 0;
    if (baseOverride) base.overrideSource = baseOverride.source;
  }
  base.unitPrice = round2(unitPrice);

  const isSleepover = shiftType === 'sleepover';
  const isWeeklyPriced = String(baseRow?.unit || '').toUpperCase() === 'WK';
  const phName = isSleepover || isWeeklyPriced ? null : phSupportNameFor(supportName);

  if (!phName) {
    base.phSupportNumber = null;
    base.phUnitPrice = null;
    base.phPriceSource = null;
    return base;
  }

  const phRow = await findEffectiveSupportItem(
    SupportItem,
    { supportItemName: phName },
    asOf,
  );
  if (!phRow) {
    base.phSupportNumber = null;
    base.phUnitPrice = null;
    base.phPriceSource = 'no_catalog_public_holiday_item';
    base.phFallback = true;
    return base;
  }

  base.phSupportNumber = phRow.supportItemNumber || null;
  base.phSupportName = phRow.supportItemName || phName;

  const phOverride = await lookupOverridePricing(
    pricingService,
    organizationId,
    phRow.supportItemNumber,
    clientId,
    asOf,
  );
  if (phOverride) {
    base.phUnitPrice = round2(phOverride.price);
    base.phPriceSource = phOverride.source;
    return base;
  }

  const baseOverride = await lookupOverridePricing(
    pricingService,
    organizationId,
    supportNumber,
    clientId,
    asOf,
  );
  if (baseOverride) {
    base.phUnitPrice = round2(baseOverride.price);
    base.phPriceSource = `${baseOverride.source}:base_item`;
    return base;
  }

  const phCatalogPrice = pickCatalogPrice(phRow);
  if (phCatalogPrice !== null) {
    base.phUnitPrice = round2(phCatalogPrice);
    base.phPriceSource = 'ndis_catalog_public_holiday';
    return base;
  }

  base.phUnitPrice = null;
  base.phPriceSource = 'no_public_holiday_price';
  base.phFallback = true;
  return base;
}

async function resolveLinesPricing(lines, options = {}) {
  const resolved = [];
  for (const line of lines || []) {
    resolved.push(await resolveLinePricing(line, options));
  }
  return resolved;
}

async function resolveHolidayKeys(options = {}) {
  const { organizationId = null, period = null, HolidayService: Injected = null } = options;
  const holidayService = Injected || require('./holidayService');
  if (!holidayService || typeof holidayService.getHolidayDateKeys !== 'function') {
    return [];
  }
  try {
    const dateOptions = {};
    if (period && period.from) dateOptions.startDate = period.from;
    if (period && period.to) dateOptions.endDate = period.to;
    const keys = await holidayService.getHolidayDateKeys(organizationId, dateOptions);
    return keys ? Array.from(keys) : [];
  } catch (error) {
    const logger = require('../config/logger');
    logger.warn('Service agreement holiday lookup failed; continuing without holidays', {
      error: error.message,
    });
    return [];
  }
}

/**
 * Resolve the AU state/territory for an agreement's holiday/clause context:
 * explicit state → organisation billing address → participant address.
 */
async function resolveOrganizationState(organizationId, deps = {}) {
  if (!organizationId) return null;
  try {
    const Organization = deps.Organization || require('../models/Organization');
    if (Organization && typeof Organization.findById === 'function') {
      const query = Organization.findById(organizationId);
      const org =
        query && typeof query.select === 'function'
          ? await query.select('address.state').lean()
          : await query;
      const raw = String(org?.address?.state || '').trim().toUpperCase();
      if (raw) return raw.startsWith('AU-') ? raw.slice(3) : raw;
    }
  } catch {
    // Fall through to participant state.
  }
  return null;
}

/**
 * Async wrapper: resolves holiday calendar + line PH/override pricing and
 * runs `calculateAgreement`, returning a snapshot suitable for
 * `ServiceAgreement.custom.calculation`.
 */
async function buildCustomAgreementCalculation(input = {}) {
  const {
    organizationId = null,
    clientId = null,
    lines = [],
    period = null,
    state = null,
    asOf = new Date(),
    holidays = null,
    boardAndLodgingWeekly = 0,
    paymentFrequency = 'fortnightly',
    deps = {},
  } = input;

  let SupportItem = deps.SupportItem || null;
  if (!SupportItem) {
    try {
      SupportItem = require('../models/SupportItem');
    } catch {
      SupportItem = null;
    }
  }
  let pricingService = deps.pricingService || null;
  if (!pricingService) {
    try {
      pricingService = require('./pricingService');
    } catch {
      pricingService = null;
    }
  }

  const holidayList =
    holidays !== null
      ? holidays
      : await resolveHolidayKeys({
          organizationId,
          period,
          HolidayService: deps.HolidayService || null,
        });

  const resolvedState = state || (await resolveOrganizationState(organizationId, deps));

  const resolvedLines = await resolveLinesPricing(lines, {
    organizationId,
    clientId,
    asOf,
    pricingService,
    SupportItem,
  });

  const calc = calculateAgreement({
    lines: resolvedLines,
    period,
    holidays: holidayList,
    boardAndLodgingWeekly,
    paymentFrequency,
    state: resolvedState,
  });

  return {
    ...calc,
    state: resolvedState,
    clauseState: clauseLibrary.normalizeState(resolvedState),
    generatedAt: new Date().toISOString(),
  };
}

module.exports = {
  WEEKDAY_KEYS,
  ALL_DAYS,
  DEFAULT_GST_CODE,
  round2,
  round4,
  toIsoKey,
  inclusiveDays,
  enumerateDateKeys,
  weekdayOfKey,
  normalizeDays,
  normalizeHolidaySet,
  phSupportNameFor,
  pickCatalogPrice,
  calculateAgreement,
  resolveLinePricing,
  resolveLinesPricing,
  resolveHolidayKeys,
  resolveOrganizationState,
  buildCustomAgreementCalculation,
};
