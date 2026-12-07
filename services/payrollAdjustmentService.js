/**
 * PayrollAdjustmentService — organisation-scoped bulk pay adjustments with a
 * full when/who/why audit trail.
 *
 * Design notes:
 * - The live rate resolution engine (advancedPayrollService.resolveProfile)
 *   reads, in precedence order: effective-dated `award.rateOverrides`, the
 *   award table (`config/schadsRates.js`), then legacy `payRate`. Legacy
 *   `rates` take precedence for CATEGORY rates (sat/sun/night/...) when
 *   fully resolved. Applying an adjustment therefore:
 *     1. appends an effective-dated rateOverride (baseRate scaled, dated at
 *        the adjustment's effectiveDate) with provenance (note/adjustmentId),
 *     2. scales legacy `rates` in place when the employee has them (they win
 *        for category rates), and
 *     3. scales legacy `payRate` when present (last-resort fallback).
 *   Every touched value is snapshotted in `affected[].before`, so revert
 *   restores the exact prior state and historical payslips (computed from
 *   dates before effectiveDate) keep resolving to the old rates.
 * - HARD ORG SCOPING: every repository call below filters by
 *   organizationId. A caller from org B can never preview/apply/revert or
 *   even fetch an org A adjustment (findOne returns null -> notFound).
 */

const User = require('../models/User');
const PayrollAdjustment = require('../models/PayrollAdjustment');
const { createLogger } = require('../utils/logger');

const logger = createLogger('PayrollAdjustmentService');

// Users store firstName/lastName; some mocks/legacy docs carry a flat `name`.
// Both shapes must surface as the employee's display name in audits/benchmarks.
const displayName = (u) =>
  u.name ||
  [u.firstName, u.lastName].filter(Boolean).join(' ').trim() ||
  null;

const RATE_FIELDS = [
  'baseRate',
  'saturdayRate',
  'sundayRate',
  'publicHolidayRate',
  'overtimeRate',
  'overtimeRate2',
  'nightShiftRate',
  'eveningShiftRate',
];

function round2(n) {
  return Math.round(Number(n) * 100) / 100;
}

function cloneJson(v) {
  return v == null ? null : JSON.parse(JSON.stringify(v));
}

/** True when the user carries payroll data worth adjusting. */
function employeeHasPayrollData(user) {
  return (
    Number(user.payRate) > 0 ||
    (user.rates && Number(user.rates.baseRate) > 0) ||
    (user.award && (user.award.level || user.award.payPoint)) ||
    // Effective-dated overrides ARE payroll data even when no level/payPoint
    // is recorded (the override carries the only resolvable base rate).
    (user.award && Array.isArray(user.award.rateOverrides) && user.award.rateOverrides.length > 0) ||
    Boolean(user.classificationLevel)
  );
}

/**
 * Current effective base rate, mirroring advancedPayrollService.resolveProfile
 * precedence: latest applicable override -> legacy rates -> payRate.
 */
function resolveCurrentBaseRate(user, asOf = new Date()) {
  const overrides =
    user.award && Array.isArray(user.award.rateOverrides)
      ? user.award.rateOverrides
      : [];
  const applicable = overrides
    .filter((o) => o && o.effectiveFrom && new Date(o.effectiveFrom) <= asOf)
    .sort((a, b) => new Date(b.effectiveFrom) - new Date(a.effectiveFrom));
  if (applicable[0] && applicable[0].rates && applicable[0].rates.baseRate != null) {
    return Number(applicable[0].rates.baseRate);
  }
  if (user.rates && Number(user.rates.baseRate) > 0) return Number(user.rates.baseRate);
  if (Number(user.payRate) > 0) return Number(user.payRate);
  return null;
}

function scaleRates(rates, factor) {
  if (!rates) return null;
  const out = {};
  for (const f of RATE_FIELDS) {
    const v = rates[f];
    const num = Number(v);
    out[f] = v == null || Number.isNaN(num) ? v : round2(num * factor);
  }
  return out;
}

function payPointOf(user) {
  return String((user.award && user.award.payPoint) || user.payPoint || '').trim() || null;
}

