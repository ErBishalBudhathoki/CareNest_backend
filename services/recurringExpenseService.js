/**
 * Recurring Expense Automation Service
 *
 * Backed by the RecurringExpense model (collection `recurring_expenses`).
 * Templates describe a repeating expense; `processRecurringExpenses` turns due
 * templates into real Expense records (pending approval when the template
 * requires it, approved otherwise) and advances the schedule.
 */

const mongoose = require('mongoose');
const RecurringExpense = require('../models/RecurringExpense');
const Expense = require('../models/Expense');
const logger = require('../config/logger');

const FREQUENCIES = ['daily', 'weekly', 'biweekly', 'monthly', 'quarterly', 'yearly'];
const MONTHLY_FACTOR = {
  daily: 30,
  weekly: 52 / 12,
  biweekly: 26 / 12,
  monthly: 1,
  quarterly: 1 / 3,
  yearly: 1 / 12,
};

function normalizeFrequency(frequency) {
  const f = String(frequency || '').trim().toLowerCase();
  if (f === 'annually' || f === 'annual') return 'yearly';
  return f;
}

/**
 * Next run date after `currentDate` for the given frequency.
 */
function calculateNextRunDate(currentDate, frequency) {
  const d = new Date(currentDate);
  const f = normalizeFrequency(frequency);
  switch (f) {
    case 'daily':
      d.setDate(d.getDate() + 1);
      return d;
    case 'weekly':
      d.setDate(d.getDate() + 7);
      return d;
    case 'biweekly':
      d.setDate(d.getDate() + 14);
      return d;
    case 'monthly': {
      const day = d.getDate();
      d.setDate(1);
      d.setMonth(d.getMonth() + 1);
      const lastDay = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
      d.setDate(Math.min(day, lastDay));
      return d;
    }
    case 'quarterly': {
      const day = d.getDate();
      d.setDate(1);
      d.setMonth(d.getMonth() + 3);
      const lastDay = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
      d.setDate(Math.min(day, lastDay));
      return d;
    }
    case 'yearly': {
      const day = d.getDate();
      d.setDate(1);
      d.setFullYear(d.getFullYear() + 1);
      const lastDay = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
      d.setDate(Math.min(day, lastDay));
      return d;
    }
    default:
      return d;
  }
}

// Legacy alias kept for existing callers.
const calculateNextOccurrence = calculateNextRunDate;

function startOfDay(date) {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  return d;
}

function firstRunDate(startDate, frequency) {
  const today = startOfDay(new Date());
  let next = startOfDay(startDate);
  let guard = 0;
  while (next < today && guard < 600) {
    next = calculateNextRunDate(next, frequency);
    guard += 1;
  }
  return next;
}

function shouldCreateRecurringExpense(template, processDate = new Date()) {
  if (!template || template.status !== 'active') return false;
  if (!template.nextRunDate) return false;
  const next = new Date(template.nextRunDate);
  if (next > new Date(processDate)) return false;
  if (template.endDate && next > new Date(template.endDate)) return false;
  return true;
}

async function createRecurringExpense(expenseData) {
  const {
    organizationId,
    clientId,
    name,
    description,
    amount,
    category,
    subcategory,
    frequency,
    startDate,
    endDate,
    supportItemNumber,
    supportItemName,
    isReimbursable = true,
    requiresApproval = false,
    submittedBy,
    userEmail,
    createdBy,
  } = expenseData || {};

  const normalizedFrequency = normalizeFrequency(frequency);
  const label = String(name || description || '').trim();
  const submitter = String(submittedBy || userEmail || createdBy || '').trim().toLowerCase();

  if (!organizationId || !mongoose.Types.ObjectId.isValid(organizationId)) {
    const err = new Error('Valid organizationId is required');
    err.statusCode = 400;
    throw err;
  }
  if (!label) {
    const err = new Error('Template name or description is required');
    err.statusCode = 400;
    throw err;
  }
  if (!(Number(amount) > 0)) {
    const err = new Error('Amount must be greater than 0');
    err.statusCode = 400;
    throw err;
  }
  if (!category) {
    const err = new Error('Category is required');
    err.statusCode = 400;
    throw err;
  }
  if (!FREQUENCIES.includes(normalizedFrequency)) {
    const err = new Error(`Invalid frequency. Must be one of: ${FREQUENCIES.join(', ')}`);
    err.statusCode = 400;
    throw err;
  }
  if (!startDate) {
    const err = new Error('Valid start date is required');
    err.statusCode = 400;
    throw err;
  }
  if (!submitter) {
    const err = new Error('submittedBy is required');
    err.statusCode = 400;
    throw err;
  }

  const nextRunDate = firstRunDate(startDate, normalizedFrequency);
  const template = await RecurringExpense.create({
    organizationId: String(organizationId),
    clientId: clientId || null,
    description: label,
    amount: Number(amount),
    category,
    subcategory: subcategory || null,
    frequency: normalizedFrequency,
    startDate: new Date(startDate),
    endDate: endDate ? new Date(endDate) : undefined,
    nextRunDate,
    supportItemNumber: supportItemNumber || null,
    supportItemName: supportItemName || null,
    isReimbursable: Boolean(isReimbursable),
    requiresApproval: Boolean(requiresApproval),
    status: 'active',
    submittedBy: submitter,
    createdBy: submitter,
    updatedBy: submitter,
    history: [{ action: 'created', date: new Date(), details: `Next run ${nextRunDate.toISOString().slice(0, 10)}` }],
  });

  return {
    statusCode: 201,
    success: true,
    data: template.toJSON(),
    template: template.toJSON(),
  };
}

