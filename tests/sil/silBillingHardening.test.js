/**
 * SIL billing hardening: lines are validated against NDIS caps and
 * registration pricing rules, gstCode is preserved, and the billing period is
 * clamped to the roster of care's effective dates.
 */

jest.mock('../../config/logger', () => ({
  warn: jest.fn(),
  error: jest.fn(),
  info: jest.fn(),
  business: jest.fn(),
}));

const catalogue = [
  {
    supportItemNumber: '04_011_0107_1_1',
    supportItemName: 'Assistance With Self-Care Activities - Standard - Weekday Daytime',
    priceCaps: { standard: { NSW: 100 } },
    supportCategoryNumberPACE: '4',
    isActive: true,
  },
  {
    supportItemNumber: '08_011_0107_1_1',
    supportItemName: 'SIL Support - Standard - Weekday Daytime',
    priceCaps: { standard: { NSW: 110 } },
    supportCategoryNumberPACE: '8',
    isActive: true,
  },
];

const chain = (value) => ({
  sort: () => ({ lean: async () => value }),
  select: () => ({ lean: async () => value }),
  lean: async () => value,
});

const mockRocFindOne = jest.fn();
jest.mock('../../models/SILRosterOfCare', () => ({
  findOne: (...args) => mockRocFindOne(...args),
}));

const mockClientFindOne = jest.fn();
jest.mock('../../models/Client', () => ({
  findOne: (...args) => mockClientFindOne(...args),
}));

const mockInvoiceFindOne = jest.fn();
jest.mock('../../models/Invoice', () => ({
  Invoice: { findOne: (...args) => mockInvoiceFindOne(...args) },
}));

const mockPropertyFindOne = jest.fn();
jest.mock('../../models/SILProperty', () => ({
  findOne: (...args) => mockPropertyFindOne(...args),
}));

jest.mock('../../services/mmmService', () => ({
  mmmService: {
    getMmmByPostcode: jest.fn().mockResolvedValue(null),
    getMultiplierForMmm: jest.fn().mockReturnValue(1),
  },
}));

const mockShiftFind = jest.fn();
jest.mock('../../models/Shift', () => ({
  find: (...args) => mockShiftFind(...args),
}));

const mockSupportItemFindOne = jest.fn();
jest.mock('../../models/SupportItem', () => ({
  findOne: (...args) => mockSupportItemFindOne(...args),
}));

const mockWorkedTimeFind = jest.fn();
jest.mock('../../models/WorkedTime', () => ({
  find: (...args) => mockWorkedTimeFind(...args),
}));

const mockOrgFindOne = jest.fn();
jest.mock('../../models/Organization', () => ({
  findOne: (...args) => mockOrgFindOne(...args),
}));

const mockGetRegistrationStatus = jest.fn();
jest.mock('../../services/ndisRegistrationPricingService', () => {
  const actual = jest.requireActual('../../services/ndisRegistrationPricingService');
  return {
    ...actual,
    getRegistrationStatus: (...args) => mockGetRegistrationStatus(...args),
  };
});

const mockGenerateInvoiceNumber = jest.fn();
const mockCreateInvoice = jest.fn();
jest.mock('../../services/invoiceManagementService', () => ({
  InvoiceManagementService: {
    generateInvoiceNumber: (...args) => mockGenerateInvoiceNumber(...args),
    createInvoice: (...args) => mockCreateInvoice(...args),
  },
}));

const silBillingService = require('../../services/silBillingService');

const registered = { status: 'registered', isRegistered: true, found: true };
const unregistered = { status: 'unregistered', isRegistered: false, found: true };

function roc(overrides = {}) {
  return {
    _id: 'roc1',
    clientId: 'c1',
    status: 'active',
    effectiveFrom: new Date('2026-01-01T00:00:00.000Z'),
    effectiveTo: null,
    supports: [
      {
        supportNumber: '08_011_0107_1_1',
        supportName: 'SIL Support',
        shiftType: 'day',
        hoursPerWeek: 7,
        unitPrice: 100,
        gstCode: 'P2',
      },
    ],
    ...overrides,
  };
}

