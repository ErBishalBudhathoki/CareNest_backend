const payslipService = require('../services/payslipService');
const logger = require('../config/logger');

const ADMIN_ROLES = ['admin', 'owner', 'superadmin'];

function isAdmin(user) {
  const roles = Array.isArray(user?.roles) && user.roles.length
    ? user.roles
    : user?.role
      ? [user.role]
      : [];
  return roles.some((role) => ADMIN_ROLES.includes(String(role).toLowerCase().trim()));
}

function resolveOrganizationId(req) {
  return (
    req.organizationContext?.organizationId ||
    req.user?.organizationId ||
    req.headers?.['x-organization-id'] ||
    req.query?.organizationId ||
    null
  );
}

class PayslipController {
  generate = async (req, res) => {
    try {
      const organizationId = resolveOrganizationId(req);
      if (!organizationId) {
        return res.status(400).json({
          success: false,
          code: 'ORGANIZATION_REQUIRED',
          message: 'User does not belong to an organization',
        });
      }
      const { startDate, endDate, payFrequency, payDate, employeeEmails } = req.body || {};
      const result = await payslipService.generatePayslips({
        organizationId,
        startDate,
        endDate,
        payFrequency,
        payDate,
        employeeEmails: Array.isArray(employeeEmails) ? employeeEmails : null,
        actor: req.user?.email || req.user?.userId || 'system',
      });
      if (!result.success) {
        const clientError = ['INVALID_PERIOD', 'ORGANIZATION_REQUIRED'].includes(result.errorCode);
        return res.status(clientError ? 400 : 500).json({
          success: false,
          code: result.errorCode,
          message: result.error,
        });
      }
      logger.business('Payslips generated', {
        event: 'payslips_generated',
        organizationId,
        periodKey: result.period?.periodKey,
        payslipsGenerated: result.summary?.payslipsGenerated || 0,
        userEmail: req.user?.email,
      });
      return res.status(200).json({
        success: true,
        code: 'PAYSLIPS_GENERATED',
        data: result,
      });
    } catch (error) {
      return res.status(500).json({ success: false, message: error.message });
    }
  };

  list = async (req, res) => {
    try {
      const organizationId = resolveOrganizationId(req);
      if (!organizationId) {
        return res.status(400).json({
          success: false,
          code: 'ORGANIZATION_REQUIRED',
          message: 'User does not belong to an organization',
        });
      }
      const admin = isAdmin(req.user);
      const { from, to, status } = req.query || {};
      const filters = { organizationId, from, to, status: status || null };
      if (admin) {
        if (req.query?.employeeEmail) filters.employeeEmail = req.query.employeeEmail;
        if (req.query?.employeeId) filters.employeeId = req.query.employeeId;
      } else {
        // Employees only ever see their own payslips, regardless of query params.
        filters.employeeEmail = req.user?.email || '__none__';
      }
      const result = await payslipService.listPayslips(filters);
      if (!result.success) {
        return res.status(500).json({ success: false, code: result.errorCode, message: result.error });
      }
      return res.status(200).json({
        success: true,
        code: 'PAYSLIPS_LISTED',
        data: { payslips: result.payslips },
      });
    } catch (error) {
      return res.status(500).json({ success: false, message: error.message });
    }
  };

  get = async (req, res) => {
    try {
      const organizationId = resolveOrganizationId(req);
      if (!organizationId) {
        return res.status(400).json({
          success: false,
          code: 'ORGANIZATION_REQUIRED',
          message: 'User does not belong to an organization',
        });
      }
      const requester = {
        userId: req.user?.userId || req.user?._id,
        email: req.user?.email,
        roles: Array.isArray(req.user?.roles) && req.user.roles.length
          ? req.user.roles
          : req.user?.role
            ? [req.user.role]
            : [],
      };
      const result = await payslipService.getPayslip({
        organizationId,
        payslipId: req.params.id,
        requester,
      });
      if (result.notFound) {
        return res.status(404).json({ success: false, code: 'NOT_FOUND', message: 'Payslip not found.' });
      }
      if (result.forbidden) {
        return res.status(403).json({
          success: false,
          code: 'FORBIDDEN',
          message: 'You are not authorized to view this payslip.',
        });
      }
      if (!result.success) {
        return res.status(500).json({ success: false, code: result.errorCode, message: result.error });
      }
      return res.status(200).json({
        success: true,
        code: 'PAYSLIP_FETCHED',
        data: { payslip: result.payslip },
      });
    } catch (error) {
      return res.status(500).json({ success: false, message: error.message });
    }
  };
}

module.exports = new PayslipController();
