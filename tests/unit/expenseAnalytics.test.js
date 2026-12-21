/**
 * Expense analytics, CSV export, recurring expense engine and smart-expense
 * categorisation/duplicate detection.
 */

jest.mock('../../config/logger', () => ({
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  security: jest.fn(),
  business: jest.fn(),
  debug: jest.fn(),
}));

jest.mock('../../services/auditService', () => ({
  createAuditLog: jest.fn().mockResolvedValue({}),
  AUDIT_ACTIONS: { CREATE: 'CREATE' },
  AUDIT_ENTITIES: { EXPENSE: 'Expense' },
}));

const mockAggregate = jest.fn();
const mockFindOne = jest.fn();
const mockFind = jest.fn();
const mockCount = jest.fn();
const mockCreate = jest.fn();
jest.mock('../../models/Expense', () => ({
  aggregate: (...a) => mockAggregate(...a),
  findOne: (...a) => mockFindOne(...a),
  find: (...a) => mockFind(...a),
  countDocuments: (...a) => mockCount(...a),
  create: (...a) => mockCreate(...a),
}));

const mockClientFind = jest.fn();
jest.mock('../../models/Client', () => ({
  find: (...a) => mockClientFind(...a),
}));

const mockRecurringFind = jest.fn();
const mockRecurringCreate = jest.fn();
const mockRecurringCount = jest.fn();
const mockRecurringFindById = jest.fn();
jest.mock('../../models/RecurringExpense', () => ({
  find: (...a) => mockRecurringFind(...a),
  create: (...a) => mockRecurringCreate(...a),
  countDocuments: (...a) => mockRecurringCount(...a),
  findById: (...a) => mockRecurringFindById(...a),
}));

const expenseService = require('../../services/expenseService');
const recurring = require('../../services/recurringExpenseService');
const smartExpense = require('../../services/smartExpenseService');

const ORG = '507f1f77bcf86cd799439011';
const chain = (value) => {
  const c = {
    sort: () => c,
    limit: () => c,
    skip: () => c,
    select: () => c,
    lean: async () => value,
  };
  return c;
};

describe('expense analytics', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('returns summary, categories, trend, approvals and people insights for admins', async () => {
    mockAggregate
      // summary
      .mockResolvedValueOnce([
        {
          totalAmount: 500, averageAmount: 125, reimbursableAmount: 400,
          approvedAmount: 300, pendingAmount: 150, rejectedAmount: 50,
          totalCount: 4, approvedCount: 2, pendingCount: 1, rejectedCount: 1,
          withReceiptsCount: 3, recurringCount: 1,
        },
      ])
      // categories
      .mockResolvedValueOnce([
        { _id: 'Travel', amount: 300, count: 2 },
        { _id: 'Supplies', amount: 200, count: 2 },
      ])
      // top submitters
      .mockResolvedValueOnce([{ _id: 'worker@test.com', amount: 350, count: 3 }])
      // clients
      .mockResolvedValueOnce([{ _id: 'client-1', amount: 200, count: 1 }])
      // trend
      .mockResolvedValueOnce([{ _id: '2026-01', amount: 500, count: 4 }]);
    mockFindOne.mockReturnValue(
      chain({
        _id: { toString: () => 'exp-1' },
        description: 'Taxi',
        amount: 45,
        submittedBy: 'worker@test.com',
        category: 'Travel',
        expenseDate: new Date('2026-01-10'),
        createdAt: new Date('2026-01-10'),
      })
    );
    mockClientFind.mockReturnValue(
      chain([{ _id: { toString: () => 'client-1' }, clientFirstName: 'Nia', clientLastName: 'Ndia', clientEmail: 'nia@test.com' }])
    );
    mockRecurringFind.mockReturnValue(
      chain([
        { status: 'active', amount: 100, frequency: 'monthly', nextRunDate: new Date('2026-02-01'), submittedBy: 'a@b.com' },
        { status: 'active', amount: 12, frequency: 'weekly', nextRunDate: new Date('2026-02-03'), submittedBy: 'a@b.com' },
        { status: 'paused', amount: 50, frequency: 'monthly', submittedBy: 'a@b.com' },
      ])
    );

    const result = await expenseService.getExpenseAnalytics(ORG, {
      startDate: '2026-01-01',
      endDate: '2026-03-31',
      trendMonths: 3,
      includePeople: true,
    });

    const data = result.data;
    expect(result.success).toBe(true);
    expect(data.scope).toBe('organization');
    expect(data.summary.totalAmount).toBe(500);
    expect(data.summary.missingReceiptsCount).toBe(1);
    expect(data.categories).toEqual([
      { category: 'Travel', amount: 300, count: 2 },
      { category: 'Supplies', amount: 200, count: 2 },
    ]);
    expect(data.topSubmitters).toEqual([{ email: 'worker@test.com', amount: 350, count: 3 }]);
    expect(data.clients).toEqual([{ clientId: 'client-1', clientName: 'Nia Ndia', amount: 200, count: 1 }]);
    expect(data.trend).toHaveLength(3);
    expect(data.trend[0].month).toBe('2026-01');
    expect(data.trend[0].amount).toBe(500);
    expect(data.trend[1].amount).toBe(0);
    expect(data.approvals.pendingCount).toBe(1);
    expect(data.approvals.oldestPending.id).toBe('exp-1');
    expect(data.recurring.active).toBe(2);
    expect(data.recurring.paused).toBe(1);
    expect(Math.round(data.recurring.monthlyAmount)).toBe(152);
    expect(data.recurring.nextRunDate).toBe(new Date('2026-02-01').toISOString());
  });

  test('employee scope filters by submittedBy and omits people insights', async () => {
    mockAggregate
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([]);
    mockFindOne.mockReturnValue(chain(null));
    mockRecurringFind.mockReturnValue(chain([]));

    const result = await expenseService.getExpenseAnalytics(ORG, {
      submittedBy: 'worker@test.com',
      includePeople: false,
      trendMonths: 2,
    });

    expect(result.data.scope).toBe('self');
    expect(result.data.summary.totalAmount).toBe(0);
    expect(result.data.topSubmitters).toEqual([]);
    expect(result.data.clients).toEqual([]);
    // First aggregation match must carry the submitter filter.
    expect(JSON.stringify(mockAggregate.mock.calls[0][0][0])).toContain('worker@test.com');
    expect(mockClientFind).not.toHaveBeenCalled();
  });
});

