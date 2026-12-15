const express = require('express');
const router = express.Router();
const rateLimit = require('express-rate-limit');
const { body, param, query, validationResult } = require('express-validator');
const { upload } = require('../config/storage');
const silController = require('../controllers/silController');
const { authenticateUser, requireRoles } = require('../middleware/auth');
const { requireOrgMembership } = require('../middleware/requireOrgMembership');
const { requireEntitlement } = require('../middleware/billing/requireEntitlement');

const silReadLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 300,
  message: { success: false, code: 'RATE_LIMIT_EXCEEDED', message: 'Too many SIL read requests.' },
});
const silWriteLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 120,
  message: { success: false, code: 'RATE_LIMIT_EXCEEDED', message: 'Too many SIL write requests.' },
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

const mongoId = (name, location = param) =>
  location(name).isMongoId().withMessage(`Invalid ${name}`);

// SIL management is an admin surface: the dashboard, roster builder and
// quoting screens only exist on the Admin dashboard. The role check is
// enforced here (not just in navigation) so a non-admin token cannot reach
// properties, ratios, rosters, quotes or rosters-of-care directly.
router.use(authenticateUser);
router.use(requireRoles(['admin']));
// Resolve and validate the active organisation (x-organization-id header when
// a multi-org admin has switched orgs, otherwise the user's active org).
router.use(requireOrgMembership);
router.use(requireEntitlement('sil'));

// ---- Properties ----
router.get('/properties', silReadLimiter, silController.listProperties);
router.post(
  '/properties',
  silWriteLimiter,
  [body('name').trim().isLength({ min: 1, max: 160 }).withMessage('name is required')],
  handleValidationErrors,
  silController.createProperty,
);
router.get('/properties/:id/vacancies', silReadLimiter, mongoId('id'), handleValidationErrors, silController.getVacancies);
router.get('/properties/:id', silReadLimiter, mongoId('id'), handleValidationErrors, silController.getProperty);
router.put('/properties/:id', silWriteLimiter, mongoId('id'), handleValidationErrors, silController.updateProperty);
router.delete('/properties/:id', silWriteLimiter, mongoId('id'), handleValidationErrors, silController.deleteProperty);

// ---- Occupancy ----
router.get('/occupancy', silReadLimiter, silController.listOccupancy);
router.post(
  '/occupancy',
  silWriteLimiter,
  [
    mongoId('propertyId', body),
    mongoId('clientId', body),
    body('roomId').trim().isLength({ min: 1 }).withMessage('roomId is required'),
  ],
  handleValidationErrors,
  silController.createOccupancy,
);
router.put('/occupancy/:id', silWriteLimiter, mongoId('id'), handleValidationErrors, silController.endOccupancy);

// ---- Absences (Milestone 2.1) ----
router.post(
  '/occupancy/:id/absences',
  silWriteLimiter,
  [
    mongoId('id'),
    body('startDate').isISO8601().withMessage('startDate must be a valid ISO 8601 date'),
    body('endDate')
      .optional()
      .isISO8601()
      .withMessage('endDate must be a valid ISO 8601 date'),
    body('reason')
      .optional()
      .isIn(['hospital', 'family_leave', 'holiday', 'transition', 'other'])
      .withMessage('reason must be one of hospital, family_leave, holiday, transition, other'),
    body('notes')
      .optional()
      .trim()
      .isLength({ max: 500 })
      .withMessage('notes must be at most 500 characters'),
    body('maxClaimableDays')
      .optional()
      .isInt({ min: 1, max: 365 })
      .withMessage('maxClaimableDays must be an integer between 1 and 365'),
  ],
  handleValidationErrors,
  silController.recordAbsence,
);
router.put(
  '/occupancy/:id/absences/:absenceId',
  silWriteLimiter,
  [
    mongoId('id'),
    mongoId('absenceId'),
    body('endDate')
      .optional()
      .isISO8601()
      .withMessage('endDate must be a valid ISO 8601 date'),
  ],
  handleValidationErrors,
  silController.endOccupancyAbsence,
);
router.get(
  '/absences',
  silReadLimiter,
  [
    query('occupancyId').optional().isMongoId().withMessage('Invalid occupancyId'),
    query('clientId').optional().isMongoId().withMessage('Invalid clientId'),
    query('propertyId').optional().isMongoId().withMessage('Invalid propertyId'),
  ],
  handleValidationErrors,
  silController.listAbsences,
);

