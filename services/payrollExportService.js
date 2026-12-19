/**
 * Professional payroll export.
 *
 * Composes the existing SCHADS engine (advancedPayrollService: classification
 * rates, shift penalties, daily/weekly overtime, allowances, leave accrual)
 * with PAYG withholding and superannuation (taxService), employee tax/super
 * profile (OnboardingRecord), leave taken/balances (LeaveRequest,
 * LeaveBalance), YTD totals (financial-year-to-date per pay period) and shift
 * anomalies (anomalyService) into one payroll dataset and CSV.
 *
 * Output columns follow common Australian payroll-software import fields
 * (Xero / MYOB / Employment Hero style): employee identity, employment type,
 * base rate, pay period, per-category hours and pay, allowances, gross, PAYG,
 * super, net, leave, YTD and anomalies, plus a TOTALS row.
 */

const advancedPayrollService = require('./advancedPayrollService');
const taxService = require('./taxService');
const anomalyService = require('./anomalyService');
const userService = require('./userService');
const holidayService = require('./holidayService');
const WorkedTime = require('../models/WorkedTime');
const OnboardingRecord = require('../models/OnboardingRecord');
const LeaveRequest = require('../models/LeaveRequest');
const LeaveBalance = require('../models/LeaveBalance');

const PAY_FREQUENCIES = ['weekly', 'fortnightly', 'monthly'];
const PERIOD_MS = {
  weekly: 7 * 24 * 60 * 60 * 1000,
  fortnightly: 14 * 24 * 60 * 60 * 1000,
  monthly: 30 * 24 * 60 * 60 * 1000,
};
const AWARD_TIMEZONE = 'Australia/Sydney';

/** CSV column order: [rowKey, header]. */
const CSV_COLUMNS = [
  ['employeeId', 'Employee ID'],
  ['firstName', 'First Name'],
  ['lastName', 'Last Name'],
  ['email', 'Email'],
  ['employmentType', 'Employment Type'],
  ['payBasis', 'Pay Basis'],
  ['baseRate', 'Base Hourly Rate'],
  ['periodStart', 'Pay Period Start'],
  ['periodEnd', 'Pay Period End'],
  ['payDate', 'Pay Date'],
  ['payFrequency', 'Pay Frequency'],
  ['ordinaryHours', 'Ordinary Hours'],
  ['ordinaryPay', 'Ordinary Pay'],
  ['afternoonHours', 'Afternoon Shift Hours'],
  ['afternoonPay', 'Afternoon Shift Pay'],
  ['nightHours', 'Night Shift Hours'],
  ['nightPay', 'Night Shift Pay'],
  ['saturdayHours', 'Saturday Hours'],
  ['saturdayPay', 'Saturday Pay'],
  ['sundayHours', 'Sunday Hours'],
  ['sundayPay', 'Sunday Pay'],
  ['publicHolidayHours', 'Public Holiday Hours'],
  ['publicHolidayPay', 'Public Holiday Pay'],
  ['overtime15Hours', 'Overtime 1.5x Hours'],
  ['overtime15Pay', 'Overtime 1.5x Pay'],
  ['overtime20Hours', 'Overtime 2.0x Hours'],
  ['overtime20Pay', 'Overtime 2.0x Pay'],
  ['weeklyOvertimeHours', 'Weekly Overtime Hours'],
  ['weeklyOvertimePay', 'Weekly Overtime Pay'],
  ['mealAllowance', 'Meal Allowance'],
  ['sleepoverAllowance', 'Sleepover Allowance'],
  ['firstAidAllowance', 'First Aid Allowance'],
  ['totalAllowances', 'Total Allowances'],
  ['grossPay', 'Gross Pay'],
  ['paygTax', 'PAYG Tax'],
  ['superannuation', 'Superannuation (SG)'],
  ['netPay', 'Net Pay'],
  ['annualLeaveTaken', 'Annual Leave Taken (h)'],
  ['personalLeaveTaken', 'Personal/Sick Leave Taken (h)'],
  ['annualLeaveAccrued', 'Annual Leave Accrued (h)'],
  ['personalLeaveAccrued', 'Personal/Sick Leave Accrued (h)'],
  ['annualLeaveBalance', 'Annual Leave Balance (h)'],
  ['personalLeaveBalance', 'Personal/Sick Leave Balance (h)'],
  ['ytdGross', 'YTD Gross'],
  ['ytdTax', 'YTD Tax'],
  ['ytdSuper', 'YTD Super'],
  ['anomalies', 'Anomalies'],
];

