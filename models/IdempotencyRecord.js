const mongoose = require('mongoose');

/**
 * Idempotency ledger for replayed offline actions.
 *
 * When the app replays a queued action it sends X-Idempotency-Key (one key per
 * queued action, stable across retries). The first request claims the key and
 * stores its response; later requests with the same key return the stored
 * response instead of creating a duplicate record.
 */
const idempotencyRecordSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, index: true },
    userEmail: { type: String, required: true, lowercase: true, trim: true, index: true },
    organizationId: { type: String, default: null },
    method: { type: String, default: 'POST' },
    path: { type: String, default: '' },
    // 0 while the first request is still being processed.
    statusCode: { type: Number, default: 0 },
    responseBody: { type: mongoose.Schema.Types.Mixed, default: null },
    createdAt: { type: Date, default: Date.now },
    expiresAt: { type: Date, default: () => new Date(Date.now() + 24 * 60 * 60 * 1000) },
  },
  {
    timestamps: true,
    collection: 'idempotencyRecords',
  }
);

idempotencyRecordSchema.index({ userEmail: 1, key: 1 }, { unique: true });
// Records expire automatically a day after they were created.
idempotencyRecordSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

module.exports = mongoose.model('IdempotencyRecord', idempotencyRecordSchema);
