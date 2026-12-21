const expenseService = require('../services/expenseService');
const Expense = require('../models/Expense');
const logger = require('../config/logger');
const catchAsync = require('../utils/catchAsync');

const ADMIN_ROLE_TAGS = new Set(['admin', 'superadmin', 'owner', 'manager']);

function isAdmin(req) {
  const roles = Array.isArray(req.user?.roles) ? req.user.roles : [];
  const all = [...roles, req.user?.role].filter(Boolean).map((r) => String(r).toLowerCase());
  return all.some((r) => ADMIN_ROLE_TAGS.has(r));
}

function callerEmail(req) {
  return String(req.user?.email || '').trim().toLowerCase();
}

function canAccessExpense(req, expense) {
  if (isAdmin(req)) return true;
  return String(expense?.submittedBy || '').trim().toLowerCase() === callerEmail(req);
}

class ExpenseController {
  createExpense = catchAsync(async (req, res) => {
    const body = { ...req.body };
    // Employees always submit as themselves; admins may submit on behalf of a
    // team member by passing userEmail.
    if (!isAdmin(req) || !body.userEmail) {
      body.userEmail = callerEmail(req);
    }
    const result = await expenseService.createExpense(body);
    res.status(201).json(result);
  });

  getExpenseCategories = catchAsync(async (req, res) => {
    const result = await expenseService.getExpenseCategories();
    const categories = result?.data ?? {};
    res.json({
      success: true,
      statusCode: result?.statusCode ?? 200,
      categories,
      data: categories
    });
  });

  getOrganizationExpenses = catchAsync(async (req, res) => {
    const { organizationId } = req.params;
    const {
      page = 1,
      limit = 50,
      status,
      approvalStatus,
      category,
      search,
      startDate,
      endDate,
      minAmount,
      maxAmount,
      hasReceipt,
      sortBy,
      sortOrder
    } = req.query;

    const options = {
      page: parseInt(page, 10) || 1,
      limit: Math.min(parseInt(limit, 10) || 50, 200),
      status,
      approvalStatus,
      category,
      search,
      startDate,
      endDate,
      minAmount,
      maxAmount,
      hasReceipt,
      sortBy,
      sortOrder
    };
    if (isAdmin(req)) {
      if (req.query.submittedBy) options.submittedBy = req.query.submittedBy;
    } else {
      options.submittedBy = callerEmail(req);
    }

    const result = await expenseService.getOrganizationExpenses(organizationId, options);
    res.json(result);
  });

  getExpenseStatistics = catchAsync(async (req, res) => {
    const { organizationId } = req.params;
    const { status, approvalStatus, category, startDate, endDate } = req.query;

    const options = {
      page: 1,
      limit: 1,
      status,
      approvalStatus,
      category,
      startDate,
      endDate,
      submittedBy: isAdmin(req) ? req.query.submittedBy : callerEmail(req)
    };

    const result = await expenseService.getOrganizationExpenses(organizationId, options);

    const statistics = result?.summary || {
      totalAmount: 0,
      averageAmount: 0,
      reimbursableAmount: 0,
      pendingApprovalAmount: 0
    };

    res.json({
      success: true,
      statusCode: 200,
      statistics,
      summary: statistics
    });
  });

  getExpenseAnalytics = catchAsync(async (req, res) => {
    const { organizationId } = req.params;
    const { startDate, endDate, category, trendMonths } = req.query;
    const admin = isAdmin(req);

    const result = await expenseService.getExpenseAnalytics(organizationId, {
      startDate,
      endDate,
      category,
      trendMonths,
      submittedBy: admin ? undefined : callerEmail(req),
      includePeople: admin
    });
    res.json(result);
  });

  exportExpenses = catchAsync(async (req, res) => {
    const { organizationId } = req.params;
    const {
      category, status, approvalStatus, startDate, endDate, search, hasReceipt
    } = req.query;
    const admin = isAdmin(req);

    const result = await expenseService.exportExpensesCsv(organizationId, {
      category,
      status,
      approvalStatus,
      startDate,
      endDate,
      search,
      hasReceipt,
      submittedBy: admin ? req.query.submittedBy : callerEmail(req)
    });
    res.json(result);
  });

  getExpenseById = catchAsync(async (req, res) => {
    const { expenseId } = req.params;
    const result = await expenseService.getExpenseById(expenseId);
    const expense = result?.data;

    if (!expense) {
      return res.status(404).json({ error: 'Expense not found' });
    }
    if (!canAccessExpense(req, expense)) {
      return res.status(403).json({ success: false, message: 'You can only view your own expenses' });
    }

    res.json(result);
  });

  updateExpense = catchAsync(async (req, res) => {
    const { expenseId } = req.params;
    const existing = await Expense.findById(expenseId).lean();
    if (!existing) {
      return res.status(404).json({ success: false, message: 'Expense not found' });
    }
    if (!canAccessExpense(req, existing)) {
      return res.status(403).json({ success: false, message: 'You can only edit your own expenses' });
    }
    if (!isAdmin(req) && existing.approvalStatus === 'approved') {
      return res.status(400).json({ success: false, message: 'Approved expenses cannot be edited' });
    }
    const body = { ...req.body, updatedBy: callerEmail(req) };
    const result = await expenseService.updateExpense(expenseId, body);
    res.json(result);
  });

  deleteExpense = catchAsync(async (req, res) => {
    const { expenseId } = req.params;
    const existing = await Expense.findById(expenseId).lean();
    if (!existing) {
      return res.status(404).json({ success: false, message: 'Expense not found' });
    }
    if (!canAccessExpense(req, existing)) {
      return res.status(403).json({ success: false, message: 'You can only delete your own expenses' });
    }
    if (!isAdmin(req) && existing.approvalStatus === 'approved') {
      return res.status(400).json({ success: false, message: 'Approved expenses cannot be deleted' });
    }
    const userEmail = callerEmail(req);
    const deleteReason = req.body?.deleteReason;
    const result = await expenseService.deleteExpense(expenseId, userEmail, deleteReason);
    res.json(result);
  });

  updateExpenseApproval = catchAsync(async (req, res) => {
    if (!isAdmin(req)) {
      return res.status(403).json({ success: false, message: 'Only admins can approve or reject expenses' });
    }
    const { expenseId } = req.params;
    const { status, approvalStatus, approvedBy, userEmail, approvalNotes } = req.body;

    const result = await expenseService.updateExpenseApproval(expenseId, {
      approvalStatus: approvalStatus || status,
      userEmail: userEmail || approvedBy || callerEmail(req),
      approvalNotes
    });

    res.json(result);
  });

  bulkImportExpenses = catchAsync(async (req, res) => {
    if (!isAdmin(req)) {
      return res.status(403).json({ success: false, message: 'Only admins can import expenses' });
    }
    const result = await expenseService.bulkImportExpenses({
      expenses: req.body?.expenses,
      organizationId: req.body?.organizationId,
      userEmail: req.body?.userEmail || callerEmail(req),
      importNotes: req.body?.importNotes
    });
    res.json(result);
  });
}

module.exports = new ExpenseController();
