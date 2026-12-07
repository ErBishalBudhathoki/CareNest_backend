/**
 * PayrollBenchmarkService — benchmarks employee pay against the NDIA
 * Disability Support Worker Cost Model (config/ndisCostModel.js) and NDIS
 * price caps (support_items catalogue).
 *
 * Questions it answers for org admins:
 *  - "What does the NDIA estimate an hour of this worker's support costs us?"
 *  - "Is our charge rate (price cap) above that cost — what's the headroom?"
 *  - "Who is below cost after a pay rise?" (feeds bulk-adjustment decisions)
 *
 * Org-scoped by construction: every query filters by organizationId.
 */

const User = require('../models/User');
const SupportItem = require('../models/SupportItem');
const { resolveCostModel, resolveDswBucket } = require('../config/ndisCostModel');
const {
  resolveCurrentBaseRate,
  employeeHasPayrollData,
  displayName,
  round2,
} = require('./payrollAdjustmentService');
const { createLogger } = require('../utils/logger');

const logger = createLogger('PayrollBenchmarkService');

/**
 * Default reference cap: Assistance With Self-Care Activities — Standard —
 * Weekday Daytime (national). The NDIA aligned the cost model's DSW1 output
 * ($73.58) with exactly this 2026-27 price limit, which makes it the natural
 * baseline for "can we sustain this rate at the cap?"
 */
const DEFAULT_REFERENCE_ITEM = '01_011_0107_1_1';

async function findCapForItem(supportItemNumber, asOf = new Date()) {
  // Mirror the effective-dated lookup used by priceValidationService:
  // version active on the date wins; otherwise fall back to latest by startDate.
  let item = await SupportItem.findOne({
    supportItemNumber,
    startDate: { $lte: asOf },
    $or: [{ endDate: null }, { endDate: { $gte: asOf } }],
  })
    .sort({ startDate: -1 })
    .lean();
  if (!item) {
    item = await SupportItem.findOne({ supportItemNumber })
      .sort({ startDate: -1 })
      .lean();
  }
  if (!item) return null;
  const national =
    item.price != null
      ? Number(item.price)
      : item.priceCaps && item.priceCaps.standard
        ? Number(item.priceCaps.standard.NSW ?? item.priceCaps.standard.ACT)
        : null;
  return {
    supportItemNumber: item.supportItemNumber,
    supportItemName: item.supportItemName || null,
    nationalCap: Number.isFinite(national) ? national : null,
  };
}

/**
 * Benchmark one employee. `user` may be a lean object or a document.
 * Returns model figures, the employee's current base rate, and (optionally)
 * headroom against a reference price cap.
 */
async function benchmarkEmployee(user, opts = {}) {
  const asOf = opts.date ? new Date(opts.date) : new Date();
  const model = resolveCostModel(asOf);
  const payPoint = String(
    (user.award && user.award.payPoint) || user.payPoint || ''
  ).trim();
  const bucket = resolveDswBucket(payPoint, asOf);
  const currentBase = resolveCurrentBaseRate(user, asOf);

  const refNumber = opts.supportItemNumber || DEFAULT_REFERENCE_ITEM;
  const reference = await findCapForItem(refNumber, asOf);
  const cap = reference ? reference.nationalCap : null;
  const cost = bucket ? bucket.costPerBillableHour : null;

  const headroom = cap != null && cost != null ? round2(cap - cost) : null;
  return {
    employeeId: String(user._id),
    employeeName: displayName(user),
    payPoint: payPoint || null,
    employmentType:
      (user.award && user.award.employmentType) || user.employmentType || null,
    dswLevel: bucket ? bucket.key : null,
    dswLabel: bucket ? bucket.label : null,
    modelVersion: model.version,
    modelStandardHourlyRate: bucket ? bucket.standardHourlyRate : null,
    modelCostPerBillableHour: cost,
    modelCostBeforeMargin: bucket ? bucket.cumulativeCostPerHourBeforeMargin : null,
    modelMarginPct: model.marginPct,
    currentBaseRate: currentBase,
    rateVsModelStandard:
      currentBase != null && bucket ? round2(currentBase - bucket.standardHourlyRate) : null,
    referenceItem: reference,
    headroom,
    headroomPct:
      headroom != null && cap ? round2((headroom / cap) * 100) : null,
    belowCost: cap != null && cost != null ? cap < cost : null,
    unmappedPayPoint: bucket ? null : payPoint || '(none)',
    note: bucket
      ? null
      : `Cost model covers pay points ${Object.values(model.levels).flatMap((l) => l.payPoints).join(', ')} only`,
  };
}

/** Org-wide benchmark summary for the admin dashboard. */
async function orgBenchmarkSummary(organizationId, opts = {}) {
  const users = await User.find({ organizationId })
    .select('firstName lastName email payRate rates award classificationLevel payPoint employmentType')
    .lean();
  const workforce = users.filter(employeeHasPayrollData);

  const results = [];
  for (const u of workforce) {
    try {
      results.push(await benchmarkEmployee(u, opts));
    } catch (e) {
      logger.warn('Benchmark failed for employee', {
        organizationId,
        employeeId: String(u._id),
        error: e.message,
      });
    }
  }

  const mapped = results.filter((r) => r.dswLevel);
  const below = results.filter((r) => r.belowCost === true);
  const headrooms = results
    .map((r) => r.headroom)
    .filter((h) => h != null);

  return {
    organizationId,
    generatedAt: new Date(),
    modelVersion: resolveCostModel().version,
    referenceItem: results[0]?.referenceItem || null,
    workforceSize: workforce.length,
    benchmarked: results.length,
    unmapped: results.filter((r) => !r.dswLevel).length,
    belowCostCount: below.length,
    belowCost: below.map((r) => ({
      employeeId: r.employeeId,
      employeeName: r.employeeName,
      dswLevel: r.dswLevel,
      headroom: r.headroom,
    })),
    averageHeadroom: headrooms.length
      ? round2(headrooms.reduce((a, b) => a + b, 0) / headrooms.length)
      : null,
    byLevel: ['dsw1', 'dsw2', 'dsw3', 'dsw4'].map((key) => ({
      level: key,
      count: mapped.filter((r) => r.dswLevel === key).length,
      modelCostPerBillableHour: resolveCostModel().levels[key]?.costPerBillableHour ?? null,
    })),
    employees: results,
  };
}

module.exports = {
  benchmarkEmployee,
  orgBenchmarkSummary,
  findCapForItem,
  DEFAULT_REFERENCE_ITEM,
};
