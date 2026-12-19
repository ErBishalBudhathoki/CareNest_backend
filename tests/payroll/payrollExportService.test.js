const taxService = require('../../services/taxService');
const {
  buildPayrollRows,
  toCsv,
  toQuickBooksCsv,
  buildTotals,
  CSV_COLUMNS,
  _internal,
} = require('../../services/payrollExportService');

const sydney = (dateTime) => new Date(`${dateTime}+11:00`);

const shift = (start, end, extra = {}) => ({
  _id: `${start}-${end}`,
  userEmail: 'perm@example.com',
  shiftDate: start.slice(0, 10),
  startTime: sydney(start),
  endTime: sydney(end),
  breakDuration: 30,
  isActive: true,
  ...extra,
});

describe('taxService (2024-25+ resident scales)', () => {
  test('annual tax uses Stage 3 brackets', () => {
    expect(taxService.calculateAnnualTax(18200)).toBe(0);
    expect(taxService.calculateAnnualTax(20000)).toBeCloseTo(288, 2);
    expect(taxService.calculateAnnualTax(50000)).toBeCloseTo(5788, 2);
    expect(taxService.calculateAnnualTax(150000)).toBeCloseTo(36838, 2);
  });

  test('withholding scales by pay frequency', () => {
    // $1,000/week, $2,000/fortnight, $4,333.33/month all annualise to ~$52k.
    expect(taxService.calculateWithholding(1000, { payFrequency: 'weekly' })).toBe(123);
    expect(taxService.calculateWithholding(2000, { payFrequency: 'fortnightly' })).toBe(246);
    expect(taxService.calculateWithholding(4333.33, { payFrequency: 'monthly' })).toBe(532);
  });

  test('no tax-free threshold scale taxes from the first dollar', () => {
    expect(
      taxService.calculateWithholding(1000, {
        payFrequency: 'weekly',
        claimTaxFreeThreshold: false,
      }),
    ).toBe(179);
  });

  test('legacy boolean option still means weekly + threshold', () => {
    expect(taxService.calculateWithholding(1000, true)).toBe(123);
    expect(taxService.calculateWithholding(0)).toBe(0);
  });

  test('super rate is effective-dated (11.5% -> 12% on 1 Jul 2025)', () => {
    expect(taxService.calculateSuper(1000, { payDate: '2025-01-15' })).toBe(115);
    expect(taxService.calculateSuper(1000, { payDate: '2026-12-19' })).toBe(120);
  });
});

