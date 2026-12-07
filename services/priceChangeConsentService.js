/**
 * Org-scoped price-change consent tracking (NDIA: participants must agree to
 * price changes before new prices apply to their supports).
 *
 * Two capture streams, both first-class:
 *   1. in_app  — participants with an app account get an in-app Notification
 *                (+ FCM push when a token exists) and answer in the client
 *                portal; responses carry method=in_app.
 *   2. admin_recorded — consent given offline (paper/email/phone) is recorded
 *                by an admin with a REQUIRED evidence note and their actor
 *                identity, so every record shows who/when/why.
 *
 * HARD ORG SCOPING: every repository call filters by organizationId. A
 * caller from org B can never create, send, close, list, or record consent
 * against an org A campaign (findOne returns null -> 404).
 */

const mongoose = require('mongoose');
const Client = require('../models/Client');
const User = require('../models/User');
const Notification = require('../models/Notification');
const PriceChangeCampaign = require('../models/PriceChangeCampaign');
const PriceChangeConsent = require('../models/PriceChangeConsent');
const clientPortalService = require('./clientPortalService');
const { createLogger } = require('../utils/logger');

// `config/firebase` exports a wrapper object — the sender lives on the
// singleton (firebase-admin v12 removed admin.messaging()).
const firebaseModule = require('../config/firebase');
const firebaseConfig = firebaseModule.firebaseConfig || firebaseModule;

const logger = createLogger('PriceChangeConsentService');

const CONSENT_RESPONSES = ['consented', 'declined', 'no_response'];
const METHODS = ['in_app', 'admin_recorded', 'email', 'phone', 'paper'];
const SOURCES = ['ndis_price_update', 'business_decision', 'other'];

function httpError(status, message) {
  const e = new Error(message);
  e.statusCode = status;
  return e;
}

function clientDisplayName(client) {
  if (!client) return null;
  const name = [client.clientFirstName, client.clientLastName]
    .filter(Boolean)
    .join(' ')
    .trim();
  return name || null;
}

/** Explicit ids win; otherwise freeze "all active clients" at create time. */
async function resolveAffectedClients(organizationId, explicitIds) {
  if (Array.isArray(explicitIds) && explicitIds.length > 0) {
    const clients = await Client.find({
      _id: { $in: explicitIds.map(String) },
      organizationId,
      isActive: true,
    })
      .select('_id')
      .lean();
    return clients.map((c) => String(c._id));
  }
  const clients = await Client.find({ organizationId, isActive: true })
    .select('_id')
    .lean();
  return clients.map((c) => String(c._id));
}

async function createCampaign(organizationId, payload = {}, actor) {
  const errors = [];
  const title = String(payload.title || '').trim();
  const description = String(payload.description || '').trim();
  const eff = payload.effectiveDate ? new Date(payload.effectiveDate) : null;
  const source = SOURCES.includes(payload.source)
    ? payload.source
    : 'business_decision';
  const items = Array.isArray(payload.supportItemNumbers)
    ? payload.supportItemNumbers.map((s) => String(s).trim()).filter(Boolean)
    : [];
  if (title.length < 3) errors.push('title is required (min 3 chars)');
  if (description.length < 10)
    errors.push('description is required (min 10 chars) — document the WHY');
  if (!eff || Number.isNaN(eff.getTime()))
    errors.push('effectiveDate must be a valid date');
  if (errors.length) throw httpError(400, errors.join('; '));

  const clientIds = await resolveAffectedClients(
    organizationId,
    payload.affectedClientIds
  );
  const campaign = await PriceChangeCampaign.create({
    organizationId,
    title,
    description,
    effectiveDate: eff,
    source,
    supportItemNumbers: items,
    affectedClientIds: clientIds,
    status: 'draft',
    createdBy: actor,
  });

  if (clientIds.length > 0) {
    await PriceChangeConsent.insertMany(
      clientIds.map((clientId) => ({
        organizationId,
        campaignId: campaign._id,
        clientId,
        status: 'pending',
      }))
    );
  }

  logger.info('Price change campaign drafted', {
    organizationId,
    campaignId: String(campaign._id),
    participants: clientIds.length,
    createdBy: actor && actor.email,
  });
  return campaign;
}

async function listCampaigns(organizationId, { status, limit = 50, skip = 0 } = {}) {
  const filter = { organizationId };
  if (status) filter.status = status;
  const [items, total] = await Promise.all([
    PriceChangeCampaign.find(filter)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    PriceChangeCampaign.countDocuments(filter),
  ]);
  if (items.length === 0) return { items: [], total };

  const rows = await PriceChangeConsent.aggregate([
    {
      $match: {
        organizationId: new mongoose.Types.ObjectId(String(organizationId)),
        campaignId: { $in: items.map((i) => i._id) },
      },
    },
    {
      $group: {
        _id: { campaignId: '$campaignId', status: '$status' },
        n: { $sum: 1 },
      },
    },
  ]);
  const empty = { total: 0, consented: 0, declined: 0, pending: 0, no_response: 0 };
  const byCampaign = new Map();
  for (const row of rows) {
    const key = String(row._id.campaignId);
    const m = byCampaign.get(key) || { ...empty };
    m.total += row.n;
    m[row._id.status] = (m[row._id.status] || 0) + row.n;
    byCampaign.set(key, m);
  }
  return {
    items: items.map((i) => ({
      ...i,
      consentSummary: byCampaign.get(String(i._id)) || { ...empty },
    })),
    total,
  };
}

