const mongoose = require('mongoose');

const agreementSectionSchema = new mongoose.Schema(
  {
    key: { type: String, default: '', trim: true },
    title: { type: String, default: '', trim: true },
    body: { type: String, default: '' },
  },
  { _id: false },
);

const agreementHistorySchema = new mongoose.Schema(
  {
    at: { type: Date, default: Date.now },
    by: { type: String, default: '' },
    action: { type: String, default: '' },
    note: { type: String, default: '' },
  },
  { _id: false },
);

// Custom agreement content (research doc §5). Optional so auto-generated
// quote agreements keep their existing shape and behaviour.
const customAgreementSchema = new mongoose.Schema(
  {
    createdBy: { type: String, default: '' },
    createdAt: { type: Date, default: null },
    sections: { type: [agreementSectionSchema], default: [] },
    clauseLibraryIds: { type: [String], default: [] },
    calculation: { type: mongoose.Schema.Types.Mixed, default: null },
    source: { type: String, enum: ['built', 'external', ''], default: 'built' },
    externalSignedPdfUrl: { type: String, default: '' },
    externalSignedConfirmedAt: { type: Date, default: null },
    externalSignedConfirmedBy: { type: String, default: '' },
    history: { type: [agreementHistorySchema], default: [] },
  },
  { _id: false },
);

// Expected-service rows agreed with the participant. On signature they are
// synced into ClientServicePattern rows so Smart Scheduling knows what the
// client expects without reading legal documents.
const agreementPatternSchema = new mongoose.Schema(
  {
    label: { type: String, default: '', trim: true },
    ndisItem: { type: mongoose.Schema.Types.Mixed, default: null },
    supportItems: { type: [mongoose.Schema.Types.Mixed], default: [] },
    days: {
      type: [String],
      enum: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'],
      default: [],
    },
    startTime: { type: String, default: '', trim: true },
    endTime: { type: String, default: '', trim: true },
    breakMinutes: { type: Number, default: 0, min: 0 },
    highIntensity: { type: Boolean, default: false },
    frequency: { type: String, enum: ['weekly', 'fortnightly'], default: 'weekly' },
    shiftType: {
      type: String,
      enum: ['day', 'evening', 'active_night', 'sleepover', 'split', null],
      default: null,
    },
    preferredEmployeeEmails: { type: [String], default: [] },
    requiredCertificationIds: { type: [mongoose.Schema.Types.ObjectId], default: [] },
    effectiveFrom: { type: Date, default: null },
    effectiveTo: { type: Date, default: null },
  },
  { _id: false },
);

/**
 * Service Agreement Model (Milestone 4.2)
 * Represents an NDIS Service Agreement between the provider and participant/nominee.
 * Acts as a mandatory consent gate before a SIL Roster of Care can transition from 'draft' to 'active'.
 *
 * See NDIS_SIL_INVOICING_INTEGRATION_SPEC.md (Milestone 4.2)
 */
const serviceAgreementSchema = new mongoose.Schema(
  {
    organizationId: { type: String, required: true, index: true },
    clientId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Client',
      required: true,
      index: true,
    },
    propertyId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'SILProperty',
      default: null,
      index: true,
    },
    quoteId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'SILQuote',
      default: null,
    },
    rosterOfCareId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'SILRosterOfCare',
      default: null,
    },
    agreementNumber: {
      type: String,
      required: true,
      trim: true,
    },
    agreementType: {
      type: String,
      enum: ['sil', 'core_supports', 'capacity_building', 'general'],
      default: 'sil',
    },
    status: {
      type: String,
      enum: ['draft', 'pending_signature', 'signed', 'active', 'expired', 'terminated'],
      default: 'draft',
      index: true,
    },
    effectiveFrom: { type: Date, required: true },
    effectiveTo: { type: Date, default: null },
    signedAt: { type: Date, default: null },
    signedBy: {
      name: { type: String, default: '' },
      role: {
        type: String,
        enum: ['participant', 'guardian', 'nominee', 'advocate', 'provider', ''],
        default: 'participant',
      },
      signatureData: { type: String, default: '' },
      ipAddress: { type: String, default: '' },
    },
    participantContribution: {
      boardAndLodgingWeekly: { type: Number, default: 0 },
      paymentFrequency: {
        type: String,
        enum: ['weekly', 'fortnightly', 'monthly'],
        default: 'fortnightly',
      },
    },
    nomineeConsent: {
      nomineeName: { type: String, default: '' },
      relationship: { type: String, default: '' },
      paceEndorsed: { type: Boolean, default: false },
    },
    notes: { type: String, default: '' },
    signedPdfUrl: { type: String, default: '' },
    patterns: { type: [agreementPatternSchema], default: [] },
    custom: { type: customAgreementSchema, default: null },
    createdBy: { type: String, default: '' },
    updatedBy: { type: String, default: '' },
  },
  {
    timestamps: true,
    collection: 'serviceAgreements',
    toJSON: {
      transform: function (doc, ret) {
        ret.id = ret._id.toString();
        delete ret._id;
        delete ret.__v;
        // Flatten nested signature & contribution fields for frontend API parity
        ret.signedByName = ret.signedBy ? ret.signedBy.name || '' : '';
        ret.signedByRole = ret.signedBy ? ret.signedBy.role || 'participant' : 'participant';
        ret.boardAndLodgingWeekly = ret.participantContribution
          ? ret.participantContribution.boardAndLodgingWeekly || 0
          : 0;
        if (ret.clientId) ret.clientId = ret.clientId.toString();
        if (ret.propertyId) ret.propertyId = ret.propertyId.toString();
        if (ret.quoteId) ret.quoteId = ret.quoteId.toString();
        if (ret.rosterOfCareId) ret.rosterOfCareId = ret.rosterOfCareId.toString();
        if (Array.isArray(ret.patterns)) {
          ret.patterns = ret.patterns.map((p) => ({
            ...p,
            requiredCertificationIds: (p.requiredCertificationIds || []).map((id) => id.toString()),
            effectiveFrom: p.effectiveFrom ? new Date(p.effectiveFrom).toISOString() : null,
            effectiveTo: p.effectiveTo ? new Date(p.effectiveTo).toISOString() : null,
          }));
        }
        if (ret.effectiveFrom) ret.effectiveFrom = ret.effectiveFrom.toISOString();
        if (ret.effectiveTo) ret.effectiveTo = ret.effectiveTo.toISOString();
        if (ret.signedAt) ret.signedAt = ret.signedAt.toISOString();
        if (ret.custom) {
          if (ret.custom.createdAt) ret.custom.createdAt = ret.custom.createdAt.toISOString();
          if (ret.custom.externalSignedConfirmedAt) {
            ret.custom.externalSignedConfirmedAt =
              ret.custom.externalSignedConfirmedAt.toISOString();
          }
          if (Array.isArray(ret.custom.history)) {
            ret.custom.history = ret.custom.history.map((entry) => ({
              ...entry,
              at: entry.at ? new Date(entry.at).toISOString() : null,
            }));
          }
        }
        if (ret.createdAt) ret.createdAt = ret.createdAt.toISOString();
        if (ret.updatedAt) ret.updatedAt = ret.updatedAt.toISOString();
        return ret;
      },
    },
  },
);

serviceAgreementSchema.index({ organizationId: 1, clientId: 1, status: 1 });
serviceAgreementSchema.index({ organizationId: 1, agreementNumber: 1 }, { unique: true });

module.exports = mongoose.model('ServiceAgreement', serviceAgreementSchema);

