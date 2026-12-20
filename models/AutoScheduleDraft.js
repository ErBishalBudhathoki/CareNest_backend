const mongoose = require('mongoose');

const factorSchema = new mongoose.Schema(
  {
    name: { type: String, required: true },
    score: { type: Number, default: 0 },
    weight: { type: Number, default: 0 },
    detail: { type: String, default: '' },
  },
  { _id: false }
);

const slotSchema = new mongoose.Schema(
  {
    slotId: { type: String, required: true },
    kind: { type: String, enum: ['assignment', 'sil_shift'], required: true },
    clientId: { type: mongoose.Schema.Types.ObjectId, ref: 'Client', default: null },
    clientEmail: { type: String, default: '' },
    clientName: { type: String, default: '' },
    patternId: { type: mongoose.Schema.Types.ObjectId, ref: 'ClientServicePattern', default: null },
    serviceAgreementId: { type: mongoose.Schema.Types.ObjectId, ref: 'ServiceAgreement', default: null },
    rosterOfCareId: { type: mongoose.Schema.Types.ObjectId, ref: 'SILRosterOfCare', default: null },
    propertyId: { type: mongoose.Schema.Types.ObjectId, ref: 'SILProperty', default: null },
    ndisItem: { type: mongoose.Schema.Types.Mixed, default: null },
    supportItems: { type: [mongoose.Schema.Types.Mixed], default: [] },
    date: { type: String, required: true }, // YYYY-MM-DD (Sydney)
    startTime: { type: String, required: true },
    endTime: { type: String, required: true },
    startAt: { type: Date, required: true },
    endAt: { type: Date, required: true },
    breakMinutes: { type: Number, default: 0 },
    highIntensity: { type: Boolean, default: false },
    shiftType: { type: String, default: null },
    requiredStaffIndex: { type: Number, default: 0 },
    requiredCertificationIds: { type: [mongoose.Schema.Types.ObjectId], default: [] },
    preferredEmployeeEmails: { type: [String], default: [] },
    employeeId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    employeeEmail: { type: String, default: '' },
    employeeName: { type: String, default: '' },
    score: { type: Number, default: null },
    factors: { type: [factorSchema], default: [] },
    warnings: { type: [String], default: [] },
    status: {
      type: String,
      enum: ['proposed', 'unfilled', 'approved', 'skipped'],
      default: 'unfilled',
    },
    skipReason: { type: String, default: '' },
    createdAssignmentId: { type: mongoose.Schema.Types.ObjectId, ref: 'ClientAssignment', default: null },
    createdShiftId: { type: mongoose.Schema.Types.ObjectId, ref: 'Shift', default: null },
  },
  { _id: false }
);

const autoScheduleDraftSchema = new mongoose.Schema(
  {
    organizationId: { type: String, required: true, index: true },
    createdBy: { type: String, default: '' },
    periodStart: { type: Date, required: true },
    periodEnd: { type: Date, required: true },
    options: {
      includeSil: { type: Boolean, default: true },
      includeNonSil: { type: Boolean, default: true },
      maxWeeklyHours: { type: Number, default: null },
      respectCertifications: { type: Boolean, default: true },
    },
    status: {
      type: String,
      enum: ['draft', 'approved', 'partially_approved', 'discarded'],
      default: 'draft',
      index: true,
    },
    slots: { type: [slotSchema], default: [] },
    summary: {
      totalSlots: { type: Number, default: 0 },
      filledSlots: { type: Number, default: 0 },
      unfilledSlots: { type: Number, default: 0 },
      approvedSlots: { type: Number, default: 0 },
    },
    approvedAt: { type: Date, default: null },
    approvedBy: { type: String, default: '' },
  },
  {
    timestamps: true,
    collection: 'autoScheduleDrafts',
    toJSON: {
      transform: function (doc, ret) {
        ret.id = ret._id.toString();
        delete ret._id;
        delete ret.__v;
        const iso = (v) => (v ? new Date(v).toISOString() : v);
        ret.periodStart = iso(ret.periodStart);
        ret.periodEnd = iso(ret.periodEnd);
        if (ret.approvedAt) ret.approvedAt = iso(ret.approvedAt);
        if (ret.createdAt) ret.createdAt = iso(ret.createdAt);
        if (ret.updatedAt) ret.updatedAt = iso(ret.updatedAt);
        ret.slots = (ret.slots || []).map((slot) => ({
          ...slot,
          clientId: slot.clientId ? slot.clientId.toString() : null,
          patternId: slot.patternId ? slot.patternId.toString() : null,
          serviceAgreementId: slot.serviceAgreementId ? slot.serviceAgreementId.toString() : null,
          rosterOfCareId: slot.rosterOfCareId ? slot.rosterOfCareId.toString() : null,
          propertyId: slot.propertyId ? slot.propertyId.toString() : null,
          employeeId: slot.employeeId ? slot.employeeId.toString() : null,
          startAt: iso(slot.startAt),
          endAt: iso(slot.endAt),
          requiredCertificationIds: (slot.requiredCertificationIds || []).map((id) => id.toString()),
          createdAssignmentId: slot.createdAssignmentId ? slot.createdAssignmentId.toString() : null,
          createdShiftId: slot.createdShiftId ? slot.createdShiftId.toString() : null,
        }));
        return ret;
      },
    },
  }
);

autoScheduleDraftSchema.index({ organizationId: 1, createdAt: -1 });

module.exports = mongoose.model('AutoScheduleDraft', autoScheduleDraftSchema);
