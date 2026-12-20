const catchAsync = require('../utils/catchAsync');
const autoScheduleService = require('../services/autoScheduleService');

const orgOf = (req) => req.organizationContext?.organizationId || req.user?.organizationId;
const actorOf = (req) => req.user?.email || '';

const requireOrg = (req, res) => {
  const org = orgOf(req);
  if (!org) {
    res.status(400).json({ success: false, code: 'MISSING_ORGANIZATION', message: 'Organization context is required.' });
    return null;
  }
  return org;
};

const fail = (res, error, fallback = 'Request failed') =>
  res.status(error.statusCode || 500).json({
    success: false,
    code: error.code || 'AUTO_SCHEDULE_ERROR',
    message: error.message || fallback,
  });

const parseDateParam = (value) => {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
};

class AutoScheduleController {
  previewDemand = catchAsync(async (req, res) => {
    const org = orgOf(req);
    if (!org) return res.status(400).json({ success: false, message: 'Organization context is required.' });
    const from = parseDateParam(req.query.from);
    const to = parseDateParam(req.query.to);
    if (!from || !to) return res.status(400).json({ success: false, message: 'from and to are required (YYYY-MM-DD)' });
    try {
      const data = await autoScheduleService.previewDemand({
        organizationId: org,
        from,
        to,
        includeSil: req.query.includeSil !== 'false',
        includeNonSil: req.query.includeNonSil !== 'false',
      });
      res.json({ success: true, data });
    } catch (error) {
      fail(res, error);
    }
  });

  createDraft = catchAsync(async (req, res) => {
    const org = orgOf(req);
    if (!org) return res.status(400).json({ success: false, message: 'Organization context is required.' });
    const { from, to, options } = req.body || {};
    const fromDate = parseDateParam(from);
    const toDate = parseDateParam(to);
    if (!fromDate || !toDate) return res.status(400).json({ success: false, message: 'from and to are required (YYYY-MM-DD)' });
    try {
      const { draft, demand } = await autoScheduleService.createDraft({
        organizationId: org,
        from: fromDate,
        to: toDate,
        options: options || {},
        actor: actorOf(req),
      });
      res.status(201).json({
        success: true,
        message: 'Draft schedule generated',
        data: draft,
        demand: { summary: demand.summary, covered: demand.covered, skipped: demand.skipped },
      });
    } catch (error) {
      fail(res, error);
    }
  });

  listDrafts = catchAsync(async (req, res) => {
    const org = orgOf(req);
    if (!org) return res.status(400).json({ success: false, message: 'Organization context is required.' });
    try {
      const drafts = await autoScheduleService.listDrafts(org, {
        status: req.query.status,
        limit: req.query.limit,
      });
      res.json({ success: true, data: drafts });
    } catch (error) {
      fail(res, error);
    }
  });

  getDraft = catchAsync(async (req, res) => {
    const org = orgOf(req);
    if (!org) return res.status(400).json({ success: false, message: 'Organization context is required.' });
    try {
      const draft = await autoScheduleService.getDraft(org, req.params.id);
      res.json({ success: true, data: draft });
    } catch (error) {
      fail(res, error);
    }
  });

  getSlotCandidates = catchAsync(async (req, res) => {
    const org = orgOf(req);
    if (!org) return res.status(400).json({ success: false, message: 'Organization context is required.' });
    try {
      const data = await autoScheduleService.getCandidatesForSlot(org, req.params.id, req.params.slotId, {
        limit: Number(req.query.limit) || 5,
      });
      res.json({ success: true, data });
    } catch (error) {
      fail(res, error);
    }
  });

  updateSlot = catchAsync(async (req, res) => {
    const org = orgOf(req);
    if (!org) return res.status(400).json({ success: false, message: 'Organization context is required.' });
    try {
      const draft = await autoScheduleService.updateSlot({
        organizationId: org,
        draftId: req.params.id,
        slotId: req.params.slotId,
        employeeEmail: req.body?.employeeEmail ?? null,
        actor: actorOf(req),
      });
      res.json({ success: true, message: 'Draft slot updated', data: draft });
    } catch (error) {
      fail(res, error);
    }
  });

  approveDraft = catchAsync(async (req, res) => {
    const org = orgOf(req);
    if (!org) return res.status(400).json({ success: false, message: 'Organization context is required.' });
    try {
      const result = await autoScheduleService.approveDraft({
        organizationId: org,
        draftId: req.params.id,
        slotIds: Array.isArray(req.body?.slotIds) ? req.body.slotIds : null,
        actor: actorOf(req),
      });
      res.json({
        success: true,
        message: `Approved ${result.approved.length} slot(s)${result.failed.length ? `, ${result.failed.length} failed` : ''}`,
        data: { draft: result.draft, approved: result.approved, failed: result.failed },
      });
    } catch (error) {
      fail(res, error);
    }
  });

  discardDraft = catchAsync(async (req, res) => {
    const org = orgOf(req);
    if (!org) return res.status(400).json({ success: false, message: 'Organization context is required.' });
    try {
      const draft = await autoScheduleService.discardDraft({
        organizationId: org,
        draftId: req.params.id,
        actor: actorOf(req),
      });
      res.json({ success: true, message: 'Draft discarded', data: draft });
    } catch (error) {
      fail(res, error);
    }
  });
}

module.exports = new AutoScheduleController();
