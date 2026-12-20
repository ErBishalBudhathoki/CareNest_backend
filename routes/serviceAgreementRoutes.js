const express = require('express');
const rateLimit = require('express-rate-limit');
const { body, param, query } = require('express-validator');
const { handleValidationErrors } = require('../middleware/validation');
const { authenticateUser, requireRoles } = require('../middleware/auth');
const { requireOrgMembership } = require('../middleware/requireOrgMembership');
const catchAsync = require('../utils/catchAsync');
const serviceAgreementService = require('../services/serviceAgreementService');

const router = express.Router();

const limiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 100,
  message: { success: false, message: 'Too many agreement requests.' },
});

const orgOf = (req) => req.organizationContext?.organizationId || req.user?.organizationId;
const actorOf = (req) => req.user?.email || '';

const requireOrg = (req, res) => {
  const org = orgOf(req);
  if (!org) {
    res.status(400).json({ success: false, message: 'Organization context is required.' });
    return null;
  }
  return org;
};

const handleError = (res, error) =>
  res.status(error.statusCode || 500).json({
    success: false,
    code: error.code || 'SERVICE_AGREEMENT_ERROR',
    message: error.message || 'Request failed',
  });

router.use(authenticateUser);
router.use(requireRoles(['admin']));
router.use(requireOrgMembership);

router.get(
  '/',
  limiter,
  [
    query('clientId').optional().isMongoId().withMessage('Invalid clientId'),
    query('status').optional().isString(),
    query('agreementType').optional().isString(),
  ],
  handleValidationErrors,
  catchAsync(async (req, res) => {
    const org = requireOrg(req, res);
    if (!org) return;
    const agreements = await serviceAgreementService.list(org, {
      clientId: req.query.clientId,
      status: req.query.status,
      agreementType: req.query.agreementType,
    });
    res.json({ success: true, data: agreements });
  }),
);

router.post(
  '/',
  limiter,
  [body('clientId').isMongoId().withMessage('Valid clientId is required')],
  handleValidationErrors,
  catchAsync(async (req, res) => {
    const org = requireOrg(req, res);
    if (!org) return;
    try {
      const agreement = await serviceAgreementService.create(org, req.body || {}, actorOf(req));
      res.status(201).json({ success: true, message: 'Service agreement created.', data: agreement });
    } catch (error) {
      handleError(res, error);
    }
  }),
);

router.get(
  '/:id',
  limiter,
  [param('id').isMongoId().withMessage('Invalid id')],
  handleValidationErrors,
  catchAsync(async (req, res) => {
    const org = requireOrg(req, res);
    if (!org) return;
    const agreement = await serviceAgreementService.get(org, req.params.id);
    if (!agreement) return res.status(404).json({ success: false, message: 'Service agreement not found.' });
    res.json({ success: true, data: agreement });
  }),
);

router.put(
  '/:id',
  limiter,
  [param('id').isMongoId().withMessage('Invalid id')],
  handleValidationErrors,
  catchAsync(async (req, res) => {
    const org = requireOrg(req, res);
    if (!org) return;
    try {
      const agreement = await serviceAgreementService.update(org, req.params.id, req.body || {}, actorOf(req));
      if (!agreement) return res.status(404).json({ success: false, message: 'Service agreement not found.' });
      res.json({ success: true, message: 'Service agreement updated.', data: agreement });
    } catch (error) {
      handleError(res, error);
    }
  }),
);

router.post(
  '/:id/sign',
  limiter,
  [param('id').isMongoId().withMessage('Invalid id')],
  handleValidationErrors,
  catchAsync(async (req, res) => {
    const org = requireOrg(req, res);
    if (!org) return;
    const agreement = await serviceAgreementService.sign(org, req.params.id, req.body || {}, actorOf(req));
    if (!agreement) return res.status(404).json({ success: false, message: 'Service agreement not found.' });
    res.json({ success: true, message: 'Service agreement signed.', data: agreement });
  }),
);

router.post(
  '/:id/mark-externally-signed',
  limiter,
  [param('id').isMongoId().withMessage('Invalid id')],
  handleValidationErrors,
  catchAsync(async (req, res) => {
    const org = requireOrg(req, res);
    if (!org) return;
    try {
      const agreement = await serviceAgreementService.markExternallySigned(org, req.params.id, req.body || {}, actorOf(req));
      if (!agreement) return res.status(404).json({ success: false, message: 'Service agreement not found.' });
      res.json({ success: true, message: 'Service agreement marked signed.', data: agreement });
    } catch (error) {
      handleError(res, error);
    }
  }),
);

module.exports = router;
