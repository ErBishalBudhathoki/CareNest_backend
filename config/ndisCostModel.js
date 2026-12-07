/**
 * NDIS Disability Support Worker Cost Model — effective-dated reference data.
 *
 * Source: "National Disability Insurance Scheme — Disability Support Worker
 * Cost Model 2026-27 (Assumptions and Methodology)", NDIA, version 1.0,
 * effective 1 July 2026 (local copy: docs/ndis/NDIS-Disability-Support-Worker-Cost-Model-2026-27.pdf).
 * Licensed CC NC 4.0 by the NDIA; the figures below are used as data with
 * attribution. Do not reproduce the document's tables/text verbatim in
 * user-facing surfaces without a licence review.
 *
 * The model estimates the cost of delivering ONE BILLABLE HOUR of support:
 *   award rate + shift loadings + leave entitlements + superannuation
 *   -> workers compensation, utilisation, supervision (operational overheads)
 *   -> corporate overheads -> margin (2.00%, equal to an 8% return against
 *      working capital tied up in wages and entitlements)
 *   -> cost per billable hour.
 *
 * Notable: the NDIA aligned the model's DSW1 output ($73.58) with the 2026-27
 * national price limit for Assistance With Self-Care (weekday daytime), which
 * is why benchmarkEmployee() defaults to that item as the reference cap.
 *
 * Pattern follows config/schadsRates.js: amounts are data, not code — when
 * NDIA publishes a new version, ADD a new effective-dated table; never edit
 * an old one, so historical benchmarks stay reproducible.
 */

const COST_MODEL_TABLES = [
  {
    version: '2026-27',
    effectiveFrom: '2026-07-01',
    source:
      'NDIS Disability Support Worker Cost Model 2026-27 v1.0 (effective 1 July 2026)',
    // Statutory superannuation guarantee used by the model.
    superannuationRate: 0.12,
    // Margin assumption (Table 6): 2.00% on all costs = 8% return on working capital.
    marginPct: 0.02,
    // Table 2: shift loadings for permanent staff (percent on base hourly rate).
    shiftLoadingsPct: {
      weekday: 0,
      saturday: 50,
      sunday: 100,
      publicHoliday: 150,
      evening: 12.5,
      night: 15,
    },
    // Table 3 assumptions (direct on-costs).
    leaveAssumptions: {
      annualLeaveHours: 152,
      annualLeaveLoadingPct: 17.5,
      personalLeaveHours: 78,
    },
    // Table 1 (award classifications, 1 July 2026) + Table 3 (on-costs per
    // worked hour) + Table 6 (margin impact) consolidated per DSW level.
    levels: {
      dsw1: {
        label: 'DSW Level 1',
        payPoints: ['2.3'],
        standardHourlyRate: 38.5,
        annualLeaveCostPerWorkedHour: 4.12,
        personalLeaveCostPerWorkedHour: 1.8,
        publicHolidayLeaveCostPerWorkedHour: 1.75,
        longServiceLeaveCostPerWorkedHour: 0.76,
        cumulativeCostPerHourBeforeMargin: 72.13,
        marginDollars: 1.44,
        costPerBillableHour: 73.58,
        cumulativeIncreaseFromStandardPct: 91.1,
      },
      dsw2: {
        label: 'DSW Level 2',
        payPoints: ['2.4', '3.1'],
        standardHourlyRate: 40.01,
        annualLeaveCostPerWorkedHour: 4.28,
        personalLeaveCostPerWorkedHour: 1.87,
        publicHolidayLeaveCostPerWorkedHour: 1.82,
        longServiceLeaveCostPerWorkedHour: 0.79,
        cumulativeCostPerHourBeforeMargin: 78.03,
        marginDollars: 1.56,
        costPerBillableHour: 79.6,
        cumulativeIncreaseFromStandardPct: 98.95,
      },
      dsw3: {
        label: 'DSW Level 3',
        payPoints: ['3.2'],
        standardHourlyRate: 41.66,
        annualLeaveCostPerWorkedHour: 4.46,
        personalLeaveCostPerWorkedHour: 1.95,
        publicHolidayLeaveCostPerWorkedHour: 1.9,
        longServiceLeaveCostPerWorkedHour: 0.82,
        cumulativeCostPerHourBeforeMargin: 82.23,
        marginDollars: 1.64,
        costPerBillableHour: 83.87,
        cumulativeIncreaseFromStandardPct: 101.31,
      },
      dsw4: {
        label: 'DSW Level 4',
        payPoints: ['4.4'],
        standardHourlyRate: 50.25,
        annualLeaveCostPerWorkedHour: 5.37,
        personalLeaveCostPerWorkedHour: 2.35,
        publicHolidayLeaveCostPerWorkedHour: 2.29,
        longServiceLeaveCostPerWorkedHour: 0.99,
        cumulativeCostPerHourBeforeMargin: 108.27,
        marginDollars: 2.17,
        costPerBillableHour: 110.44,
        cumulativeIncreaseFromStandardPct: 119.78,
      },
    },
  },
];

function _dateKeyInAwardTz(value) {
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString().slice(0, 10);
}

/** Latest table whose effectiveFrom <= date (same resolution rule as schadsRates). */
function _latestEffective(tables, date) {
  const key = _dateKeyInAwardTz(date) || _dateKeyInAwardTz(new Date());
  let chosen = null;
  for (const table of tables) {
    if (!table.effectiveFrom || table.effectiveFrom <= key) {
      if (!chosen || table.effectiveFrom > chosen.effectiveFrom) chosen = table;
    }
  }
  return chosen || tables[tables.length - 1];
}

function resolveCostModel(date = new Date()) {
  return _latestEffective(COST_MODEL_TABLES, date);
}

/**
 * Map an employee's SCHADS pay point (e.g. "2.3", "3.1") to the cost model's
 * DSW level bucket. Returns { key, ...levelData } or null when the model does
 * not cover the pay point (the model covers 2.3, 2.4/3.1, 3.2, 4.4 only).
 */
function resolveDswBucket(payPoint, date = new Date()) {
  const model = resolveCostModel(date);
  const pp = String(payPoint || '').trim();
  if (!pp) return null;
  for (const [key, level] of Object.entries(model.levels)) {
    if (Array.isArray(level.payPoints) && level.payPoints.includes(pp)) {
      return { key, ...level };
    }
  }
  return null;
}

module.exports = {
  COST_MODEL_TABLES,
  resolveCostModel,
  resolveDswBucket,
};
