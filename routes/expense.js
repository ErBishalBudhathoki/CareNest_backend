const express = require('express');
const router = express.Router();
const rateLimit = require('express-rate-limit');
const { body, param, query, validationResult } = require('express-validator');
const expenseController = require('../controllers/expenseController');
const { skipForOfflineReplay, idempotencyGuard } = require('../middleware/offlineReplay');
const { authenticateUser } = require('../middleware/auth');
const { 
  organizationContextMiddleware, 
  requireOrganizationOwnership,
  requireOrganizationMatch 
} = require('../middleware/organizationContext');

// Rate limiting
const expenseReadLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 100,
  message: { success: false, code: 'RATE_LIMIT_EXCEEDED', message: 'Too many expense read requests.' }
});

const expenseWriteLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 50,
  message: { success: false, code: 'RATE_LIMIT_EXCEEDED', message: 'Too many expense write requests.' }
});

// Validation middleware
const handleValidationErrors = (req, res, next) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({
      success: false,
      code: 'VALIDATION_ERROR',
      message: 'Validation failed',
      errors: errors.array().map(e => ({ field: e.param, message: e.msg }))
    });
  }
  next();
};

// Validation chains
const createValidation = [
  body('amount')
    .isNumeric()
    .withMessage('Amount must be a numeric value'),
  body('description')
    .trim()
    .notEmpty()
    .withMessage('Description is required'),
  body('organizationId')
    .isMongoId()
    .withMessage('Valid organization ID is required')
];

const updateValidation = [
  param('expenseId')
    .isMongoId()
    .withMessage('Valid expense ID is required')
];

const approvalValidation = [
  param('expenseId')
    .isMongoId()
    .withMessage('Valid expense ID is required'),
  body('status')
    .optional()
    .isIn(['approved', 'rejected', 'pending'])
    .withMessage('Status must be approved, rejected, or pending'),
  body('approvalStatus')
    .optional()
    .isIn(['approved', 'rejected', 'pending'])
    .withMessage('approvalStatus must be approved, rejected, or pending'),
  body()
    .custom((payload) => {
      if (!payload?.status && !payload?.approvalStatus) {
        throw new Error('status or approvalStatus is required');
      }
      return true;
    })
];

// Protected routes
router.use(authenticateUser);
router.use(organizationContextMiddleware);

// Routes with validation
router.post('/create',
  skipForOfflineReplay(expenseWriteLimiter),
  requireOrganizationMatch('organizationId'),
  idempotencyGuard,
  createValidation,
  handleValidationErrors,
  expenseController.createExpense
);

router.get('/categories', expenseReadLimiter, expenseController.getExpenseCategories);

router.get('/organization/:organizationId', 
  expenseReadLimiter, 
  param('organizationId').isMongoId(), 
  requireOrganizationMatch('organizationId'),
  handleValidationErrors, 
  expenseController.getOrganizationExpenses
);

router.get('/statistics/:organizationId',
  expenseReadLimiter,
  param('organizationId').isMongoId(),
  requireOrganizationMatch('organizationId'),
  handleValidationErrors,
  expenseController.getExpenseStatistics
);

router.get('/analytics/:organizationId',
  expenseReadLimiter,
  param('organizationId').isMongoId(),
  query('startDate').optional().isISO8601(),
  query('endDate').optional().isISO8601(),
  query('trendMonths').optional().isInt({ min: 1, max: 24 }),
  requireOrganizationMatch('organizationId'),
  handleValidationErrors,
  expenseController.getExpenseAnalytics
);

router.get('/export/:organizationId',
  expenseReadLimiter,
  param('organizationId').isMongoId(),
  requireOrganizationMatch('organizationId'),
  handleValidationErrors,
  expenseController.exportExpenses
);

router.get('/:expenseId', 
  expenseReadLimiter, 
  param('expenseId').isMongoId(), 
  requireOrganizationOwnership('expenseId', () => require('../models/Expense')),
  handleValidationErrors, 
  expenseController.getExpenseById
);

router.put('/:expenseId', 
  expenseWriteLimiter, 
  updateValidation, 
  requireOrganizationOwnership('expenseId', () => require('../models/Expense')),
  handleValidationErrors, 
  expenseController.updateExpense
);

router.delete('/:expenseId', 
  expenseWriteLimiter, 
  param('expenseId').isMongoId(), 
  requireOrganizationOwnership('expenseId', () => require('../models/Expense')),
  handleValidationErrors, 
  expenseController.deleteExpense
);

router.put('/:expenseId/approval', 
  expenseWriteLimiter, 
  approvalValidation, 
  requireOrganizationOwnership('expenseId', () => require('../models/Expense')),
  handleValidationErrors, 
  expenseController.updateExpenseApproval
);

router.post('/bulk-import', 
  expenseWriteLimiter, 
  body('expenses').isArray().withMessage('Expenses must be an array'), 
  handleValidationErrors, 
  expenseController.bulkImportExpenses
);

module.exports = router;