async function getCampaignDetail(organizationId, campaignId) {
  const campaign = await PriceChangeCampaign.findOne({
    _id: campaignId,
    organizationId,
  }).lean();
  if (!campaign) throw httpError(404, 'Campaign not found');
  const consents = await PriceChangeConsent.find({
    campaignId,
    organizationId,
  }).lean();
  const clients = await Client.find({
    _id: { $in: consents.map((c) => c.clientId) },
  })
    .select('clientFirstName clientLastName clientEmail')
    .lean();
  const clientById = new Map(clients.map((c) => [String(c._id), c]));
  return {
    campaign,
    consents: consents.map((c) => {
      const cl = clientById.get(String(c.clientId));
      return {
        ...c,
        // Names only — the UI never renders ids or emails.
        clientName: clientDisplayName(cl),
      };
    }),
  };
}

/**
 * Notify every PENDING participant who has an app account (in-app
 * Notification + FCM push when a token exists). Participants without an
 * account are counted as unreached — their consent is captured via the
 * admin-recorded stream.
 */
async function notifyPendingConsents(organizationId, campaign, reminder) {
  const consents = await PriceChangeConsent.find({
    campaignId: campaign._id,
    organizationId,
    status: 'pending',
  }).lean();

  let reached = 0;
  let unreached = 0;
  for (const consent of consents) {
    const client = await Client.findById(consent.clientId).lean();
    if (!client) {
      unreached++;
      continue;
    }
    const user = await User.findOne({
      $or: [{ email: client.clientEmail }, { clientId: client._id }],
      organizationId,
    }).lean();
    if (!user) {
      unreached++;
      continue;
    }
    const title = `Price change: ${campaign.title}`;
    const body = reminder
      ? `Reminder — ${campaign.title} takes effect ${new Date(campaign.effectiveDate).toISOString().slice(0, 10)}. Please review and respond in the app.`
      : `${campaign.title} takes effect ${new Date(campaign.effectiveDate).toISOString().slice(0, 10)}. Please review and respond in the app.`;
    const notificationIds = [];
    try {
      const notif = await Notification.create({
        userId: user._id,
        organizationId,
        type: 'price_change_consent',
        title,
        message: body,
        data: { campaignId: String(campaign._id) },
        status: 'sent',
        sentAt: new Date(),
      });
      notificationIds.push(notif._id);
    } catch (e) {
      logger.warn('Price change notification failed', { error: e.message });
    }
    if (user.fcmToken) {
      try {
        await firebaseConfig.getMessaging().send({
          token: user.fcmToken,
          notification: { title, body },
          data: { campaignId: String(campaign._id), type: 'price_change_consent' },
        });
      } catch (e) {
        // Stale token etc. — the in-app notification still landed.
        logger.warn('Price change FCM push failed', { error: e.message });
      }
    }
    reached++;
    await PriceChangeConsent.updateOne(
      { _id: consent._id },
      { $set: { notifiedAt: new Date(), notificationIds } }
    );
  }
  return { reached, unreached, pending: consents.length };
}

async function sendCampaign(organizationId, campaignId, actor) {
  const campaign = await PriceChangeCampaign.findOne({
    _id: campaignId,
    organizationId,
  });
  if (!campaign) throw httpError(404, 'Campaign not found');
  if (campaign.status !== 'draft')
    throw httpError(409, 'Only draft campaigns can be sent');
  const result = await notifyPendingConsents(organizationId, campaign, false);
  campaign.status = 'sent';
  campaign.sentBy = actor;
  campaign.sentAt = new Date();
  await campaign.save();
  logger.info('Price change campaign sent', {
    organizationId,
    campaignId: String(campaign._id),
    ...result,
    sentBy: actor && actor.email,
  });
  return { campaign, ...result };
}

async function sendReminders(organizationId, campaignId, actor) {
  const campaign = await PriceChangeCampaign.findOne({
    _id: campaignId,
    organizationId,
  });
  if (!campaign) throw httpError(404, 'Campaign not found');
  if (campaign.status !== 'sent')
    throw httpError(409, 'Only sent campaigns can be reminded');
  const result = await notifyPendingConsents(organizationId, campaign, true);
  logger.info('Price change reminders sent', {
    organizationId,
    campaignId: String(campaign._id),
    ...result,
    by: actor && actor.email,
  });
  return { campaign, ...result };
}

