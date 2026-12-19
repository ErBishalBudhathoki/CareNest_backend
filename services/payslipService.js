/**
 * Payslip persistence.
 *
 * Reuses the payroll export rows (SCHADS engine, PAYG withholding, SG, leave,
 * YTD from payrollExportService) and upserts one Payslip record per
 * (organisation, employee, period). Payslips are readable by the owning
 * employee or an organisation admin.
 */

const mongoose = require('mongoose');
const Organization = require('../models/Organization');
const OnboardingRecord = require('../models/OnboardingRecord');
const User = require('../models/User');
const Payslip = require('../models/Payslip');
const payrollExportService = require('./payrollExportService');
const { createLogger } = require('../utils/logger');

const logger = createLogger('PayslipService');

const PAY_FREQUENCIES = ['weekly', 'fortnightly', 'monthly'];
const ADMIN_ROLES = ['admin', 'owner', 'superadmin'];
const MS_PER_DAY = 24 * 60 * 60 * 1000;

function round2(value) {
  return Math.round((Number(value) || 0) * 100) / 100;
}

function normalizeDateKey(value) {
  if (!value) return null;
  const text = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(text)) return text.slice(0, 10);
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toISOString().slice(0, 10);
}

function utcDate(key) {
  return new Date(`${key}T00:00:00.000Z`);
}

function rolesOf(requester) {
  const roles = Array.isArray(requester?.roles) && requester.roles.length
    ? requester.roles
    : requester?.role
      ? [requester.role]
      : [];
  return roles.map((role) => String(role).toLowerCase().trim());
}

function isAdmin(requester) {
  return rolesOf(requester).some((role) => ADMIN_ROLES.includes(role));
}

function mapRowToPayslip(row, { organizationId, periodKey, employer, onboarding, address }) {
  const hours = [
    row.ordinaryHours,
    row.afternoonHours,
    row.nightHours,
    row.saturdayHours,
    row.sundayHours,
    row.publicHolidayHours,
    row.overtime15Hours,
    row.overtime20Hours,
    row.weeklyOvertimeHours,
  ].reduce((sum, value) => sum + (Number(value) || 0), 0);

  const anomalies = String(row.anomalies || '')
    .split(';')
    .map((item) => item.trim())
    .filter(Boolean);

  return {
    organizationId: String(organizationId),
    employeeId: String(row.employeeId || ''),
    employeeEmail: String(row.email || '').trim().toLowerCase(),
    firstName: row.firstName || '',
    lastName: row.lastName || '',
    employmentType: row.employmentType || '',
    baseRate: round2(row.baseRate),
    payFrequency: row.payFrequency,
    periodStart: utcDate(row.periodStart),
    periodEnd: utcDate(row.periodEnd),
    payDate: utcDate(row.payDate),
    periodKey,
    earnings: {
      ordinaryHours: round2(row.ordinaryHours),
      ordinaryPay: round2(row.ordinaryPay),
      afternoonHours: round2(row.afternoonHours),
      afternoonPay: round2(row.afternoonPay),
      nightHours: round2(row.nightHours),
      nightPay: round2(row.nightPay),
      saturdayHours: round2(row.saturdayHours),
      saturdayPay: round2(row.saturdayPay),
      sundayHours: round2(row.sundayHours),
      sundayPay: round2(row.sundayPay),
      publicHolidayHours: round2(row.publicHolidayHours),
      publicHolidayPay: round2(row.publicHolidayPay),
      overtime15Hours: round2(row.overtime15Hours),
      overtime15Pay: round2(row.overtime15Pay),
      overtime20Hours: round2(row.overtime20Hours),
      overtime20Pay: round2(row.overtime20Pay),
      weeklyOvertimeHours: round2(row.weeklyOvertimeHours),
      weeklyOvertimePay: round2(row.weeklyOvertimePay),
      totalHours: round2(hours),
      grossPay: round2(row.grossPay),
    },
    allowances: {
      meal: round2(row.mealAllowance),
      sleepover: round2(row.sleepoverAllowance),
      firstAid: round2(row.firstAidAllowance),
      total: round2(row.totalAllowances),
    },
    grossPay: round2(row.grossPay),
    paygTax: round2(row.paygTax),
    superannuation: round2(row.superannuation),
    netPay: round2(row.netPay),
    superFund: onboarding?.steps?.superannuation?.fundName || '',
    superMemberNumber: onboarding?.steps?.superannuation?.memberNumber || '',
    employer: {
      name: employer?.name || employer?.businessName || '',
      abn: employer?.abn || '',
    },
    employeeAddress: address || null,
    ytd: {
      gross: round2(row.ytdGross),
      tax: round2(row.ytdTax),
      super: round2(row.ytdSuper),
    },
    leave: {
      annualTaken: round2(row.annualLeaveTaken),
      personalTaken: round2(row.personalLeaveTaken),
      annualAccrued: round2(row.annualLeaveAccrued),
      personalAccrued: round2(row.personalLeaveAccrued),
      annualBalance: round2(row.annualLeaveBalance),
      personalBalance: round2(row.personalLeaveBalance),
    },
    anomalies,
    status: 'issued',
  };
}

