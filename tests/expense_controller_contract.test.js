const expenseController = require('../controllers/expenseController');
const expenseService = require('../services/expenseService');

jest.mock('../services/expenseService', () => ({
  createExpense: jest.fn(),
  getExpenseCategories: jest.fn(),
  getOrganizationExpenses: jest.fn(),
  getExpenseAnalytics: jest.fn(),
  exportExpensesCsv: jest.fn(),
  getExpenseById: jest.fn(),
  updateExpense: jest.fn(),
  deleteExpense: jest.fn(),
  updateExpenseApproval: jest.fn(),
  bulkImportExpenses: jest.fn()
}));

jest.mock('../models/Expense', () => ({
  findById: jest.fn()
}));

const Expense = require('../models/Expense');

jest.mock('../utils/catchAsync', () => (fn) => (req, res, next) => {
  return Promise.resolve(fn(req, res, next)).catch(next);
});

describe('Expense Controller Contract', () => {
  let req;
  let res;
  let next;

  beforeEach(() => {
    jest.clearAllMocks();
    req = { body: {}, params: {}, query: {}, user: { email: 'admin@test.com', roles: ['admin'] } };
    res = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn()
    };
    next = jest.fn();
  });

  test('getExpenseCategories returns normalized payload with categories and data', async () => {
    expenseService.getExpenseCategories.mockResolvedValue({
      statusCode: 200,
      data: {
        travel: { name: 'Travel' }
      }
    });

    await expenseController.getExpenseCategories(req, res, next);

    expect(res.json).toHaveBeenCalledWith({
      success: true,
      statusCode: 200,
      categories: { travel: { name: 'Travel' } },
      data: { travel: { name: 'Travel' } }
    });
  });

  test('getExpenseById returns wrapped service result', async () => {
    req.params.expenseId = '507f1f77bcf86cd799439011';
    expenseService.getExpenseById.mockResolvedValue({
      statusCode: 200,
      data: { id: req.params.expenseId, amount: 10 }
    });

    await expenseController.getExpenseById(req, res, next);

    expect(res.json).toHaveBeenCalledWith({
      statusCode: 200,
      data: { id: req.params.expenseId, amount: 10 }
    });
  });

  test('getExpenseStatistics returns normalized statistics payload', async () => {
    req.params.organizationId = '507f1f77bcf86cd799439011';
    req.query = { status: 'approved' };
    expenseService.getOrganizationExpenses.mockResolvedValue({
      statusCode: 200,
      summary: {
        totalAmount: 120,
        averageAmount: 40,
        reimbursableAmount: 100,
        pendingApprovalAmount: 20
      }
    });

    await expenseController.getExpenseStatistics(req, res, next);

    expect(expenseService.getOrganizationExpenses).toHaveBeenCalledWith(
      '507f1f77bcf86cd799439011',
      expect.objectContaining({
        page: 1,
        limit: 1,
        status: 'approved'
      })
    );

    expect(res.json).toHaveBeenCalledWith({
      success: true,
      statusCode: 200,
      statistics: {
        totalAmount: 120,
        averageAmount: 40,
        reimbursableAmount: 100,
        pendingApprovalAmount: 20
      },
      summary: {
        totalAmount: 120,
        averageAmount: 40,
        reimbursableAmount: 100,
        pendingApprovalAmount: 20
      }
    });
  });

  test('deleteExpense passes authenticated user email to service', async () => {
    req.params.expenseId = '507f1f77bcf86cd799439011';
    req.body.deleteReason = 'duplicate';
    Expense.findById.mockReturnValue({
      lean: async () => ({ _id: req.params.expenseId, submittedBy: 'admin@test.com', approvalStatus: 'approved' })
    });
    expenseService.deleteExpense.mockResolvedValue({
      statusCode: 200,
      message: 'Expense record deleted successfully'
    });

    await expenseController.deleteExpense(req, res, next);

    expect(expenseService.deleteExpense).toHaveBeenCalledWith(
      '507f1f77bcf86cd799439011',
      'admin@test.com',
      'duplicate'
    );
    expect(res.json).toHaveBeenCalledWith({
      statusCode: 200,
      message: 'Expense record deleted successfully'
    });
  });

  test('updateExpenseApproval supports legacy status and maps identity', async () => {
    req.params.expenseId = '507f1f77bcf86cd799439011';
    req.body = {};
    req.body = {
      status: 'approved',
      approvedBy: 'approver@test.com',
      approvalNotes: 'ok'
    };
    expenseService.updateExpenseApproval.mockResolvedValue({
      statusCode: 200,
      approvalStatus: 'approved'
    });

    await expenseController.updateExpenseApproval(req, res, next);

    expect(expenseService.updateExpenseApproval).toHaveBeenCalledWith(
      '507f1f77bcf86cd799439011',
      {
        approvalStatus: 'approved',
        userEmail: 'approver@test.com',
        approvalNotes: 'ok'
      }
    );
    expect(res.json).toHaveBeenCalledWith({
      statusCode: 200,
      approvalStatus: 'approved'
    });
  });

  test('bulkImportExpenses sends full payload object to service', async () => {
    req.body = {
      organizationId: '507f1f77bcf86cd799439012',
      userEmail: 'importer@test.com',
      importNotes: 'seed',
      expenses: [{ amount: 5, category: 'Travel', description: 'Taxi', expenseDate: '2026-03-01' }]
    };
    expenseService.bulkImportExpenses.mockResolvedValue({
      statusCode: 200,
      message: 'Bulk import completed'
    });

    await expenseController.bulkImportExpenses(req, res, next);

    expect(expenseService.bulkImportExpenses).toHaveBeenCalledWith({
      organizationId: '507f1f77bcf86cd799439012',
      userEmail: 'importer@test.com',
      importNotes: 'seed',
      expenses: [{ amount: 5, category: 'Travel', description: 'Taxi', expenseDate: '2026-03-01' }]
    });
    expect(res.json).toHaveBeenCalledWith({
      statusCode: 200,
      message: 'Bulk import completed'
    });
  });

  test('non-admin list and analytics are scoped to the caller email', async () => {
    req.user = { email: 'worker@test.com', roles: ['employee'] };
    req.params.organizationId = '507f1f77bcf86cd799439011';
    req.query = { status: 'pending', page: '2', limit: '25', submittedBy: 'someone-else@test.com' };
    expenseService.getOrganizationExpenses.mockResolvedValue({ statusCode: 200, data: [] });
    expenseService.getExpenseAnalytics.mockResolvedValue({ success: true, data: {} });

    await expenseController.getOrganizationExpenses(req, res, next);
    expect(expenseService.getOrganizationExpenses).toHaveBeenCalledWith(
      '507f1f77bcf86cd799439011',
      expect.objectContaining({ submittedBy: 'worker@test.com', status: 'pending', page: 2, limit: 25 })
    );

    req.query = {};
    await expenseController.getExpenseAnalytics(req, res, next);
    expect(expenseService.getExpenseAnalytics).toHaveBeenCalledWith(
      '507f1f77bcf86cd799439011',
      expect.objectContaining({ submittedBy: 'worker@test.com', includePeople: false })
    );
  });

  test('admin analytics is org-wide and includes people insights', async () => {
    req.params.organizationId = '507f1f77bcf86cd799439011';
    req.query = { startDate: '2026-01-01', endDate: '2026-06-30' };
    expenseService.getExpenseAnalytics.mockResolvedValue({ success: true, data: { summary: {} } });

    await expenseController.getExpenseAnalytics(req, res, next);
    expect(expenseService.getExpenseAnalytics).toHaveBeenCalledWith(
      '507f1f77bcf86cd799439011',
      expect.objectContaining({ includePeople: true, startDate: '2026-01-01', endDate: '2026-06-30' })
    );
    expect(expenseService.getExpenseAnalytics.mock.calls[0][1].submittedBy).toBeUndefined();
  });

  test('employees cannot approve expenses', async () => {
    req.user = { email: 'worker@test.com', roles: ['employee'] };
    req.params.expenseId = '507f1f77bcf86cd799439011';
    req.body = { status: 'approved' };

    await expenseController.updateExpenseApproval(req, res, next);
    expect(res.status).toHaveBeenCalledWith(403);
    expect(expenseService.updateExpenseApproval).not.toHaveBeenCalled();
  });

  test('employees cannot read or edit another person\'s expense', async () => {
    req.user = { email: 'worker@test.com', roles: ['employee'] };
    req.params.expenseId = '507f1f77bcf86cd799439011';
    expenseService.getExpenseById.mockResolvedValue({
      statusCode: 200,
      data: { id: req.params.expenseId, submittedBy: 'someone@test.com', approvalStatus: 'pending' }
    });
    Expense.findById.mockReturnValue({
      lean: async () => ({ _id: req.params.expenseId, submittedBy: 'someone@test.com', approvalStatus: 'pending' })
    });

    await expenseController.getExpenseById(req, res, next);
    expect(res.status).toHaveBeenCalledWith(403);

    await expenseController.updateExpense(req, res, next);
    expect(res.status).toHaveBeenCalledWith(403);
    expect(expenseService.updateExpense).not.toHaveBeenCalled();
  });

  test('employee createExpense always submits as the caller', async () => {
    req.user = { email: 'worker@test.com', roles: ['employee'] };
    req.body = { organizationId: '507f1f77bcf86cd799439011', amount: 12, description: 'Cab', category: 'Travel', userEmail: 'boss@test.com' };
    expenseService.createExpense.mockResolvedValue({ statusCode: 201, data: {} });

    await expenseController.createExpense(req, res, next);
    expect(expenseService.createExpense).toHaveBeenCalledWith(
      expect.objectContaining({ userEmail: 'worker@test.com' })
    );
  });

  test('export is scoped for employees and org-wide for admins', async () => {
    req.params.organizationId = '507f1f77bcf86cd799439011';
    req.query = {};
    expenseService.exportExpensesCsv.mockResolvedValue({ success: true, csv: 'a,b', filename: 'x.csv' });

    await expenseController.exportExpenses(req, res, next);
    expect(expenseService.exportExpensesCsv.mock.calls[0][1].submittedBy).toBeUndefined();

    req.user = { email: 'worker@test.com', roles: ['employee'] };
    await expenseController.exportExpenses(req, res, next);
    expect(expenseService.exportExpensesCsv.mock.calls[1][1].submittedBy).toBe('worker@test.com');
  });
});