function setup({ registration = registered, rocDoc = roc(), client = {} } = {}) {
  mockRocFindOne.mockResolvedValue(rocDoc);
  mockClientFindOne.mockReturnValue(
    chain({
      clientFirstName: 'Ada',
      clientLastName: 'Nguyen',
      clientEmail: 'ada@example.com',
      clientState: 'NSW',
      fundingType: 'ndia_managed',
      ...client,
    }),
  );
  mockInvoiceFindOne.mockReturnValue(chain(null));
  mockPropertyFindOne.mockReturnValue(chain(null));
  mockShiftFind.mockReturnValue(chain([]));
  mockWorkedTimeFind.mockReturnValue(chain([]));
  mockOrgFindOne.mockReturnValue(chain({ address: { state: 'NSW' } }));
  mockGetRegistrationStatus.mockResolvedValue(registration);
  mockSupportItemFindOne.mockImplementation((query) => {
    const item = catalogue.find((c) => c.supportItemNumber === query.supportItemNumber) || null;
    return chain(item);
  });
  mockGenerateInvoiceNumber.mockResolvedValue('INVSIL1');
  mockCreateInvoice.mockImplementation(async (data) => ({
    success: true,
    data: { ...data, _id: 'inv1' },
  }));
}

const call = (opts = {}) =>
  silBillingService.generateInvoiceFromRosterOfCare('org1', 'roc1', {
    from: '2026-12-14',
    to: '2026-12-20',
    ...opts,
  });

describe('SIL billing hardening', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    setup();
  });

  test('preserves gstCode from the roster of care support on line items', async () => {
    const result = await call();
    expect(result.invoice).toBeDefined();
    const payload = mockCreateInvoice.mock.calls[0][0];
    expect(payload.lineItems[0].gstCode).toBe('P2');
  });

  test('clamps a SIL line above the NDIS cap to the cap and warns', async () => {
    setup({
      rocDoc: roc({
        supports: [
          {
            supportNumber: '08_011_0107_1_1',
            supportName: 'SIL Support',
            shiftType: 'day',
            hoursPerWeek: 7,
            unitPrice: 150,
            gstCode: 'P2',
          },
        ],
      }),
    });
    const result = await call();
    expect(result.warnings.some((w) => w.code === 'price_capped')).toBe(true);
    const line = result.invoice.lineItems[0];
    expect(line.price).toBe(110);
    expect(line.totalPrice).toBe(110 * 7);
    expect(result.invoice.financialSummary.totalAmount).toBe(770);
  });

  test('clamps the billing period to the roster of care effective dates', async () => {
    setup({
      rocDoc: roc({
        effectiveFrom: new Date('2026-12-17T00:00:00.000Z'),
        effectiveTo: new Date('2026-12-31T00:00:00.000Z'),
      }),
    });
    const result = await call({ from: '2026-12-14', to: '2026-12-20' });
    const payload = mockCreateInvoice.mock.calls[0][0];
    expect(payload.metadata.silPeriod.from.toISOString()).toBe('2026-12-17T00:00:00.000Z');
    expect(payload.metadata.silPeriod.to.toISOString()).toBe('2026-12-20T00:00:00.000Z');
    // 4 billable days (17–20 Dec) = 4/7 of a 7-hour week = 4 hours
    expect(payload.lineItems[0].quantity).toBe(4);
    expect(result.invoice).toBeDefined();
  });

  test('returns invalidPeriod when the period does not overlap the roster of care', async () => {
    setup({
      rocDoc: roc({ effectiveFrom: new Date('2027-01-01T00:00:00.000Z') }),
    });
    const result = await call();
    expect(result.invalidPeriod).toBe(true);
    expect(mockCreateInvoice).not.toHaveBeenCalled();
  });

  test('unregistered org: SIL category is blocked and warned (2027 policy)', async () => {
    setup({ registration: unregistered });
    const result = await call({ from: '2027-01-04', to: '2027-01-10' });
    expect(result.invalidState).toBe(true);
    expect(result.warnings.some((w) => w.code === 'blocked_category')).toBe(true);
    expect(mockCreateInvoice).not.toHaveBeenCalled();
  });

  test('unregistered org: modifier category is clamped to cap × 0.8 (2027 policy)', async () => {
    setup({
      registration: unregistered,
      rocDoc: roc({
        supports: [
          {
            supportNumber: '04_011_0107_1_1',
            supportName: 'Daily living',
            shiftType: 'day',
            hoursPerWeek: 7,
            unitPrice: 100,
            gstCode: 'P2',
          },
        ],
      }),
    });
    const result = await call({ from: '2027-01-04', to: '2027-01-10' });
    expect(result.warnings.some((w) => w.code === 'registration_clamped')).toBe(true);
    const line = result.invoice.lineItems[0];
    expect(line.price).toBe(80);
    expect(line.totalPrice).toBe(80 * 7);
  });

  test('registered org on 2027 dates is not clamped or blocked', async () => {
    const result = await call({ from: '2027-01-04', to: '2027-01-10' });
    expect(result.invoice).toBeDefined();
    expect(result.warnings).toEqual([]);
    expect(result.invoice.lineItems[0].price).toBe(100);
  });
});
