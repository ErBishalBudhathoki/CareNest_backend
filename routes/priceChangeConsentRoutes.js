const express = require('express');
const { authenticateUser } = require('../middleware/auth');
const { requireOrgMembership } = require('../middleware/requireOrgMembership');
const { requireAdmin } = require('../middleware/rbac');
const controller = require('../controllers/priceChangeConsentController');
const { body, query, param, validationResult } = require('express-validator');
const rateLimit = require('express-rate-limit');

const router = express.Router();

// Admin surface only: participants manage their own consents through the
// client-portal routes (mounted separately in clientPortalRoutes.js).
router.use(authenticateUser);
router.use(requireOrgMembership);
router.use(requireAdmin);

const writeLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, code: 'RATE_LIMITED', message: 'Too many requests' },
});

function validate(req, res, next) {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({
      success: false,
      code: 'VALIDATION_ERROR',
      message: errors.array().map((e) => e.msg).join('; '),
    });
  }
  return next();
}

router.get(
  '/campaigns',
  query('status').optional().isIn(['draft', 'sent', 'closed']),
  query('limit').optional().isInt({ min: 1, max: 200 }),
  query('skip').optional().isInt({ min: 0 }),
  validate,
  controller.list
);

router.post(
  '/campaigns',
  writeLimiter,
  body('title').isString().trim().isLength({ min: 3, max: 140 }),
  body('description').isString().trim().isLength({ min: 10, max: 2000 }),
  body('effectiveDate').isISO8601().withMessage('effectiveDate must be an ISO date'),
  body('source').optional().isIn(['ndis_price_update', 'business_decision', 'other']),
  body('supportItemNumbers').optional().isArray({ max: 200 }),
  body('supportItemNumbers.*').optional().isString().trim(),
  body('affectedClientIds').optional().isArray({ max: 5000 }),
  body('affectedClientIds.*').optional().isString(),
  validate,
  controller.create
);

router.get('/campaigns/:id', param('id').isMongoId(), validate, controller.detail);

router.post(
  '/campaigns/:id/send',
  writeLimiter,
  param('id').isMongoId(),
  validate,
  controller.send
);

router.post(
  '/campaigns/:id/remind',
  writeLimiter,
  param('id').isMongoId(),
  validate,
  controller.remind
);

router.post(
  '/campaigns/:id/close',
  writeLimiter,
  param('id').isMongoId(),
  body('reason').isString().trim().isLength({ min: 10, max: 1000 }),
  validate,
  controller.close
);

router.post(
  '/campaigns/:id/consents',
  writeLimiter,
  param('id').isMongoId(),
  body('clientId').isString().trim().notEmpty(),
  body('status').isIn(['consented', 'declined', 'no_response']),
  body('method').isIn(['admin_recorded', 'email', 'phone', 'paper']),
  body('evidenceNote').optional().isString().trim().isLength({ max: 1000 }),
  validate,
  controller.recordConsent
);

module.exports = router;