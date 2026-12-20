const mongoose = require('mongoose');

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const SHIFT_TYPES = ['day', 'evening', 'active_night', 'sleepover', 'split'];
const TIME_RE = /^([0-1]?[0-9]|2[0-3]):[0-5][0-9]$/;

/**
 * One recurring service expectation for a client: which NDIS support is
 * delivered on which days/times. Smart Scheduling turns active patterns into
 * required draft slots. Rows are created manually, synced from a signed
 * ServiceAgreement (`source: 'agreement'`) or mirrored from an active SIL
 * Roster of Care (`source: 'sil_roc'`).
 */
const clientServicePatternSchema = new mongoose.Schema(
  {
    organizationId: { type: String, required: true, index: true },
    clientId: { type: mongoose.Schema.Types.ObjectId, ref: 'Client', required: true, index: true },
    clientEmail: { type: String, trim: true, lowercase: true, default: '' },
    label: { type: String, trim: true, default: '' },
    source: { type: String, enum: ['agreement', 'manual', 'sil_roc'], default: 'manual', index: true },
    serviceAgreementId: { type: mongoose.Schema.Types.ObjectId, ref: 'ServiceAgreement', default: null },
    rosterOfCareId: { type: mongoose.Schema.Types.ObjectId, ref: 'SILRosterOfCare', default: null },
    ndisItem: { type: mongoose.Schema.Types.Mixed, default: null },
    supportItems: { type: [mongoose.Schema.Types.Mixed], default: [] },
    days: { type: [{ type: String, enum: DAYS }], default: [] },
    startTime: { type: String, trim: true, default: '', match: TIME_RE },
    endTime: { type: String, trim: true, default: '', match: TIME_RE },
    breakMinutes: { type: Number, default: 0, min: 0 },
    highIntensity: { type: Boolean, default: false },
    frequency: { type: String, enum: ['weekly', 'fortnightly'], default: 'weekly' },
    shiftType: { type: String, enum: [...SHIFT_TYPES, null], default: null },
    preferredEmployeeEmails: { type: [String], default: [] },
    requiredCertificationIds: { type: [mongoose.Schema.Types.ObjectId], default: [] },
    effectiveFrom: { type: Date, default: Date.now },
    effectiveTo: { type: Date, default: null },
    isActive: { type: Boolean, default: true, index: true },
    createdBy: { type: String, default: '' },
    updatedBy: { type: String, default: '' },
  },
  {
    timestamps: true,
    collection: 'clientServicePatterns',
    toJSON: {
      transform: function (doc, ret) {
        ret.id = ret._id.toString();
        delete ret._id;
        delete ret.__v;
        if (ret.clientId) ret.clientId = ret.clientId.toString();
        if (ret.serviceAgreementId) ret.serviceAgreementId = ret.serviceAgreementId.toString();
        if (ret.rosterOfCareId) ret.rosterOfCareId = ret.rosterOfCareId.toString();
        if (Array.isArray(ret.requiredCertificationIds)) {
          ret.requiredCertificationIds = ret.requiredCertificationIds.map((id) => id.toString());
        }
        if (ret.effectiveFrom) ret.effectiveFrom = new Date(ret.effectiveFrom).toISOString();
        if (ret.effectiveTo) ret.effectiveTo = new Date(ret.effectiveTo).toISOString();
        if (ret.createdAt) ret.createdAt = new Date(ret.createdAt).toISOString();
        if (ret.updatedAt) ret.updatedAt = new Date(ret.updatedAt).toISOString();
        return ret;
      },
    },
  }
);

clientServicePatternSchema.index({ organizationId: 1, clientId: 1, isActive: 1 });
clientServicePatternSchema.index({ organizationId: 1, source: 1, isActive: 1 });

module.exports = mongoose.model('ClientServicePattern', clientServicePatternSchema);
module.exports.DAYS = DAYS;
module.exports.SHIFT_TYPES = SHIFT_TYPES;
