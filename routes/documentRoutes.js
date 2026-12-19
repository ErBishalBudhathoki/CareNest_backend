const express = require('express');
const rateLimit = require('express-rate-limit');
const { body, validationResult } = require('express-validator');
const { authenticateUser } = require('../middleware/auth');
const {
  organizationContextMiddleware,
} = require('../middleware/organizationContext');
const {
  requireMatchingOrganization,
  requireAdminSurface,
} = require('../middleware/adminSurface');
const documentController = require('../controllers/documentController');

const router = express.Router();

const sendLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 60,
  message: {
    success: false,
    errorCode: 'RATE_LIMIT_EXCEEDED',
    error: 'Too many document send requests. Please try again later.',
  },
});

function handleValidationErrors(req, res, next) {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({
      success: false,
      errorCode: 'VALIDATION_ERROR',
      error: errors.array().map((e) => e.msg).join('; '),
      errors: errors.array().map((e) => ({ field: e.param, message: e.msg })),
    });
  }
  next();
}

// Emailing organisation documents is an admin financial surface.
router.use(
  authenticateUser,
  organizationContextMiddleware,
  requireMatchingOrganization,
  requireAdminSurface,
  sendLimiter,
);

router.post(
  '/send',
  [
    body('type')
      .isString()
      .trim()
      .isIn([
        'invoice',
        'payslip',
        'payroll_export',
        'claim_batch',
        'timesheet',
        'generic',
      ])
      .withMessage('A valid document type is required'),
    body('documentId').optional({ nullable: true }).isString(),
    body('recipientEmail')
      .optional({ nullable: true, checkFalsy: true })
      .isEmail()
      .withMessage('recipientEmail must be a valid email address'),
    body('message').optional({ nullable: true }).isString().isLength({ max: 2000 }),
    body('subject').optional({ nullable: true }).isString().isLength({ max: 200 }),
    body('fileName').optional({ nullable: true }).isString().isLength({ max: 200 }),
  ],
  handleValidationErrors,
  documentController.sendDocument,
);

module.exports = router;