// ---- Ratio rules ----
router.get('/ratio-rules', silReadLimiter, silController.listRatioRules);
router.post(
  '/ratio-rules',
  silWriteLimiter,
  [body('name').trim().isLength({ min: 1 }).withMessage('name is required')],
  handleValidationErrors,
  silController.createRatioRule,
);
router.put('/ratio-rules/:id', silWriteLimiter, mongoId('id'), handleValidationErrors, silController.updateRatioRule);
router.delete('/ratio-rules/:id', silWriteLimiter, mongoId('id'), handleValidationErrors, silController.deleteRatioRule);

// ---- Rosters ----
router.get(
  '/rosters',
  silReadLimiter,
  [mongoId('propertyId', query), query('weekStarting').notEmpty().withMessage('weekStarting is required')],
  handleValidationErrors,
  silController.getRoster,
);
router.post(
  '/rosters',
  silWriteLimiter,
  [mongoId('propertyId', body), body('weekStarting').notEmpty().withMessage('weekStarting is required')],
  handleValidationErrors,
  silController.buildRoster,
);
router.put('/rosters/:id', silWriteLimiter, mongoId('id'), handleValidationErrors, silController.updateRoster);
router.put(
  '/rosters/:id/staff',
  silWriteLimiter,
  mongoId('id'),
  body('shiftId').notEmpty().withMessage('shiftId is required'),
  body('employeeEmail').isEmail().withMessage('employeeEmail must be a valid email'),
  handleValidationErrors,
  silController.staffRosterEntry,
);
router.post('/rosters/:id/publish', silWriteLimiter, mongoId('id'), handleValidationErrors, silController.publishRoster);
router.get('/rosters/:id/compliance', silReadLimiter, mongoId('id'), handleValidationErrors, silController.getRosterCompliance);

// ---- Quotes ----
router.get('/quotes', silReadLimiter, silController.listQuotes);
router.post(
  '/quotes',
  silWriteLimiter,
  [mongoId('clientId', body), body('lines').isArray({ min: 1 }).withMessage('lines are required')],
  handleValidationErrors,
  silController.createQuote,
);
router.get('/quotes/:id', silReadLimiter, mongoId('id'), handleValidationErrors, silController.getQuote);
router.put('/quotes/:id', silWriteLimiter, mongoId('id'), handleValidationErrors, silController.updateQuote);
router.post('/quotes/:id/send', silWriteLimiter, mongoId('id'), handleValidationErrors, silController.sendQuote);
router.post('/quotes/:id/accept', silWriteLimiter, mongoId('id'), handleValidationErrors, silController.acceptQuote);
router.post(
  '/quotes/:id/email-client',
  silWriteLimiter,
  mongoId('id'),
  handleValidationErrors,
  silController.emailQuoteToClient,
);
router.post('/quotes/:id/decline', silWriteLimiter, mongoId('id'), handleValidationErrors, silController.declineQuote);
router.post('/quotes/:id/convert', silWriteLimiter, mongoId('id'), handleValidationErrors, silController.convertQuote);

// ---- Rosters of care ----
router.get('/rosters-of-care', silReadLimiter, silController.listRostersOfCare);
router.get('/rosters-of-care/:id', silReadLimiter, mongoId('id'), handleValidationErrors, silController.getRosterOfCare);
router.put('/rosters-of-care/:id', silWriteLimiter, mongoId('id'), handleValidationErrors, silController.updateRosterOfCare);
router.post('/rosters-of-care/:id/review', silWriteLimiter, mongoId('id'), handleValidationErrors, silController.reviewRosterOfCare);
router.post('/rosters-of-care/:id/materialize-shifts', silWriteLimiter, mongoId('id'), handleValidationErrors, silController.materializeRosterOfCareShifts);
router.post(
  '/rosters-of-care/:id/invoice',
  silWriteLimiter,
  [
    mongoId('id'),
    body('from').notEmpty().withMessage('from is required'),
    body('to').notEmpty().withMessage('to is required'),
  ],
  handleValidationErrors,
  silController.generateRosterOfCareInvoice,
);
// Milestone 7.3: Plan Manager / Recipient automated invoice dispatch
router.post(
  '/invoices/:id/dispatch',
  silWriteLimiter,
  mongoId('id'),
  handleValidationErrors,
  silController.dispatchInvoice,
);