describe('payrollExportService.buildPayrollRows', () => {
  const permEmployee = {
    id: 'emp-perm',
    _id: 'emp-perm',
    firstName: 'Pat',
    lastName: 'Perm',
    email: 'perm@example.com',
    employmentType: 'permanent_pt',
    payRate: 35,
  };
  const casualEmployee = {
    id: 'emp-casual',
    _id: 'emp-casual',
    firstName: 'Casey',
    lastName: 'Casual',
    email: 'casual@example.com',
    employmentType: 'casual',
    payRate: 32,
  };
  const baseOptions = {
    payFrequency: 'fortnightly',
    payDate: '2026-12-27',
    periodStart: '2026-12-14',
    periodEnd: '2026-12-27',
  };

  test('computes per-category hours/pay, tax, super, net, leave and YTD', async () => {
    const permShifts = [
      shift('2026-12-14T09:00:00', '2026-12-14T17:30:00'), // 8h ordinary
      shift('2026-12-19T09:00:00', '2026-12-19T13:00:00', { breakDuration: 0 }), // 4h Saturday
      shift('2026-12-20T09:00:00', '2026-12-20T13:00:00', { breakDuration: 0 }), // 4h Sunday
      shift('2026-12-25T09:00:00', '2026-12-25T17:30:00'), // 8h public holiday
    ];
    const rows = await buildPayrollRows({
      ...baseOptions,
      employees: [permEmployee],
      shiftsByEmail: { 'perm@example.com': permShifts },
      allFyShiftsByEmail: { 'perm@example.com': permShifts },
      holidaySet: new Set(['2026-12-25']),
      onboardingByUserId: {
        'emp-perm': { steps: { taxDetails: { taxScale: 'tax-free-threshold' } } },
      },
      leaveTakenByUserId: {
        'emp-perm': [{ leaveType: 'annual', totalHours: 8 }],
      },
      leaveBalancesByUserId: {
        'emp-perm': [
          { leaveType: 'annual', currentBalance: 76 },
          { leaveType: 'sick', currentBalance: 38 },
        ],
      },
    });

    expect(rows).toHaveLength(1);
    const row = rows[0];
    expect(row.ordinaryHours).toBe(8);
    expect(row.ordinaryPay).toBe(280);
    expect(row.saturdayHours).toBe(4);
    expect(row.saturdayPay).toBe(210);
    expect(row.sundayHours).toBe(4);
    expect(row.sundayPay).toBe(280);
    expect(row.publicHolidayHours).toBe(8);
    expect(row.publicHolidayPay).toBe(700);
    expect(row.grossPay).toBe(1470);
    expect(row.paygTax).toBe(123);
    expect(row.superannuation).toBe(176.4);
    expect(row.netPay).toBe(1347);
    expect(row.annualLeaveTaken).toBe(8);
    expect(row.annualLeaveBalance).toBe(76);
    expect(row.personalLeaveBalance).toBe(38);
    expect(row.annualLeaveAccrued).toBeGreaterThan(0);
    expect(row.ytdGross).toBe(1470);
    expect(row.ytdTax).toBe(123);
    expect(row.ytdSuper).toBe(176.4);
  });

  test('casual loading applies and sub-threshold earnings withhold no tax', async () => {
    const shifts = [shift('2026-12-14T09:00:00', '2026-12-14T17:30:00', {
      userEmail: 'casual@example.com',
    })];
    const rows = await buildPayrollRows({
      ...baseOptions,
      employees: [casualEmployee],
      shiftsByEmail: { 'casual@example.com': shifts },
      allFyShiftsByEmail: { 'casual@example.com': shifts },
      onboardingByUserId: {
        'emp-casual': { steps: { taxDetails: { taxScale: 'no-tax-free-threshold' } } },
      },
    });
    const row = rows[0];
    // 32 * 1.25 casual loading * 8h
    expect(row.grossPay).toBe(320);
    // No tax-free threshold: 16% from the first dollar, annualised fortnightly.
    expect(row.paygTax).toBe(51);
    expect(row.superannuation).toBe(38.4);
    // Casual employees are paid loading in lieu of paid leave.
    expect(row.annualLeaveAccrued).toBe(0);
    expect(row.personalLeaveAccrued).toBe(0);
  });

  test('leave taken accepts app leave labels and prorates across the period boundary', async () => {
    const rows = await buildPayrollRows({
      ...baseOptions,
      employees: [permEmployee],
      leaveTakenByUserId: {
        'emp-perm': [
          { leaveType: 'Annual Leave', startDate: '2026-12-10T00:00:00.000Z', endDate: '2026-12-15T00:00:00.000Z', totalHours: 6 },
          { leaveType: "Personal / Carer's Leave", startDate: '2026-12-21T00:00:00.000Z', endDate: '2026-12-21T00:00:00.000Z', totalHours: 7.6 },
          { leaveType: 'Long Service Leave', startDate: '2026-12-14T00:00:00.000Z', endDate: '2026-12-14T00:00:00.000Z', totalHours: 7.6 },
        ],
      },
    });
    const row = rows[0];
    // 6-day request overlaps 14-15 Dec (2 of 6 days) => 2 hours.
    expect(row.annualLeaveTaken).toBe(2);
    expect(row.personalLeaveTaken).toBe(7.6);
    // Paid leave taken counts as ordinary hours for accrual: 9.6h basis.
    expect(row.annualLeaveAccrued).toBe(0.74);
    expect(row.personalLeaveAccrued).toBe(0.37);
  });

  test('SCHADS 7-day shift worker accrues 5 weeks annual leave after 10 qualifying weekends', async () => {
    // 10 Saturdays of 5 ordinary hours each (3 Oct 2026 is a Saturday).
    const base = Date.UTC(2026, 9, 3);
    const weekendShifts = Array.from({ length: 10 }, (_, i) => {
      const key = new Date(base + i * 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
      return shift(`${key}T09:00:00`, `${key}T14:00:00`, {
        breakDuration: 0,
        shiftDate: key,
      });
    });
    const rows = await buildPayrollRows({
      ...baseOptions,
      employees: [permEmployee],
      shiftsByEmail: { 'perm@example.com': weekendShifts.slice(0, 1) },
      allFyShiftsByEmail: { 'perm@example.com': weekendShifts },
    });
    const row = rows[0];
    // 5h ordinary in period * 5/52 annual, 5h * 2/52 personal.
    expect(row.annualLeaveAccrued).toBe(0.48);
    expect(row.personalLeaveAccrued).toBe(0.19);
  });


  test('daily overtime beyond 8h is paid at 1.5x and flagged anomalies', async () => {
    const shifts = [
      shift('2026-12-14T07:00:00', '2026-12-14T21:00:00', { breakDuration: 0 }),
    ];
    const rows = await buildPayrollRows({
      ...baseOptions,
      employees: [permEmployee],
      shiftsByEmail: { 'perm@example.com': shifts },
      allFyShiftsByEmail: { 'perm@example.com': shifts },
    });
    const row = rows[0];
    expect(row.overtime15Hours).toBeGreaterThan(0);
    expect(row.overtime15Pay).toBeGreaterThan(0);
    expect(row.grossPay).toBeGreaterThan(8 * 35);
    expect(row.anomalies).toContain('break');
  });

  test('employees without shifts still produce a zero row', async () => {
    const rows = await buildPayrollRows({
      ...baseOptions,
      employees: [permEmployee],
    });
    expect(rows).toHaveLength(1);
    expect(rows[0].grossPay).toBe(0);
    expect(rows[0].paygTax).toBe(0);
  });

  test('CSV has every column and one data row per employee (no TOTAL row)', async () => {
    const shifts = [shift('2026-12-14T09:00:00', '2026-12-14T17:30:00')];
    const rows = await buildPayrollRows({
      ...baseOptions,
      employees: [permEmployee],
      shiftsByEmail: { 'perm@example.com': shifts },
      allFyShiftsByEmail: { 'perm@example.com': shifts },
    });
    const totals = buildTotals(rows);
    const csv = toCsv(rows);
    const lines = csv.trim().split('\r\n');
    // Importers treat every row as an employee record, so no TOTAL row.
    expect(lines).toHaveLength(2);
    expect(lines[0].split(',')).toHaveLength(CSV_COLUMNS.length);
    expect(lines[0]).toContain('Base Hourly Rate');
    expect(lines[0]).toContain('PAYG Tax');
    expect(lines[0]).toContain('Superannuation (SG)');
    expect(lines[0]).toContain('YTD Gross');
    expect(lines[1]).toContain('280.00');
    expect(totals.grossPay).toBe(280);
    expect(csv).not.toContain('TOTAL');
  });

  test('csv escaping quotes values containing commas or quotes', () => {
    const csv = toCsv([
      { employeeId: '1', firstName: 'A, "B"', anomalies: 'line1; line2' },
    ]);
    expect(csv).toContain('"A, ""B"""');
    expect(csv).toContain('line1; line2');
  });

  test('QuickBooks CSV emits one line per employee per pay type, import-safe', async () => {
    const permShifts = [
      shift('2026-12-14T09:00:00', '2026-12-14T17:30:00'),
      shift('2026-12-19T09:00:00', '2026-12-19T13:00:00', { breakDuration: 0 }),
      shift('2026-12-20T09:00:00', '2026-12-20T13:00:00', { breakDuration: 0 }),
    ];
    const rows = await buildPayrollRows({
      ...baseOptions,
      employees: [permEmployee],
      shiftsByEmail: { 'perm@example.com': permShifts },
      allFyShiftsByEmail: { 'perm@example.com': permShifts },
    });
    const csv = toQuickBooksCsv(rows);
    const lines = csv.trim().split('\r\n');
    expect(lines[0]).toBe(
      'Employee,Employee ID,Pay Type,Pay Period Start,Pay Period End,Pay Date,Hours,Rate,Amount',
    );
    expect(lines).toHaveLength(4);
    expect(lines[1]).toContain('Pat Perm,emp-perm,Regular,2026-12-14,2026-12-27,2026-12-27,8.00,35,280.00');
    expect(lines[2]).toContain('Saturday,2026-12-14,2026-12-27,2026-12-27,4.00,52.5,210.00');
    expect(lines[3]).toContain('Sunday,2026-12-14,2026-12-27,2026-12-27,4.00,70,280.00');
    expect(csv).not.toContain('TOTAL');
  });

  test('QuickBooks row amounts sum to gross pay (no afternoon/night double count)', async () => {
    const shifts = [
      shift('2026-12-14T09:00:00', '2026-12-14T17:30:00'), // base 8h
      shift('2026-12-15T12:00:00', '2026-12-15T20:30:00'), // afternoon 8h
      shift('2026-12-16T22:00:00', '2026-12-17T06:00:00', { breakDuration: 0 }), // night 8h
    ];
    const rows = await buildPayrollRows({
      ...baseOptions,
      employees: [permEmployee],
      shiftsByEmail: { 'perm@example.com': shifts },
      allFyShiftsByEmail: { 'perm@example.com': shifts },
    });
    const row = rows[0];
    expect(row.ordinaryHours).toBe(8);
    expect(row.afternoonHours).toBe(8);
    expect(row.nightHours).toBe(8);
    const csv = toQuickBooksCsv(rows);
    const lines = csv.trim().split('\r\n').slice(1);
    const total = lines.reduce((sum, line) => sum + Number(line.split(',').pop()), 0);
    expect(total).toBeCloseTo(row.grossPay, 2);
    expect(lines.some((l) => l.includes(',Regular,'))).toBe(true);
    expect(lines.some((l) => l.includes(',Afternoon Shift,'))).toBe(true);
    expect(lines.some((l) => l.includes(',Night Shift,'))).toBe(true);
  });

  test('QuickBooks CSV includes allowance lines with blank hours/rate', () => {
    const csv = toQuickBooksCsv([
      {
        employeeId: 'e1',
        firstName: 'A',
        lastName: 'B',
        periodStart: '2026-12-14',
        periodEnd: '2026-12-27',
        payDate: '2026-12-27',
        ordinaryHours: 0,
        ordinaryPay: 0,
        mealAllowance: 17.5,
      },
    ]);
    const lines = csv.trim().split('\r\n');
    expect(lines).toHaveLength(2);
    expect(lines[1]).toBe('A B,e1,Meal Allowance,2026-12-14,2026-12-27,2026-12-27,,,17.50');
  });
});

describe('payrollExportService helpers', () => {
  test('financial year starts 1 July', () => {
    expect(_internal.financialYearStartKey('2026-12-27')).toBe('2026-07-01');
    expect(_internal.financialYearStartKey('2026-03-15')).toBe('2025-07-01');
  });

  test('leave totals split annual vs personal/sick', () => {
    expect(
      _internal.leaveTotals([
        { leaveType: 'annual', totalHours: 8 },
        { leaveType: 'sick', totalHours: 4 },
        { leaveType: 'personal', totalHours: 2 },
        { leaveType: 'longService', totalHours: 5 },
      ]),
    ).toEqual({ annual: 8, personal: 6 });
  });

  test('balance totals sum current balances', () => {
    expect(
      _internal.balanceTotals([
        { leaveType: 'annual', currentBalance: 76 },
        { leaveType: 'sick', currentBalance: 30 },
        { leaveType: 'personal', currentBalance: 8 },
      ]),
    ).toEqual({ annual: 76, personal: 38 });
  });
});
