const mongoose = require('mongoose');

const actorSchema = require('./PriceChangeCampaign').actorSchema;

/**
 * One participant's agreement (or lack of it) to a price change.
 *
 * status:  pending -> consented | declined | no_response
 * method records HOW the answer was captured:
 *   - in_app          participant tapped agree/decline in the client portal
 *   - admin_recorded  consent given offline (paper/email/phone); evidenceNote
 *                     is REQUIRED (min 10 chars) so the audit trail can show
 *                     where the consent came from
 *   - email / phone   recorded outreach channel for completeness
 *
 * notifiedAt/notificationIds track whether the participant was actually
 * reached (in-app notification + FCM push only exist when the participant
 * has an app account; everyone else is tracked as pending until an admin
 * records their consent).
 */
const priceChangeConsentSchema = new mongoose.Schema(
  {
    organizationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Organization',
      required: true,
      index: true,
    },
    campaignId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'PriceChangeCampaign',
      required: true,
      index: true,
    },
    clientId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Client',
      required: true,
      index: true,
    },
    status: {
      type: String,
      enum: ['pending', 'consented', 'declined', 'no_response'],
      default: 'pending',
      index: true,
    },
    method: {
      type: String,
      enum: ['in_app', 'admin_recorded', 'email', 'phone', 'paper'],
      default: null,
    },
    consentedAt: Date,
    respondedAt: Date,
    recordedBy: actorSchema,
    evidenceNote: { type: String, trim: true, maxlength: 1000 },
    notifiedAt: Date,
    notificationIds: {
      type: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Notification' }],
      default: [],
    },
  },
  { timestamps: true }
);

// One consent record per participant per campaign.
priceChangeConsentSchema.index({ campaignId: 1, clientId: 1 }, { unique: true });

module.exports = mongoose.model('PriceChangeConsent', priceChangeConsentSchema);