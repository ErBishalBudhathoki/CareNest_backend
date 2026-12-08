/**
 * Unit tests for registration-aware (unregistered provider) pricing rules.
 *
 * Covers the owner's directives:
 *  - registration status is per organisation (undefined = registered)
 *  - unregistered providers cannot charge the cap on modifier categories
 *    (charge clamped below the required % threshold)
 *  - blocked categories are excluded with a warning unless an explicit
 *    override with a documented reason is supplied
 *  - rules only bite from the 2027-01-01 effective date
 */

jest.mock('../../models/Organization');
jest.mock('../../models/SupportItem');
jest.mock('../../utils/logger', () => ({
  createLogger: () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }),
}));

const Organization = require('../../models/Organization');
const SupportItem = require('../../models/SupportItem');
const service = require('../../services/ndisRegistrationPricingService');

function mockOrg(isRegistered) {
  Organization.findById.mockReturnValue({
    select: jest.fn().mockReturnValue({
      lean: jest.fn().mockResolvedValue(
        isRegistered === null
          ? { _id: 'org1' }
          : { _id: 'org1', ndisRegistration: { isRegistered } }
      ),
    }),
  });
}

function mockItem(categoryNumber, nationalCap = 73.58) {
  SupportItem.findOne.mockReturnValue({
    sort: jest.fn().mockReturnValue({
      lean: jest.fn().mockResolvedValue({
        supportItemNumber: '01_004_0107_1_1',
        supportCategoryNumberPACE: categoryNumber,
        priceCaps: { national: nationalCap },
      }),
    }),
  });
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe('resolveItemRule', () => {
  const item = (cat) => ({ supportCategoryNumberPACE: cat });

  test('registered orgs are never affected', () => {
    const rule = service.resolveItemRule({
      isRegistered: true,
      supportItem: item('4'),
      serviceDate: new Date('2027-06-01'),
    });
    expect(rule.applies).toBe(false);
  });

  test('rules do not bite before the 2027 effective date', () => {
    const rule = service.resolveItemRule({
      isRegistered: false,
      supportItem: item('4'),
      serviceDate: new Date('2026-12-31T23:59:59Z'),
    });
    expect(rule.applies).toBe(false);
  });

  test('modifier categories resolve with the right factor', () => {
    const p = service.resolveItemRule({
      isRegistered: false,
      supportItem: item('4'),
      serviceDate: new Date('2027-01-01'),
    });
    expect(p).toMatchObject({ applies: true, kind: 'modifier', key: 'participation', factor: 0.8 });

    const d = service.resolveItemRule({
      isRegistered: false,
      supportItem: item('1'),
      serviceDate: new Date('2027-02-01'),
    });
    expect(d).toMatchObject({ applies: true, kind: 'modifier', key: 'dailyLiving', factor: 0.94 });
  });

  test('blocked categories resolve as blocked', () => {
    for (const cat of ['8', '12', '16', '6']) {
      const rule = service.resolveItemRule({
        isRegistered: false,
        supportItem: item(cat),
        serviceDate: new Date('2027-01-01'),
      });
      expect(rule).toMatchObject({ applies: true, kind: 'blocked' });
    }
  });

  test('categories out of scope are unaffected', () => {
    const rule = service.resolveItemRule({
      isRegistered: false,
      supportItem: item('5'),
      serviceDate: new Date('2027-01-01'),
    });
    expect(rule.applies).toBe(false);
  });
});

describe('getRegistrationStatus', () => {
  test('undefined ndisRegistration means registered (legacy-safe)', async () => {
    mockOrg(null);
    const status = await service.getRegistrationStatus('org1');
    expect(status.isRegistered).toBe(true);
  });

  test('explicit false means unregistered', async () => {
    mockOrg(false);
    const status = await service.getRegistrationStatus('org1');
    expect(status.isRegistered).toBe(false);
  });
});

describe('thresholdFor', () => {
  test('clamps cap by the modifier factor', () => {
    const rule = { applies: true, kind: 'modifier', factor: 0.8, pct: -20 };
    expect(service.thresholdFor({ rule, cap: 73.58 })).toBe(58.86);
    const d = { applies: true, kind: 'modifier', factor: 0.94, pct: -6 };
    expect(service.thresholdFor({ rule: d, cap: 73.58 })).toBe(69.17);
  });
});

describe('validateLine', () => {
  test('charging the cap on a modifier item fails for unregistered orgs', async () => {
    mockOrg(false);
    mockItem('4');
    const res = await service.validateLine({
      organizationId: 'org1',
      supportItemNumber: 'X',
      serviceDate: new Date('2027-01-15'),
      unitPrice: 73.58,
    });
    expect(res.ok).toBe(false);
    expect(res.threshold).toBe(58.86);
    expect(res.errors[0]).toMatch(/at most 58.86/);
  });

  test('charging at or below the threshold passes', async () => {
    mockOrg(false);
    mockItem('4');
    const res = await service.validateLine({
      organizationId: 'org1',
      supportItemNumber: 'X',
      serviceDate: new Date('2027-01-15'),
      unitPrice: 58.86,
    });
    expect(res.ok).toBe(true);
  });

  test('registered orgs may charge the cap', async () => {
    mockOrg(true);
    mockItem('4');
    const res = await service.validateLine({
      organizationId: 'org1',
      supportItemNumber: 'X',
      serviceDate: new Date('2027-01-15'),
      unitPrice: 73.58,
    });
    expect(res.ok).toBe(true);
  });

  test('blocked items need an explicit override with a reason', async () => {
    mockOrg(false);
    mockItem('12');

    const blocked = await service.validateLine({
      organizationId: 'org1',
      supportItemNumber: 'X',
      serviceDate: new Date('2027-01-15'),
      unitPrice: 100,
    });
    expect(blocked.ok).toBe(false);
    expect(blocked.errors[0]).toMatch(/cannot be invoiced by an unregistered provider/);

    const noReason = await service.validateLine({
      organizationId: 'org1',
      supportItemNumber: 'X',
      serviceDate: new Date('2027-01-15'),
      unitPrice: 100,
      overrideBlocked: true,
    });
    expect(noReason.ok).toBe(false);
    expect(noReason.errors[0]).toMatch(/overrideReason is required/);

    const overridden = await service.validateLine({
      organizationId: 'org1',
      supportItemNumber: 'X',
      serviceDate: new Date('2027-01-15'),
      unitPrice: 100,
      overrideBlocked: true,
      overrideReason: 'Client-specific care plan requires this support',
    });
    expect(overridden.ok).toBe(true);
    expect(overridden.warnings.join(' ')).toMatch(/override/);
  });
});

describe('applyToLookupResult (pricing lookup chokepoint)', () => {
  const baseResult = () => ({ price: 73.58, priceCap: 73.58, source: 'ndis' });

  test('registered orgs get the result unchanged', async () => {
    mockOrg(true);
    const result = baseResult();
    const out = await service.applyToLookupResult({
      organizationId: 'org1',
      supportItemNumber: 'X',
      result,
    });
    expect(out.price).toBe(73.58);
    expect(out.registrationAdjustment).toBeUndefined();
  });

  test('unregistered modifier quote is clamped below the cap', async () => {
    // The policy is effective 2027-01-01; simulate a quote date inside it.
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2027-06-01T00:00:00Z'));
    try {
      mockOrg(false);
      mockItem('4');
      const out = await service.applyToLookupResult({
        organizationId: 'org1',
        supportItemNumber: 'X',
        result: baseResult(),
      });
      expect(out.price).toBe(58.86);
      expect(out.registrationAdjustment).toMatchObject({
        key: 'participation',
        cap: 73.58,
        threshold: 58.86,
        adjustedFrom: 73.58,
      });
    } finally {
      jest.useRealTimers();
    }
  });

  test('unregistered blocked quote is flagged, not clamped', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2027-06-01T00:00:00Z'));
    try {
      mockOrg(false);
      mockItem('12');
      const out = await service.applyToLookupResult({
        organizationId: 'org1',
        supportItemNumber: 'X',
        result: baseResult(),
      });
      expect(out.registrationBlocked).toMatchObject({ key: 'therapy_nursing' });
      expect(out.price).toBe(73.58);
    } finally {
      jest.useRealTimers();
    }
  });

  test('quotes before the effective date are never clamped', async () => {
    mockOrg(false);
    mockItem('4');
    const out = await service.applyToLookupResult({
      organizationId: 'org1',
      supportItemNumber: 'X',
      result: baseResult(),
    });
    expect(out.price).toBe(73.58);
    expect(out.registrationAdjustment).toBeUndefined();
  });

  test('lookup before the effective date is unchanged', async () => {
    mockOrg(false);
    mockItem('4');
    // resolveItemRule uses new Date() internally; simulate pre-2027 by
    // asserting via the rule resolver boundary instead of time travel:
    const rule = service.resolveItemRule({
      isRegistered: false,
      supportItem: { supportCategoryNumberPACE: '4' },
      serviceDate: new Date('2026-06-01'),
    });
    expect(rule.applies).toBe(false);
  });
});

