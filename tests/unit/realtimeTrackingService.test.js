/**
 * Realtime tracking payload contracts + stale-session expiry.
 */

jest.mock('../../config/logger', () => ({
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  security: jest.fn(),
  business: jest.fn(),
  debug: jest.fn(),
}));

const mockSessionFindOneAndUpdate = jest.fn();
const mockSessionFindOne = jest.fn();
const mockSessionFind = jest.fn();
const mockSessionCreate = jest.fn();
jest.mock('../../models/RealtimeTrackingSession', () => ({
  findOneAndUpdate: (...args) => mockSessionFindOneAndUpdate(...args),
  findOne: (...args) => mockSessionFindOne(...args),
  find: (...args) => mockSessionFind(...args),
  create: (...args) => mockSessionCreate(...args),
}));

const chainNull = () => ({ lean: async () => null, select: () => chainNull() });
jest.mock('../../models/ClientAssignment', () => ({ findOne: jest.fn(() => chainNull()) }));
jest.mock('../../models/GeofenceLocation', () => ({ findOne: jest.fn(() => chainNull()) }));
jest.mock('../../models/Client', () => ({ findOne: jest.fn(() => chainNull()) }));

const mockPrefFindOne = jest.fn();
jest.mock('../../models/NotificationPreference', () => ({
  findOne: (...args) => mockPrefFindOne(...args),
}));

const service = require('../../services/realtimeTrackingService');