async function getRecurringExpenses(organizationId, options = {}) {
  const query = { organizationId: String(organizationId) };
  if (options.status) query.status = options.status;
  if (options.isActive !== undefined) {
    query.status = options.isActive === false ? { $ne: 'active' } : 'active';
  }
  if (options.submittedBy) {
    query.submittedBy = String(options.submittedBy).trim().toLowerCase();
  }
  const limit = Math.min(parseInt(options.limit, 10) || 100, 200);
  const skip = parseInt(options.skip, 10) || 0;
  const [docs, total] = await Promise.all([
    RecurringExpense.find(query).sort({ nextRunDate: 1 }).skip(skip).limit(limit).lean(),
    RecurringExpense.countDocuments(query),
  ]);
  return {
    statusCode: 200,
    success: true,
    data: docs.map((d) => ({ ...d, id: d._id.toString() })),
    pagination: { total, limit, skip },
  };
}

async function updateRecurringExpense(templateId, updateData = {}, userEmail = null) {
  if (!mongoose.Types.ObjectId.isValid(templateId)) {
    const err = new Error('Invalid template ID');
    err.statusCode = 400;
    throw err;
  }
  const template = await RecurringExpense.findById(templateId);
  if (!template) {
    const err = new Error('Recurring expense template not found');
    err.statusCode = 404;
    throw err;
  }
  const {
    name, description, amount, category, subcategory, frequency, startDate, endDate,
    status, isReimbursable, requiresApproval,
  } = updateData;
  if (amount !== undefined) {
    if (!(Number(amount) > 0)) {
      const err = new Error('Amount must be greater than 0');
      err.statusCode = 400;
      throw err;
    }
    template.amount = Number(amount);
  }
  if (name || description) template.description = String(name || description).trim();
  if (category !== undefined) template.category = category;
  if (subcategory !== undefined) template.subcategory = subcategory || null;
  if (isReimbursable !== undefined) template.isReimbursable = Boolean(isReimbursable);
  if (requiresApproval !== undefined) template.requiresApproval = Boolean(requiresApproval);
  if (endDate !== undefined) template.endDate = endDate ? new Date(endDate) : undefined;
  if (status && ['active', 'paused', 'cancelled'].includes(status)) template.status = status;
  if (frequency !== undefined) {
    const f = normalizeFrequency(frequency);
    if (!FREQUENCIES.includes(f)) {
      const err = new Error(`Invalid frequency. Must be one of: ${FREQUENCIES.join(', ')}`);
      err.statusCode = 400;
      throw err;
    }
    template.frequency = f;
    template.nextRunDate = firstRunDate(template.lastRunDate || template.startDate || new Date(), f);
  }
  if (startDate !== undefined) {
    template.startDate = new Date(startDate);
    template.nextRunDate = firstRunDate(template.startDate, template.frequency);
  }
  template.updatedBy = userEmail || template.updatedBy;
  template.history.push({ action: 'updated', date: new Date(), details: `Updated by ${userEmail || 'system'}` });
  await template.save();
  return { statusCode: 200, success: true, data: template.toJSON(), template: template.toJSON() };
}

async function deactivateRecurringExpense(templateId, userEmail = null) {
  if (!mongoose.Types.ObjectId.isValid(templateId)) {
    const err = new Error('Invalid template ID');
    err.statusCode = 400;
    throw err;
  }
  const template = await RecurringExpense.findById(templateId);
  if (!template) {
    const err = new Error('Recurring expense template not found');
    err.statusCode = 404;
    throw err;
  }
  template.status = 'cancelled';
  template.updatedBy = userEmail || template.updatedBy;
  template.history.push({ action: 'cancelled', date: new Date(), details: `Cancelled by ${userEmail || 'system'}` });
  await template.save();
  return { statusCode: 200, success: true, message: 'Recurring expense cancelled', data: template.toJSON() };
}