const NUMERIC_KEYS = new Set([
  'baseRate',
  'ordinaryHours', 'ordinaryPay',
  'afternoonHours', 'afternoonPay',
  'nightHours', 'nightPay',
  'saturdayHours', 'saturdayPay',
  'sundayHours', 'sundayPay',
  'publicHolidayHours', 'publicHolidayPay',
  'overtime15Hours', 'overtime15Pay',
  'overtime20Hours', 'overtime20Pay',
  'weeklyOvertimeHours', 'weeklyOvertimePay',
  'mealAllowance', 'sleepoverAllowance', 'firstAidAllowance', 'totalAllowances',
  'grossPay', 'paygTax', 'superannuation', 'netPay',
  'annualLeaveTaken', 'personalLeaveTaken',
  'annualLeaveAccrued', 'personalLeaveAccrued',
  'annualLeaveBalance', 'personalLeaveBalance',
  'ytdGross', 'ytdTax', 'ytdSuper',
]);

const round2 = (value) => Math.round((Number(value) || 0) * 100) / 100;

function dateKeyInTimeZone(value) {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: AWARD_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const map = {};
  for (const part of parts) {
    if (part.type !== 'literal') map[part.type] = part.value;
  }
  return `${map.year}-${map.month}-${map.day}`;
}

function shiftDateKey(shift) {
  if (shift.shiftDate && /^\d{4}-\d{2}-\d{2}$/.test(String(shift.shiftDate))) {
    return String(shift.shiftDate);
  }
  return dateKeyInTimeZone(shift.startTime || shift.workDate || shift.date);
}

function breakMinutes(shift) {
  const direct = Number(shift.breakDuration);
  if (Number.isFinite(direct) && direct > 0) return direct;
  const raw = shift.shiftBreak;
  if (typeof raw === 'number') return raw;
  if (raw && typeof raw === 'object') {
    const candidate = Number(raw.durationMinutes ?? raw.minutes ?? raw.totalMinutes);
    if (Number.isFinite(candidate)) return candidate;
  }
  return 0;
}

function mapShift(shift) {
  return {
    startTime: shift.startTime || shift.workDate || shift.shiftDate,
    endTime: shift.endTime,
    breakDuration: breakMinutes(shift),
    shiftType: shift.shiftType,
    disturbances: shift.disturbances,
    sleepoverStartTime: shift.sleepoverStartTime,
    sleepoverEndTime: shift.sleepoverEndTime,
    firstAidShift: shift.firstAidShift,
  };
}

function financialYearStartKey(endKey) {
  const [yearStr, monthStr] = endKey.split('-');
  const year = Number(yearStr);
  const month = Number(monthStr);
  return month >= 7 ? `${year}-07-01` : `${year - 1}-07-01`;
}

/** Aggregate per-category earnings, hours, allowances and gross for a set of shifts. */
async function computePeriod(employee, shifts, holidaySet, periodLabel) {
  const calc = await advancedPayrollService.calculatePayroll({
    userId: String(employee.id || employee._id || ''),
    period: periodLabel,
    employee,
    shifts: shifts.map(mapShift),
    holidaySet,
  });
  if (!calc || !calc.success || !calc.data) {
    return null;
  }
  const d = calc.data;
  const e = d.earningsByCategory || {};
  const h = d.hoursBreakdown || {};
  const wo = d.weeklyOvertime || { amount: 0, hours: 0 };
  const allowances = d.allowances || {};

  // "Ordinary" is base-rate hours only: afternoon/night shifts are separate
  // categories with their own columns (and QuickBooks pay-type rows), so
  // including them here would double-count them.
  const ordinaryHours = round2(h.baseHours || 0);
  const ordinaryPay = round2(e.base || 0);
  const ote = round2(
    (e.base || 0) +
      (e.afternoon || 0) +
      (e.night || 0) +
      (e.saturday || 0) +
      (e.sunday || 0) +
      (e.publicHoliday || 0),
  );
  const grossPay = round2(d.grossPay);
  return {
    data: d,
    ordinaryHours,
    ordinaryPay,
    ote,
    grossPay,
    baseRate: round2(d.baseRate),
    weeklyOvertimeHours: round2(wo.hours),
    weeklyOvertimePay: round2(wo.amount),
    mealAllowance: round2(allowances.meal),
    sleepoverAllowance: round2(allowances.sleepover),
    firstAidAllowance: round2(allowances.firstAid),
    totalAllowances: round2(allowances.total),
    earnings: {
      afternoon: round2(e.afternoon),
      night: round2(e.night),
      saturday: round2(e.saturday),
      sunday: round2(e.sunday),
      publicHoliday: round2(e.publicHoliday),
      overtimeFirst2h: round2(e.overtimeFirst2h),
      overtimeAfter2h: round2(e.overtimeAfter2h),
    },
    // Ordinary hours that accrue leave: penalty-rate ordinary hours count;
    // overtime and sleepover do not.
    accrualHours: round2(
      (h.baseHours || 0) +
        (h.afternoonShiftHours || 0) +
        (h.nightShiftHours || 0) +
        (h.saturdayHours || 0) +
        (h.sundayHours || 0) +
        (h.publicHolidayHours || 0),
    ),
    hours: {
      afternoon: round2(h.afternoonShiftHours),
      night: round2(h.nightShiftHours),
      saturday: round2(h.saturdayHours),
      sunday: round2(h.sundayHours),
      publicHoliday: round2(h.publicHolidayHours),
      overtimeFirst2h: round2(h.overtimeFirst2h),
      overtimeAfter2h: round2(h.overtimeAfter2h),
      sleepover: round2(h.sleepoverHours),
      total: round2(h.totalHours),
    },
  };
}

