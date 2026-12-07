/**
 * PayrollAdjustmentController — admin surface for org-scoped bulk pay
 * adjustments (audit trail: who/when/why/what) and cost-model benchmarking.
 *
 * Security posture (mirrors advancedPayrollController):
 *  - organizationId resolved from req.organizationContext (set by
 *    requireOrgMembership) or the caller's own org; 403 when unresolved.
 *  - admin/owner role required for every endpoint (payroll is sensitive).
 *  - every service call is organizationId-scoped; cross-org ids 404.
 */

const payrollAdjustmentService = require('../services/payrollAdjustmentService');
const payrollBenchmarkService = require('../services/payrollBenchmarkService');
const { createLogger } = require('../utils/logger');

const logger = createLogger('PayrollAdjustmentController');

function resolveOrganizationId(req) {
  return (
    (req.organizationContext && req.organizationContext.organizationId) ||
    (req.user && req.user.organizationId) ||
    null
  );
}

function isAdmin(caller = {}) {
  const roles = Array.isArray(caller.roles)
    ? caller.roles.map((r) => String(r || '').toLowerCase().trim())
    : [];
  if (roles.includes('admin') || roles.includes('owner')) return true;
  return (
    typeof caller.role === 'string' &&
    ['admin', 'owner'].includes(caller.role.toLowerCase().trim())
  );
}

// req.user carries no name fields (the auth middleware projects a minimal
// object), so resolve the display name once from the DB — these are
// low-frequency admin writes, so the extra query is negligible. Audit must
// never fail because of a name lookup, hence the try/catch.
async function actorFrom(req) {
  const u = req.user || {};
  const userId = u.userId || u._id;
  let name = u.name || u.displayName || null;
  if (!name && userId) {
    try {
      const doc = await require('../models/User')
        .findById(userId)
        .select('firstName lastName name displayName')
        .lean();
      if (doc) {
        name =
          doc.name ||
          doc.displayName ||
          [doc.firstName, doc.lastName].filter(Boolean).join(' ').trim() ||
          null;
      }
    } catch {
      // leave name null
    }
  }
  return {
    userId: String(userId || ''),
    email: u.email || null,
    name,
  };
}

function deny(res, status, code, message) {
  return res.status(status).json({ success: false, code, message });
}

function guard(req, res) {
  const organizationId = resolveOrganizationId(req);
  if (!organizationId) {
    deny(res, 403, 'ORG_REQUIRED', 'Organization context is required');
    return null;
  }
  if (!isAdmin(req.user)) {
    deny(res, 403, 'ADMIN_REQUIRED', 'Payroll adjustments are an admin-only surface');
    return null;
  }
  return organizationId;
}

class PayrollAdjustmentController {
  async list(req, res) {
    try {
      const organizationId = guard(req, res);
      if (!organizationId) return;
      const { items, total } = await payrollAdjustmentService.list(organizationId, {
        status: req.query.status,
        limit: req.query.limit,
        skip: req.query.skip,
      });
      res.json({ success: true, data: { items, total } });
    } catch (e) {
      logger.error('list adjustments failed', { error: e.message });
      deny(res, 500, 'LIST_FAILED', 'Could not list adjustments');
    }
  }

  async get(req, res) {
    try {
      const organizationId = guard(req, res);
      if (!organizationId) return;
      const adjustment = await payrollAdjustmentService.getById(organizationId, req.params.id);
      if (!adjustment) return deny(res, 404, 'NOT_FOUND', 'Adjustment not found');
      res.json({ success: true, data: adjustment });
    } catch (e) {
      logger.error('get adjustment failed', { error: e.message });
      deny(res, 500, 'GET_FAILED', 'Could not load adjustment');
    }
  }

