const express = require('express');
const rateLimit = require('express-rate-limit');
const { body, param, query } = require('express-validator');
const { handleValidationErrors } = require('../middleware/validation');
const { authenticateUser, requireRoles } = require('../middleware/auth');
const { requireOrgMembership } = require('../middleware/requireOrgMembership');
const controller = require('../controllers/autoScheduleController');

const router = express.Router();

const readLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 120,
  message: { success: false, message: 'Too many scheduling requests.' },
});
const writeLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 40,
  message: { success: false, message: 'Too many scheduling changes.' },
});

const mongoId = (field, location = param) =>
  location(field).isMongoId().withMessage(`Invalid ${field}`);

router.use(authenticateUser);
router.use(requireRoles(['admin']));
router.use(requireOrgMembership);

router.get(
  '/demand',
  readLimiter,
  [query('from').isISO8601().withMessage('from must be an ISO date'), query('to').isISO8601().withMessage('to must be an ISO date')],
  handleValidationErrors,
  controller.previewDemand,
);

router.post(
  '/drafts',
  writeLimiter,
  [
    body('from').isISO8601().withMessage('from must be an ISO date'),
    body('to').isISO8601().withMessage('to must be an ISO date'),
    body('options').optional().isObject().withMessage('options must be an object'),
  ],
  handleValidationErrors,
  controller.createDraft,
);

router.get('/drafts', readLimiter, controller.listDrafts);
router.get('/drafts/:id', readLimiter, [mongoId('id')], handleValidationErrors, controller.getDraft);
router.get(
  '/drafts/:id/slots/:slotId/candidates',
  readLimiter,
  [mongoId('id'), param('slotId').isString().isLength({ min: 1, max: 64 })],
  handleValidationErrors,
  controller.getSlotCandidates,
);
router.put(
  '/drafts/:id/slots/:slotId',
  writeLimiter,
  [
    mongoId('id'),
    param('slotId').isString().isLength({ min: 1, max: 64 }),
    body('employeeEmail').optional({ nullable: true }).isString().trim().isLength({ max: 254 }),
  ],
  handleValidationErrors,
  controller.updateSlot,
);
router.post(
  '/drafts/:id/approve',
  writeLimiter,
  [mongoId('id'), body('slotIds').optional().isArray()],
  handleValidationErrors,
  controller.approveDraft,
);
router.post('/drafts/:id/discard', writeLimiter, [mongoId('id')], handleValidationErrors, controller.discardDraft);

module.exports = router;
