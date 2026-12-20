const catchAsync = require('../utils/catchAsync');
const availabilityService = require('../services/availabilityService');

const orgOf = (req) => req.organizationContext?.organizationId || req.user?.organizationId;
const actorOf = (req) => req.user?.email || '';

const fail = (res, error, fallback = 'Request failed') =>
  res.status(error.statusCode || 500).json({
    success: false,
    code: error.code || 'AVAILABILITY_ERROR',
    message: error.message || fallback,
  });

class AvailabilityController {
  getMine = catchAsync(async (req, res) => {
    const org = orgOf(req);
    if (!org) return res.status(400).json({ success: false, message: 'Organization context is required.' });
    try {
      const data = await availabilityService.getForUser(org, req.user.userId);
      res.json({ success: true, data });
    } catch (error) {
      fail(res, error);
    }
  });

  updateMine = catchAsync(async (req, res) => {
    const org = orgOf(req);
    if (!org) return res.status(400).json({ success: false, message: 'Organization context is required.' });
    try {
      const data = await availabilityService.upsert(org, req.user.userId, req.body || {}, actorOf(req));
      res.json({ success: true, message: 'Availability saved', data });
    } catch (error) {
      fail(res, error);
    }
  });

  list = catchAsync(async (req, res) => {
    const org = orgOf(req);
    if (!org) return res.status(400).json({ success: false, message: 'Organization context is required.' });
    const data = await availabilityService.list(org);
    res.json({ success: true, data });
  });

  getForUser = catchAsync(async (req, res) => {
    const org = orgOf(req);
    if (!org) return res.status(400).json({ success: false, message: 'Organization context is required.' });
    try {
      const data = await availabilityService.getForUser(org, req.params.userId);
      res.json({ success: true, data });
    } catch (error) {
      fail(res, error);
    }
  });

  updateForUser = catchAsync(async (req, res) => {
    const org = orgOf(req);
    if (!org) return res.status(400).json({ success: false, message: 'Organization context is required.' });
    try {
      const data = await availabilityService.upsert(org, req.params.userId, req.body || {}, actorOf(req));
      res.json({ success: true, message: 'Availability saved', data });
    } catch (error) {
      fail(res, error);
    }
  });
}

module.exports = new AvailabilityController();
