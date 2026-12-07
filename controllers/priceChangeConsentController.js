/**
 * HTTP surface for price-change consent tracking.
 *
 * Admin endpoints (mount: /api/price-change-consents) are guarded by
 * authenticateUser -> requireOrgMembership -> requireAdmin at the router and
 * re-check the validated org context here (zero-trust).
 *
 * Participant endpoints (mount: /api/client-portal/price-changes) rely on
 * authenticateUser only — the participant is resolved from the authenticated
 * account's own client profile, so a client can never read/answer another
 * participant's consents.
 */

const priceChangeConsentService = require('../services/priceChangeConsentService');
const { createLogger } = require('../utils/logger');

const logger = createLogger('PriceChangeConsentController');

function guard(req, res) {
  const organizationId =
    (req.organizationContext && req.organizationContext.organizationId) ||
    (req.user && req.user.organizationId) ||
    null;
  if (!organizationId) {
    res.status(403).json({
      success: false,
      code: 'ORG_REQUIRED',
      message: 'Organization context required',
    });
    return null;
  }
  return String(organizationId);
}

function deny(res, status, code, message) {
  res.status(status).json({ success: false, code, message });
}

// req.user carries no name fields (auth middleware projection), so resolve
// the display name once from the DB for the audit record.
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

// ---------- admin ----------

async function create(req, res) {
  try {
    const organizationId = guard(req, res);
    if (!organizationId) return;
    const actor = await actorFrom(req);
    const campaign = await priceChangeConsentService.createCampaign(
      organizationId,
      req.body || {},
      actor
    );
    res.status(201).json({ success: true, data: campaign });
  } catch (e) {
    const status = e.statusCode || 500;
    if (status >= 500) logger.error('create campaign failed', { error: e.message });
    deny(res, status, status === 400 ? 'VALIDATION_ERROR' : 'CREATE_FAILED', e.message);
  }
}

async function list(req, res) {
  try {
    const organizationId = guard(req, res);
    if (!organizationId) return;
    const limit = Math.min(Number(req.query.limit) || 50, 200);
    const skip = Math.max(Number(req.query.skip) || 0, 0);
    const status = req.query.status ? String(req.query.status) : undefined;
    const result = await priceChangeConsentService.listCampaigns(organizationId, {
      status,
      limit,
      skip,
    });
    res.json({ success: true, data: result });
  } catch (e) {
    const status = e.statusCode || 500;
    if (status >= 500) logger.error('list campaigns failed', { error: e.message });
    deny(res, status, 'LIST_FAILED', e.message);
  }
}

async function detail(req, res) {
  try {
    const organizationId = guard(req, res);
    if (!organizationId) return;
    const data = await priceChangeConsentService.getCampaignDetail(
      organizationId,
      req.params.id
    );
    res.json({ success: true, data });
  } catch (e) {
    const status = e.statusCode || 500;
    if (status >= 500) logger.error('campaign detail failed', { error: e.message });
    deny(res, status, status === 404 ? 'NOT_FOUND' : 'DETAIL_FAILED', e.message);
  }
}

async function send(req, res) {
  try {
    const organizationId = guard(req, res);
    if (!organizationId) return;
    const actor = await actorFrom(req);
    const result = await priceChangeConsentService.sendCampaign(
      organizationId,
      req.params.id,
      actor
    );
    res.json({ success: true, data: result });
  } catch (e) {
    const status = e.statusCode || 500;
    if (status >= 500) logger.error('send campaign failed', { error: e.message });
    deny(res, status, e.statusCode === 409 ? 'CONFLICT' : 'SEND_FAILED', e.message);
  }
}

async function remind(req, res) {
  try {
    const organizationId = guard(req, res);
    if (!organizationId) return;
    const actor = await actorFrom(req);
    const result = await priceChangeConsentService.sendReminders(
      organizationId,
      req.params.id,
      actor
    );
    res.json({ success: true, data: result });
  } catch (e) {
    const status = e.statusCode || 500;
    if (status >= 500) logger.error('remind failed', { error: e.message });
    deny(res, status, e.statusCode === 409 ? 'CONFLICT' : 'REMIND_FAILED', e.message);
  }
}

async function close(req, res) {
  try {
    const organizationId = guard(req, res);
    if (!organizationId) return;
    const actor = await actorFrom(req);
    const campaign = await priceChangeConsentService.closeCampaign(
      organizationId,
      req.params.id,
      actor,
      (req.body || {}).reason
    );
    res.json({ success: true, data: campaign });
  } catch (e) {
    const status = e.statusCode || 500;
    if (status >= 500) logger.error('close campaign failed', { error: e.message });
    deny(res, status, status === 400 ? 'VALIDATION_ERROR' : 'CLOSE_FAILED', e.message);
  }
}

async function recordConsent(req, res) {
  try {
    const organizationId = guard(req, res);
    if (!organizationId) return;
    const actor = await actorFrom(req);
    const body = req.body || {};
    const consent = await priceChangeConsentService.recordConsent(
      organizationId,
      req.params.id,
      body.clientId,
      body,
      actor
    );
    res.json({ success: true, data: consent });
  } catch (e) {
    const status = e.statusCode || 500;
    if (status >= 500)
      logger.error('record consent failed', { error: e.message });
    deny(res, status, status === 400 ? 'VALIDATION_ERROR' : 'RECORD_FAILED', e.message);
  }
}

// ---------- participant (client portal) ----------

async function myPriceChanges(req, res) {
  try {
    const items = await priceChangeConsentService.listMyPriceChanges(req.user);
    res.json({ success: true, data: { items } });
  } catch (e) {
    const status = e.statusCode || 500;
    if (status >= 500) logger.error('my price changes failed', { error: e.message });
    deny(res, status, 'LIST_FAILED', e.message);
  }
}

async function respondMyPriceChange(req, res) {
  try {
    const consent = await priceChangeConsentService.respondMyPriceChange(
      req.user,
      req.params.campaignId,
      (req.body || {}).consent
    );
    res.json({ success: true, data: consent });
  } catch (e) {
    const status = e.statusCode || 500;
    if (status >= 500) logger.error('respond failed', { error: e.message });
    deny(res, status, e.statusCode === 409 ? 'CONFLICT' : 'RESPOND_FAILED', e.message);
  }
}

module.exports = {
  create,
  list,
  detail,
  send,
  remind,
  close,
  recordConsent,
  myPriceChanges,
  respondMyPriceChange,
};