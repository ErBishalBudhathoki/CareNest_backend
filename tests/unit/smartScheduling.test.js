/**
 * Smart Scheduling: service expectations, availability, demand, matcher and
 * draft approval.
 */

jest.mock('../../config/logger', () => ({
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  security: jest.fn(),
  business: jest.fn(),
  debug: jest.fn(),
}));

const chain = (value) => {
  const c = {
    lean: async () => value,
    select: () => c,
    sort: () => c,
    limit: () => c,
  };
  return c;
};

const mockPatternFind = jest.fn();
const mockPatternUpdateMany = jest.fn().mockResolvedValue({ modifiedCount: 0 });
const mockPatternCreate = jest.fn();
jest.mock('../../models/ClientServicePattern', () => ({
  find: (...a) => mockPatternFind(...a),
  findOne: jest.fn(),
  updateMany: (...a) => mockPatternUpdateMany(...a),
  create: (...a) => mockPatternCreate(...a),
}));

const mockAssignmentFind = jest.fn();
const mockAssignmentFindOne = jest.fn();
const mockAssignmentCreate = jest.fn();
jest.mock('../../models/ClientAssignment', () => ({
  find: (...a) => mockAssignmentFind(...a),
  findOne: (...a) => mockAssignmentFindOne(...a),
  create: (...a) => mockAssignmentCreate(...a),
}));

const mockShiftFind = jest.fn();
const mockShiftFindOne = jest.fn();
const mockShiftCreate = jest.fn();
jest.mock('../../models/Shift', () => ({
  find: (...a) => mockShiftFind(...a),
  findOne: (...a) => mockShiftFindOne(...a),
  create: (...a) => mockShiftCreate(...a),
}));

const mockClientFind = jest.fn();
jest.mock('../../models/Client', () => ({
  find: (...a) => mockClientFind(...a),
  findOne: jest.fn(),
}));

const mockRocFind = jest.fn();
jest.mock('../../models/SILRosterOfCare', () => ({
  find: (...a) => mockRocFind(...a),
  findOne: jest.fn(),
}));

const mockOccupancyCount = jest.fn().mockResolvedValue(1);
jest.mock('../../models/SILOccupancy', () => ({
  countDocuments: (...a) => mockOccupancyCount(...a),
}));

const mockRequiredStaff = jest.fn().mockResolvedValue({ requiredStaff: 1, ruleId: null });
jest.mock('../../services/silRatioService', () => ({
  requiredStaff: (...a) => mockRequiredStaff(...a),
}));

const mockUserOrgFind = jest.fn();
jest.mock('../../models/UserOrganization', () => ({
  find: (...a) => mockUserOrgFind(...a),
}));

const mockUserFind = jest.fn();
jest.mock('../../models/User', () => ({
  find: (...a) => mockUserFind(...a),
  findById: jest.fn(),
}));

const mockAvailabilityFind = jest.fn();
const mockAvailabilityFindOne = jest.fn();
const mockAvailabilityFindOneAndUpdate = jest.fn();
jest.mock('../../models/EmployeeAvailability', () => ({
  find: (...a) => mockAvailabilityFind(...a),
  findOne: (...a) => mockAvailabilityFindOne(...a),
  findOneAndUpdate: (...a) => mockAvailabilityFindOneAndUpdate(...a),
}));

const mockRequestFind = jest.fn();
jest.mock('../../models/Request', () => ({ find: (...a) => mockRequestFind(...a) }));
const mockLeaveRequestFind = jest.fn();
jest.mock('../../models/LeaveRequest', () => ({ find: (...a) => mockLeaveRequestFind(...a) }));
const mockCertFind = jest.fn();
jest.mock('../../models/Certification', () => ({ find: (...a) => mockCertFind(...a) }));

const mockDraftCreate = jest.fn();
const mockDraftFindOne = jest.fn();
jest.mock('../../models/AutoScheduleDraft', () => ({
  create: (...a) => mockDraftCreate(...a),
  findOne: (...a) => mockDraftFindOne(...a),
  find: jest.fn(() => chain([])),
}));