async function closeCampaign(organizationId, campaignId, actor, reason) {
  const campaign = await PriceChangeCampaign.findOne({
    _id: campaignId,
    organizationId,
  });
  if (!campaign) throw httpError(404, 'Campaign not found');
  const text = String(reason || '').trim();
  if (text.length < 10)
    throw httpError(400, 'close reason is required (min 10 chars)');
  campaign.status = 'closed';
  campaign.closedBy = actor;
  campaign.closedAt = new Date();
  campaign.closeReason = text;
  await campaign.save();
  // Outstanding pending consents become no_response — the window has shut.
  await PriceChangeConsent.updateMany(
    { campaignId, organizationId, status: 'pending' },
    { $set: { status: 'no_response' } }
  );
  logger.info('Price change campaign closed', {
    organizationId,
    campaignId: String(campaign._id),
    by: actor && actor.email,
  });
  return campaign;
}

/** Admin-recorded consent (paper/email/phone) with provenance. */
async function recordConsent(organizationId, campaignId, clientId, payload = {}, actor) {
  const campaign = await PriceChangeCampaign.findOne({
    _id: campaignId,
    organizationId,
  }).lean();
  if (!campaign) throw httpError(404, 'Campaign not found');
  const status = CONSENT_RESPONSES.includes(payload.status)
    ? payload.status
    : null;
  if (!status) throw httpError(400, 'status must be one of: ' + CONSENT_RESPONSES.join(', '));
  const method = METHODS.includes(payload.method) ? payload.method : null;
  if (!method) throw httpError(400, 'method is required (how was consent captured?)');
  const evidence = String(payload.evidenceNote || '').trim();
  if (method === 'admin_recorded' && evidence.length < 10)
    throw httpError(
      400,
      'evidenceNote is required (min 10 chars) for admin_recorded consent'
    );

  const consent = await PriceChangeConsent.findOne({
    campaignId,
    clientId,
    organizationId,
  });
  if (!consent) throw httpError(404, 'Consent record not found for this participant');

  consent.status = status;
  consent.method = method;
  if (evidence) consent.evidenceNote = evidence;
  consent.recordedBy = actor;
  consent.respondedAt = new Date();
  if (status === 'consented') consent.consentedAt = new Date();
  await consent.save();
  logger.info('Consent recorded', {
    organizationId,
    campaignId: String(campaignId),
    clientId: String(clientId),
    status,
    method,
    by: actor && actor.email,
  });
  return consent;
}

// ---------- participant (client portal) side ----------

async function resolveMyClient(authUser) {
  const context = await clientPortalService.resolveClientContext({ authUser });
  if (!context.client) throw httpError(403, 'No participant profile for this account');
  return context.client;
}

/** Campaigns currently in scope for this participant that they must answer. */
async function listMyPriceChanges(authUser) {
  const client = await resolveMyClient(authUser);
  const campaigns = await PriceChangeCampaign.find({
    organizationId: client.organizationId,
    status: { $in: ['sent', 'closed'] },
  })
    .sort({ effectiveDate: -1 })
    .lean();
  if (campaigns.length === 0) return [];
  const consents = await PriceChangeConsent.find({
    clientId: client._id,
    campaignId: { $in: campaigns.map((c) => c._id) },
  }).lean();
  const byCampaign = new Map(consents.map((c) => [String(c.campaignId), c]));
  return campaigns
    .filter((c) => byCampaign.has(String(c._id)))
    .map((c) => ({ ...c, myConsent: byCampaign.get(String(c._id)) }));
}

/** Participant answers in-app. Already-answered campaigns are immutable. */
async function respondMyPriceChange(authUser, campaignId, consentAnswer) {
  const client = await resolveMyClient(authUser);
  const consent = await PriceChangeConsent.findOne({
    campaignId,
    clientId: client._id,
  });
  if (!consent) throw httpError(404, 'This price change does not affect you');
  if (consent.status === 'consented' || consent.status === 'declined')
    throw httpError(409, 'You have already responded to this price change');
  const wantConsent = consentAnswer === true || consentAnswer === 'true';
  consent.status = wantConsent ? 'consented' : 'declined';
  consent.method = 'in_app';
  consent.respondedAt = new Date();
  if (wantConsent) consent.consentedAt = new Date();
  consent.recordedBy = {
    userId: String(authUser.userId || authUser._id || ''),
    email: authUser.email || null,
    name: null,
  };
  await consent.save();
  logger.info('Participant responded in-app', {
    organizationId: String(client.organizationId),
    campaignId: String(campaignId),
    status: consent.status,
  });
  return consent;
}

module.exports = {
  createCampaign,
  listCampaigns,
  getCampaignDetail,
  sendCampaign,
  sendReminders,
  closeCampaign,
  recordConsent,
  listMyPriceChanges,
  respondMyPriceChange,
  // exported for tests
  resolveAffectedClients,
  clientDisplayName,
};