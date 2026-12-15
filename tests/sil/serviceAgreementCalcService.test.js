jest.mock('../../config/logger', () => ({
  warn: jest.fn(),
  error: jest.fn(),
  info: jest.fn(),
}));

const calc = require('../../services/serviceAgreementCalcService');

const STD_SIL_DAY = {
  supportNumber: '01_801_0138_1_1',
  supportName: 'Supported Independent Living - Standard - Weekday Daytime',
  shiftType: 'day',
  hoursPerWeek: 10,
  unitPrice: 73.58,
  phSupportNumber: '01_806_0138_1_1',
  phUnitPrice: 163.46,
  days: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'],
  gstCode: 'P2',
};

function supportItemModel(rows) {
  const findOne = jest.fn((filter) => {
    const match = rows.find((row) =>
      Object.entries(filter).every(([key, value]) => {
        if (key === '$or') return true;
        if (key === 'isActive' || key === 'isLegacy') return true;
        if (key === 'startDate') return true;
        return row[key] === value;
      }),
    );
    return {
      sort: () => ({
        lean: async () => match || null,
      }),
    };
  });
  return { findOne };
}

describe('serviceAgreementCalcService — pure calculation', () => {
  test('phSupportNameFor maps banded SIL names and ignores sleepover/weekly/PH names', () => {
    expect(
      calc.phSupportNameFor('Supported Independent Living - Standard - Weekday Daytime'),
    ).toBe('Supported Independent Living - Standard - Public Holiday');
    expect(
      calc.phSupportNameFor(
        'Supported Independent Living - High Intensity - Saturday',
      ),
    ).toBe('Supported Independent Living - High Intensity - Public Holiday');
    expect(calc.phSupportNameFor('Supported Independent Living - Night-Time Sleepover')).toBeNull();
    expect(calc.phSupportNameFor('Supported Independent Living - Weekly')).toBeNull();
    expect(
      calc.phSupportNameFor('Supported Independent Living - Standard - Public Holiday'),
    ).toBeNull();
  });

  test('no period: weekly totals and 52-week baseline projection', () => {
    const result = calc.calculateAgreement({
      lines: [
        STD_SIL_DAY,
        {
          supportNumber: '01_832_0138_1_1',
          supportName: 'Supported Independent Living - Night-Time Sleepover',
          shiftType: 'sleepover',
          hoursPerWeek: 8,
          unitPrice: 311.79,
          days: ['Mon', 'Tue'],
        },
      ],
    });

    expect(result.lines[0].weeklyHours).toBe(10);
    expect(result.lines[0].weeklyAmount).toBe(735.8);
    expect(result.lines[0].periodAmount).toBe(38261.6);
    expect(result.lines[0].annualisedAmount).toBe(38261.6);
    expect(result.lines[1].weeklyAmount).toBe(623.58);
    expect(result.totals.weeklyHours).toBe(10);
    expect(result.totals.weeklyAmount).toBe(1359.38);
    expect(result.totals.periodWeeks).toBe(52);
    expect(result.totals.annualisedAmount).toBe(70687.76);
    expect(result.totals.periodAmount).toBe(70687.76);
    expect(result.totals.gstAmount).toBe(0);
    expect(result.totals.gstFree).toBe(true);
  });

  test('weekday public holiday is billed at the PH support-item price, never removed', () => {
    // Mon 2026-01-05 .. Sun 2026-01-11, holiday Wednesday 2026-01-07.
    const result = calc.calculateAgreement({
      lines: [STD_SIL_DAY],
      period: { from: '2026-01-05', to: '2026-01-11' },
      holidays: ['2026-01-07'],
    });

    const line = result.lines[0];
    // 10h/week over 5 days = 2h/day. 4 base days + 1 PH day.
    expect(line.baseOccurrences).toBe(4);
    expect(line.phOccurrences).toBe(1);
    expect(line.baseHours).toBe(8);
    expect(line.phHours).toBe(2);
    expect(line.baseAmount).toBe(588.64);
    expect(line.phAmount).toBe(326.92);
    expect(line.periodAmount).toBe(915.56);
    expect(line.phRated).toBe(true);
    expect(line.phFallback).toBe(false);
    expect(result.totals.periodDays).toBe(7);
    expect(result.totals.periodWeeks).toBe(1);
    expect(result.totals.periodAmount).toBe(915.56);
    expect(result.totals.annualisedAmount).toBe(47609.12);
    expect(result.phOccurrences).toEqual([
      expect.objectContaining({
        date: '2026-01-07',
        supportNumber: '01_801_0138_1_1',
        phSupportNumber: '01_806_0138_1_1',
        baseUnitPrice: 73.58,
        phUnitPrice: 163.46,
        hours: 2,
      }),
    ]);
  });

  test('public holiday on a Saturday still gets PH pricing for a Saturday-scheduled line', () => {
    const result = calc.calculateAgreement({
      lines: [
        {
          supportNumber: '01_804_0138_1_1',
          supportName: 'Supported Independent Living - Standard - Saturday',
          shiftType: 'day',
          hoursPerWeek: 6,
          unitPrice: 103.54,
          phSupportNumber: '01_806_0138_1_1',
          phUnitPrice: 163.46,
          days: ['Sat'],
        },
      ],
      period: { from: '2026-01-05', to: '2026-01-11' },
      holidays: ['2026-01-10'],
    });
    const line = result.lines[0];
    expect(line.phOccurrences).toBe(1);
    expect(line.baseOccurrences).toBe(0);
    expect(line.phAmount).toBe(980.76); // 6h × 163.46
    expect(line.periodAmount).toBe(980.76);
    expect(line.phRated).toBe(true);
  });

  test('holiday list accepts Date/row shapes and ignores holidays outside scheduled days', () => {
    const result = calc.calculateAgreement({
      lines: [STD_SIL_DAY],
      period: { from: '2026-01-05', to: '2026-01-11' },
      holidays: [{ Date: '06-01-2026' }, { date: '2026-01-10' }], // Tue (weekday) + Sat (not scheduled)
    });
    const line = result.lines[0];
    expect(line.phOccurrences).toBe(1);
    expect(result.phOccurrences[0].date).toBe('2026-01-06');
    expect(result.holidaysInPeriod).toEqual(['2026-01-06', '2026-01-10']);
  });

  test('partial-weeks period uses actual scheduled dates and scales annualisation from actual weeks', () => {
    // Wed 2026-01-07 .. Fri 2026-01-16 = 10 days. Scheduled weekdays: 7th,8th,9th,12th..16th = 8.
    const result = calc.calculateAgreement({
      lines: [{ ...STD_SIL_DAY, hoursPerWeek: 5, unitPrice: 100 }],
      period: { from: '2026-01-07', to: '2026-01-16' },
      holidays: [],
    });
    const line = result.lines[0];
    // 5h/week over 5 days = 1h/day × 8 occurrences × $100.
    expect(line.baseOccurrences).toBe(8);
    expect(line.periodAmount).toBe(800);
    expect(result.totals.periodDays).toBe(10);
    expect(result.totals.periodWeeks).toBe(1.43);
    expect(result.totals.periodWeeksExact).toBeCloseTo(10 / 7, 4);
    expect(result.totals.annualisedAmount).toBe(Math.round((800 / (10 / 7)) * 52 * 100) / 100);
    expect(result.totals.baselineAnnualisedAmount).toBe(26000);
    expect(result.totals.years).toBeCloseTo(10 / 365.25, 4);
  });

  test('sleepover on a public holiday keeps its fixed fee (no PH sibling) and does not count weekly hours', () => {
    const result = calc.calculateAgreement({
      lines: [
        {
          supportNumber: '01_832_0138_1_1',
          supportName: 'Supported Independent Living - Night-Time Sleepover',
          shiftType: 'sleepover',
          hoursPerWeek: 24,
          unitPrice: 311.79,
          days: ['Mon', 'Wed'],
        },
      ],
      period: { from: '2026-01-05', to: '2026-01-11' },
      holidays: ['2026-01-07'], // Wednesday
    });
    const line = result.lines[0];
    expect(line.phOccurrences).toBe(1);
    expect(line.baseOccurrences).toBe(1);
    expect(line.phAmount).toBe(311.79);
    expect(line.baseAmount).toBe(311.79);
    expect(line.periodAmount).toBe(623.58);
    expect(line.phFallback).toBe(true);
    expect(line.phRated).toBe(false);
    expect(result.totals.weeklyHours).toBe(0);
    expect(result.totals.weeklyAmount).toBe(623.58);
  });

  test('GST stays free and gstCode is preserved per line', () => {
    const result = calc.calculateAgreement({
      lines: [
        { ...STD_SIL_DAY, gstCode: undefined },
        { ...STD_SIL_DAY, supportNumber: 'X', gstCode: 'P1' },
      ],
      period: { from: '2026-01-05', to: '2026-01-11' },
    });
    expect(result.lines[0].gstCode).toBe('P2');
    expect(result.lines[1].gstCode).toBe('P1');
    expect(result.totals.gstAmount).toBe(0);
    expect(result.totals.gstFree).toBe(true);
  });

  test('board and lodging is prorated across period weeks', () => {
    const result = calc.calculateAgreement({
      lines: [],
      period: { from: '2026-01-05', to: '2026-01-18' }, // 14 days = 2 weeks
      boardAndLodgingWeekly: 200,
      paymentFrequency: 'fortnightly',
    });
    expect(result.totals.boardAndLodgingWeekly).toBe(200);
    expect(result.totals.boardAndLodgingPeriod).toBe(400);
    expect(result.totals.paymentFrequency).toBe('fortnightly');
  });

  test('unscheduled lines (no days) prorate by period weeks and are flagged unscheduled', () => {
    const result = calc.calculateAgreement({
      lines: [
        {
          supportNumber: '01_821_0138_1_1',
          supportName: 'Supported Independent Living - Weekly',
          shiftType: 'day',
          hoursPerWeek: 1,
          unitPrice: 500,
          days: [],
        },
      ],
      period: { from: '2026-01-05', to: '2026-01-18' },
      holidays: ['2026-01-07'],
    });
    const line = result.lines[0];
    expect(line.unscheduled).toBe(true);
    expect(line.phOccurrences).toBe(0);
    expect(line.periodAmount).toBe(1000);
    expect(result.phOccurrences).toHaveLength(0);
  });

  test('falls back to the base price on holidays when no PH price is supplied and flags phFallback', () => {
    const result = calc.calculateAgreement({
      lines: [{ ...STD_SIL_DAY, phUnitPrice: undefined, phSupportNumber: undefined }],
      period: { from: '2026-01-05', to: '2026-01-11' },
      holidays: ['2026-01-07'],
    });
    const line = result.lines[0];
    expect(line.phAmount).toBe(2 * 73.58);
    expect(line.phFallback).toBe(true);
    expect(line.phRated).toBe(false);
  });

  test('invalid period raises INVALID_PERIOD', () => {
    expect(() =>
      calc.calculateAgreement({
        lines: [],
        period: { from: '2026-01-10', to: '2026-01-05' },
      }),
    ).toThrow(expect.objectContaining({ code: 'INVALID_PERIOD' }));
  });
});