const availabilityService = require('../../services/availabilityService');
const patternService = require('../../services/clientServicePatternService');
const demandService = require('../../services/autoScheduleDemandService');
const matcher = require('../../services/autoScheduleMatcher');
const autoScheduleService = require('../../services/autoScheduleService');

const ORG = '64b0000000000000000000aa';
const CLIENT_ID = '64b0000000000000000000c1';
const EMP1 = '64b0000000000000000000e1';
const EMP2 = '64b0000000000000000000e2';
const PATTERN_ID = '64b0000000000000000000f1';
const ROC_ID = '64b0000000000000000000f2';
const PROPERTY_ID = '64b0000000000000000000f3';

function resetDefaultMocks() {
  jest.clearAllMocks();
  mockPatternFind.mockReturnValue(chain([]));
  mockPatternUpdateMany.mockResolvedValue({ modifiedCount: 0 });
  mockPatternCreate.mockImplementation(async (doc) => ({ _id: PATTERN_ID, ...doc }));
  mockAssignmentFind.mockReturnValue(chain([]));
  mockAssignmentFindOne.mockResolvedValue(null);
  mockAssignmentCreate.mockImplementation(async (doc) => ({ _id: '64b0000000000000000000a1', ...doc, save: jest.fn() }));
  mockShiftFind.mockReturnValue(chain([]));
  mockShiftFindOne.mockResolvedValue(null);
  mockShiftCreate.mockImplementation(async (doc) => ({ _id: '64b0000000000000000000b1', ...doc }));
  mockClientFind.mockReturnValue(chain([]));
  mockRocFind.mockReturnValue(chain([]));
  mockOccupancyCount.mockResolvedValue(1);
  mockRequiredStaff.mockResolvedValue({ requiredStaff: 1, ruleId: null });
  mockUserOrgFind.mockReturnValue(chain([]));
  mockUserFind.mockReturnValue(chain([]));
  mockAvailabilityFind.mockReturnValue(chain([]));
  mockRequestFind.mockReturnValue(chain([]));
  mockLeaveRequestFind.mockReturnValue(chain([]));
  mockCertFind.mockReturnValue(chain([]));
}

describe('availabilityService', () => {
  beforeEach(resetDefaultMocks);

  test('slot fits weekly windows, exceptions override and overnight slots need both days', () => {
    const avail = {
      weeklyWindows: [
        { day: 1, startTime: '09:00', endTime: '17:00' }, // Monday
        { day: 2, startTime: '22:00', endTime: '06:00' }, // Tuesday overnight
      ],
      exceptions: [{ date: '2026-12-21', available: false }, { date: '2026-12-22', available: true, startTime: '10:00', endTime: '12:00' }],
    };
    // 2026-12-21 is a Monday
    expect(availabilityService.slotWithinAvailability(avail, '2026-12-21', 9 * 60, 12 * 60)).toBe(false); // exception: unavailable
    expect(availabilityService.slotWithinAvailability(avail, '2026-12-28', 9 * 60, 12 * 60)).toBe(true); // Monday window
    expect(availabilityService.slotWithinAvailability(avail, '2026-12-28', 16 * 60, 18 * 60)).toBe(false); // past 17:00
    // 2026-12-22 Tuesday exception overrides windows (10:00-12:00 only)
    expect(availabilityService.slotWithinAvailability(avail, '2026-12-22', 10 * 60, 11 * 60)).toBe(true);
    expect(availabilityService.slotWithinAvailability(avail, '2026-12-22', 13 * 60, 14 * 60)).toBe(false);
    // Overnight Tuesday 22:00 -> Wednesday 06:00
    expect(availabilityService.slotWithinAvailability(avail, '2026-12-29', 22 * 60, 24 * 60 + 6 * 60)).toBe(true);
    expect(availabilityService.slotWithinAvailability(avail, '2026-12-29', 22 * 60, 24 * 60 + 8 * 60)).toBe(false);
    // No record -> unrestricted
    expect(availabilityService.slotWithinAvailability(null, '2026-12-21', 0, 60)).toBe(true);
    // Empty windows -> unrestricted
    expect(availabilityService.slotWithinAvailability({ weeklyWindows: [], exceptions: [] }, '2026-12-21', 0, 60)).toBe(true);
  });

  test('sanitize rejects bad times and normalises windows', () => {
    expect(() => availabilityService.sanitizeAvailabilityInput({ weeklyWindows: [{ day: 1, startTime: '9am', endTime: '17:00' }] })).toThrow(/HH:MM/);
    const out = availabilityService.sanitizeAvailabilityInput({
      weeklyWindows: [{ day: 1, startTime: '9:00', endTime: '17:00' }],
      maxWeeklyHours: 30,
    });
    expect(out.weeklyWindows[0]).toEqual({ day: 1, startTime: '09:00', endTime: '17:00' });
    expect(out.maxWeeklyHours).toBe(30);
  });
});

