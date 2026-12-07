/**
 * Unit tests for the org-scoped payroll adjustment mechanism + cost model data.
 *
 * Covers the owner's hard requirements:
 *  - organisation isolation (cross-org reads/writes are impossible)
 *  - audit trail completeness (who/when/why/what before+after snapshots)
 *  - effective-dated application (override + legacy-rate scaling)
 *  - all-or-nothing apply with compensating rollback
 *  - exact-state revert
 */

jest.mock('../../models/User');
jest.mock('../../models/PayrollAdjustment');
jest.mock('../../utils/logger', () => ({
  createLogger: () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }),
}));

const User = require('../../models/User');
const PayrollAdjustment = require('../../models/PayrollAdjustment');
const service = require('../../services/payrollAdjustmentService');
const {
  resolveDswBucket,
  resolveCostModel,
} = require('../../config/ndisCostModel');

const ACTOR = { userId: 'admin1', email: 'admin@org-a.test', name: 'Org A Admin' };

function makeUser(over = {}) {
  return {
    _id: over._id || 'emp1',
    name: over.name || 'Test Worker',
    email: over.email || 'worker@example.com',
    organizationId: over.organizationId || 'orgA',
    payRate: over.payRate !== undefined ? over.payRate : 0,
    rates: over.rates !== undefined ? over.rates : null,
    award: over.award !== undefined ? over.award : null,
    classificationLevel: over.classificationLevel || null,
    payPoint: over.payPoint || null,
    save: over.save || jest.fn(async function () { return this; }),
  };
}

function mockFindUsers(users) {
  User.find.mockReturnValue({
    select: jest.fn().mockReturnValue({
      lean: jest.fn().mockResolvedValue(users),
    }),
  });
}

function makeDraftAdjustment(over = {}) {
  return {
    _id: over._id || 'adj1',
    organizationId: over.organizationId || 'orgA',
    status: over.status || 'draft',
    name: over.name || 'Dec 2026 SCHADS rise',
    percentRaise: over.percentRaise !== undefined ? over.percentRaise : 15,
    effectiveDate: over.effectiveDate || new Date('2026-12-01T00:00:00Z'),
    reason: over.reason || 'Fair Work SCHADS Schedule E home care decision',
    scope: over.scope || { mode: 'all' },
    affected: over.affected || [],
    save: jest.fn(async function () { return this; }),
  };
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe('cost model reference data', () => {
  test('resolves the 2026-27 model for dates on/after 2026-07-01', () => {
    const model = resolveCostModel(new Date('2026-12-07'));
    expect(model.version).toBe('2026-27');
    expect(model.superannuationRate).toBe(0.12);
    expect(model.marginPct).toBe(0.02);
  });

  test('maps pay points to DSW buckets with the published cost figures', () => {
    expect(resolveDswBucket('2.3').key).toBe('dsw1');
    expect(resolveDswBucket('2.3').costPerBillableHour).toBe(73.58);
    expect(resolveDswBucket('2.4').key).toBe('dsw2');
    expect(resolveDswBucket('3.1').key).toBe('dsw2');
    expect(resolveDswBucket('3.1').costPerBillableHour).toBe(79.6);
    expect(resolveDswBucket('3.2').key).toBe('dsw3');
    expect(resolveDswBucket('4.4').key).toBe('dsw4');
    expect(resolveDswBucket('4.4').costPerBillableHour).toBe(110.44);
  });

  test('returns null for uncovered pay points', () => {
    expect(resolveDswBucket('9.9')).toBeNull();
    expect(resolveDswBucket('')).toBeNull();
  });
});

describe('preview', () => {
  test('projects raised rates and only includes payroll-bearing employees', async () => {
    mockFindUsers([
      makeUser({ _id: 'e1', payRate: 40 }),
      makeUser({ _id: 'e2', rates: { baseRate: 40, sundayRate: 80 } }),
      makeUser({
        _id: 'e3',
        award: { rateOverrides: [{ effectiveFrom: new Date('2026-07-01'), rates: { baseRate: 42 } }] },
      }),
      makeUser({ _id: 'e4', payRate: 0, rates: null, award: null, classificationLevel: null }),
    ]);

    const result = await service.preview('orgA', { percentRaise: 15 });

    expect(User.find).toHaveBeenCalledWith({ organizationId: 'orgA' });
    expect(result).toHaveLength(3); // e4 has no payroll data
    const byId = Object.fromEntries(result.map((r) => [r.employeeId, r]));
    expect(byId.e1.currentBaseRate).toBe(40);
    expect(byId.e1.projectedBaseRate).toBe(46);
    expect(byId.e2.raisesLegacyRates).toBe(true);
    expect(byId.e3.currentBaseRate).toBe(42); // latest applicable override wins
    expect(byId.e3.projectedBaseRate).toBe(48.3);
  });

  test('rejects invalid percentages', async () => {
    await expect(service.preview('orgA', { percentRaise: 0 })).rejects.toThrow(/percentRaise/);
    await expect(service.preview('orgA', { percentRaise: 150 })).rejects.toThrow(/percentRaise/);
  });
});

describe('create (draft)', () => {
  test('requires the documented WHY', async () => {
    await expect(
      service.create('orgA', { name: 'Rise', percentRaise: 15, effectiveDate: '2026-12-01' }, ACTOR)
    ).rejects.toThrow(/reason/);
  });

  test('persists an org-scoped draft with actor', async () => {
    PayrollAdjustment.create.mockImplementation(async (doc) => ({ ...doc, _id: 'adj1' }));
    const adj = await service.create(
      'orgA',
      {
        name: 'Dec 2026 SCHADS home care rise',
        percentRaise: 15,
        effectiveDate: '2026-12-01',
        reason: 'Fair Work Commission SCHADS Schedule E decision, effective Dec 2026',
        source: 'schads_award',
        scope: { mode: 'levels', levels: ['2.3'] },
      },
      ACTOR
    );
    expect(PayrollAdjustment.create).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: 'orgA',
        percentRaise: 15,
        status: 'draft',
        createdBy: ACTOR,
        scope: expect.objectContaining({ mode: 'levels', levels: ['2.3'] }),
      })
    );
    expect(adj._id).toBe('adj1');
  });
});