describe('serviceAgreementCalcService — PH price resolution', () => {
  const catalogRows = [
    {
      supportItemNumber: '01_801_0138_1_1',
      supportItemName: 'Supported Independent Living - Standard - Weekday Daytime',
      price: 73.58,
      unit: 'H',
      isActive: true,
      startDate: new Date('2025-07-01'),
      endDate: null,
    },
    {
      supportItemNumber: '01_806_0138_1_1',
      supportItemName: 'Supported Independent Living - Standard - Public Holiday',
      price: 163.46,
      priceCaps: { national: 163.46, remote: 228.84, veryRemote: 245.19 },
      unit: 'H',
      isActive: true,
      startDate: new Date('2025-07-01'),
      endDate: null,
    },
    {
      supportItemNumber: '01_832_0138_1_1',
      supportItemName: 'Supported Independent Living - Night-Time Sleepover',
      price: 311.79,
      unit: 'E',
      isActive: true,
      startDate: new Date('2025-07-01'),
      endDate: null,
    },
    {
      supportItemNumber: '01_821_0138_1_1',
      supportItemName: 'Supported Independent Living - Weekly',
      price: null,
      unit: 'WK',
      isActive: true,
      startDate: new Date('2025-07-01'),
      endDate: null,
    },
  ];

  test('derives PH support item + catalogue price and fills base price from catalogue', async () => {
    const resolved = await calc.resolveLinePricing(
      { supportNumber: '01_801_0138_1_1', shiftType: 'day', hoursPerWeek: 5, days: ['Mon'] },
      {
        SupportItem: supportItemModel(catalogRows),
        pricingService: null,
        asOf: new Date('2026-01-01'),
      },
    );
    expect(resolved.supportName).toBe(
      'Supported Independent Living - Standard - Weekday Daytime',
    );
    expect(resolved.unitPrice).toBe(73.58);
    expect(resolved.phSupportNumber).toBe('01_806_0138_1_1');
    expect(resolved.phUnitPrice).toBe(163.46);
    expect(resolved.phPriceSource).toBe('ndis_catalog_public_holiday');
  });

  test('client-specific override on the PH item wins over base override and catalogue', async () => {
    const pricingService = {
      getPricingLookup: jest.fn(async (_org, supportNumber) => {
        if (supportNumber === '01_806_0138_1_1') {
          return { source: 'client_specific', price: 180, pricingType: 'fixed' };
        }
        return { source: 'ndis_default', price: null };
      }),
    };
    const resolved = await calc.resolveLinePricing(
      { supportNumber: '01_801_0138_1_1', shiftType: 'day', unitPrice: 70 },
      {
        organizationId: 'org1',
        clientId: 'client1',
        SupportItem: supportItemModel(catalogRows),
        pricingService,
      },
    );
    expect(resolved.phUnitPrice).toBe(180);
    expect(resolved.phPriceSource).toBe('client_specific');
    expect(resolved.unitPrice).toBe(70);
  });

  test('organisation/base override carries over to holidays when no PH-specific override exists', async () => {
    const pricingService = {
      getPricingLookup: jest.fn(async (_org, supportNumber) => {
        if (supportNumber === '01_801_0138_1_1') {
          return { source: 'organization', price: 77.5, pricingType: 'fixed' };
        }
        return { source: 'ndis_default', price: null };
      }),
    };
    const resolved = await calc.resolveLinePricing(
      { supportNumber: '01_801_0138_1_1', shiftType: 'day' },
      {
        organizationId: 'org1',
        SupportItem: supportItemModel(catalogRows),
        pricingService,
      },
    );
    expect(resolved.unitPrice).toBe(77.5);
    expect(resolved.phUnitPrice).toBe(77.5);
    expect(resolved.phPriceSource).toBe('organization:base_item');
  });

  test('sleepover and weekly-priced items have no PH substitution', async () => {
    const sleep = await calc.resolveLinePricing(
      { supportNumber: '01_832_0138_1_1', shiftType: 'sleepover' },
      { SupportItem: supportItemModel(catalogRows), pricingService: null },
    );
    expect(sleep.unitPrice).toBe(311.79);
    expect(sleep.phSupportNumber).toBeNull();
    expect(sleep.phUnitPrice).toBeNull();

    const weekly = await calc.resolveLinePricing(
      { supportNumber: '01_821_0138_1_1', shiftType: 'day' },
      { SupportItem: supportItemModel(catalogRows), pricingService: null },
    );
    expect(weekly.phSupportNumber).toBeNull();
    expect(weekly.phUnitPrice).toBeNull();
  });

  test('missing PH catalogue item falls back to base rate with phFallback flag', async () => {
    const rowsWithoutPh = catalogRows.filter((r) => r.supportItemNumber !== '01_806_0138_1_1');
    const resolved = await calc.resolveLinePricing(
      { supportNumber: '01_801_0138_1_1', shiftType: 'day' },
      { SupportItem: supportItemModel(rowsWithoutPh), pricingService: null },
    );
    expect(resolved.phUnitPrice).toBeNull();
    expect(resolved.phFallback).toBe(true);
    expect(resolved.phPriceSource).toBe('no_catalog_public_holiday_item');
  });

  test('buildCustomAgreementCalculation resolves holidays + pricing and returns a snapshot', async () => {
    const HolidayService = {
      getHolidayDateKeys: jest.fn(async () => new Set(['2026-01-07'])),
    };
    const pricingService = {
      getPricingLookup: jest.fn(async () => ({ source: 'ndis_default', price: null })),
    };
    const result = await calc.buildCustomAgreementCalculation({
      organizationId: 'org1',
      clientId: 'client1',
      state: 'NSW',
      period: { from: '2026-01-05', to: '2026-01-11' },
      lines: [
        {
          supportNumber: '01_801_0138_1_1',
          shiftType: 'day',
          hoursPerWeek: 10,
          days: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'],
        },
      ],
      deps: {
        SupportItem: supportItemModel(catalogRows),
        pricingService,
        HolidayService,
      },
    });
    expect(HolidayService.getHolidayDateKeys).toHaveBeenCalledWith(
      'org1',
      expect.objectContaining({ startDate: '2026-01-05', endDate: '2026-01-11' }),
    );
    expect(result.totals.periodAmount).toBe(915.56);
    expect(result.phOccurrences).toHaveLength(1);
    expect(result.phOccurrences[0]).toMatchObject({
      date: '2026-01-07',
      phSupportNumber: '01_806_0138_1_1',
      phUnitPrice: 163.46,
    });
    expect(result.state).toBe('NSW');
    expect(result.generatedAt).toEqual(expect.any(String));
  });

  test('holiday lookup failure degrades gracefully to no holidays', async () => {
    const HolidayService = {
      getHolidayDateKeys: jest.fn(async () => {
        throw new Error('network down');
      }),
    };
    const result = await calc.buildCustomAgreementCalculation({
      organizationId: 'org1',
      period: { from: '2026-01-05', to: '2026-01-11' },
      lines: [
        {
          supportNumber: '01_801_0138_1_1',
          shiftType: 'day',
          hoursPerWeek: 10,
          unitPrice: 73.58,
          days: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'],
        },
      ],
      deps: {
        SupportItem: supportItemModel(catalogRows),
        pricingService: { getPricingLookup: jest.fn(async () => null) },
        HolidayService,
      },
    });
    expect(result.holidays).toEqual([]);
    expect(result.phOccurrences).toHaveLength(0);
    expect(result.totals.periodAmount).toBe(735.8);
  });
});