describe('clientServicePatternService', () => {
  beforeEach(resetDefaultMocks);

  test('sanitizePatternInput validates days/times', () => {
    const out = patternService.sanitizePatternInput({
      days: ['mon', 'Wed', 'Mon'],
      startTime: '9:00',
      endTime: '12:30',
      breakMinutes: 30,
      preferredEmployeeEmails: ['A@x.com', 'a@x.com'],
    });
    expect(out.days).toEqual(['Mon', 'Wed']);
    expect(out.startTime).toBe('09:00');
    expect(out.breakMinutes).toBe(30);
    expect(out.preferredEmployeeEmails).toEqual(['a@x.com']);
    expect(() => patternService.sanitizePatternInput({ days: [], startTime: '09:00', endTime: '10:00' })).toThrow(/day/i);
    expect(() => patternService.sanitizePatternInput({ days: ['Mon'], startTime: '09:00', endTime: '09:00' })).toThrow();
  });

  test('syncFromAgreement replaces agreement-sourced rows', async () => {
    const agreement = {
      _id: '64b0000000000000000000ag',
      clientId: CLIENT_ID,
      clientEmail: 'c@x.com',
      effectiveFrom: new Date('2026-12-01T00:00:00Z'),
      patterns: [
        { label: 'Self care', days: ['Mon', 'Fri'], startTime: '09:00', endTime: '12:00', ndisItem: { itemNumber: '0101' } },
        { label: 'Invalid row', days: [], startTime: '', endTime: '' },
      ],
    };
    const created = await patternService.syncFromAgreement(ORG, agreement, 'admin@x.com');
    expect(mockPatternUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({ organizationId: ORG, clientId: CLIENT_ID, source: 'agreement', isActive: true }),
      expect.any ? expect.anything() : expect.anything()
    );
    expect(created).toHaveLength(1);
    expect(mockPatternCreate).toHaveBeenCalledWith(
      expect.objectContaining({ source: 'agreement', serviceAgreementId: agreement._id, days: ['Mon', 'Fri'] })
    );
  });

  test('syncFromRosterOfCare mirrors supports with a weekly pattern', async () => {
    const roc = {
      _id: ROC_ID,
      clientId: CLIENT_ID,
      effectiveFrom: new Date('2026-12-01T00:00:00Z'),
      supports: [
        { supportNumber: '0115', supportName: 'Evening', shiftType: 'evening', days: ['Mon', 'Tue'], startTime: '16:00', endTime: '20:00' },
        { supportNumber: '0116', supportName: 'No pattern', days: [], startTime: '', endTime: '' },
      ],
    };
    const created = await patternService.syncFromRosterOfCare(ORG, roc, { clientEmail: 'c@x.com' }, 'admin@x.com');
    expect(created).toHaveLength(1);
    expect(mockPatternCreate).toHaveBeenCalledWith(
      expect.objectContaining({ source: 'sil_roc', rosterOfCareId: ROC_ID, shiftType: 'evening', ndisItem: expect.objectContaining({ itemNumber: '0115' }) })
    );
  });
});

