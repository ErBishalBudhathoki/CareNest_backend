/**
 * Australian payroll tax & superannuation calculations.
 *
 * PAYG withholding uses the ATO resident withholding scales (Stage 3 rates,
 * effective 1 July 2024) and annualises the pay-period gross by pay frequency
 * (weekly 52, fortnightly 26, monthly 12), then withholds the per-period
 * share rounded to whole dollars — the same shape as the ATO tax tables.
 *
 * Superannuation Guarantee is effective-dated:
 *   11.5% for pay dates before 1 July 2025, 12% from 1 July 2025.
 *
 * These are estimates for payroll export/preview; final STP/PAYG figures are
 * produced by the certified payroll software that lodges them.
 */

const PAY_FREQUENCY_PERIODS = {
  weekly: 52,
  fortnightly: 26,
  monthly: 12,
};

// Resident rates — ATO Schedule 1 (from 1 July 2024).
const RESIDENT_BRACKETS = [
  { limit: 18200, rate: 0 },
  { limit: 45000, rate: 0.16 },
  { limit: 135000, rate: 0.3 },
  { limit: 190000, rate: 0.37 },
  { limit: Infinity, rate: 0.45 },
];

// Resident rates without the tax-free threshold — ATO Schedule 5 (from 1 July 2024).
const NO_THRESHOLD_BRACKETS = [
  { limit: 45000, rate: 0.16 },
  { limit: 135000, rate: 0.3 },
  { limit: 190000, rate: 0.37 },
  { limit: Infinity, rate: 0.45 },
];

const SUPER_RATES = [
  { effectiveFrom: '2025-07-01', rate: 0.12 },
  { effectiveFrom: '2024-07-01', rate: 0.115 },
];

class TaxService {
  constructor() {
    this.taxBrackets = RESIDENT_BRACKETS;
    this.noThresholdBrackets = NO_THRESHOLD_BRACKETS;
    this.superRate = 0.12;
    this.payFrequencyPeriods = PAY_FREQUENCY_PERIODS;
  }

  normalizeFrequency(value) {
    const key = String(value || 'weekly').toLowerCase();
    return PAY_FREQUENCY_PERIODS[key] ? key : 'weekly';
  }

  /** Tax on an annualised taxable income (resident scale). */
  calculateAnnualTax(annualIncome, claimThreshold = true) {
    const income = Number(annualIncome) || 0;
    if (income <= 0) return 0;
    const brackets = claimThreshold ? RESIDENT_BRACKETS : NO_THRESHOLD_BRACKETS;
    let remaining = income;
    let previousLimit = 0;
    let tax = 0;
    for (const bracket of brackets) {
      if (remaining <= 0) break;
      const span = bracket.limit - previousLimit;
      const taxable = Math.min(remaining, span);
      tax += taxable * bracket.rate;
      remaining -= taxable;
      previousLimit = bracket.limit;
    }
    return tax;
  }

  /**
   * PAYG withholding for one pay period.
   *
   * @param {number} grossPay - gross pay for the period
   * @param {boolean|Object} options - legacy boolean (claim tax-free threshold,
   *   weekly) or { payFrequency, claimTaxFreeThreshold }
   * @returns {number} withholding in whole dollars (ATO convention)
   */
  calculateWithholding(grossPay, options = true) {
    const opts =
      typeof options === 'boolean' ? { claimTaxFreeThreshold: options } : options || {};
    const claimThreshold = opts.claimTaxFreeThreshold !== false;
    const frequency = this.normalizeFrequency(opts.payFrequency);
    const periods = PAY_FREQUENCY_PERIODS[frequency];

    const gross = Number(grossPay) || 0;
    if (gross <= 0) return 0;

    const annualTax = this.calculateAnnualTax(gross * periods, claimThreshold);
    return Math.round(annualTax / periods);
  }

  /** Superannuation Guarantee rate for a pay date (effective-dated). */
  getSuperRate(payDate) {
    const target = payDate ? new Date(payDate) : new Date();
    for (const entry of SUPER_RATES) {
      if (target >= new Date(`${entry.effectiveFrom}T00:00:00.000Z`)) {
        return entry.rate;
      }
    }
    return SUPER_RATES[SUPER_RATES.length - 1].rate;
  }

  /**
   * Superannuation Guarantee contribution on Ordinary Time Earnings.
   * @param {number} ote - ordinary time earnings for the period
   * @param {Object} [options] - { payDate }
   */
  calculateSuper(ote, options = {}) {
    const earnings = Number(ote) || 0;
    if (earnings <= 0) return 0;
    const rate = this.getSuperRate(options && options.payDate);
    return parseFloat((earnings * rate).toFixed(2));
  }
}

module.exports = new TaxService();
module.exports.PAY_FREQUENCY_PERIODS = PAY_FREQUENCY_PERIODS;
module.exports.RESIDENT_BRACKETS = RESIDENT_BRACKETS;
module.exports.NO_THRESHOLD_BRACKETS = NO_THRESHOLD_BRACKETS;
