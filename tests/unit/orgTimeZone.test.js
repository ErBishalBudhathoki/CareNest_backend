/**
 * Organisation state time zone: state → IANA mapping, org lookup, and the
 * scheduling helpers that interpret wall-clock schedule times in that zone.
 */

jest.mock('../../config/logger', () => ({
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  security: jest.fn(),
  business: jest.fn(),
  debug: jest.fn(),
}));

const mockOrgFindById = jest.fn();
jest.mock('../../models/Organization', () => ({
  findById: (...args) => mockOrgFindById(...args),
}));

const { timeZoneForState, getOrgTimeZone, clearOrgTimeZoneCache } = require('../../utils/orgTimeZone');
const { toShiftDateTime } = require('../../services/chatWindowPolicy');
const SchedulerService = require('../../services/schedulerService');

const chain = (value) => ({ select: () => ({ lean: async () => value }) });

describe('orgTimeZone', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    clearOrgTimeZoneCache();
  });

  test('maps Australian states and territories to IANA zones', () => {
    expect(timeZoneForState('NSW')).toBe('Australia/Sydney');
    expect(timeZoneForState('N.S.W.')).toBe('Australia/Sydney');
    expect(timeZoneForState('New South Wales')).toBe('Australia/Sydney');
    expect(timeZoneForState('ACT')).toBe('Australia/Canberra');
    expect(timeZoneForState('A.C.T.')).toBe('Australia/Canberra');
    expect(timeZoneForState('Victoria')).toBe('Australia/Melbourne');
    expect(timeZoneForState('QLD')).toBe('Australia/Brisbane');
    expect(timeZoneForState('SA')).toBe('Australia/Adelaide');
    expect(timeZoneForState('WA')).toBe('Australia/Perth');
    expect(timeZoneForState('TAS')).toBe('Australia/Hobart');
    expect(timeZoneForState('NT')).toBe('Australia/Darwin');
    expect(timeZoneForState('')).toBe('Australia/Sydney');
    expect(timeZoneForState('Unknown')).toBe('Australia/Sydney');
  });

  test('resolves and caches the organisation state zone', async () => {
    mockOrgFindById.mockReturnValue(chain({ address: { state: 'ACT' } }));
    expect(await getOrgTimeZone('org-1')).toBe('Australia/Canberra');
    expect(await getOrgTimeZone('org-1')).toBe('Australia/Canberra');
    expect(mockOrgFindById).toHaveBeenCalledTimes(1);

    mockOrgFindById.mockReturnValue(chain({ address: { state: 'WA' } }));
    expect(await getOrgTimeZone('org-2')).toBe('Australia/Perth');
  });

  test('schedule wall-clock times are converted using the state zone (incl. DST)', () => {
    // Summer (AEDT, UTC+11) for NSW/ACT; Perth has no DST (UTC+8).
    expect(toShiftDateTime('2026-12-21', '09:00', 'Australia/Sydney').toISOString()).toBe('2026-12-20T22:00:00.000Z');
    expect(toShiftDateTime('2026-12-21', '09:00', 'Australia/Canberra').toISOString()).toBe('2026-12-20T22:00:00.000Z');
    expect(toShiftDateTime('2026-12-21', '09:00', 'Australia/Perth').toISOString()).toBe('2026-12-21T01:00:00.000Z');
    // Winter: Sydney is AEST (UTC+10).
    expect(toShiftDateTime('2026-07-01', '09:00', 'Australia/Sydney').toISOString()).toBe('2026-06-30T23:00:00.000Z');
  });

  test('assignment-backed shifts use the organisation state zone', () => {
    expect(SchedulerService._combineDateAndTime('2026-12-21', '09:00', 'Australia/Sydney').toISOString())
      .toBe('2026-12-20T22:00:00.000Z');
    expect(SchedulerService._combineDateAndTime('2026-12-21', '09:00', 'Australia/Adelaide').toISOString())
      .toBe('2026-12-20T22:30:00.000Z');
    expect(SchedulerService._combineDateAndTime('2026-12-21', '09:00', 'Australia/Brisbane').toISOString())
      .toBe('2026-12-20T23:00:00.000Z');
  });
});
