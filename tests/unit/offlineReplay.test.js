/**
 * Offline replay middleware: replay recognition, limiter bypass and the
 * idempotency guard used by the endpoints the app replays through.
 */

jest.mock('../../config/logger', () => ({
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  security: jest.fn(),
  business: jest.fn(),
  debug: jest.fn(),
}));

const mockFindOneAndUpdate = jest.fn();
const mockFindOne = jest.fn();
const mockUpdateOne = jest.fn().mockResolvedValue({});
const mockDeleteOne = jest.fn().mockResolvedValue({});
jest.mock('../../models/IdempotencyRecord', () => ({
  findOneAndUpdate: (...a) => mockFindOneAndUpdate(...a),
  findOne: (...a) => mockFindOne(...a),
  updateOne: (...a) => mockUpdateOne(...a),
  deleteOne: (...a) => mockDeleteOne(...a),
}));

const {
  isOfflineReplayRequest,
  skipForOfflineReplay,
  idempotencyGuard,
} = require('../../middleware/offlineReplay');

function makeRes() {
  const res = {
    statusCode: 200,
    headers: {},
    body: null,
    setHeader: jest.fn((k, v) => {
      res.headers[k] = v;
    }),
    status: jest.fn((code) => {
      res.statusCode = code;
      return res;
    }),
    json: jest.fn((body) => {
      res.body = body;
      return res;
    }),
  };
  return res;
}

describe('offline replay recognition', () => {
  test('detects the replay header', () => {
    expect(isOfflineReplayRequest({ headers: { 'x-offline-replay': '1' } })).toBe(true);
    expect(isOfflineReplayRequest({ headers: { 'x-offline-replay': 'true' } })).toBe(true);
    expect(isOfflineReplayRequest({ headers: {} })).toBe(false);
    expect(isOfflineReplayRequest({ headers: { 'x-offline-replay': '0' } })).toBe(false);
  });

  test('skipForOfflineReplay bypasses the limiter only for replay requests', () => {
    const limiter = jest.fn((req, res, next) => next());
    const wrapped = skipForOfflineReplay(limiter);
    const next = jest.fn();

    wrapped({ headers: { 'x-offline-replay': '1' } }, makeRes(), next);
    expect(limiter).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledTimes(1);

    wrapped({ headers: {} }, makeRes(), next);
    expect(limiter).toHaveBeenCalledTimes(1);
  });
});

describe('idempotencyGuard', () => {
  beforeEach(() => jest.clearAllMocks());

  test('passes through when no key or no user', async () => {
    const next = jest.fn();
    await idempotencyGuard({ headers: {}, user: { email: 'w@test.com' } }, makeRes(), next);
    expect(next).toHaveBeenCalled();

    const next2 = jest.fn();
    await idempotencyGuard({ headers: { 'x-idempotency-key': 'k1' } }, makeRes(), next2);
    expect(next2).toHaveBeenCalled();
    expect(mockFindOneAndUpdate).not.toHaveBeenCalled();
  });

  test('claims a new key, runs the handler and stores the successful response', async () => {
    mockFindOneAndUpdate.mockResolvedValue({ value: null, lastErrorObject: { updatedExisting: false } });
    const req = {
      method: 'POST',
      originalUrl: '/api/notes?x=1',
      headers: { 'x-idempotency-key': 'key-1', 'x-organization-id': 'org-1' },
      user: { email: 'Worker@Test.com' },
    };
    const res = makeRes();
    const next = jest.fn();
    await idempotencyGuard(req, res, next);
    expect(next).toHaveBeenCalledTimes(1);
    // Mongoose 8 returns the document directly unless result metadata is
    // requested, which would make every first attempt look unclaimed.
    expect(mockFindOneAndUpdate).toHaveBeenCalledWith(
      { userEmail: 'worker@test.com', key: 'key-1' },
      expect.any(Object),
      expect.objectContaining({ includeResultMetadata: true, upsert: true })
    );

    res.status(201);
    res.json({ success: true, id: 'note-1' });
    await new Promise((r) => setImmediate(r));
    expect(mockUpdateOne).toHaveBeenCalledWith(
      { userEmail: 'worker@test.com', key: 'key-1' },
      expect.objectContaining({
        $set: expect.objectContaining({ statusCode: 201, responseBody: { success: true, id: 'note-1' } }),
      })
    );
    expect(res.body).toEqual({ success: true, id: 'note-1' });
  });

  test('replays the stored response for a retried key without running the handler', async () => {
    mockFindOneAndUpdate.mockResolvedValue({
      value: { statusCode: 201, responseBody: { success: true, id: 'note-1' }, createdAt: new Date() },
      lastErrorObject: { updatedExisting: true },
    });
    const req = {
      method: 'POST',
      headers: { 'x-idempotency-key': 'key-1' },
      user: { email: 'worker@test.com' },
    };
    const res = makeRes();
    const next = jest.fn();
    await idempotencyGuard(req, res, next);
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(201);
    expect(res.body).toEqual({ success: true, id: 'note-1' });
    expect(res.headers['X-Idempotent-Replay']).toBe('true');
  });

  test('returns 409 while the first attempt is still in flight', async () => {
    mockFindOneAndUpdate.mockResolvedValue({
      value: { statusCode: 0, createdAt: new Date(), responseBody: null },
      lastErrorObject: { updatedExisting: true },
    });
    const req = {
      method: 'POST',
      headers: { 'x-idempotency-key': 'key-2' },
      user: { email: 'worker@test.com' },
    };
    const res = makeRes();
    const next = jest.fn();
    await idempotencyGuard(req, res, next);
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(409);
    expect(res.body.code).toBe('IDEMPOTENCY_IN_PROGRESS');
  });

  test('takes over a stale in-flight claim', async () => {
    const stale = new Date(Date.now() - 10 * 60 * 1000);
    mockFindOneAndUpdate.mockResolvedValue({
      value: { statusCode: 0, createdAt: stale, responseBody: null },
      lastErrorObject: { updatedExisting: true },
    });
    const req = {
      method: 'POST',
      headers: { 'x-idempotency-key': 'key-3' },
      user: { email: 'worker@test.com' },
    };
    const res = makeRes();
    const next = jest.fn();
    await idempotencyGuard(req, res, next);
    expect(next).toHaveBeenCalledTimes(1);
    expect(mockUpdateOne).toHaveBeenCalledWith(
      { userEmail: 'worker@test.com', key: 'key-3' },
      expect.objectContaining({ $set: expect.objectContaining({ statusCode: 0 }) })
    );
  });

  test('releases the claim when the handler fails with 5xx', async () => {
    mockFindOneAndUpdate.mockResolvedValue({ value: null, lastErrorObject: { updatedExisting: false } });
    const req = {
      method: 'POST',
      headers: { 'x-idempotency-key': 'key-4' },
      user: { email: 'worker@test.com' },
    };
    const res = makeRes();
    const next = jest.fn();
    await idempotencyGuard(req, res, next);
    res.status(500);
    res.json({ success: false });
    await new Promise((r) => setImmediate(r));
    expect(mockDeleteOne).toHaveBeenCalledWith({
      userEmail: 'worker@test.com',
      key: 'key-4',
      statusCode: 0,
    });
    expect(mockUpdateOne).not.toHaveBeenCalled();
  });
});
