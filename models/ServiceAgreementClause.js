const mongoose = require('mongoose');

/**
 * Organisation-owned reusable clause for custom SIL service agreements.
 *
 * The clause is a template only: when an admin inserts it into an agreement the
 * title/body are copied into `ServiceAgreement.custom.sections[]` and the
 * clause id is recorded in `custom.clauseLibraryIds` as provenance. Editing or
 * deactivating a library clause therefore never changes an agreement that is
 * already drafted or signed — signed agreements stay frozen.
 *
 * See docs/SIL_SERVICE_AGREEMENT_RESEARCH.md §5.
 */
const serviceAgreementClauseSchema = new mongoose.Schema(
  {
    organizationId: { type: String, required: true, index: true },
    // Stable key used for idempotent starter-set imports (e.g. NSW:parties).
    key: { type: String, default: '', trim: true },
    title: { type: String, required: true, trim: true },
    body: { type: String, required: true },
    // Optional state/territory applicability: '' means all states.
    state: { type: String, default: '', trim: true, uppercase: true },
    order: { type: Number, default: 0 },
    isActive: { type: Boolean, default: true, index: true },
    createdBy: { type: String, default: '' },
    updatedBy: { type: String, default: '' },
  },
  {
    timestamps: true,
    collection: 'serviceAgreementClauses',
    toJSON: {
      transform: function (doc, ret) {
        ret.id = ret._id.toString();
        delete ret._id;
        delete ret.__v;
        if (ret.createdAt) ret.createdAt = ret.createdAt.toISOString();
        if (ret.updatedAt) ret.updatedAt = ret.updatedAt.toISOString();
        return ret;
      },
    },
  },
);

serviceAgreementClauseSchema.index({ organizationId: 1, isActive: 1, order: 1 });

module.exports = mongoose.model(
  'ServiceAgreementClause',
  serviceAgreementClauseSchema,
);