function hasActivity(row) {
  return (
    (Number(row.grossPay) || 0) > 0 ||
    (Number(row.totalAllowances) || 0) > 0 ||
    (Number(row.ordinaryHours) || 0) > 0 ||
    (Number(row.afternoonHours) || 0) > 0 ||
    (Number(row.nightHours) || 0) > 0 ||
    (Number(row.saturdayHours) || 0) > 0 ||
    (Number(row.sundayHours) || 0) > 0 ||
    (Number(row.publicHolidayHours) || 0) > 0 ||
    (Number(row.overtime15Hours) || 0) > 0 ||
    (Number(row.overtime20Hours) || 0) > 0 ||
    (Number(row.weeklyOvertimeHours) || 0) > 0 ||
    (Number(row.annualLeaveTaken) || 0) > 0 ||
    (Number(row.personalLeaveTaken) || 0) > 0
  );
}

async function generatePayslips({
  organizationId,
  startDate,
  endDate,
  payFrequency = 'fortnightly',
  payDate,
  employeeEmails = null,
  actor = 'system',
} = {}) {
  if (!organizationId) {
    return { success: false, errorCode: 'ORGANIZATION_REQUIRED', error: 'organizationId is required' };
  }
  const startKey = normalizeDateKey(startDate);
  const endKey = normalizeDateKey(endDate);
  if (!startKey || !endKey || endKey < startKey) {
    return {
      success: false,
      errorCode: 'INVALID_PERIOD',
      error: 'Invalid period: startDate and endDate are required and endDate must be on or after startDate.',
    };
  }
  const frequency = PAY_FREQUENCIES.includes(payFrequency) ? payFrequency : 'fortnightly';
  const effectivePayDate = normalizeDateKey(payDate) || endKey;
  const periodKey = `${startKey}_${endKey}`;
  const orgId = String(organizationId);

  try {
    const exportResult = await payrollExportService.buildExport({
      organizationId: orgId,
      startDate: startKey,
      endDate: endKey,
      payFrequency: frequency,
      payDate: effectivePayDate,
      employeeEmails: Array.isArray(employeeEmails) ? employeeEmails : null,
      format: 'standard',
    });

    const rows = Array.isArray(exportResult?.rows) ? exportResult.rows : [];
    const activeRows = rows.filter(hasActivity);
    const skipped = rows.length - activeRows.length;

    let employer = null;
    try {
      employer = await Organization.findById(orgId).select('name businessName abn').lean();
    } catch (orgError) {
      logger.warn('Employer lookup failed while generating payslips', {
        organizationId: orgId,
        error: orgError.message,
      });
    }

    const objectIds = activeRows
      .map((row) => String(row.employeeId || ''))
      .filter((id) => mongoose.Types.ObjectId.isValid(id));

    const onboardingByUserId = new Map();
    const addressByUserId = new Map();
    if (objectIds.length > 0) {
      try {
        const records = await OnboardingRecord.find({
          organizationId: orgId,
          userId: { $in: objectIds },
        }).lean();
        for (const record of records || []) {
          onboardingByUserId.set(String(record.userId), record);
        }
      } catch (onboardingError) {
        logger.warn('Onboarding lookup failed while generating payslips', {
          organizationId: orgId,
          error: onboardingError.message,
        });
      }
      try {
        const users = await User.find({ _id: { $in: objectIds } })
          .select('address')
          .lean();
        for (const user of users || []) {
          if (user?.address) addressByUserId.set(String(user._id), user.address);
        }
      } catch (userError) {
        logger.warn('Employee address lookup failed while generating payslips', {
          organizationId: orgId,
          error: userError.message,
        });
      }
    }

    const payslips = [];
    for (const row of activeRows) {
      const employeeId = String(row.employeeId || '');
      const doc = mapRowToPayslip(row, {
        organizationId: orgId,
        periodKey,
        employer,
        onboarding: onboardingByUserId.get(employeeId) || null,
        address: addressByUserId.get(employeeId) || null,
      });
      doc.generatedBy = actor;
      doc.generatedAt = new Date();

      const saved = await Payslip.findOneAndUpdate(
        {
          organizationId: orgId,
          employeeId,
          periodStart: doc.periodStart,
          periodEnd: doc.periodEnd,
        },
        { $set: doc },
        { upsert: true, new: true, setDefaultsOnInsert: true },
      );
      payslips.push(saved || doc);
    }

    const summary = {
      employees: rows.length,
      payslipsGenerated: payslips.length,
      skipped,
      totalHours: round2(payslips.reduce((sum, slip) => sum + (Number(slip.earnings?.totalHours) || 0), 0)),
      totalGrossPay: round2(payslips.reduce((sum, slip) => sum + (Number(slip.grossPay) || 0), 0)),
      totalTax: round2(payslips.reduce((sum, slip) => sum + (Number(slip.paygTax) || 0), 0)),
      totalSuper: round2(payslips.reduce((sum, slip) => sum + (Number(slip.superannuation) || 0), 0)),
      totalNetPay: round2(payslips.reduce((sum, slip) => sum + (Number(slip.netPay) || 0), 0)),
    };

    logger.business('Payslips generated', {
      event: 'payslips_generated',
      organizationId: orgId,
      periodKey,
      payslipsGenerated: payslips.length,
      actor,
    });

    return {
      success: true,
      organizationId: orgId,
      period: {
        startDate: startKey,
        endDate: endKey,
        payDate: effectivePayDate,
        payFrequency: frequency,
        periodKey,
      },
      payslips,
      summary,
    };
  } catch (error) {
    logger.error('Payslip generation failed', {
      organizationId: orgId,
      periodKey,
      error: error.message,
      stack: error.stack,
    });
    return { success: false, errorCode: 'PAYSLIP_GENERATION_FAILED', error: error.message };
  }
}