function normalizeLeaveCategory(leaveType) {
  const t = String(leaveType || '').toLowerCase().trim();
  if (t.includes('annual')) return 'annual';
  if (t.includes('sick') || t.includes('personal') || t.includes('carer')) return 'personal';
  return null;
}

/**
 * Hours of a leave request that fall inside the pay period. Requests that
 * straddle a period boundary are prorated by calendar days; requests without
 * dates (legacy rows) count in full.
 */
function prorateLeaveHours(entry, periodStart, periodEnd) {
  const total = Number(entry?.totalHours) || 0;
  if (total <= 0) return 0;
  const dayMs = 24 * 60 * 60 * 1000;
  const start = entry?.startDate ? new Date(entry.startDate) : null;
  const end = entry?.endDate ? new Date(entry.endDate) : start;
  const pStart = periodStart ? new Date(`${String(periodStart).slice(0, 10)}T00:00:00.000Z`) : null;
  const pEnd = periodEnd ? new Date(`${String(periodEnd).slice(0, 10)}T00:00:00.000Z`) : null;
  if (
    !start || !end || Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) ||
    !pStart || !pEnd || Number.isNaN(pStart.getTime()) || Number.isNaN(pEnd.getTime())
  ) {
    return round2(total);
  }
  const s = Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate());
  const e = Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), end.getUTCDate());
  const ps = Date.UTC(pStart.getUTCFullYear(), pStart.getUTCMonth(), pStart.getUTCDate());
  const pe = Date.UTC(pEnd.getUTCFullYear(), pEnd.getUTCMonth(), pEnd.getUTCDate());
  const totalDays = Math.floor((e - s) / dayMs) + 1;
  const overlapStart = Math.max(s, ps);
  const overlapEnd = Math.min(e, pe);
  if (overlapEnd < overlapStart) return 0;
  const overlapDays = Math.floor((overlapEnd - overlapStart) / dayMs) + 1;
  if (totalDays <= 0 || overlapDays >= totalDays) return round2(total);
  return round2((total * overlapDays) / totalDays);
}

function isCasualEmployee(employee = {}) {
  return String(employee?.employmentType || '').toLowerCase().includes('casual');
}

/**
 * SCHADS cl.31.2: an employee qualifies for a 5th week of annual leave when
 * they work more than 4 ordinary hours on 10 or more weekends in their leave
 * year (overtime and sleepover shifts excluded). Approximated over the shifts
 * supplied (the financial-year window used for payroll).
 */
function isSevenDayShiftWorker(shifts = []) {
  const hoursByWeekendDate = new Map();
  for (const shift of Array.isArray(shifts) ? shifts : []) {
    if (!shift) continue;
    if (String(shift.shiftType || '').toLowerCase() === 'sleepover') continue;
    const dateKey = shiftDateKey(shift);
    if (!dateKey) continue;
    const [y, m, d] = dateKey.split('-').map(Number);
    if (!y || !m || !d) continue;
    const weekday = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
    if (weekday !== 0 && weekday !== 6) continue;
    const start = shift.startTime ? new Date(shift.startTime) : null;
    const end = shift.endTime ? new Date(shift.endTime) : null;
    let hours = 0;
    if (start && end && !Number.isNaN(start.getTime()) && !Number.isNaN(end.getTime()) && end > start) {
      hours = (end.getTime() - start.getTime()) / 3600000 - breakMinutes(shift) / 60;
    } else {
      hours = Number(shift.totalHours) || 0;
    }
    if (hours <= 0) continue;
    hoursByWeekendDate.set(dateKey, (hoursByWeekendDate.get(dateKey) || 0) + hours);
  }
  let qualifyingWeekends = 0;
  for (const hours of hoursByWeekendDate.values()) {
    if (hours > 4) qualifyingWeekends += 1;
  }
  return qualifyingWeekends >= 10;
}

function leaveTotals(requests = [], periodStart = null, periodEnd = null) {
  const totals = { annual: 0, personal: 0 };
  for (const req of requests) {
    const category = normalizeLeaveCategory(req.leaveType);
    if (!category) continue;
    const hours = req._periodHours != null
      ? Number(req._periodHours) || 0
      : prorateLeaveHours(req, periodStart, periodEnd);
    totals[category] += hours;
  }
  totals.annual = round2(totals.annual);
  totals.personal = round2(totals.personal);
  return totals;
}