describe('autoScheduleDemandService', () => {
  beforeEach(resetDefaultMocks);

  test('builds weekly slots, skips covered and past, and expands SIL required staff', async () => {
    const patternBase = {
      _id: PATTERN_ID,
      clientId: CLIENT_ID,
      clientEmail: 'c@x.com',
      days: ['Mon'],
      startTime: '09:00',
      endTime: '12:00',
      frequency: 'weekly',
      effectiveFrom: new Date('2026-12-01T00:00:00Z'),
      effectiveTo: null,
      source: 'manual',
      rosterOfCareId: null,
      ndisItem: { itemNumber: '0101' },
      breakMinutes: 0,
      highIntensity: false,
      preferredEmployeeEmails: [],
      requiredCertificationIds: [],
    };
    mockPatternFind.mockReturnValue(
      chain([
        patternBase,
        {
          ...patternBase,
          _id: '64b0000000000000000000f9',
          source: 'sil_roc',
          rosterOfCareId: ROC_ID,
          shiftType: 'day',
          days: ['Tue'],
        },
      ])
    );
    mockClientFind.mockReturnValue(chain([{ _id: CLIENT_ID, clientFirstName: 'Nia', clientLastName: 'Ndia', clientEmail: 'c@x.com', sil: { propertyId: PROPERTY_ID } }]));
    mockRocFind.mockReturnValue(chain([{ _id: ROC_ID, clientId: CLIENT_ID, propertyId: PROPERTY_ID }]));
    mockOccupancyCount.mockResolvedValue(2);
    mockRequiredStaff.mockResolvedValue({ requiredStaff: 2, ruleId: null });
    // Monday 2026-12-21 09:00 already covered by an assignment.
    mockAssignmentFind.mockReturnValue(
      chain([{ clientId: CLIENT_ID, schedule: [{ date: '2026-12-21', startTime: '09:00', endTime: '12:00' }] }])
    );
    // Tuesday 2026-12-22 09:00 SIL shift already exists -> that day's SIL gap is covered.
    mockShiftFind.mockReturnValue(
      chain([{ clientId: CLIENT_ID, startTime: new Date('2026-12-21T22:00:00.000Z') }])
    );

    const demand = await demandService.buildDemand({
      organizationId: ORG,
      from: new Date('2026-12-21T00:00:00Z'),
      to: new Date('2026-12-29T00:00:00Z'),
      now: new Date('2026-12-20T00:00:00Z'),
    });

    // Monday assignment covered + Tuesday SIL shift covered; Tuesday 29th remains (2 staff).
    expect(demand.covered).toHaveLength(2);
    expect(demand.slots.filter((s) => s.kind === 'assignment')).toHaveLength(1);
    expect(demand.slots.filter((s) => s.kind === 'sil_shift')).toHaveLength(2);
    expect(demand.slots.filter((s) => s.kind === 'sil_shift').map((s) => s.requiredStaffIndex).sort()).toEqual([0, 1]);
    expect(mockRequiredStaff).toHaveBeenCalledWith(ORG, expect.objectContaining({ propertyId: PROPERTY_ID, participants: 2, shiftType: 'day' }));
  });

  test('fortnightly patterns only generate every other week and past slots are skipped', async () => {
    mockPatternFind.mockReturnValue(
      chain([
        {
          _id: PATTERN_ID,
          clientId: CLIENT_ID,
          clientEmail: 'c@x.com',
          days: ['Mon'],
          startTime: '09:00',
          endTime: '10:00',
          frequency: 'fortnightly',
          effectiveFrom: new Date('2026-12-21T00:00:00Z'),
          source: 'manual',
          preferredEmployeeEmails: [],
          requiredCertificationIds: [],
        },
      ])
    );
    mockClientFind.mockReturnValue(chain([{ _id: CLIENT_ID, clientFirstName: 'Nia', clientLastName: 'Ndia', clientEmail: 'c@x.com' }]));

    const demand = await demandService.buildDemand({
      organizationId: ORG,
      from: new Date('2026-12-21T00:00:00Z'),
      to: new Date('2027-01-18T00:00:00Z'),
      now: new Date('2026-12-20T00:00:00Z'),
    });
    const dates = demand.slots.map((s) => s.date);
    expect(dates).toEqual(['2026-12-21', '2027-01-04', '2027-01-18']);

    const past = await demandService.buildDemand({
      organizationId: ORG,
      from: new Date('2026-12-21T00:00:00Z'),
      to: new Date('2026-12-22T00:00:00Z'),
      now: new Date('2026-12-21T05:00:00Z'), // after the 09:00 Sydney slot started
    });
    expect(past.slots).toHaveLength(0);
    expect(past.skipped.length).toBeGreaterThan(0);
  });
});