describe('realtimeTrackingService payloads', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockPrefFindOne.mockReturnValue(chainNull());
  });

  test('startTrackingSession returns the TrackingSession contract', async () => {
    mockSessionFindOneAndUpdate.mockResolvedValue({});
    const result = await service.startTrackingSession({
      appointmentId: 'appt-1',
      workerId: 'worker-1',
      clientLocation: { lat: -33.86, lng: 151.2 },
    });
    expect(result).toEqual(
      expect.objectContaining({
        sessionId: 'appt-1',
        appointmentId: 'appt-1',
        workerId: 'worker-1',
        status: 'started',
        startTime: expect.any(Date),
      })
    );
  });

  test('getLiveTrackingData returns flat location fields plus nested currentLocation', async () => {
    const ts = new Date('2026-12-20T01:00:00.000Z');
    const session = {
      appointmentId: 'appt-1',
      workerId: 'worker-1',
      status: 'active',
      progress: 20,
      clientLocation: { lat: -33.86, lng: 151.2 },
      locations: [{ latitude: -33.861, longitude: 151.21, accuracy: 8, timestamp: ts }],
      insideGeofence: false,
      lastUpdate: ts,
      save: jest.fn(),
    };
    mockSessionFindOne.mockResolvedValue(session);

    const live = await service.getLiveTrackingData('appt-1');
    expect(live.tracking).toBe(true);
    expect(live.latitude).toBe(-33.861);
    expect(live.longitude).toBe(151.21);
    expect(live.accuracy).toBe(8);
    expect(live.timestamp).toBe(ts);
    expect(live.currentLocation).toEqual({
      latitude: -33.861,
      longitude: 151.21,
      accuracy: 8,
      timestamp: ts,
    });
    expect(live.eta === null || typeof live.eta === 'number').toBe(true);
    expect(live.distance === null || typeof live.distance === 'number').toBe(true);
  });

  test('getLiveTrackingData reports tracking:false before the first GPS point', async () => {
    mockSessionFindOne.mockResolvedValue({
      appointmentId: 'appt-1',
      workerId: 'worker-1',
      status: 'active',
      locations: [],
      save: jest.fn(),
    });
    const live = await service.getLiveTrackingData('appt-1');
    expect(live).toEqual(
      expect.objectContaining({ appointmentId: 'appt-1', status: 'active', tracking: false })
    );
  });

  test('stopTrackingSession returns sessionId and completed status', async () => {
    const start = new Date('2026-12-20T00:00:00.000Z');
    const session = {
      appointmentId: 'appt-1',
      workerId: 'worker-1',
      startTime: start,
      endTime: null,
      status: 'active',
      locations: [{ latitude: -33.86, longitude: 151.2, accuracy: 5, timestamp: start }],
      statusHistory: [],
      arrivalTime: null,
      departureTime: null,
      save: jest.fn(),
    };
    mockSessionFindOne.mockResolvedValue(session);

    const summary = await service.stopTrackingSession({ appointmentId: 'appt-1' });
    expect(summary).toEqual(
      expect.objectContaining({
        sessionId: 'appt-1',
        appointmentId: 'appt-1',
        status: 'completed',
        workerId: 'worker-1',
      })
    );
    expect(session.status).toBe('completed');
    expect(session.save).toHaveBeenCalled();
  });

  test('expireStaleTrackingSessions closes stale active sessions only', async () => {
    const staleDoc = {
      appointmentId: 'appt-stale',
      status: 'active',
      startTime: new Date('2026-12-20T00:00:00.000Z'),
      lastUpdate: new Date('2026-12-20T00:05:00.000Z'),
      endTime: null,
      save: jest.fn(),
    };
    mockSessionFind.mockResolvedValue([staleDoc]);

    const now = new Date('2026-12-20T02:00:00.000Z');
    const result = await service.expireStaleTrackingSessions({ olderThanMinutes: 30, now });

    expect(mockSessionFind).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'active',
        $or: expect.any(Array),
      })
    );
    expect(result.expired).toBe(1);
    expect(result.olderThanMinutes).toBe(30);
    expect(staleDoc.status).toBe('stale');
    expect(staleDoc.endTime).toEqual(staleDoc.lastUpdate);
    expect(staleDoc.save).toHaveBeenCalled();
  });

  test('location sharing disabled hides live data and rejects updates', async () => {
    mockPrefFindOne.mockReturnValue({
      select: () => ({ lean: async () => ({ locationSharingEnabled: false }) }),
    });

    await expect(
      service.startTrackingSession({ appointmentId: 'appt-1', workerId: 'worker@example.com' })
    ).rejects.toMatchObject({ statusCode: 403 });

    await expect(
      service.updateWorkerLocation({
        appointmentId: 'appt-1',
        workerId: 'worker@example.com',
        latitude: -33.86,
        longitude: 151.2,
      })
    ).rejects.toMatchObject({ statusCode: 403 });

    mockSessionFindOne.mockResolvedValue({
      appointmentId: 'appt-1',
      workerId: 'worker@example.com',
      status: 'active',
      locations: [{ latitude: -33.86, longitude: 151.2, accuracy: 5, timestamp: new Date() }],
      save: jest.fn(),
    });
    await expect(service.getLiveTrackingData('appt-1')).resolves.toBeNull();
  });

  test('live data is only exposed within the scheduled shift plus tolerance', async () => {
    const session = {
      appointmentId: 'appt-1',
      workerId: 'worker@example.com',
      status: 'active',
      locations: [{ latitude: -33.86, longitude: 151.2, accuracy: 5, timestamp: new Date() }],
      save: jest.fn(),
    };
    mockSessionFindOne.mockResolvedValue(session);

    const {
      resolveShiftWindowForAppointment,
      isWithinShiftTolerance,
    } = service._internal;

    // No resolvable shift -> allowed (assignment mock returns null).
    expect(await resolveShiftWindowForAppointment({ appointmentId: 'appt-1', workerId: 'w' })).toBeNull();
    expect(isWithinShiftTolerance(null, new Date())).toBe(true);

    const window = {
      startAt: new Date('2026-12-20T00:00:00.000Z'),
      endAt: new Date('2026-12-20T04:00:00.000Z'),
    };
    expect(isWithinShiftTolerance(window, new Date('2026-12-20T04:29:00.000Z'), 30)).toBe(true);
    expect(isWithinShiftTolerance(window, new Date('2026-12-20T04:31:00.000Z'), 30)).toBe(false);
    expect(isWithinShiftTolerance(window, new Date('2026-12-19T23:29:00.000Z'), 30)).toBe(false);
    expect(isWithinShiftTolerance(window, new Date('2026-12-19T23:31:00.000Z'), 30)).toBe(true);
  });

  test('updateWorkerLocation restarts an existing closed session instead of inserting a duplicate', async () => {
    const restarted = {
      appointmentId: 'appt-1',
      workerId: 'worker@example.com',
      status: 'active',
      locations: [],
      clientLocation: null,
      save: jest.fn(async function save() {}),
    };
    mockSessionFindOne.mockResolvedValue(null);
    mockSessionFindOneAndUpdate.mockResolvedValue(restarted);

    const result = await service.updateWorkerLocation({
      appointmentId: 'appt-1',
      workerId: 'worker@example.com',
      latitude: -33.86,
      longitude: 151.2,
      accuracy: 6,
    });

    expect(mockSessionCreate).not.toHaveBeenCalled();
    expect(mockSessionFindOneAndUpdate).toHaveBeenCalledWith(
      { appointmentId: 'appt-1' },
      expect.objectContaining({
        $set: expect.objectContaining({
          status: 'active',
          locations: [],
          endTime: null,
        }),
      }),
      expect.objectContaining({ upsert: true })
    );
    expect(result.latitude).toBe(-33.86);
    expect(result.longitude).toBe(151.2);
    expect(restarted.locations).toHaveLength(1);
  });
});
