const rateLimit = require('express-rate-limit');
const IdempotencyRecord = require('../models/IdempotencyRecord');
const logger = require('../config/logger');

/**
 * Offline replay support.
 *
 * The mobile app queues write actions while offline and replays them one by
 * one when connectivity returns. Those requests are marked with
 * `X-Offline-Replay: 1` and carry one `X-Idempotency-Key` per queued action.
 *
 * - Replay requests bypass the per-route write limiters (which are tuned for
 *   interactive use) and instead pass through one dedicated, bounded allowance
 *   so a legitimate burst is not throttled while abuse still is.
 * - `idempotencyGuard` makes replay safe to retry: the first request claims the
 *   key, stores the successful response and later retries return it verbatim.
 */

const REPLAY_HEADER = 'x-offline-replay';
const IDEMPOTENCY_HEADER = 'x-idempotency-key';

function isOfflineReplayRequest(req) {
  const value = String(req.headers[REPLAY_HEADER] || '').trim().toLowerCase();
  return value === '1' || value === 'true';
}

function idempotencyKeyOf(req) {
  const raw = String(req.headers[IDEMPOTENCY_HEADER] || '').trim();
  if (!raw || raw.length > 160) return null;
  return raw;
}

/**
 * Wrap a per-route rate limiter so authenticated offline-replay requests skip
 * it (they are accounted for by the dedicated replay limiter instead).
 */
function skipForOfflineReplay(limiter) {
  return (req, res, next) => {
    if (isOfflineReplayRequest(req)) return next();
    return limiter(req, res, next);
  };
}

// Dedicated allowance for replayed actions: per user when known, else per IP.
// Higher than the interactive per-route write limiters (tens per 15 min) but
// still bounded.
const replayLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 600,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => {
    const email = req.user?.email || req.headers['x-offline-user'] || '';
    const identity = String(email).trim().toLowerCase();
    // Return undefined to let express-rate-limit apply its default IP key.
    return identity ? `replay:${identity}` : undefined;
  },
  message: {
    success: false,
    code: 'RATE_LIMIT_EXCEEDED',
    message: 'Too many offline sync requests. Please try again shortly.',
  },
});

/**
 * App-level gate mounted on /api: only replay requests are counted against the
 * dedicated replay allowance; everything else passes straight through.
 */
function offlineReplayGate(req, res, next) {
  if (!isOfflineReplayRequest(req)) return next();
  return replayLimiter(req, res, next);
}

const STALE_CLAIM_MS = 2 * 60 * 1000;

/**
 * Idempotency guard for write endpoints.
 *
 * No-op unless the request carries X-Idempotency-Key and an authenticated
 * user. Must run after authenticateUser.
 */
async function idempotencyGuard(req, res, next) {
  const key = idempotencyKeyOf(req);
  const userEmail = String(req.user?.email || '').trim().toLowerCase();
  if (!key || !userEmail) return next();

  const organizationId =
    req.headers['x-organization-id'] ||
    req.user?.organizationId ||
    req.body?.organizationId ||
    null;
  const now = new Date();
  const expiresAt = new Date(now.getTime() + 24 * 60 * 60 * 1000);

  let record = null;
  let claimed = false;
  try {
    const result = await IdempotencyRecord.findOneAndUpdate(
      { userEmail, key },
      {
        $setOnInsert: {
          userEmail,
          key,
          organizationId: organizationId ? String(organizationId) : null,
          method: req.method,
          path: String(req.originalUrl || req.path || '').split('?')[0],
          statusCode: 0,
          responseBody: null,
          createdAt: now,
          expiresAt,
        },
      },
      // includeResultMetadata returns { value, lastErrorObject } where
      // lastErrorObject.updatedExisting tells us whether this call inserted the
      // claim (false) or found an existing record (true). Without it mongoose 8
      // returns the document directly and every first attempt looks unclaimed.
      {
        upsert: true,
        returnDocument: 'after',
        includeResultMetadata: true,
        lean: true,
      }
    );
    record = result.value || null;
    claimed = Boolean(result.lastErrorObject && !result.lastErrorObject.updatedExisting);
  } catch (err) {
    if (err && err.code === 11000) {
      // Lost a race with an identical request; read the winner's record.
      record = await IdempotencyRecord.findOne({ userEmail, key }).lean();
      claimed = false;
    } else {
      logger.warn('Idempotency claim failed; processing request without guard', {
        error: err.message,
        key,
      });
      return next();
    }
  }

  if (!claimed) {
    if (record && record.statusCode >= 200) {
      res.setHeader('X-Idempotent-Replay', 'true');
      return res.status(record.statusCode).json(record.responseBody);
    }
    const age = record?.createdAt ? now.getTime() - new Date(record.createdAt).getTime() : 0;
    if (record && record.statusCode === 0 && age < STALE_CLAIM_MS) {
      // First attempt is still in flight — ask the client to retry shortly.
      return res.status(409).json({
        success: false,
        code: 'IDEMPOTENCY_IN_PROGRESS',
        message: 'This action is already being processed. Retry shortly.',
      });
    }
    // Stale claim from a crashed attempt: take it over.
    try {
      await IdempotencyRecord.updateOne(
        { userEmail, key },
        { $set: { statusCode: 0, createdAt: now, expiresAt } }
      );
    } catch (_) {
      // keep going; the handler is still idempotent at the business level
    }
  }

  const originalJson = res.json.bind(res);
  let persisted = false;
  res.json = (body) => {
    const status = res.statusCode || 200;
    if (!persisted) {
      persisted = true;
      if (status >= 200 && status < 300) {
        IdempotencyRecord.updateOne(
          { userEmail, key },
          { $set: { statusCode: status, responseBody: body } }
        ).catch((e) =>
          logger.warn('Failed to store idempotency response', { error: e.message, key })
        );
      } else if (status >= 500) {
        // Release the claim so a retry can re-attempt.
        IdempotencyRecord.deleteOne({ userEmail, key, statusCode: 0 }).catch(() => {});
      }
    }
    return originalJson(body);
  };
  return next();
}

module.exports = {
  REPLAY_HEADER,
  IDEMPOTENCY_HEADER,
  isOfflineReplayRequest,
  idempotencyKeyOf,
  skipForOfflineReplay,
  offlineReplayGate,
  replayLimiter,
  idempotencyGuard,
};