describe('autoScheduleMatcher', () => {
  beforeEach(resetDefaultMocks);

  function baseContextData() {
    mockUserOrgFind.mockReturnValue(chain([{ userId: EMP1 }, { userId: EMP2 }]));
    mockUserFind.mockReturnValue(
      chain([
        { _id: EMP1, email: 'alice@x.com', firstName: 'Alice', lastName: 'A', employmentType: 'permanent_pt', homePostcode: '2000' },
        { _id: EMP2, email: 'bob@x.com', firstName: 'Bob', lastName: 'B', employmentType: 'casual', homePostcode: '2000' },
      ])
    );
    mockClientFind.mockReturnValue(chain([{ _id: CLIENT_ID, clientZip: '2000' }]));
  }

  const slot = {
    kind: 'assignment',
    clientId: CLIENT_ID,
    date: '2026-12-28',
    startTime: '09:00',
    endTime: '12:00',
    startAt: new Date('2026-12-27T22:00:00.000Z'), // 09:00 AEDT
    endAt: new Date('2026-12-28T01:00:00.000Z'),
    breakMinutes: 0,
    preferredEmployeeEmails: ['bob@x.com'],
    requiredCertificationIds: [],
  };

  test('hard constraints exclude leave, conflicts, availability, weekly cap and missing certification', async () => {
    baseContextData();
    mockAvailabilityFind.mockReturnValue(
      chain([
        { userId: EMP1, weeklyWindows: [{ day: 1, startTime: '09:00', endTime: '12:00' }], exceptions: [], maxWeeklyHours: 38 },
      ])
    );
    // Alice already has a conflicting assignment that day.
    mockAssignmentFind.mockReturnValue(
      chain([
        {
          userEmail: 'alice@x.com',
          clientId: CLIENT_ID,
          schedule: [{ date: '2026-12-28', startTime: '10:00', endTime: '11:00' }],
        },
      ])
    );
    const ctx = await matcher.buildContext({ organizationId: ORG });
    const alice = ctx.employees.find((e) => e.email === 'alice@x.com');
    const hard = matcher.checkHardConstraints(ctx, slot, alice);
    expect(hard.ok).toBe(false);
    expect(hard.reasons).toContain('Time conflict with another shift');

    // Leave blocks Bob.
    ctx.leave.push({ userId: EMP2, userEmail: 'bob@x.com', startKey: '2026-12-28', endKey: '2026-12-28' });
    const bob = ctx.employees.find((e) => e.email === 'bob@x.com');
    expect(matcher.checkHardConstraints(ctx, slot, bob).reasons).toContain('On approved leave');

    // Availability blocks Alice on a different day.
    ctx.leave = [];
    ctx.intervals = null;
    const offSlot = { ...slot, date: '2026-12-29', startAt: new Date('2026-12-28T22:00:00.000Z'), endAt: new Date('2026-12-29T01:00:00.000Z') };
    const aliceCtx = { ...ctx, intervalsByEmail: new Map() };
    expect(matcher.checkHardConstraints(aliceCtx, offSlot, alice).reasons).toContain('Outside availability');

    // Certification required but missing.
    const certSlot = { ...slot, requiredCertificationIds: ['64b0000000000000000000cc'] };
    expect(matcher.checkHardConstraints(aliceCtx, certSlot, bob).reasons).toContain('Missing required certification');
  });

  test('ranks by preferred worker/continuity and leaves unfilled slots with a reason', async () => {
    baseContextData();
    const ctx = await matcher.buildContext({ organizationId: ORG });
    const ranked = matcher.rankCandidates(slot, ctx, { limit: 5 });
    expect(ranked.candidates.map((c) => c.employeeEmail)).toEqual(['bob@x.com', 'alice@x.com']);
    expect(ranked.candidates[0].factors.find((f) => f.name === 'Preferred worker').score).toBe(100);
    expect(ranked.candidates[1].factors.find((f) => f.name === 'Preferred worker').score).toBe(0);

    const assigned = matcher.assignRun(
      [slot, { ...slot, preferredEmployeeEmails: [] }, { ...slot, preferredEmployeeEmails: [] }],
      ctx
    );
    expect(assigned[0].status).toBe('proposed');
    expect(assigned[0].employeeEmail).toBe('bob@x.com');
    // Second identical slot goes to Alice (Bob is now busy in this run).
    expect(assigned[1].employeeEmail).toBe('alice@x.com');
    // Third identical slot has nobody left — unfilled with a reason.
    expect(assigned[2].status).toBe('unfilled');
    expect(assigned[2].skipReason).toMatch(/No eligible employee/);
  });
});

