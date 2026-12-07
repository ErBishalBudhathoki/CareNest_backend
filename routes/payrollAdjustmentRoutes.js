const express = require('express');
const router = express.Router();
const { authenticateUser } = require('../middleware/auth');
const { requireOrgMembership } = require('../middleware/requireOrgMembership');
const { requireAdmin } = require('../middleware/rbac');
const payrollAdjustmentController = require('../controllers/payrollAdjustmentController');
const { body, query, param, validationResult } = require('express-validator');
const rateLimit = require('express-rate-limit');

// Payroll adjustments are a sensitive admin surface: tighter write limits.
const adjustmentWriteLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  message: {
    success: false,
    code: 'RATE_LIMIT_EXCEEDED',
    message: 'Too many payroll adjustment requests. Please try again later.',
  },
});

const handleValidationErrors = (req, res, next) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({
      success: false,
      code: 'VALIDATION_ERROR',
      message: 'Validation failed',
      errors: errors.array().map((e) => ({ field: e.param, message: e.msg })),
    });
  }
  next();
};

// Every route: authenticated -> org membership validated (zero-trust org
// scoping) -> admin role. The controller re-checks both as defence in depth.
router.use(authenticateUser, requireOrgMembership, requireAdmin);

// ---- Benchmark (cost model vs price caps) ----
router.get(
  '/benchmark/summary',
  payrollAdjustmentController.benchmarkSummary
);
router.get(
  '/benchmark/:employeeId',
  param('employeeId').isString().trim().notEmpty(),
  handleValidationErrors,
  payrollAdjustmentController.benchmarkEmployee
);

// ---- Adjustments (audit-trailed bulk pay changes) ----
router.get('/', payrollAdjustmentController.list);

router.post(
  '/preview',
  adjustmentWriteLimiter,
  body('percentRaise').isFloat({ min: 0.01, max: 100 }).toFloat(),
  body('scope').optional().isObject(),
  handleValidationErrors,
  payrollAdjustmentController.preview
);

router.post(
  '/',
  adjustmentWriteLimiter,
  body('name').isString().trim().isLength({ min: 3, max: 140 }),
  body('percentRaise').isFloat({ min: 0.01, max: 100 }).toFloat(),
  body('effectiveDate').isISO8601().withMessage('effectiveDate must be an ISO date'),
  body('reason')
    .isString()
    .trim()
    .isLength({ min: 10, max: 2000 })
    .withMessage('reason is required (min 10 chars) — document the WHY'),
  body('source').optional().isIn(['schads_award', 'ndis_cost_model', 'business_decision', 'other']),
  body('scope.mode').optional().isIn(['all', 'selected', 'levels']),
  body('scope.employeeIds').optional().isArray(),
  body('scope.levels').optional().isArray(),
  handleValidationErrors,
  payrollAdjustmentController.create
);

router.get(
  '/:id',
  param('id').isString().trim().notEmpty(),
  handleValidationErrors,
  payrollAdjustmentController.get
);

router.post(
  '/:id/apply',
  adjustmentWriteLimiter,
  param('id').isString().trim().notEmpty(),
  handleValidationErrors,
  payrollAdjustmentController.apply
);

router.post(
  '/:id/revert',
  adjustmentWriteLimiter,
  param('id').isString().trim().notEmpty(),
  body('reason')
    .isString()
    .trim()
    .isLength({ min: 10, max: 2000 })
    .withMessage('revertReason is required (min 10 chars) — document the WHY'),
  handleValidationErrors,
  payrollAdjustmentController.revert
);

module.exports = router;