async function listPayslips({
  organizationId,
  employeeId = null,
  employeeEmail = null,
  from = null,
  to = null,
  status = null,
} = {}) {
  if (!organizationId) {
    return { success: false, errorCode: 'ORGANIZATION_REQUIRED', error: 'organizationId is required' };
  }
  const query = { organizationId: String(organizationId) };
  if (employeeId) query.employeeId = String(employeeId);
  if (employeeEmail) query.employeeEmail = String(employeeEmail).trim().toLowerCase();
  if (status) query.status = status;

  const fromKey = normalizeDateKey(from);
  const toKey = normalizeDateKey(to);
  if (toKey) query.periodStart = { $lte: new Date(utcDate(toKey).getTime() + MS_PER_DAY - 1) };
  if (fromKey) query.periodEnd = { $gte: utcDate(fromKey) };

  try {
    const payslips = await Payslip.find(query).sort({ periodStart: -1, createdAt: -1 }).lean();
    return { success: true, payslips: payslips || [] };
  } catch (error) {
    logger.error('Payslip listing failed', { organizationId, error: error.message });
    return { success: false, errorCode: 'PAYSLIP_LIST_FAILED', error: error.message };
  }
}

async function getPayslip({ organizationId, payslipId, requester } = {}) {
  if (!organizationId || !payslipId) {
    return { success: false, errorCode: 'VALIDATION_ERROR', error: 'organizationId and payslipId are required' };
  }
  try {
    const payslip = await Payslip.findOne({
      _id: payslipId,
      organizationId: String(organizationId),
    }).lean();
    if (!payslip) return { notFound: true };

    const requesterId = String(requester?.userId || requester?._id || requester?.id || '').trim();
    const requesterEmail = String(requester?.email || '').trim().toLowerCase();
    const isOwner =
      (requesterId && requesterId === String(payslip.employeeId || '')) ||
      (requesterEmail && requesterEmail === String(payslip.employeeEmail || '').toLowerCase());
    if (!isOwner && !isAdmin(requester)) {
      return { forbidden: true };
    }
    return { success: true, payslip };
  } catch (error) {
    logger.error('Payslip lookup failed', { organizationId, payslipId, error: error.message });
    return { success: false, errorCode: 'PAYSLIP_LOOKUP_FAILED', error: error.message };
  }
}

module.exports = {
  generatePayslips,
  listPayslips,
  getPayslip,
  _internal: { mapRowToPayslip, hasActivity, normalizeDateKey, isAdmin },
};