/**
 * Resolve the employee set for a scope — ALWAYS within the one organisation.
 * mode: 'all' (everyone with payroll data), 'selected' (explicit ids),
 * 'levels' (pay-point filter, e.g. the SCHADS levels a rise targets).
 */
async function resolveScopeEmployees(organizationId, scope = { mode: 'all' }) {
  const users = await User.find({ organizationId })
    .select('firstName lastName email payRate rates award classificationLevel payPoint employmentType')
    .lean();
  let scoped = users.filter(employeeHasPayrollData);
  if (scope.mode === 'selected') {
    const ids = new Set((scope.employeeIds || []).map(String));
    scoped = scoped.filter((u) => ids.has(String(u._id)));
  } else if (scope.mode === 'levels') {
    const pts = new Set((scope.levels || []).map((s) => String(s).trim()));
    scoped = scoped.filter((u) => pts.has(payPointOf(u) || ''));
  }
  return scoped;
}

async function preview(organizationId, { percentRaise, scope } = {}) {
  const pct = Number(percentRaise);
  if (!Number.isFinite(pct) || pct <= 0 || pct > 100) {
    const err = new Error('percentRaise must be a number between 0 and 100');
    err.statusCode = 400;
    throw err;
  }
  const users = await resolveScopeEmployees(organizationId, scope || { mode: 'all' });
  const factor = 1 + pct / 100;
  return users.map((u) => {
    const base = resolveCurrentBaseRate(u);
    return {
      employeeId: String(u._id),
      employeeName: displayName(u),
      employeeEmail: u.email || null,
      payPoint: payPointOf(u),
      currentBaseRate: base,
      projectedBaseRate: base == null ? null : round2(base * factor),
      raisesLegacyRates: Boolean(u.rates && Number(u.rates.baseRate) > 0),
    };
  });
}

function validateCreatePayload(payload = {}) {
  const errors = [];
  const name = String(payload.name || '').trim();
  const reason = String(payload.reason || '').trim();
  const pct = Number(payload.percentRaise);
  const eff = payload.effectiveDate ? new Date(payload.effectiveDate) : null;
  if (name.length < 3) errors.push('name is required (min 3 chars)');
  if (!Number.isFinite(pct) || pct <= 0 || pct > 100) errors.push('percentRaise must be between 0.01 and 100');
  if (!eff || Number.isNaN(eff.getTime())) errors.push('effectiveDate must be a valid date');
  if (reason.length < 10) errors.push('reason is required (min 10 chars) — document the WHY');
  const scope = payload.scope || { mode: 'all' };
  if (!['all', 'selected', 'levels'].includes(scope.mode)) errors.push('scope.mode must be all|selected|levels');
  if (scope.mode === 'selected' && (!Array.isArray(scope.employeeIds) || scope.employeeIds.length === 0)) {
    errors.push('scope.employeeIds is required for mode=selected');
  }
  if (scope.mode === 'levels' && (!Array.isArray(scope.levels) || scope.levels.length === 0)) {
    errors.push('scope.levels is required for mode=levels');
  }
  return { errors, name, reason, pct, eff, scope };
}

async function create(organizationId, payload, actor) {
  const v = validateCreatePayload(payload);
  if (v.errors.length) {
    const err = new Error(v.errors.join('; '));
    err.statusCode = 400;
    throw err;
  }
  const adjustment = await PayrollAdjustment.create({
    organizationId,
    name: v.name,
    percentRaise: v.pct,
    effectiveDate: v.eff,
    reason: v.reason,
    source: payload.source || 'business_decision',
    status: 'draft',
    scope: {
      mode: v.scope.mode,
      employeeIds: (v.scope.employeeIds || []).map(String),
      levels: (v.scope.levels || []).map((s) => String(s).trim()),
    },
    affected: [],
    createdBy: actor,
  });
  logger.info('Payroll adjustment drafted', {
    organizationId,
    adjustmentId: String(adjustment._id),
    percentRaise: v.pct,
    effectiveDate: v.eff,
    createdBy: actor && actor.email,
  });
  return adjustment;
}