async function getRecurringExpenseStats(organizationId, options = {}) {
  const query = { organizationId: String(organizationId) };
  if (options.submittedBy) query.submittedBy = String(options.submittedBy).trim().toLowerCase();
  const templates = await RecurringExpense.find(query).lean();
  const active = templates.filter((t) => t.status === 'active');
  const paused = templates.filter((t) => t.status === 'paused');
  const cancelled = templates.filter((t) => t.status === 'cancelled');
  const monthlyEquivalent = active.reduce(
    (sum, t) => sum + (Number(t.amount) || 0) * (MONTHLY_FACTOR[t.frequency] || 1),
    0
  );
  const nextDates = active.filter((t) => t.nextRunDate).map((t) => new Date(t.nextRunDate).getTime());
  return {
    statusCode: 200,
    success: true,
    statistics: {
      total: templates.length,
      active: active.length,
      paused: paused.length,
      cancelled: cancelled.length,
      activeAmount: active.reduce((s, t) => s + (Number(t.amount) || 0), 0),
      monthlyEquivalent,
      nextRunDate: nextDates.length ? new Date(Math.min(...nextDates)).toISOString() : null,
    },
  };
}

/**
 * Turn due recurring templates into Expense records.
 * Callable with `null` (all organisations, used by the Temporal cron),
 * an organization id string, or `{ organizationId, processDate }`.
 */
async function processRecurringExpenses(options = null) {
  const opts = typeof options === 'string' ? { organizationId: options } : (options || {});
  const processDate = opts.processDate ? new Date(opts.processDate) : new Date();
  const query = { status: 'active', nextRunDate: { $lte: processDate } };
  if (opts.organizationId) query.organizationId = String(opts.organizationId);

  const templates = await RecurringExpense.find(query);
  let created = 0;
  let templatesProcessed = 0;
  const results = [];
  const errors = [];

  for (const template of templates) {
    try {
      let occurrences = 0;
      while (shouldCreateRecurringExpense(template, processDate) && occurrences < 24) {
        const runDate = new Date(template.nextRunDate);
        const expenseDoc = {
          organizationId: String(template.organizationId),
          clientId: template.clientId || null,
          expenseDate: runDate,
          amount: Number(template.amount),
          description: template.description,
          category: template.category,
          subcategory: template.subcategory || null,
          supportItemNumber: template.supportItemNumber || null,
          supportItemName: template.supportItemName || null,
          isReimbursable: template.isReimbursable !== false,
          requiresApproval: Boolean(template.requiresApproval),
          approvalStatus: template.requiresApproval ? 'pending' : 'approved',
          submittedBy: template.submittedBy,
          submittedAt: new Date(),
          createdBy: template.submittedBy,
          updatedBy: template.submittedBy,
          isActive: true,
          status: 'submitted',
          version: 1,
          notes: `Recurring expense (${template.frequency})`,
          isRecurring: true,
          recurringFrequency: template.frequency,
          recurringTemplateId: template._id,
          auditTrail: [{
            action: 'created',
            performedBy: template.submittedBy,
            timestamp: new Date(),
            changes: `Generated from recurring template ${template._id}`,
            reason: 'Recurring expense run',
          }],
        };
        const expense = await Expense.create(expenseDoc);
        created += 1;
        occurrences += 1;
        results.push({
          templateId: template._id.toString(),
          expenseId: expense._id.toString(),
          date: runDate.toISOString().slice(0, 10),
          amount: expense.amount,
        });

        template.lastRunDate = runDate;
        template.nextRunDate = calculateNextRunDate(runDate, template.frequency);
        template.history.push({
          action: 'expense_created',
          date: new Date(),
          details: `Created expense ${expense._id} for ${runDate.toISOString().slice(0, 10)}`,
        });
        if (template.endDate && template.nextRunDate > new Date(template.endDate)) {
          template.status = 'cancelled';
          template.history.push({ action: 'completed', date: new Date(), details: 'End date reached' });
        }
      }
      if (occurrences > 0) {
        templatesProcessed += 1;
        await template.save();
      }
    } catch (err) {
      logger.error('Recurring expense template processing failed', {
        error: err.message,
        templateId: String(template._id),
        organizationId: template.organizationId,
      });
      errors.push({ templateId: String(template._id), error: err.message });
    }
  }

  return {
    success: true,
    processed: created,
    created,
    templatesProcessed,
    results,
    errors,
  };
}

module.exports = {
  FREQUENCIES,
  normalizeFrequency,
  calculateNextOccurrence,
  calculateNextRunDate,
  shouldCreateRecurringExpense,
  createRecurringExpense,
  getRecurringExpenses,
  updateRecurringExpense,
  deactivateRecurringExpense,
  getRecurringExpenseStats,
  processRecurringExpenses,
};
