/**
 * Registration-aware pricing rules for invoices and validation.
 *
 * Org-level status comes from Organization.ndisRegistration.isRegistered;
 * an unset field means REGISTERED (legacy orgs are unaffected until an
 * admin explicitly marks the org unregistered via the org update route).
 *
 * Rules (config/ndisRegistrationPricing.js, effective 2027-01-01):
 *  - modifier categories: unregistered charges are clamped to
 *    cap × factor (cannot charge the cap price).
 *  - blocked categories: unregistered may not invoice these at all —
 *    generation excludes them with a warning unless the caller opts in
 *    (allowBlockedItems + overrideReason), which is recorded on the line.
 */

const Organization = require('../models/Organization');
const SupportItem = require('../models/SupportItem');
const {
  resolveRegistrationPricing,
  findModifier,
  findBlocked,
} = require('../config/ndisRegistrationPricing');
const { createLogger } = require('../utils/logger');

const logger = createLogger('NdisRegistrationPricingService');

function round2(n) {
  return Math.round(n * 100) / 100;
}

/**
 * Registration state for pricing/claiming decisions.
 *
 * Resolution order: explicit `status` enum wins; legacy documents fall back
 * to isRegistered (undefined/null = registered). 'applying' is NOT
 * registered yet — unregistered pricing rules apply until it flips.
 */
async function getRegistrationStatus(organizationId) {
  const org = await Organization.findById(organizationId)
    .select('ndisRegistration')
    .lean();
  const reg = org?.ndisRegistration || {};
  const status = ['registered', 'unregistered', 'applying'].includes(
    reg.status,
  )
    ? reg.status
    : reg.isRegistered === false
      ? 'unregistered'
      : 'registered';
  return {
    organizationId: String(organizationId),
    // false when no organisation document matched; pricing callers ignore
    // this (fail-safe to "registered"), security gates must fail closed.
    found: !!org,
    status,
    isRegistered: status === 'registered',
    evidenceNote: reg.evidenceNote || null,
    effectiveFrom: reg.effectiveFrom || reg.renewalDate || null,
    effectiveTo: reg.effectiveTo || reg.expiryDate || null,
  };
}

function categoryNumberOf(supportItem) {
  const raw =
    supportItem?.supportCategoryNumberPACE ?? supportItem?.categoryNumber;
  const cat = String(raw ?? '').trim();
  return cat || null;
}

/** National cap for an item (priceCaps.national preferred, then price). */
function capOf(supportItem) {
  const caps = supportItem?.priceCaps;
  const national =
    caps && typeof caps === 'object' ? Number(caps.national) : NaN;
  if (Number.isFinite(national) && national > 0) return national;
  const price = Number(supportItem?.price);
  return Number.isFinite(price) && price > 0 ? price : null;
}

/**
 * The rule applying to one line item for an org on a service date.
 * { applies: false } when registered, before the policy date, or the
 * item's category is out of scope.
 */
function resolveItemRule({ isRegistered, supportItem, serviceDate }) {
  if (isRegistered) return { applies: false };
  const when = serviceDate instanceof Date ? serviceDate : new Date(serviceDate || Date.now());
  const entry = resolveRegistrationPricing(when);
  if (!entry) return { applies: false };
  const cat = categoryNumberOf(supportItem);
  if (!cat) return { applies: false };
  const blocked = findBlocked(entry, cat);
  if (blocked) {
    return {
      applies: true,
      kind: 'blocked',
      key: blocked.key,
      category: cat,
    };
  }
  const modifier = findModifier(entry, cat);
  if (modifier) {
    return {
      applies: true,
      kind: 'modifier',
      key: modifier.key,
      pct: modifier.pct,
      factor: modifier.factor,
      category: cat,
    };
  }
  return { applies: false };
}

/** Threshold an unregistered provider may charge for a modifier item. */
function thresholdFor({ rule, cap }) {
  if (!rule?.applies || rule.kind !== 'modifier' || cap == null) return null;
  return round2(cap * rule.factor);
}

/**
 * Validate one proposed line charge against the registration rules.
 * Returns { ok, rule, threshold, errors[], warnings[] } — errors block
 * saving, warnings surface in the UI (blocked items need an explicit
 * override to be invoiced at all).
 */
async function validateLine({
  organizationId,
  supportItemNumber,
  serviceDate,
  unitPrice,
  overrideBlocked = false,
  overrideReason = '',
}) {
  const errors = [];
  const warnings = [];
  const status = await getRegistrationStatus(organizationId);
  const item = await SupportItem.findOne({
    supportItemNumber,
  })
    .sort({ startDate: -1 })
    .lean();
  if (!item) {
    return { ok: false, rule: { applies: false }, threshold: null, errors: ['Unknown support item'] };
  }
  const rule = resolveItemRule({
    isRegistered: status.isRegistered,
    supportItem: item,
    serviceDate,
  });
  const cap = capOf(item);
  const threshold = thresholdFor({ rule, cap });

  if (rule.applies && rule.kind === 'blocked') {
    if (!overrideBlocked) {
      errors.push(
        `Category ${rule.category} (${rule.key}) cannot be invoiced by an unregistered provider`
      );
      warnings.push(
        `Override required to include this item (category ${rule.key})`
      );
    } else {
      if (String(overrideReason || '').trim().length < 10) {
        errors.push('overrideReason is required (min 10 chars) to invoice a blocked category');
      }
      warnings.push(
        `Blocked category ${rule.key} included via override: ${String(overrideReason).trim()}`
      );
    }
  }

  if (rule.applies && rule.kind === 'modifier' && threshold != null) {
    const proposed = Number(unitPrice);
    if (Number.isFinite(proposed) && proposed > threshold) {
      errors.push(
        `Unregistered providers may charge at most ${threshold} for this item (cap ${cap}, ${rule.pct}%) — got ${proposed}`
      );
    }
  }

  return {
    ok: errors.length === 0,
    rule,
    threshold,
    cap,
    errors,
    warnings,
  };
}