async function restoreEmployeeSnapshot(organizationId, entry) {
  // Org-scoped restore: the employee must belong to the SAME org as the adjustment.
  const user = await User.findOne({ _id: entry.employeeId, organizationId });
  if (!user) throw new Error(`Employee ${entry.employeeId} not found in org ${organizationId}`);
  const before = entry.before || {};
  user.payRate = before.payRate != null ? before.payRate : user.payRate;
  if (before.rates !== undefined && before.rates !== null) {
    user.rates = cloneJson(before.rates);
  }
  if (user.award) {
    user.award.rateOverrides = Array.isArray(before.rateOverrides)
      ? cloneJson(before.rateOverrides)
      : (user.award.rateOverrides || []).filter(
          (o) => !(o && o.adjustmentId === String(entry.adjustmentId || ''))
        );
  }
  await user.save();
}

async function apply(organizationId, adjustmentId, actor) {
  const adjustment = await PayrollAdjustment.findOne({ _id: adjustmentId, organizationId });
  if (!adjustment) {
    const err = new Error('Adjustment not found');
    err.statusCode = 404;
    throw err;
  }
  if (adjustment.status !== 'draft') {
    const err = new Error(`Adjustment is already ${adjustment.status}; only drafts can be applied`);
    err.statusCode = 409;
    throw err;
  }

  const users = await resolveScopeEmployees(organizationId, adjustment.scope);
  if (users.length === 0) {
    const err = new Error('Scope resolved to zero employees — nothing to apply');
    err.statusCode = 400;
    throw err;
  }

  const factor = 1 + adjustment.percentRaise / 100;
  const affected = [];
  const errors = [];

  for (const u of users) {
    const employeeId = String(u._id);
    try {
      const base = resolveCurrentBaseRate(u);
      if (base == null) {
        affected.push({
          employeeId,
          employeeName: displayName(u),
          employeeEmail: u.email || null,
          payPoint: payPointOf(u),
          status: 'skipped',
          skipReason: 'No resolvable base rate (payRate/rates/override/award all empty)',
          before: {},
          after: {},
        });
        continue;
      }
      const user = await User.findOne({ _id: employeeId, organizationId });
      if (!user) throw new Error('Employee vanished mid-apply');

      const before = {
        payRate: user.payRate,
        rates: cloneJson(user.rates),
        rateOverrides: cloneJson(user.award && user.award.rateOverrides),
      };

      const newBase = round2(base * factor);

      // 1) effective-dated override with provenance (works for award-table and
      //    override-based employees; historical dates keep resolving to old rates)
      if (!user.award) user.award = {};
      if (!Array.isArray(user.award.rateOverrides)) user.award.rateOverrides = [];
      user.award.rateOverrides.push({
        effectiveFrom: adjustment.effectiveDate,
        note: `Payroll adjustment +${adjustment.percentRaise}% (${adjustment.name})`,
        adjustmentId: String(adjustment._id),
        rates: { baseRate: newBase },
      });

      // 2) legacy fully-resolved rates win for CATEGORY rates — scale them too
      if (user.rates && Number(user.rates.baseRate) > 0) {
        user.rates = scaleRates(user.rates, factor);
      }

      // 3) legacy payRate fallback — scale so pre-override dates stay consistent
      if (Number(user.payRate) > 0) {
        user.payRate = round2(Number(user.payRate) * factor);
      }

      await user.save();

      affected.push({
        employeeId,
        employeeName: displayName(user),
        employeeEmail: user.email || null,
        payPoint: payPointOf(user),
        status: 'applied',
        before,
        after: {
          payRate: user.payRate,
          rates: cloneJson(user.rates),
          overrideEffectiveFrom: adjustment.effectiveDate,
          newBaseRate: newBase,
        },
      });
    } catch (e) {
      errors.push({ employeeId, error: e.message });
      logger.error('Payroll adjustment: employee apply failed', { organizationId, employeeId, error: e.message });
    }
  }

  const appliedCount = affected.filter((a) => a.status === 'applied').length;

  // All-or-nothing: if anything failed, roll back what was applied.
  if (errors.length > 0) {
    for (const entry of affected.filter((a) => a.status === 'applied')) {
      try {
        await restoreEmployeeSnapshot(organizationId, { ...entry, adjustmentId: String(adjustment._id) });
      } catch (restoreErr) {
        logger.error('Payroll adjustment rollback FAILED — manual repair needed', {
          organizationId,
          employeeId: entry.employeeId,
          error: restoreErr.message,
        });
      }
    }
    const err = new Error(`Apply failed for ${errors.length} employee(s); applied changes were rolled back`);
    err.statusCode = 500;
    err.details = { errors, rolledBack: appliedCount };
    throw err;
  }

  adjustment.affected = affected;
  adjustment.status = 'applied';
  adjustment.appliedBy = actor;
  adjustment.appliedAt = new Date();
  await adjustment.save();

  logger.info('Payroll adjustment applied', {
    organizationId,
    adjustmentId: String(adjustment._id),
    percentRaise: adjustment.percentRaise,
    appliedCount,
    appliedBy: actor && actor.email,
  });
  return { adjustment, appliedCount, skipped: affected.length - appliedCount, errors };
}

