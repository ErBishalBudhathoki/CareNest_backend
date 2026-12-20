const express = require('express');
const rateLimit = require('express-rate-limit');
const { body, param, query } = require('express-validator');
const { handleValidationErrors } = require('../middleware/validation');
const { authenticateUser, requireRoles } = require('../middleware/auth');
const { requireOrgMembership } = require('../middleware/requireOrgMembership');
const controller = require('../controllers/servicePatternController');

const router = express.Router();

const limiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 120,
  message: { success: false, message: 'Too many requests.' },
});

router.use(authenticateUser);
router.use(requireRoles(['admin']));
router.use(requireOrgMembership);

router.get(
  '/',
  limiter,
  [query('clientId').optional().isMongoId().withMessage('Invalid clientId')],
  handleValidationErrors,
  controller.list,
);
router.post(
  '/',
  limiter,
  [body('clientId').isMongoId().withMessage('Valid clientId is required')],
  handleValidationErrors,
  controller.create,
);
router.put('/:id', limiter, [param('id').isMongoId().withMessage('Invalid id')], handleValidationErrors, controller.update);
router.delete('/:id', limiter, [param('id').isMongoId().withMessage('Invalid id')], handleValidationErrors, controller.remove);

module.exports = router;
