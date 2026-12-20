const catchAsync = require('../utils/catchAsync');
const patternService = require('../services/clientServicePatternService');

const orgOf = (req) => req.organizationContext?.organizationId || req.user?.organizationId;
const actorOf = (req) => req.user?.email || '';

const fail = (res, error, fallback = 'Request failed') =>
  res.status(error.statusCode || 500).json({
    success: false,
    code: error.code || 'SERVICE_PATTERN_ERROR',
    message: error.message || fallback,
  });

class ServicePatternController {
  list = catchAsync(async (req, res) => {
    const org = orgOf(req);
    if (!org) return res.status(400).json({ success: false, message: 'Organization context is required.' });
    try {
      const patterns = await patternService.list(org, {
        clientId: req.query.clientId,
        includeInactive: req.query.includeInactive === 'true',
      });
      res.json({ success: true, data: patterns });
    } catch (error) {
      fail(res, error);
    }
  });

  create = catchAsync(async (req, res) => {
    const org = orgOf(req);
    if (!org) return res.status(400).json({ success: false, message: 'Organization context is required.' });
    try {
      const pattern = await patternService.createManual(org, req.body || {}, actorOf(req));
      res.status(201).json({ success: true, message: 'Service expectation added', data: pattern });
    } catch (error) {
      fail(res, error);
    }
  });

  update = catchAsync(async (req, res) => {
    const org = orgOf(req);
    if (!org) return res.status(400).json({ success: false, message: 'Organization context is required.' });
    try {
      const pattern = await patternService.update(org, req.params.id, req.body || {}, actorOf(req));
      res.json({ success: true, message: 'Service expectation updated', data: pattern });
    } catch (error) {
      fail(res, error);
    }
  });

  remove = catchAsync(async (req, res) => {
    const org = orgOf(req);
    if (!org) return res.status(400).json({ success: false, message: 'Organization context is required.' });
    try {
      const pattern = await patternService.remove(org, req.params.id, actorOf(req));
      res.json({ success: true, message: 'Service expectation removed', data: pattern });
    } catch (error) {
      fail(res, error);
    }
  });
}

module.exports = new ServicePatternController();