describe('expense CSV export', () => {
  beforeEach(() => jest.clearAllMocks());

  test('writes a header and escapes commas and quotes', async () => {
    mockFind.mockReturnValue(
      chain([
        {
          expenseDate: new Date('2026-02-03T00:00:00Z'),
          description: 'Taxi, "airport" run',
          category: 'Travel',
          subcategory: null,
          supportItemNumber: null,
          supportItemName: null,
          clientId: null,
          amount: 45.5,
          approvalStatus: 'pending',
          isReimbursable: true,
          isRecurring: false,
          submittedBy: 'worker@test.com',
          approvedBy: null,
          receiptFiles: ['https://x/r.png'],
          notes: 'line1\nline2',
        },
      ])
    );

    const result = await expenseService.exportExpensesCsv(ORG, { submittedBy: 'worker@test.com' });
    const lines = result.csv.split('\n');
    expect(lines[0]).toContain('Date,Description,Category');
    expect(result.csv).toContain('"Taxi, ""airport"" run"');
    expect(result.csv).toContain('"line1');
    expect(result.csv).toContain('45.50,pending,Yes,No,worker@test.com,,Yes');
    expect(result.filename).toMatch(/^expenses-\d{4}-\d{2}-\d{2}\.csv$/);
    expect(JSON.stringify(mockFind.mock.calls[0][0])).toContain('worker@test.com');
  });
});

