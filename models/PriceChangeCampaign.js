const mongoose = require('mongoose');

const actorSchema = new mongoose.Schema(
  {
    userId: String,
    email: String,
    name: String,
  },
  { _id: false }
);

/**
 * A price-change event that participants must agree to before the new prices
 * apply to their supports (NDIA rule: participants must consent to price
 * changes). Org-scoped. The per-participant agreement itself lives in
 * PriceChangeConsent — exactly one document per (campaign, client).
 *
 * Lifecycle: draft -> sent -> closed. Only `sent` campaigns are visible to
 * participants in the app; closing sweeps outstanding pending consents to
 * `no_response`.
 */
const priceChangeCampaignSchema = new mongoose.Schema(
  {
    organizationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Organization',
      required: true,
      index: true,
    },
    title: { type: String, required: true, trim: true, maxlength: 140 },
    // The WHY, documented — same contract as PayrollAdjustment.reason.
    description: { type: String, required: true, trim: true, maxlength: 2000 },
    effectiveDate: { type: Date, required: true },
    source: {
      type: String,
      enum: ['ndis_price_update', 'business_decision', 'other'],
      default: 'business_decision',
    },
    // NDIS support item numbers whose prices changed (e.g. the Dec-2026 rise).
    supportItemNumbers: { type: [String], default: [] },
    // Participants in scope. Creating without an explicit list resolves to
    // "all active clients in the org" and freezes the ids into this array so
    // later client changes don't retro-scope the campaign.
    affectedClientIds: {
      type: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Client' }],
      default: [],
    },
    status: {
      type: String,
      enum: ['draft', 'sent', 'closed'],
      default: 'draft',
      index: true,
    },
    createdBy: actorSchema,
    sentBy: actorSchema,
    sentAt: Date,
    closedBy: actorSchema,
    closedAt: Date,
    closeReason: { type: String, trim: true, maxlength: 1000 },
  },
  { timestamps: true }
);

module.exports = mongoose.model('PriceChangeCampaign', priceChangeCampaignSchema);
module.exports.actorSchema = actorSchema;