async function revert(organizationId, adjustmentId, actor, revertReason) {
  const adjustment = await PayrollAdjustment.findOne({ _id: adjustmentId, organizationId });
  if (!adjustment) {
    const err = new Error('Adjustment not found');
    err.statusCode = 404;
    throw err;
  }
  if (adjustment.status !== 'applied') {
    const err = new Error(`Only applied adjustments can be reverted (status: ${adjustment.status})`);
    err.statusCode = 409;
    throw err;
  }
  const reason = String(revertReason || '').trim();
  if (reason.length < 10) {
    const err = new Error('revertReason is required (min 10 chars) — document the WHY');
    err.statusCode = 400;
    throw err;
  }

  const errors = [];
  for (const entry of adjustment.affected || []) {
    if (entry.status !== 'applied') continue;
    try {
      await restoreEmployeeSnapshot(organizationId, { ...entry.toObject?.() ?? entry, adjustmentId: String(adjustment._id) });
    } catch (e) {
      errors.push({ employeeId: entry.employeeId, error: e.message });
      logger.error('Payroll adjustment revert failed for employee', {
        organizationId,
        employeeId: entry.employeeId,
        error: e.message,
      });
    }
  }
  if (errors.length) {
    const err = new Error(`Revert incomplete: ${errors.length} employee(s) failed`);
    err.statusCode = 500;
    err.details = { errors };
    throw err;
  }

  for (const entry of adjustment.affected || []) {
    if (entry.status === 'applied') entry.status = 'skipped'; // superseded by revert
  }
  adjustment.status = 'reverted';
  adjustment.revertedBy = actor;
  adjustment.revertedAt = new Date();
  adjustment.revertReason = reason;
  await adjustment.save();

  logger.info('Payroll adjustment reverted', {
    organizationId,
    adjustmentId: String(adjustment._id),
    revertedBy: actor && actor.email,
    reason,
  });
  return adjustment;
}

/** Audit-trail listing — org-scoped by construction. */
async function list(organizationId, { status, limit = 50, skip = 0 } = {}) {
  const query = { organizationId };
  if (status) query.status = status;
  const [items, total] = await Promise.all([
    PayrollAdjustment.find(query)
      .sort({ createdAt: -1 })
      .skip(Number(skip) || 0)
      .limit(Math.min(Number(limit) || 50, 200))
      .select('-affected.before.rates -affected.after.rates')
      .lean(),
    PayrollAdjustment.countDocuments(query),
  ]);
  return { items, total };
}

async function getById(organizationId, adjustmentId) {
  // OrganizationId is part of the filter — cross-org reads are impossible.
  return PayrollAdjustment.findOne({ _id: adjustmentId, organizationId }).lean();
}

module.exports = {
  preview,
  create,
  apply,
  revert,
  list,
  getById,
  // exported for the benchmark service + tests
  resolveCurrentBaseRate,
  resolveScopeEmployees,
  employeeHasPayrollData,
  displayName,
  round2,
};