describe('applyRuleToLine', () => {
  const status = { organizationId: 'org1', isRegistered: false };

  test('modifier clamps the charge and records provenance', () => {
    const item = {
      ndisItemNumber: 'X',
      unitPrice: 73.58,
      quantity: 2,
      totalPrice: 147.16,
      pricingMetadata: {},
    };
    const outcome = service.applyRuleToLine(item, {
      status,
      supportItem: { supportCategoryNumberPACE: '4', priceCaps: { national: 73.58 } },
      serviceDate: new Date('2027-01-15'),
    });
    expect(outcome.include).toBe(true);
    expect(item.unitPrice).toBe(58.86);
    expect(item.totalPrice).toBe(117.72);
    expect(item.pricingMetadata.registrationAdjustment).toMatchObject({
      key: 'participation',
      cap: 73.58,
      threshold: 58.86,
      adjustedFrom: 73.58,
    });
  });

  test('blocked items are excluded unless overridden', () => {
    const base = () => ({
      ndisItemNumber: 'X',
      unitPrice: 100,
      quantity: 1,
      totalPrice: 100,
      pricingMetadata: {},
    });
    const excluded = service.applyRuleToLine(base(), {
      status,
      supportItem: { supportCategoryNumberPACE: '8', priceCaps: { national: 100 } },
      serviceDate: new Date('2027-01-15'),
    });
    expect(excluded.include).toBe(false);

    const kept = service.applyRuleToLine(base(), {
      status,
      supportItem: { supportCategoryNumberPACE: '8', priceCaps: { national: 100 } },
      serviceDate: new Date('2027-01-15'),
      allowBlockedItems: true,
      overrideReason: 'Care plan requires it',
    });
    expect(kept.include).toBe(true);
  });
});