const mongoose = require('mongoose');

/**
 * PayrollAdjustment — organisation-scoped, fully-audited pay rate changes.
 *
 * Every bulk (or targeted) pay rise is an immutable audit record: WHO applied
 * it (createdBy/appliedBy), WHEN (createdAt/appliedAt/effectiveDate), WHY
 * (reason is REQUIRED, min 10 chars) and WHAT changed (affected[] snapshots
 * the employee's pay state before and after). Reverting restores the exact
 * before-snapshot and records revertReason/revertedBy/revertedAt — the
 * original record is never mutated away, it is superseded by status.
 *
 * Hard rule: EVERY query in the service layer filters by organizationId.
 * Data from one organisation must never leak into another (owner directive,
 * Dec 2026). The route layer additionally enforces org membership + admin role.
 */

const affectedSchema = new mongoose.Schema(
  {
    employeeId: { type: String, required: true },
    employeeName: String,
    employeeEmail: String,
    payPoint: String,
    dswBucket: String,
    status: {
      type: String,
      enum: ['applied', 'skipped'],
      default: 'applied',
    },
    skipReason: String,
    // Exact pre-change state — revert restores this verbatim.
    before: {
      payRate: Number,
      rates: { type: mongoose.Schema.Types.Mixed, default: null },
      rateOverrides: { type: mongoose.Schema.Types.Mixed, default: null },
    },
    // Post-change state.
    after: {
      payRate: Number,
      rates: { type: mongoose.Schema.Types.Mixed, default: null },
      overrideEffectiveFrom: Date,
      newBaseRate: Number,
    },
  },
  { _id: false }
);

const actorSchema = new mongoose.Schema(
  {
    userId: String,
    email: String,
    name: String,
  },
  { _id: false }
);

const payrollAdjustmentSchema = new mongoose.Schema(
  {
    organizationId: { type: String, required: true, index: true },

    name: { type: String, required: true, trim: true, maxlength: 140 },
    percentRaise: { type: Number, required: true, min: 0.01, max: 100 },
    effectiveDate: { type: Date, required: true },

    // The "why" — mandatory, documented, shown in the admin audit UI.
    reason: { type: String, required: true, trim: true, minlength: 10, maxlength: 2000 },
    source: {
      type: String,
      enum: ['schads_award', 'ndis_cost_model', 'business_decision', 'other'],
      default: 'business_decision',
    },

    status: {
      type: String,
      enum: ['draft', 'applied', 'reverted'],
      default: 'draft',
      index: true,
    },

    scope: {
      mode: { type: String, enum: ['all', 'selected', 'levels'], default: 'all' },
      employeeIds: [String],
      // Pay points to target, e.g. ['2.3', '2.4'] (mode: 'levels' only).
      levels: [String],
    },

    affected: [affectedSchema],

    createdBy: actorSchema,
    appliedBy: actorSchema,
    appliedAt: Date,
    revertedBy: actorSchema,
    revertedAt: Date,
    revertReason: { type: String, trim: true, minlength: 10, maxlength: 2000 },
  },
  { timestamps: true, collection: 'payroll_adjustments' }
);

payrollAdjustmentSchema.index({ organizationId: 1, createdAt: -1 });
payrollAdjustmentSchema.index({ organizationId: 1, status: 1 });

module.exports = mongoose.model('PayrollAdjustment', payrollAdjustmentSchema);