function balanceTotals(balances = []) {
  const totals = { annual: 0, personal: 0 };
  for (const balance of balances) {
    const type = String(balance.leaveType || '').toLowerCase();
    const value = Number(balance.currentBalance) || 0;
    if (type === 'annual') totals.annual += value;
    else if (type === 'sick' || type === 'personal') totals.personal += value;
  }
  totals.annual = round2(totals.annual);
  totals.personal = round2(totals.personal);
  return totals;
}

function taxFreeThresholdClaimed(onboarding) {
  const scale = onboarding?.steps?.taxDetails?.taxScale;
  return String(scale || '').toLowerCase() !== 'no-tax-free-threshold';
}

/**
 * Builds the export rows from already-loaded data (pure apart from the
 * in-memory SCHADS engine — no database access, so it is unit-testable).
 */
async function buildPayrollRows({
  employees,
  shiftsByEmail = {},
  allFyShiftsByEmail = {},
  onboardingByUserId = {},
  leaveTakenByUserId = {},
  leaveBalancesByUserId = {},
  holidaySet = new Set(),
  payFrequency = 'fortnightly',
  payDate,
  periodStart,
  periodEnd,
}) {
  const frequency = PAY_FREQUENCIES.includes(payFrequency) ? payFrequency : 'fortnightly';
  const periodLabel = `${periodStart} to ${periodEnd}`;
  const periodMs = PERIOD_MS[frequency];
  // Pay-period buckets are anchored at the period end so the current period's
  // shifts always land in bucket 0 and its YTD withholding matches the row.
  const periodEndMs = new Date(`${periodEnd}T00:00:00.000Z`).getTime();
  const rows = [];

  for (const employee of employees) {
    const email = String(employee.email || '').toLowerCase();
    const employeeId = String(employee.id || employee._id || '');
    const shifts = shiftsByEmail[email] || [];
    const onboarding = onboardingByUserId[employeeId] || null;
    const claimThreshold = taxFreeThresholdClaimed(onboarding);

    const period = await computePeriod(employee, shifts, holidaySet, periodLabel);
    const baseRow = {
      employeeId,
      firstName: employee.firstName || '',
      lastName: employee.lastName || '',
      email: employee.email || '',
      employmentType: employee.employmentType || '',
      payBasis: 'Hourly',
      baseRate: period ? period.baseRate : round2(employee.payRate),
      periodStart,
      periodEnd,
      payDate,
      payFrequency: frequency,
    };

    if (!period) {
      rows.push({
        ...baseRow,
        ordinaryHours: 0, ordinaryPay: 0,
        afternoonHours: 0, afternoonPay: 0,
        nightHours: 0, nightPay: 0,
        saturdayHours: 0, saturdayPay: 0,
        sundayHours: 0, sundayPay: 0,
        publicHolidayHours: 0, publicHolidayPay: 0,
        overtime15Hours: 0, overtime15Pay: 0,
        overtime20Hours: 0, overtime20Pay: 0,
        weeklyOvertimeHours: 0, weeklyOvertimePay: 0,
        mealAllowance: 0, sleepoverAllowance: 0, firstAidAllowance: 0, totalAllowances: 0,
        grossPay: 0, paygTax: 0, superannuation: 0, netPay: 0,
        annualLeaveTaken: 0, personalLeaveTaken: 0,
        annualLeaveAccrued: 0, personalLeaveAccrued: 0,
        annualLeaveBalance: 0, personalLeaveBalance: 0,
        ytdGross: 0, ytdTax: 0, ytdSuper: 0,
        anomalies: 'Payroll calculation failed',
      });
      continue;
    }

    const paygTax = taxService.calculateWithholding(period.grossPay, {
      payFrequency: frequency,
      claimTaxFreeThreshold: claimThreshold,
    });
    const superannuation = taxService.calculateSuper(period.ote, { payDate });
    const netPay = round2(period.grossPay - paygTax);
    const leaveTaken = leaveTotals(leaveTakenByUserId[employeeId] || [], periodStart, periodEnd);
    const balances = balanceTotals(leaveBalancesByUserId[employeeId] || []);
    // Hours-worked accrual: ordinary hours worked in the period plus paid
    // leave taken (paid leave counts as ordinary hours for accrual). Casual
    // employees accrue no paid leave; qualifying SCHADS 7-day shift workers
    // accrue 5 weeks of annual leave per year instead of 4.
    const isCasual = isCasualEmployee(employee);
    const isShiftWorker =
      Boolean(employee.sevenDayShiftWorker || employee.shiftWorker) ||
      isSevenDayShiftWorker(allFyShiftsByEmail[email] || shifts);
    const accrualBasis = round2(
      (period.accrualHours || 0) + leaveTaken.annual + leaveTaken.personal,
    );
    const accrual = advancedPayrollService.calculateLeaveAccrual(
      accrualBasis,
      period.baseRate,
      { isCasual, isShiftWorker },
    );

    // YTD: bucket financial-year-to-date shifts into pay periods anchored at
    // the FY start, compute each bucket's gross/OTE, then withhold per bucket.
    const fyShifts = allFyShiftsByEmail[email] || [];
    const buckets = new Map();
    for (const shift of fyShifts) {
      const key = shiftDateKey(shift);
      if (!key) continue;
      const ms = new Date(`${key}T00:00:00.000Z`).getTime();
      const index = Math.max(0, Math.floor((periodEndMs - ms) / periodMs));
      if (!buckets.has(index)) buckets.set(index, []);
      buckets.get(index).push(shift);
    }
    let ytdGross = 0;
    let ytdTax = 0;
    let ytdSuper = 0;
    const sortedBuckets = Array.from(buckets.entries()).sort((a, b) => a[0] - b[0]);
    for (const [, bucketShifts] of sortedBuckets) {
      const bucket = await computePeriod(employee, bucketShifts, holidaySet, periodLabel);
      if (!bucket) continue;
      ytdGross += bucket.grossPay;
      ytdTax += taxService.calculateWithholding(bucket.grossPay, {
        payFrequency: frequency,
        claimTaxFreeThreshold: claimThreshold,
      });
      ytdSuper += taxService.calculateSuper(bucket.ote, { payDate });
    }

    // Anomalies for the pay period.
    const anomalies = [];
    for (const shift of shifts) {
      const mapped = mapShift(shift);
      for (const item of anomalyService.checkShift(mapped) || []) {
        anomalies.push(item.description || item.type);
      }
    }
    for (const item of anomalyService.checkShiftPatterns(shifts.map(mapShift)) || []) {
      anomalies.push(item.description || item.type);
    }
    const uniqueAnomalies = Array.from(new Set(anomalies));

    rows.push({
      ...baseRow,
      ordinaryHours: period.ordinaryHours,
      ordinaryPay: period.ordinaryPay,
      afternoonHours: period.hours.afternoon,
      afternoonPay: period.earnings.afternoon,
      nightHours: period.hours.night,
      nightPay: period.earnings.night,
      saturdayHours: period.hours.saturday,
      saturdayPay: period.earnings.saturday,
      sundayHours: period.hours.sunday,
      sundayPay: period.earnings.sunday,
      publicHolidayHours: period.hours.publicHoliday,
      publicHolidayPay: period.earnings.publicHoliday,
      overtime15Hours: period.hours.overtimeFirst2h,
      overtime15Pay: period.earnings.overtimeFirst2h,
      overtime20Hours: period.hours.overtimeAfter2h,
      overtime20Pay: period.earnings.overtimeAfter2h,
      weeklyOvertimeHours: period.weeklyOvertimeHours,
      weeklyOvertimePay: period.weeklyOvertimePay,
      mealAllowance: period.mealAllowance,
      sleepoverAllowance: period.sleepoverAllowance,
      firstAidAllowance: period.firstAidAllowance,
      totalAllowances: period.totalAllowances,
      grossPay: period.grossPay,
      paygTax,
      superannuation,
      netPay,
      annualLeaveTaken: leaveTaken.annual,
      personalLeaveTaken: leaveTaken.personal,
      annualLeaveAccrued: round2(accrual.annualLeave?.hours),
      personalLeaveAccrued: round2(accrual.sickLeave?.hours),
      annualLeaveBalance: balances.annual,
      personalLeaveBalance: balances.personal,
      ytdGross: round2(ytdGross),
      ytdTax: round2(ytdTax),
      ytdSuper: round2(ytdSuper),
      anomalies: uniqueAnomalies.join('; '),
    });
  }

  return rows;
}

