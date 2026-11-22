const requestService = require('../services/requestService');
const logger = require('../config/logger');
const catchAsync = require('../utils/catchAsync');

class RequestController {
  createRequest = catchAsync(async (req, res) => {
    const { organizationId, userId, type, details, userEmail } = req.body;

    if (!organizationId || !userId || !type || !details) {
      return res.status(400).json({
        success: false,
        message: 'Missing required fields'
      });
    }

    const request = await requestService.createRequest(req.body, userEmail);
    res.status(201).json({
      success: true,
      data: request
    });
  });

  getRequests = catchAsync(async (req, res) => {
    const { organizationId } = req.params;
    const filters = { ...req.query };

    // Non-elevated users can only see their own requests.
    const userRoles = Array.isArray(req.user?.roles)
      ? req.user.roles
      : (req.user?.role ? [req.user.role] : []);
    const isElevated = userRoles.some((r) =>
      ['admin', 'superadmin', 'owner', 'manager'].includes(String(r).toLowerCase())
    );
    if (!isElevated) {
      filters.userId = String(req.user?.userId || req.user?.id || req.user?._id || req.user?.email || '');
    }

    const requests = await requestService.getRequests(organizationId, filters);
    res.status(200).json({
      success: true,
      data: requests
    });
  });

  updateRequestStatus = catchAsync(async (req, res) => {
    const { requestId } = req.params;
    const { status, userEmail, reason } = req.body;
    const request = await requestService.updateRequestStatus(requestId, status, userEmail, reason);
    res.status(200).json({
      success: true,
      data: request
    });
  });

  claimRequest = catchAsync(async (req, res) => {
    const { requestId } = req.params;
    const { claimantId, claimantName, userEmail } = req.body;

    if (!claimantId || !claimantName || !userEmail) {
      return res.status(400).json({
        success: false,
        message: 'Missing required fields'
      });
    }

    const request = await requestService.claimRequest(requestId, claimantId, claimantName, userEmail);
    res.status(200).json({
      success: true,
      data: request
    });
  });

  getLeaveForecast = catchAsync(async (req, res) => {
    const { userEmail } = req.params;
    const { targetDate } = req.query;
    
    if (!userEmail || !targetDate) {
      return res.status(400).json({
        success: false,
        message: 'Missing userEmail or targetDate'
      });
    }

    const forecast = await requestService.getLeaveForecast(userEmail, targetDate);
    res.status(200).json({
      success: true,
      data: forecast
    });
  });

  calculateLeaveHours = catchAsync(async (req, res) => {
    const { startDate, endDate, organizationId, dailyHours } = req.body;

    if (!startDate || !endDate) {
      return res.status(400).json({
        success: false,
        message: 'Missing start or end date'
      });
    }

    const result = await requestService.calculateLeaveHours(startDate, endDate, organizationId, dailyHours);
    res.status(200).json({
      success: true,
      data: result
    });
  });
}

module.exports = new RequestController();
