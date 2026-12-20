const express = require('express');
const rateLimit = require('express-rate-limit');
const { body, param } = require('express-validator');
const { handleValidationErrors } = require('../middleware/validation');
const { authenticateUser, requireRoles } = require('../middleware/auth');
const { requireOrgMembership } = require('../middleware/requireOrgMembership');
const controller = require('../controllers/availabilityController');

const router = express.Router();

const limiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 120,
  message: { success: false, message: 'Too many availability requests.' },
});

const payloadValidation = [
  body('weeklyWindows').optional().isArray().withMessage('weeklyWindows must be an array'),
  body('exceptions').optional().isArray().withMessage('exceptions must be an array'),
  body('maxWeeklyHours').optional().isNumeric().withMessage('maxWeeklyHours must be a number'),
];

router.use(authenticateUser);
router.use(requireOrgMembership);

// Employee self-service (any org member).
router.get('/me', limiter, controller.getMine);
router.put('/me', limiter, payloadValidation, handleValidationErrors, controller.updateMine);

// Admin override / overview.
router.get('/', limiter, requireRoles(['admin']), controller.list);
router.get(
  '/:userId',
  limiter,
  requireRoles(['admin']),
  [param('userId').isMongoId().withMessage('Invalid userId')],
  handleValidationErrors,
  controller.getForUser,
);
router.put(
  '/:userId',
  limiter,
  requireRoles(['admin']),
  [param('userId').isMongoId().withMessage('Invalid userId'), ...payloadValidation],
  handleValidationErrors,
  controller.updateForUser,
);

module.exports = router;
