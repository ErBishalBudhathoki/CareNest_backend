jest.mock('../../config/logger', () => ({
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  security: jest.fn(),
  business: jest.fn(),
  debug: jest.fn(),
}));

const mockExpire = jest.fn();
jest.mock('../../services/realtimeTrackingService', () => ({
  expireStaleTrackingSessions: (...args) => mockExpire(...args),
}));

const { expireStaleTrackingSessionsActivity } = require('../../temporal/activities/system_cron');

describe('expireStaleTrackingSessionsActivity', () => {
  beforeEach(() => jest.clearAllMocks());

  test('runs the stale session sweep with the configured threshold', async () => {
    mockExpire.mockResolvedValue({ expired: 2, olderThanMinutes: 30 });
    const result = await expireStaleTrackingSessionsActivity();
    expect(mockExpire).toHaveBeenCalledWith({ olderThanMinutes: expect.any(Number) });
    expect(result).toEqual({ expired: 2, olderThanMinutes: 30 });
  });
});