function buildTotals(rows) {
  const totals = {};
  for (const key of NUMERIC_KEYS) {
    if (key === 'baseRate') continue;
    totals[key] = round2(rows.reduce((sum, row) => sum + (Number(row[key]) || 0), 0));
  }
  totals.employees = rows.length;
  return totals;
}

function csvEscape(value) {
  const text = value == null ? '' : String(value);
  if (/[",\n\r]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

function toCsv(rows) {
  const header = CSV_COLUMNS.map(([, label]) => csvEscape(label)).join(',');
  const lines = rows.map((row) =>
    CSV_COLUMNS.map(([key]) => {
      const value = row[key];
      if (typeof value === 'number') return Number.isFinite(value) ? value.toFixed(2) : '0.00';
      return csvEscape(value);
    }).join(','),
  );
  // No TOTAL row: payroll/accounting importers treat every data row as an
  // employee record. Totals are returned separately in the summary.
  return `${[header, ...lines].join('\r\n')}\r\n`;
}

const QUICKBOOKS_COLUMNS = [
  'Employee',
  'Employee ID',
  'Pay Type',
  'Pay Period Start',
  'Pay Period End',
  'Pay Date',
  'Hours',
  'Rate',
  'Amount',
];

const QUICKBOOKS_PAY_TYPES = [
  ['Regular', 'ordinaryHours', 'ordinaryPay'],
  ['Afternoon Shift', 'afternoonHours', 'afternoonPay'],
  ['Night Shift', 'nightHours', 'nightPay'],
  ['Saturday', 'saturdayHours', 'saturdayPay'],
  ['Sunday', 'sundayHours', 'sundayPay'],
  ['Public Holiday', 'publicHolidayHours', 'publicHolidayPay'],
  ['Overtime 1.5x', 'overtime15Hours', 'overtime15Pay'],
  ['Overtime 2.0x', 'overtime20Hours', 'overtime20Pay'],
  ['Weekly Overtime', 'weeklyOvertimeHours', 'weeklyOvertimePay'],
];

const QUICKBOOKS_ALLOWANCES = [
  ['Meal Allowance', 'mealAllowance'],
  ['Sleepover Allowance', 'sleepoverAllowance'],
  ['First Aid Allowance', 'firstAidAllowance'],
];

/**
 * QuickBooks-friendly payroll CSV: one line per employee per pay type, the
 * shape QuickBooks Online (AU) timesheet/payroll import maps and QuickBooks
 * Desktop payroll import expects (Employee, Pay Type, Hours, Rate, Amount).
 * No header metadata and no TOTAL row, so every line imports cleanly.
 */
function toQuickBooksCsv(rows) {
  const header = QUICKBOOKS_COLUMNS.map(csvEscape).join(',');
  const lines = [];
  for (const row of rows) {
    const employee = `${row.firstName || ''} ${row.lastName || ''}`.trim();
    const base = [
      employee,
      row.employeeId,
      null,
      row.periodStart,
      row.periodEnd,
      row.payDate,
    ];
    for (const [payType, hoursKey, payKey] of QUICKBOOKS_PAY_TYPES) {
      const hours = Number(row[hoursKey]) || 0;
      const amount = round2(row[payKey]);
      if (hours <= 0 && amount === 0) continue;
      const rate = hours > 0 ? Number((amount / hours).toFixed(4)) : '';
      lines.push(
        [
          ...base.slice(0, 2),
          payType,
          ...base.slice(3),
          hours > 0 ? hours.toFixed(2) : '',
          rate === '' ? '' : rate,
          amount.toFixed(2),
        ]
          .map(csvEscape)
          .join(','),
      );
    }
    for (const [payType, amountKey] of QUICKBOOKS_ALLOWANCES) {
      const amount = round2(row[amountKey]);
      if (amount === 0) continue;
      lines.push(
        [...base.slice(0, 2), payType, ...base.slice(3), '', '', amount.toFixed(2)]
          .map(csvEscape)
          .join(','),
      );
    }
  }
  return `${[header, ...lines].join('\r\n')}\r\n`;
}

function exportFilename(startKey, endKey, frequency, format) {
  const suffix = format === 'quickbooks' ? '_quickbooks' : '';
  return `payroll_export_${startKey}_${endKey}_${frequency}${suffix}.csv`;
}

function normalizeDateKey(value) {
  if (!value) return null;
  const text = String(value);
  if (/^\d{4}-\d{2}-\d{2}/.test(text)) return text.slice(0, 10);
  return dateKeyInTimeZone(value);
}

class PayrollExportService {
  constructor() {
    this.CSV_COLUMNS = CSV_COLUMNS;
  }

  /**
   * Build the payroll export for an organisation and pay period.
   * Dates are YYYY-MM-DD (inclusive). Data access + pure row building.
   */
  async buildExport({
    organizationId,
    startDate,
    endDate,
    payFrequency = 'fortnightly',
    payDate,
    employeeEmails = null,
    format = 'standard',
  }) {
    const startKey = normalizeDateKey(startDate);
    const endKey = normalizeDateKey(endDate);
    if (!organizationId || !startKey || !endKey) {
      throw new Error('organizationId, startDate and endDate are required');
    }
    const frequency = PAY_FREQUENCIES.includes(payFrequency) ? payFrequency : 'fortnightly';
    const exportFormat = format === 'quickbooks' ? 'quickbooks' : 'standard';
    const effectivePayDate = normalizeDateKey(payDate) || endKey;
    const fyStartKey = financialYearStartKey(endKey);
    const orgId = String(organizationId);

    let employees = await userService.getOrganizationEmployees(orgId);
    if (Array.isArray(employeeEmails) && employeeEmails.length > 0) {
      const wanted = new Set(employeeEmails.map((e) => String(e).toLowerCase()));
      employees = employees.filter((e) => wanted.has(String(e.email || '').toLowerCase()));
    }
    const emails = employees.map((e) => String(e.email || '').toLowerCase());
    const ids = employees.map((e) => String(e.id || e._id || ''));

    if (employees.length === 0) {
      return {
        metadata: {
          periodStart: startKey,
          periodEnd: endKey,
          payDate: effectivePayDate,
          payFrequency: frequency,
          format: exportFormat,
          generatedAt: new Date().toISOString(),
          currency: 'AUD',
        },
        rows: [],
        totals: { employees: 0 },
        csv: exportFormat === 'quickbooks' ? toQuickBooksCsv([]) : toCsv([]),
        filename: exportFilename(startKey, endKey, frequency, exportFormat),
      };
    }

    // Fetch worked times from the financial-year start to the period end so
    // YTD can be computed in one query.
    const fyStartBoundary = new Date(`${fyStartKey}T00:00:00.000Z`);
    const rangeStart = new Date(fyStartBoundary.getTime() - 24 * 60 * 60 * 1000);
    const rangeEnd = new Date(`${endKey}T23:59:59.999Z`);
    const rangeEndPlus = new Date(rangeEnd.getTime() + 24 * 60 * 60 * 1000);

    const rawShifts = await WorkedTime.find({
      organizationId: orgId,
      isActive: true,
      $or: [
        { startTime: { $gte: rangeStart, $lte: rangeEndPlus } },
        { workDate: { $gte: rangeStart, $lte: rangeEndPlus } },
        { shiftDate: { $gte: fyStartKey, $lte: endKey } },
      ],
    }).lean();

    // Dedupe by _id and bucket by employee email + date key.
    const seen = new Set();
    const allFyShiftsByEmail = {};
    for (const shift of rawShifts) {
      const id = String(shift._id || '');
      if (id && seen.has(id)) continue;
      if (id) seen.add(id);
      const key = shiftDateKey(shift);
      if (!key || key < fyStartKey || key > endKey) continue;
      const email = String(shift.userEmail || '').toLowerCase();
      if (!emails.includes(email)) continue;
      if (!allFyShiftsByEmail[email]) allFyShiftsByEmail[email] = [];
      allFyShiftsByEmail[email].push(shift);
    }
    const shiftsByEmail = {};
    for (const [email, list] of Object.entries(allFyShiftsByEmail)) {
      shiftsByEmail[email] = list.filter((shift) => {
        const key = shiftDateKey(shift);
        return key >= startKey && key <= endKey;
      });
    }

    // Payroll covers employees, not org admins/owners — unless an admin also
    // has worked shifts in the period (e.g. a working director).
    const nonEmployeeRoles = new Set(['admin', 'superadmin', 'moderator', 'owner']);
    employees = employees.filter((employee) => {
      const email = String(employee.email || '').toLowerCase();
      const role = String(employee.role || '').toLowerCase();
      return !nonEmployeeRoles.has(role) || (shiftsByEmail[email] || []).length > 0;
    });
    const activeIds = employees.map((e) => String(e.id || e._id || ''));

    // Public holidays for the whole FY range (effective-dated penalties).
    let holidaySet = new Set();
    try {
      holidaySet = await holidayService.getHolidayDateKeys(orgId, {
        startDate: fyStartKey,
        endDate: endKey,
      });
    } catch (_) {
      holidaySet = new Set();
    }

    // Employee tax/super profile from onboarding records.
    const onboardingByUserId = {};
    try {
      const mongoose = require('mongoose');
      const objectIds = activeIds.filter((id) => mongoose.Types.ObjectId.isValid(id));
      const records = await OnboardingRecord.find({
        organizationId: orgId,
        userId: { $in: objectIds },
      }).lean();
      for (const record of records) {
        onboardingByUserId[String(record.userId)] = record;
      }
    } catch (_) {
      // Onboarding profile is optional; default to claiming the threshold.
    }

    // Approved leave taken in the period and current leave balances.
    const leaveTakenByUserId = {};
    const leaveBalancesByUserId = {};
    try {
      const mongoose = require('mongoose');
      const objectIds = activeIds.filter((id) => mongoose.Types.ObjectId.isValid(id));
      const periodStartBound = new Date(`${startKey}T00:00:00.000Z`);
      const periodEndBound = new Date(`${endKey}T23:59:59.999Z`);
      const requests = await LeaveRequest.find({
        userId: { $in: objectIds },
        status: 'Approved',
        startDate: { $lte: periodEndBound },
        endDate: { $gte: periodStartBound },
      }).lean();
      for (const request of requests) {
        const uid = String(request.userId);
        if (!leaveTakenByUserId[uid]) leaveTakenByUserId[uid] = [];
        leaveTakenByUserId[uid].push(request);
      }
      // Leave submitted from the app is stored as an approved TimeOff Request
      // (details.leaveType is a display label such as "Annual Leave").
      try {
        const Request = require('../models/Request');
        const timeOffRequests = await Request.find({
          organizationId: orgId,
          type: 'TimeOff',
          status: 'Approved',
          userId: { $in: activeIds },
        }).lean();
        for (const request of timeOffRequests) {
          const details = request.details || {};
          const startDate = details.startDate ? new Date(details.startDate) : null;
          const endDate = details.endDate ? new Date(details.endDate) : startDate;
          if (!startDate || Number.isNaN(startDate.getTime())) continue;
          if (startDate > periodEndBound) continue;
          if (endDate && endDate < periodStartBound) continue;
          const uid = String(request.userId);
          if (!leaveTakenByUserId[uid]) leaveTakenByUserId[uid] = [];
          leaveTakenByUserId[uid].push({
            leaveType: details.leaveType,
            startDate,
            endDate,
            totalHours: Number(details.totalHours) || 0,
            source: 'request',
            requestId: request._id,
          });
        }
      } catch (_) {
        // TimeOff request lookup is optional; LeaveRequest rows still count.
      }
      const balances = await LeaveBalance.find({
        userId: { $in: objectIds },
        isActive: { $ne: false },
      }).lean();
      for (const balance of balances) {
        const uid = String(balance.userId);
        if (!leaveBalancesByUserId[uid]) leaveBalancesByUserId[uid] = [];
        leaveBalancesByUserId[uid].push(balance);
      }
    } catch (_) {
      // Leave data is optional; columns default to 0.
    }

    const rows = await buildPayrollRows({
      employees,
      shiftsByEmail,
      allFyShiftsByEmail,
      onboardingByUserId,
      leaveTakenByUserId,
      leaveBalancesByUserId,
      holidaySet,
      payFrequency: frequency,
      payDate: effectivePayDate,
      periodStart: startKey,
      periodEnd: endKey,
    });
    const totals = buildTotals(rows);
    const csv = exportFormat === 'quickbooks' ? toQuickBooksCsv(rows) : toCsv(rows);

    return {
      metadata: {
        periodStart: startKey,
        periodEnd: endKey,
        payDate: effectivePayDate,
        payFrequency: frequency,
        format: exportFormat,
        generatedAt: new Date().toISOString(),
        currency: 'AUD',
        superRate: taxService.getSuperRate(effectivePayDate),
      },
      rows,
      totals,
      csv,
      filename: exportFilename(startKey, endKey, frequency, exportFormat),
    };
  }

  /** Compact summary for the app UI. */
  summarize(exportResult) {
    const t = exportResult.totals || {};
    return {
      employees: t.employees || 0,
      totalHours: round2(
        (t.ordinaryHours || 0) +
          (t.afternoonHours || 0) +
          (t.nightHours || 0) +
          (t.saturdayHours || 0) +
          (t.sundayHours || 0) +
          (t.publicHolidayHours || 0) +
          (t.overtime15Hours || 0) +
          (t.overtime20Hours || 0) +
          (t.weeklyOvertimeHours || 0),
      ),
      totalGrossPay: round2(t.grossPay),
      totalTax: round2(t.paygTax),
      totalSuper: round2(t.superannuation),
      totalNetPay: round2(t.netPay),
      totalAllowances: round2(t.totalAllowances),
      anomalies: (exportResult.rows || []).filter((r) => r.anomalies).length,
      periodStart: exportResult.metadata?.periodStart,
      periodEnd: exportResult.metadata?.periodEnd,
      payDate: exportResult.metadata?.payDate,
      payFrequency: exportResult.metadata?.payFrequency,
      format: exportResult.metadata?.format || 'standard',
      currency: 'AUD',
    };
  }
}

module.exports = new PayrollExportService();
module.exports.buildPayrollRows = buildPayrollRows;
module.exports.toCsv = toCsv;
module.exports.toQuickBooksCsv = toQuickBooksCsv;
module.exports.buildTotals = buildTotals;
module.exports.CSV_COLUMNS = CSV_COLUMNS;
module.exports.PAY_FREQUENCIES = PAY_FREQUENCIES;
module.exports._internal = {
  dateKeyInTimeZone,
  shiftDateKey,
  financialYearStartKey,
  leaveTotals,
  balanceTotals,
  normalizeLeaveCategory,
  prorateLeaveHours,
  isCasualEmployee,
  isSevenDayShiftWorker,
  taxFreeThresholdClaimed,
};