describe('autoScheduleMatcher roster filtering', () => {
  beforeEach(resetDefaultMocks);

  test('excludes admin-only and client accounts from candidates', async () => {
    mockUserOrgFind.mockReturnValue(chain([]));
    mockUserFind.mockReturnValue(
      chain([
        { _id: EMP1, email: 'alice@x.com', firstName: 'Alice', lastName: 'A', role: 'employee', roles: ['employee'] },
        { _id: EMP2, email: 'admin@x.com', firstName: 'Ada', lastName: 'Admin', role: 'admin', roles: ['admin'] },
        { _id: '64b0000000000000000000c9', email: 'client@x.com', role: 'client', roles: ['client'] },
      ])
    );
    const ctx = await matcher.buildContext({ organizationId: ORG });
    expect(ctx.employees.map((e) => e.email)).toEqual(['alice@x.com']);
  });
});

describe('autoScheduleService.approveDraft', () => {
  beforeEach(resetDefaultMocks);

  function mockDraftDoc(slots) {
    const doc = {
      _id: '64b0000000000000000000d1',
      organizationId: ORG,
      status: 'draft',
      options: { includeSil: true, includeNonSil: true, maxWeeklyHours: null, respectCertifications: true },
      slots,
      summary: {},
      save: jest.fn(async function save() {}),
    };
    doc.slots = slots.map((s) => ({ ...s, toObject: () => ({ ...s }) }));
    return doc;
  }

  test('approving appends assignment schedule items and creates approved SIL shifts', async () => {
    mockUserOrgFind.mockReturnValue(chain([{ userId: EMP1 }]));
    mockUserFind.mockReturnValue(
      chain([{ _id: EMP1, email: 'alice@x.com', firstName: 'Alice', lastName: 'A', employmentType: 'permanent_pt' }])
    );
    const draft = mockDraftDoc([
      {
        slotId: 'slot-1',
        kind: 'assignment',
        clientId: CLIENT_ID,
        clientEmail: 'c@x.com',
        date: '2026-12-28',
        startTime: '09:00',
        endTime: '12:00',
        startAt: new Date('2026-12-27T22:00:00.000Z'),
        endAt: new Date('2026-12-28T01:00:00.000Z'),
        breakMinutes: 30,
        highIntensity: false,
        ndisItem: { itemNumber: '0101' },
        employeeId: EMP1,
        employeeEmail: 'alice@x.com',
        employeeName: 'Alice A',
        status: 'proposed',
        requiredCertificationIds: [],
      },
      {
        slotId: 'slot-2',
        kind: 'sil_shift',
        clientId: CLIENT_ID,
        clientEmail: 'c@x.com',
        date: '2026-12-29',
        startTime: '16:00',
        endTime: '20:00',
        startAt: new Date('2026-12-29T05:00:00.000Z'),
        endAt: new Date('2026-12-29T09:00:00.000Z'),
        breakMinutes: 0,
        highIntensity: false,
        shiftType: 'evening',
        rosterOfCareId: ROC_ID,
        supportItems: [{ itemNumber: '0115', itemName: 'Evening', unit: 'H' }],
        employeeId: EMP1,
        employeeEmail: 'alice@x.com',
        employeeName: 'Alice A',
        status: 'proposed',
        requiredCertificationIds: [],
      },
    ]);
    mockDraftFindOne.mockResolvedValue(draft);

    const result = await autoScheduleService.approveDraft({
      organizationId: ORG,
      draftId: draft._id,
      actor: 'admin@x.com',
    });

    expect(result.approved).toHaveLength(2);
    expect(result.failed).toHaveLength(0);
    expect(mockAssignmentCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        userEmail: 'alice@x.com',
        clientEmail: 'c@x.com',
        schedule: [expect.objectContaining({ date: '2026-12-28', startTime: '09:00', break: '00:30' })],
      })
    );
    expect(mockShiftCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'approved',
        shiftType: 'evening',
        silRosterOfCareId: ROC_ID,
        employeeEmail: 'alice@x.com',
      })
    );
    expect(draft.status).toBe('approved');
    expect(draft.summary.approvedSlots).toBe(2);
  });

  test('re-validation failure keeps the slot unapproved and reports why', async () => {
    mockUserOrgFind.mockReturnValue(chain([{ userId: EMP1 }]));
    mockUserFind.mockReturnValue(
      chain([{ _id: EMP1, email: 'alice@x.com', firstName: 'Alice', lastName: 'A', employmentType: 'permanent_pt' }])
    );
    mockRequestFind.mockReturnValue(
      chain([{ userId: EMP1, createdBy: 'alice@x.com', details: { startDate: '2026-12-28', endDate: '2026-12-28' } }])
    );
    const draft = mockDraftDoc([
      {
        slotId: 'slot-1',
        kind: 'assignment',
        clientId: CLIENT_ID,
        clientEmail: 'c@x.com',
        date: '2026-12-28',
        startTime: '09:00',
        endTime: '12:00',
        startAt: new Date('2026-12-27T22:00:00.000Z'),
        endAt: new Date('2026-12-28T01:00:00.000Z'),
        breakMinutes: 0,
        highIntensity: false,
        employeeId: EMP1,
        employeeEmail: 'alice@x.com',
        employeeName: 'Alice A',
        status: 'proposed',
        requiredCertificationIds: [],
      },
    ]);
    mockDraftFindOne.mockResolvedValue(draft);

    const result = await autoScheduleService.approveDraft({ organizationId: ORG, draftId: draft._id, actor: 'admin@x.com' });
    expect(result.approved).toHaveLength(0);
    expect(result.failed[0].reasons).toContain('On approved leave');
    expect(mockAssignmentCreate).not.toHaveBeenCalled();
    expect(draft.status).toBe('draft');
  });

  test('SIL multi-staff slots at the same time each get their own shift; unassigned shift is reused', async () => {
    mockUserOrgFind.mockReturnValue(chain([{ userId: EMP1 }, { userId: EMP2 }]));
    mockUserFind.mockReturnValue(
      chain([
        { _id: EMP1, email: 'alice@x.com', firstName: 'Alice', lastName: 'A', employmentType: 'permanent_pt', role: 'employee', roles: ['employee'] },
        { _id: EMP2, email: 'bob@x.com', firstName: 'Bob', lastName: 'B', employmentType: 'permanent_ft', role: 'employee', roles: ['employee'] },
      ])
    );
    const baseSil = {
      kind: 'sil_shift',
      clientId: CLIENT_ID,
      clientEmail: 'c@x.com',
      date: '2026-12-25',
      startTime: '22:00',
      endTime: '05:00',
      startAt: new Date('2026-12-25T11:00:00.000Z'),
      endAt: new Date('2026-12-25T18:00:00.000Z'),
      breakMinutes: 0,
      highIntensity: false,
      shiftType: 'active_night',
      rosterOfCareId: ROC_ID,
      supportItems: [{ itemNumber: '0115', itemName: 'Active night', unit: 'H' }],
      status: 'proposed',
      requiredCertificationIds: [],
    };
    const draft = mockDraftDoc([
      { ...baseSil, slotId: 'slot-a', employeeId: EMP1, employeeEmail: 'alice@x.com', employeeName: 'Alice A', requiredStaffIndex: 0 },
      { ...baseSil, slotId: 'slot-b', employeeId: EMP2, employeeEmail: 'bob@x.com', employeeName: 'Bob B', requiredStaffIndex: 1 },
    ]);
    mockDraftFindOne.mockResolvedValue(draft);

    const result = await autoScheduleService.approveDraft({ organizationId: ORG, draftId: draft._id, actor: 'admin@x.com' });
    expect(result.approved).toHaveLength(2);
    expect(result.failed).toHaveLength(0);
    expect(mockShiftCreate).toHaveBeenCalledTimes(2);
    expect(mockShiftCreate.mock.calls.map((c) => c[0].employeeEmail).sort()).toEqual(['alice@x.com', 'bob@x.com']);
  });

  test('approval reuses an unassigned materialised SIL shift', async () => {
    mockUserOrgFind.mockReturnValue(chain([{ userId: EMP1 }]));
    mockUserFind.mockReturnValue(
      chain([{ _id: EMP1, email: 'alice@x.com', firstName: 'Alice', lastName: 'A', employmentType: 'permanent_pt', role: 'employee', roles: ['employee'] }])
    );
    const unassigned = {
      _id: '64b0000000000000000000b9',
      employeeEmail: '',
      status: 'pending',
      save: jest.fn(async function save() {}),
    };
    mockShiftFindOne.mockResolvedValueOnce(null).mockResolvedValueOnce(unassigned);
    const draft = mockDraftDoc([
      {
        slotId: 'slot-1',
        kind: 'sil_shift',
        clientId: CLIENT_ID,
        clientEmail: 'c@x.com',
        date: '2026-12-25',
        startTime: '22:00',
        endTime: '05:00',
        startAt: new Date('2026-12-25T11:00:00.000Z'),
        endAt: new Date('2026-12-25T18:00:00.000Z'),
        breakMinutes: 0,
        highIntensity: false,
        shiftType: 'active_night',
        rosterOfCareId: ROC_ID,
        supportItems: [],
        employeeId: EMP1,
        employeeEmail: 'alice@x.com',
        employeeName: 'Alice A',
        status: 'proposed',
        requiredCertificationIds: [],
      },
    ]);
    mockDraftFindOne.mockResolvedValue(draft);

    const result = await autoScheduleService.approveDraft({ organizationId: ORG, draftId: draft._id, actor: 'admin@x.com' });
    expect(result.approved).toHaveLength(1);
    expect(mockShiftCreate).not.toHaveBeenCalled();
    expect(unassigned.employeeEmail).toBe('alice@x.com');
    expect(unassigned.status).toBe('approved');
    expect(unassigned.save).toHaveBeenCalled();
  });
});