  async preview(req, res) {
    try {
      const organizationId = guard(req, res);
      if (!organizationId) return;
      const { percentRaise, scope } = req.body || {};
      const data = await payrollAdjustmentService.preview(organizationId, {
        percentRaise,
        scope,
      });
      res.json({ success: true, data: { count: data.length, employees: data } });
    } catch (e) {
      const status = e.statusCode || 500;
      if (status >= 500) logger.error('preview failed', { error: e.message });
      deny(res, status, status === 400 ? 'VALIDATION_ERROR' : 'PREVIEW_FAILED', e.message);
    }
  }

  async create(req, res) {
    try {
      const organizationId = guard(req, res);
      if (!organizationId) return;
      const adjustment = await payrollAdjustmentService.create(
        organizationId,
        req.body || {},
        await actorFrom(req)
      );
      res.status(201).json({ success: true, data: adjustment });
    } catch (e) {
      const status = e.statusCode || 500;
      if (status >= 500) logger.error('create adjustment failed', { error: e.message });
      deny(res, status, status === 400 ? 'VALIDATION_ERROR' : 'CREATE_FAILED', e.message);
    }
  }

  async apply(req, res) {
    try {
      const organizationId = guard(req, res);
      if (!organizationId) return;
      const result = await payrollAdjustmentService.apply(
        organizationId,
        req.params.id,
        await actorFrom(req)
      );
      res.json({
        success: true,
        data: {
          adjustmentId: String(result.adjustment._id),
          status: result.adjustment.status,
          appliedCount: result.appliedCount,
          skipped: result.skipped,
          effectiveDate: result.adjustment.effectiveDate,
        },
      });
    } catch (e) {
      const status = e.statusCode || 500;
      if (status >= 500) {
        logger.error('apply adjustment failed', {
          adjustmentId: req.params.id,
          error: e.message,
          details: e.details,
        });
      }
      deny(
        res,
        status >= 500 ? 500 : status,
        status === 404 ? 'NOT_FOUND' : status === 409 ? 'CONFLICT' : 'APPLY_FAILED',
        e.message
      );
    }
  }

  async revert(req, res) {
    try {
      const organizationId = guard(req, res);
      if (!organizationId) return;
      const adjustment = await payrollAdjustmentService.revert(
        organizationId,
        req.params.id,
        await actorFrom(req),
        (req.body || {}).reason
      );
      res.json({ success: true, data: adjustment });
    } catch (e) {
      const status = e.statusCode || 500;
      if (status >= 500) {
        logger.error('revert adjustment failed', {
          adjustmentId: req.params.id,
          error: e.message,
        });
      }
      deny(
        res,
        status >= 500 ? 500 : status,
        status === 404 ? 'NOT_FOUND' : status === 409 ? 'CONFLICT' : 'REVERT_FAILED',
        e.message
      );
    }
  }

  async benchmarkSummary(req, res) {
    try {
      const organizationId = guard(req, res);
      if (!organizationId) return;
      const data = await payrollBenchmarkService.orgBenchmarkSummary(organizationId, {
        supportItemNumber: req.query.supportItemNumber,
      });
      res.json({ success: true, data });
    } catch (e) {
      logger.error('benchmark summary failed', { error: e.message });
      deny(res, 500, 'BENCHMARK_FAILED', 'Could not build benchmark summary');
    }
  }

  async benchmarkEmployee(req, res) {
    try {
      const organizationId = guard(req, res);
      if (!organizationId) return;
      const user = await require('../models/User').findOne({
        _id: req.params.employeeId,
        organizationId, // org-scoped: cross-org ids 404
      });
      if (!user) return deny(res, 404, 'NOT_FOUND', 'Employee not found');
      const data = await payrollBenchmarkService.benchmarkEmployee(user, {
        supportItemNumber: req.query.supportItemNumber,
      });
      res.json({ success: true, data });
    } catch (e) {
      logger.error('benchmark employee failed', { error: e.message });
      deny(res, 500, 'BENCHMARK_FAILED', 'Could not benchmark employee');
    }
  }
}

module.exports = new PayrollAdjustmentController();