// ---- Service Agreements (Milestone 4.2 Consent Gate) ----
router.get('/service-agreements', silReadLimiter, silController.listServiceAgreements);
router.post(
  '/service-agreements',
  silWriteLimiter,
  [
    mongoId('clientId', body),
    body('effectiveFrom')
      .optional({ nullable: true, checkFalsy: true })
      .isISO8601()
      .withMessage('effectiveFrom must be a valid ISO 8601 date'),
    body('effectiveTo')
      .optional({ nullable: true, checkFalsy: true })
      .isISO8601()
      .withMessage('effectiveTo must be a valid ISO 8601 date'),
  ],
  handleValidationErrors,
  silController.createServiceAgreement,
);
// Custom agreement helpers (resolved #4). Static paths must precede `/:id`.
router.get(
  '/service-agreements/clauses',
  silReadLimiter,
  [query('clientId').optional().isMongoId().withMessage('Invalid clientId')],
  handleValidationErrors,
  silController.getAgreementClauseStarter,
);
router.post(
  '/service-agreements/preview',
  silReadLimiter,
  [
    body('clientId')
      .optional({ nullable: true, checkFalsy: true })
      .isMongoId()
      .withMessage('Invalid clientId'),
    body('lines').optional().isArray().withMessage('lines must be an array'),
  ],
  handleValidationErrors,
  silController.previewAgreementCalculation,
);
router.post(
  '/service-agreements/upload-pdf',
  silWriteLimiter,
  (req, res, next) => {
    req.uploadFolder = 'agreements';
    next();
  },
  upload.single('file'),
  silController.uploadServiceAgreementPdf,
);
router.get(
  '/service-agreements/clause-library',
  silReadLimiter,
  [query('state').optional().isString().withMessage('state must be a string')],
  handleValidationErrors,
  silController.listServiceAgreementClauses,
);
router.post(
  '/service-agreements/clause-library',
  silWriteLimiter,
  [
    body('title').trim().isLength({ min: 1 }).withMessage('title is required'),
    body('body').trim().isLength({ min: 1 }).withMessage('body is required'),
  ],
  handleValidationErrors,
  silController.createServiceAgreementClause,
);
router.post(
  '/service-agreements/clause-library/import-starter',
  silWriteLimiter,
  [body('state').optional().isString().withMessage('state must be a string')],
  handleValidationErrors,
  silController.importServiceAgreementClauseStarter,
);
router.put(
  '/service-agreements/clause-library/:clauseId',
  silWriteLimiter,
  mongoId('clauseId'),
  handleValidationErrors,
  silController.updateServiceAgreementClause,
);
router.delete(
  '/service-agreements/clause-library/:clauseId',
  silWriteLimiter,
  mongoId('clauseId'),
  handleValidationErrors,
  silController.deleteServiceAgreementClause,
);
router.get(
  '/service-agreements/check/:clientId',
  silReadLimiter,
  mongoId('clientId'),
  handleValidationErrors,
  silController.checkServiceAgreement,
);
router.get(
  '/service-agreements/:id',
  silReadLimiter,
  mongoId('id'),
  handleValidationErrors,
  silController.getServiceAgreement,
);
router.put(
  '/service-agreements/:id',
  silWriteLimiter,
  mongoId('id'),
  handleValidationErrors,
  silController.updateServiceAgreement,
);
router.post(
  '/service-agreements/:id/sign',
  silWriteLimiter,
  mongoId('id'),
  handleValidationErrors,
  silController.signServiceAgreement,
);
router.post(
  '/service-agreements/:id/external-sign',
  silWriteLimiter,
  mongoId('id'),
  handleValidationErrors,
  silController.markServiceAgreementExternallySigned,
);
router.post(
  '/service-agreements/:id/send-for-signature',
  silWriteLimiter,
  mongoId('id'),
  handleValidationErrors,
  silController.sendServiceAgreementForSignature,
);

module.exports = router;