describe('recurring expense engine', () => {
  beforeEach(() => jest.clearAllMocks());

  test('computes the next run date for each frequency', () => {
    expect(recurring.calculateNextRunDate(new Date('2026-01-31'), 'monthly').toISOString().slice(0, 10)).toBe('2026-02-28');
    expect(recurring.calculateNextRunDate(new Date('2026-01-15'), 'biweekly').toISOString().slice(0, 10)).toBe('2026-01-29');
    expect(recurring.calculateNextRunDate(new Date('2026-01-15'), 'quarterly').toISOString().slice(0, 10)).toBe('2026-04-15');
    expect(recurring.calculateNextRunDate(new Date('2026-01-15'), 'annually').toISOString().slice(0, 10)).toBe('2027-01-15');
  });

  test('processes due templates, creates expenses and advances the schedule', async () => {
    const history = [];
    const template = {
      _id: 'tpl-1',
      organizationId: ORG,
      clientId: null,
      description: 'Office rent',
      amount: 500,
      category: 'Administration',
      frequency: 'monthly',
      status: 'active',
      requiresApproval: true,
      isReimbursable: true,
      submittedBy: 'admin@test.com',
      startDate: new Date('2026-01-01'),
      nextRunDate: new Date('2026-01-01'),
      history,
      save: jest.fn().mockResolvedValue(true),
    };
    mockRecurringFind.mockResolvedValue([template]);
    mockCreate.mockImplementation(async (doc) => ({ _id: 'exp-new', ...doc }));

    const result = await recurring.processRecurringExpenses({
      organizationId: ORG,
      processDate: new Date('2026-03-15'),
    });

    expect(result.created).toBe(3);
    expect(result.processed).toBe(3);
    expect(result.templatesProcessed).toBe(1);
    expect(result.errors).toEqual([]);
    expect(mockCreate).toHaveBeenCalledTimes(3);
    const firstDoc = mockCreate.mock.calls[0][0];
    expect(firstDoc).toMatchObject({
      organizationId: ORG,
      amount: 500,
      approvalStatus: 'pending',
      submittedBy: 'admin@test.com',
      isRecurring: true,
      recurringFrequency: 'monthly',
    });
    expect(firstDoc.recurringTemplateId).toBe('tpl-1');
    expect(template.nextRunDate.toISOString().slice(0, 10)).toBe('2026-04-01');
    expect(template.lastRunDate.toISOString().slice(0, 10)).toBe('2026-03-01');
    expect(template.save).toHaveBeenCalled();
    expect(history.filter((h) => h.action === 'expense_created')).toHaveLength(3);
  });

  test('auto-approved template creates approved expenses and stops at endDate', async () => {
    const template = {
      _id: 'tpl-2',
      organizationId: ORG,
      description: 'Coffee subscription',
      amount: 20,
      category: 'Travel',
      frequency: 'weekly',
      status: 'active',
      requiresApproval: false,
      isReimbursable: true,
      submittedBy: 'worker@test.com',
      startDate: new Date('2026-01-01'),
      nextRunDate: new Date('2026-01-01'),
      endDate: new Date('2026-01-10'),
      history: [],
      save: jest.fn().mockResolvedValue(true),
    };
    mockRecurringFind.mockResolvedValue([template]);
    mockCreate.mockImplementation(async (doc) => ({ _id: 'exp-new', ...doc }));

    const result = await recurring.processRecurringExpenses({ organizationId: ORG, processDate: new Date('2026-02-01') });
    expect(result.created).toBe(2);
    expect(mockCreate.mock.calls[0][0].approvalStatus).toBe('approved');
    expect(template.status).toBe('cancelled');
  });

  test('createRecurringExpense validates input and defaults the first run', async () => {
    await expect(recurring.createRecurringExpense({ organizationId: ORG, name: 'x', amount: 0, category: 'Travel', frequency: 'monthly', startDate: '2026-01-01', submittedBy: 'a@b.com' })).rejects.toThrow('Amount must be greater than 0');
    await expect(recurring.createRecurringExpense({ organizationId: ORG, name: 'x', amount: 5, category: 'Travel', frequency: 'hourly', startDate: '2026-01-01', submittedBy: 'a@b.com' })).rejects.toThrow('Invalid frequency');

    mockRecurringCreate.mockImplementation(async (doc) => ({ _id: 'tpl-new', ...doc, toJSON: () => ({ id: 'tpl-new', ...doc }) }));
    const result = await recurring.createRecurringExpense({
      organizationId: ORG, name: 'Insurance', amount: 120, category: 'Administration',
      frequency: 'monthly', startDate: '2020-01-01', submittedBy: 'admin@test.com',
    });
    expect(result.statusCode).toBe(201);
    const doc = mockRecurringCreate.mock.calls[0][0];
    // A past start date is advanced to the next future occurrence.
    expect(new Date(doc.nextRunDate) >= new Date(new Date().setHours(0, 0, 0, 0))).toBe(true);
    expect(doc.status).toBe('active');
  });

  test('stats normalise active templates to a monthly amount', async () => {
    mockRecurringFind.mockReturnValue(
      chain([
        { status: 'active', amount: 100, frequency: 'monthly' },
        { status: 'active', amount: 60, frequency: 'quarterly' },
        { status: 'paused', amount: 40, frequency: 'monthly' },
        { status: 'cancelled', amount: 10, frequency: 'daily' },
      ])
    );
    const result = await recurring.getRecurringExpenseStats(ORG);
    expect(result.statistics).toMatchObject({ total: 4, active: 2, paused: 1, cancelled: 1 });
    expect(result.statistics.monthlyEquivalent).toBeCloseTo(120, 5);
  });
});

describe('smart expense categorisation and duplicate detection', () => {
  beforeEach(() => jest.clearAllMocks());

  test('falls back to keyword rules when AI is not configured', async () => {
    const taxi = await smartExpense.categorizeExpense({ merchant: 'Uber', amount: 32 });
    expect(taxi.success).toBe(true);
    expect(taxi.data.category).toBe('Travel');

    const supplies = await smartExpense.categorizeExpense({ merchant: 'Officeworks', items: [{ description: 'Printer paper' }] });
    expect(supplies.data.category).toBe('Supplies');
  });

  test('detects duplicate receipts by hash within the organisation', async () => {
    mockFindOne.mockReturnValue(
      chain({ _id: { toString: () => 'exp-9' }, expenseDate: new Date('2026-01-02'), amount: 45.99, description: 'Office supplies', submittedBy: 'a@b.com' })
    );
    const dup = await smartExpense.detectDuplicateReceipts('abc123', ORG);
    expect(dup.data.isDuplicate).toBe(true);
    expect(dup.data.matchedExpense.expenseId).toBe('exp-9');

    mockFindOne.mockReturnValue(chain(null));
    const unique = await smartExpense.detectDuplicateReceipts('zzz999', ORG);
    expect(unique.data.isDuplicate).toBe(false);
  });
});