describe('apply', () => {
  test('adds an effective-dated provenance override, scales payRate, snapshots before/after', async () => {
    const adjustment = makeDraftAdjustment();
    PayrollAdjustment.findOne.mockResolvedValue(adjustment);
    mockFindUsers([makeUser({ _id: 'emp1', payRate: 40 })]);
    const doc = makeUser({ _id: 'emp1', payRate: 40 });
    User.findOne.mockResolvedValue(doc);

    const result = await service.apply('orgA', 'adj1', ACTOR);

    // Org scoping is part of EVERY repository call
    expect(PayrollAdjustment.findOne).toHaveBeenCalledWith({ _id: 'adj1', organizationId: 'orgA' });
    expect(User.findOne).toHaveBeenCalledWith({ _id: 'emp1', organizationId: 'orgA' });

    // Effective-dated override with provenance
    const overrides = doc.award.rateOverrides;
    expect(overrides).toHaveLength(1);
    expect(overrides[0].adjustmentId).toBe('adj1');
    expect(overrides[0].rates.baseRate).toBe(46);
    expect(overrides[0].note).toMatch(/\+15%/);
    expect(overrides[0].effectiveFrom.toISOString().slice(0, 10)).toBe('2026-12-01');

    // Legacy payRate scaled; audit record complete
    expect(doc.payRate).toBe(46);
    expect(doc.save).toHaveBeenCalled();
    expect(result.appliedCount).toBe(1);
    expect(adjustment.status).toBe('applied');
    expect(adjustment.appliedBy).toEqual(ACTOR);
    expect(adjustment.appliedAt).toBeInstanceOf(Date);
    const entry = adjustment.affected[0];
    expect(entry.before.payRate).toBe(40);
    expect(entry.after.newBaseRate).toBe(46);
    expect(entry.after.overrideEffectiveFrom.toISOString().slice(0, 10)).toBe('2026-12-01');
  });

  test('scales legacy fully-resolved rates (category rates win in the engine)', async () => {
    const adjustment = makeDraftAdjustment();
    PayrollAdjustment.findOne.mockResolvedValue(adjustment);
    mockFindUsers([makeUser({ _id: 'emp1', rates: { baseRate: 40, sundayRate: 80, nightShiftRate: 46 } })]);
    const doc = makeUser({ _id: 'emp1', rates: { baseRate: 40, sundayRate: 80, nightShiftRate: 46 } });
    User.findOne.mockResolvedValue(doc);

    await service.apply('orgA', 'adj1', ACTOR);

    expect(doc.rates.baseRate).toBe(46);
    expect(doc.rates.sundayRate).toBe(92);
    expect(doc.rates.nightShiftRate).toBe(52.9);
  });

  test('org B can never fetch or apply org A adjustments', async () => {
    PayrollAdjustment.findOne.mockResolvedValue(null);
    await expect(service.apply('orgB', 'adj1', ACTOR)).rejects.toThrow(/not found/i);
    expect(PayrollAdjustment.findOne).toHaveBeenCalledWith({ _id: 'adj1', organizationId: 'orgB' });
  });

  test('refuses to re-apply a non-draft adjustment', async () => {
    PayrollAdjustment.findOne.mockResolvedValue(makeDraftAdjustment({ status: 'applied' }));
    await expect(service.apply('orgA', 'adj1', ACTOR)).rejects.toThrow(/already applied/);
  });

  test('all-or-nothing: a mid-apply failure rolls back already-applied employees', async () => {
    const adjustment = makeDraftAdjustment();
    PayrollAdjustment.findOne.mockResolvedValue(adjustment);
    mockFindUsers([makeUser({ _id: 'e1', payRate: 40 }), makeUser({ _id: 'e2', payRate: 30 })]);

    const u1 = makeUser({ _id: 'e1', payRate: 40 });
    const u2 = makeUser({
      _id: 'e2',
      payRate: 30,
      save: jest.fn(async () => { throw new Error('db write failed'); }),
    });
    User.findOne.mockImplementation(async ({ _id }) => (_id === 'e1' ? u1 : u2));

    await expect(service.apply('orgA', 'adj1', ACTOR)).rejects.toThrow(/rolled back/);
    // e1 was applied (payRate 46) then restored by the compensating rollback
    expect(u1.payRate).toBe(40);
    expect(u1.save.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(adjustment.status).toBe('draft'); // never marked applied
  });
});

describe('revert', () => {
  test('restores the exact before-snapshot and records who/when/why', async () => {
    const adjustment = makeDraftAdjustment({ status: 'applied' });
    adjustment.affected = [
      {
        employeeId: 'emp1',
        employeeName: 'Test Worker',
        status: 'applied',
        before: { payRate: 40, rates: null, rateOverrides: null },
        after: { payRate: 46, rates: null, newBaseRate: 46 },
      },
    ];
    PayrollAdjustment.findOne.mockResolvedValue(adjustment);
    const doc = makeUser({
      _id: 'emp1',
      payRate: 46,
      award: {
        rateOverrides: [
          { effectiveFrom: new Date('2026-12-01'), adjustmentId: 'adj1', rates: { baseRate: 46 }, note: 'x' },
        ],
      },
    });
    User.findOne.mockResolvedValue(doc);

    const reverted = await service.revert('orgA', 'adj1', ACTOR, 'Wrong cohort — rise reserved for home care stream');

    expect(User.findOne).toHaveBeenCalledWith({ _id: 'emp1', organizationId: 'orgA' });
    expect(doc.payRate).toBe(40);
    expect(doc.award.rateOverrides).toHaveLength(0); // adjustment override removed
    expect(reverted.status).toBe('reverted');
    expect(reverted.revertedBy).toEqual(ACTOR);
    expect(reverted.revertReason).toMatch(/Wrong cohort/);
    expect(adjustment.save).toHaveBeenCalled();
  });

  test('requires a documented revert reason', async () => {
    PayrollAdjustment.findOne.mockResolvedValue(makeDraftAdjustment({ status: 'applied' }));
    await expect(service.revert('orgA', 'adj1', ACTOR, 'nope')).rejects.toThrow(/revertReason/);
  });

  test('org B cannot revert org A adjustments', async () => {
    PayrollAdjustment.findOne.mockResolvedValue(null);
    await expect(
      service.revert('orgB', 'adj1', ACTOR, 'trying to cross the tenant boundary')
    ).rejects.toThrow(/not found/i);
  });
});

describe('list (audit trail)', () => {
  test('queries are org-scoped', async () => {
    const chain = {
      sort: jest.fn().mockReturnThis(),
      skip: jest.fn().mockReturnThis(),
      limit: jest.fn().mockReturnThis(),
      select: jest.fn().mockReturnThis(),
      lean: jest.fn().mockResolvedValue([]),
    };
    PayrollAdjustment.find.mockReturnValue(chain);
    PayrollAdjustment.countDocuments.mockResolvedValue(0);

    await service.list('orgA', {});
    expect(PayrollAdjustment.find).toHaveBeenCalledWith({ organizationId: 'orgA' });
  });
});