/**
 * Apply the rules to a resolved line item in place (invoice generation).
 * Mutates item.pricingMetadata with the adjustment/blocked provenance.
 * Returns { include: boolean } — blocked items are excluded unless the
 * caller opted in via options.allowBlockedItems (+ reason).
 */
function applyRuleToLine(item, { status, supportItem, serviceDate, allowBlockedItems = false, overrideReason = '' }) {
  const rule = resolveItemRule({
    isRegistered: status.isRegistered,
    supportItem,
    serviceDate,
  });
  if (!rule.applies) return { include: true, rule: null };

  const meta = { ...(item.pricingMetadata || {}) };

  if (rule.kind === 'blocked') {
    meta.registrationBlocked = {
      key: rule.key,
      category: rule.category,
      status: status.status,
      overridden: Boolean(allowBlockedItems),
      overrideReason: allowBlockedItems ? String(overrideReason || '').trim() : null,
    };
    item.pricingMetadata = meta;
    if (!allowBlockedItems) {
      logger.warn('Blocked category excluded from unregistered invoice', {
        organizationId: item.organizationId,
        supportItemNumber: item.ndisItemNumber,
        key: rule.key,
      });
      return { include: false, rule };
    }
    return { include: true, rule };
  }

  // modifier: clamp the charge to the unregistered threshold.
  const cap = capOf(supportItem);
  const threshold = thresholdFor({ rule, cap });
  const proposed = Number(item.unitPrice);
  if (threshold != null && Number.isFinite(proposed) && proposed > threshold) {
    meta.registrationAdjustment = {
      key: rule.key,
      pct: rule.pct,
      factor: rule.factor,
      cap,
      threshold,
      status: status.status,
      adjustedFrom: proposed,
    };
    item.unitPrice = threshold;
    item.totalPrice = round2(threshold * (Number(item.quantity) || 1));
    item.pricingMetadata = meta;
  } else {
    meta.registrationAdjustment = {
      key: rule.key,
      pct: rule.pct,
      factor: rule.factor,
      cap,
      threshold,
      status: status.status,
      adjustedFrom: Number.isFinite(proposed) ? proposed : null,
    };
    item.pricingMetadata = meta;
  }
  return { include: true, rule };
}

/**
 * Apply registration rules to a pricing-lookup result (the shape
 * pricingService.getPricingLookup / getBulkPricingLookup return).
 *
 * Unregistered orgs get modifier-category quotes clamped to the threshold
 * (they may not charge the cap) and blocked-category quotes flagged so the
 * UI can warn + offer the override. Fail-safe: a registration-resolution
 * error must never break a pricing lookup, so it returns the result
 * unchanged.
 */
async function applyToLookupResult({
  organizationId,
  supportItemNumber,
  result,
  serviceDate,
}) {
  if (!result || typeof result !== 'object') return result;
  try {
    const status = await getRegistrationStatus(organizationId);
    if (status.isRegistered) return result;
    const item = await SupportItem.findOne({ supportItemNumber })
      .sort({ startDate: -1 })
      .lean();
    if (!item) return result;
    const rule = resolveItemRule({
      isRegistered: false,
      supportItem: item,
      // Quote for the service date being invoiced, not "now": the policy is
      // effective 2027-01-01, so invoices covering 2027 shifts must be
      // evaluated against that date even when generated earlier.
      serviceDate:
        serviceDate instanceof Date ? serviceDate : serviceDate || new Date(),
    });
    if (!rule.applies) return result;
    if (rule.kind === 'blocked') {
      result.registrationBlocked = { key: rule.key, category: rule.category };
      return result;
    }
    const cap = capOf(item);
    const threshold = thresholdFor({ rule, cap });
    if (threshold == null) return result;
    const proposed = Number(result.price);
    result.registrationAdjustment = {
      key: rule.key,
      pct: rule.pct,
      factor: rule.factor,
      cap,
      threshold,
      status: status.status,
      adjustedFrom: Number.isFinite(proposed) ? proposed : null,
    };
    if (Number.isFinite(proposed) && proposed > threshold) {
      result.price = threshold;
    }
    return result;
  } catch (error) {
    logger.warn('Registration lookup adjustment skipped', {
      supportItemNumber,
      error: error.message,
    });
    return result;
  }
}

module.exports = {
  getRegistrationStatus,
  resolveItemRule,
  thresholdFor,
  capOf,
  categoryNumberOf,
  validateLine,
  applyRuleToLine,
  applyToLookupResult,
  // exported for tests
  round2,
};