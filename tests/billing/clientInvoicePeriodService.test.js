/**
 * Client invoice period run: worked times → NDIS time-band segments →
 * band-specific support items → pricing (custom price → cap → registration
 * rules) → persisted invoices; SIL clients delegate to the SIL billing
 * service. Models and external services are mocked.
 */

jest.mock('../../config/logger', () => ({
  warn: jest.fn(),
  error: jest.fn(),
  info: jest.fn(),
  business: jest.fn(),
}));

// ---- in-memory catalogue -------------------------------------------------
const catalogue = [
  {
    supportItemNumber: '04_011_0107_1_1',
    supportItemName: 'Assistance With Self-Care Activities - Standard - Weekday Daytime',
    unit: 'H',
    priceCaps: { standard: { NSW: 100 }, highIntensity: { NSW: 130 } },
    supportCategoryNumberPACE: '4',
    isActive: true,
  },
  {
    supportItemNumber: '04_015_0107_1_1',
    supportItemName: 'Assistance With Self-Care Activities - Standard - Weekday Evening',
    unit: 'H',
    priceCaps: { standard: { NSW: 90 } },
    supportCategoryNumberPACE: '4',
    isActive: true,
  },
  {
    supportItemNumber: '04_002_0107_1_1',
    supportItemName: 'Assistance With Self-Care Activities - Standard - Weekday Night',
    unit: 'H',
    priceCaps: { standard: { NSW: 80 } },
    supportCategoryNumberPACE: '4',
    isActive: true,
  },
  {
    supportItemNumber: '04_013_0107_1_1',
    supportItemName: 'Assistance With Self-Care Activities - Standard - Saturday',
    unit: 'H',
    priceCaps: { standard: { NSW: 140 } },
    supportCategoryNumberPACE: '4',
    isActive: true,
  },
  {
    supportItemNumber: '04_014_0107_1_1',
    supportItemName: 'Assistance With Self-Care Activities - Standard - Sunday',
    unit: 'H',
    priceCaps: { standard: { NSW: 150 } },
    supportCategoryNumberPACE: '4',
    isActive: true,
  },
  {
    supportItemNumber: '04_012_0107_1_1',
    supportItemName: 'Assistance With Self-Care Activities - Standard - Public Holiday',
    unit: 'H',
    priceCaps: { standard: { NSW: 180 } },
    supportCategoryNumberPACE: '4',
    isActive: true,
  },
  {
    supportItemNumber: '08_011_0107_1_1',
    supportItemName: 'SIL Support - Standard - Weekday Daytime',
    unit: 'H',
    priceCaps: { standard: { NSW: 110 } },
    supportCategoryNumberPACE: '8',
    isActive: true,
  },
  {
    supportItemNumber: '01_010_0107_1_1',
    supportItemName: 'Assistance With Self-Care Activities - Night-Time Sleepover',
    unit: 'H',
    priceCaps: { standard: { NSW: 50 } },
    supportCategoryNumberPACE: '1',
    isActive: true,
  },
  {
    supportItemNumber: '04_099_0107_1_1',
    supportItemName: 'Therapy Support - Standard - Weekday Daytime',
    unit: 'H',
    priceCaps: { standard: { NSW: 60 } },
    supportCategoryNumberPACE: '4',
    isActive: true,
  },
];

function matchQuery(item, query = {}) {
  if (query.supportItemNumber && item.supportItemNumber !== query.supportItemNumber) return false;
  if (query.supportItemName && query.supportItemName.$regex) {
    const rx = new RegExp(query.supportItemName.$regex, query.supportItemName.$options || '');
    if (!rx.test(item.supportItemName)) return false;
  }
  if (query.isActive && query.isActive.$ne === false && item.isActive === false) return false;
  if (query.startDate && query.startDate.$lte) {
    if (item.startDate && new Date(item.startDate) > new Date(query.startDate.$lte)) return false;
  }
  if (query.$or) {
    const endOk = query.$or.some((cond) => cond.endDate === null);
    if (endOk && item.endDate && new Date(item.endDate) < new Date(query.startDate.$lte)) return false;
  }
  return true;
}

const chain = (value) => {
  const resolved = () => (typeof value === 'function' ? value() : value);
  return {
    sort: () => ({ lean: async () => resolved() }),
    select: () => ({ lean: async () => resolved() }),
    lean: async () => resolved(),
  };
};

const mockOrgFindById = jest.fn();
jest.mock('../../models/Organization', () => ({
  findById: (...args) => mockOrgFindById(...args),
}));

const mockClientFind = jest.fn();
jest.mock('../../models/Client', () => ({
  find: (...args) => mockClientFind(...args),
}));

const mockAssignmentFind = jest.fn();
jest.mock('../../models/ClientAssignment', () => ({
  find: (...args) => mockAssignmentFind(...args),
}));

const mockWorkedTimeFind = jest.fn();
jest.mock('../../models/WorkedTime', () => ({
  find: (...args) => mockWorkedTimeFind(...args),
}));

const mockSupportItemFindOne = jest.fn();
jest.mock('../../models/SupportItem', () => ({
  findOne: (...args) => mockSupportItemFindOne(...args),
}));

const mockRocFind = jest.fn();
jest.mock('../../models/SILRosterOfCare', () => ({
  find: (...args) => mockRocFind(...args),
}));

const mockInvoiceFindOne = jest.fn();
jest.mock('../../models/Invoice', () => ({
  Invoice: { findOne: (...args) => mockInvoiceFindOne(...args) },
}));

const mockGetHolidayDateKeys = jest.fn();
jest.mock('../../services/holidayService', () => ({
  getHolidayDateKeys: (...args) => mockGetHolidayDateKeys(...args),
}));

const mockGetRegistrationStatus = jest.fn();
jest.mock('../../services/ndisRegistrationPricingService', () => {
  const actual = jest.requireActual('../../services/ndisRegistrationPricingService');
  return {
    ...actual,
    getRegistrationStatus: (...args) => mockGetRegistrationStatus(...args),
  };
});

const mockValidatePrice = jest.fn();
jest.mock('../../services/priceValidationService', () => ({
  priceValidationService: {
    validatePrice: (...args) => mockValidatePrice(...args),
  },
}));

const mockGetPricingForItem = jest.fn();
jest.mock('../../services/invoiceGenerationService', () => ({
  getPricingForItem: (...args) => mockGetPricingForItem(...args),
}));

const mockGenerateInvoiceNumber = jest.fn();
const mockCreateInvoice = jest.fn();
jest.mock('../../services/invoiceManagementService', () => ({
  InvoiceManagementService: {
    generateInvoiceNumber: (...args) => mockGenerateInvoiceNumber(...args),
    createInvoice: (...args) => mockCreateInvoice(...args),
  },
}));

const mockSilGenerate = jest.fn();
jest.mock('../../services/silBillingService', () => ({
  generateInvoiceFromRosterOfCare: (...args) => mockSilGenerate(...args),
}));

jest.mock('../../services/billingRoutingService', () => ({
  buildInvoiceBilling: (client) => ({
    fundingType: client.fundingType || 'ndia_managed',
    recipientType: 'ndia',
    artifact: 'claim_csv',
  }),
  resolveBillingRecipient: async () => ({ type: 'ndia', name: 'NDIA', email: '' }),
}));

const service = require('../../services/clientInvoicePeriodService');

// All instants written in Sydney local time. December is AEDT (UTC+11),
// January is also AEDT.
const sydney = (dateTime) => new Date(`${dateTime}+11:00`);

const org = {
  _id: 'org1',
  name: 'Care Co',
  abn: '12345678901',
  address: { state: 'NSW', postcode: '2000' },
};

const registered = { status: 'registered', isRegistered: true, found: true };
const unregistered = { status: 'unregistered', isRegistered: false, found: true };

const clientA = {
  _id: 'client1',
  organizationId: 'org1',
  clientEmail: 'ada@example.com',
  clientFirstName: 'Ada',
  clientLastName: 'Nguyen',
  clientState: 'NSW',
  clientZip: '2000',
  fundingType: 'ndia_managed',
  isActive: true,
};

const assignmentA = {
  _id: 'assign1',
  organizationId: 'org1',
  clientEmail: 'ada@example.com',
  userEmail: 'worker@example.com',
  assignedNdisItemNumber: '04_011_0107_1_1',
  isActive: true,
};

const shift = (overrides = {}) => ({
  _id: 'wt1',
  organizationId: 'org1',
  clientEmail: 'ada@example.com',
  userEmail: 'worker@example.com',
  assignedClientId: 'assign1',
  workDate: sydney('2026-12-14T00:00:00'),
  shiftDate: '2026-12-14',
  startTime: sydney('2026-12-14T09:00:00'),
  endTime: sydney('2026-12-14T17:00:00'),
  timeWorked: '08:00:00',
  totalHours: 8,
  providerType: 'standard',
  state: 'NSW',
  serviceLocationPostcode: '2000',
  isActive: true,
  ...overrides,
});

function setupDefaults({
  registration = registered,
  shifts = [shift()],
  clients = [clientA],
  assignments = [assignmentA],
  rocs = [],
  existingInvoice = null,
  customPrices = {},
  holidays = new Set(),
} = {}) {
  mockOrgFindById.mockReturnValue(chain(org));
  mockClientFind.mockReturnValue({ lean: async () => clients });
  mockAssignmentFind.mockReturnValue({ lean: async () => assignments });
  mockWorkedTimeFind.mockReturnValue({ lean: async () => shifts });
  mockRocFind.mockReturnValue({ lean: async () => rocs });
  mockGetHolidayDateKeys.mockResolvedValue(holidays);
  mockGetRegistrationStatus.mockResolvedValue(registration);
  mockInvoiceFindOne.mockReturnValue(chain(existingInvoice));
  mockSupportItemFindOne.mockImplementation((query) => {
    const found = catalogue.find((item) => matchQuery(item, query)) || null;
    return chain(found);
  });
  mockValidatePrice.mockImplementation(async (supportNumber, proposedPrice, state) => {
    const item = catalogue.find((i) => i.supportItemNumber === supportNumber);
    if (!item) {
      return { isValid: false, status: 'invalid_item', priceCap: null, proposedPrice };
    }
    const cap = item.priceCaps?.standard?.[state] ?? null;
    if (cap == null) {
      return { isValid: false, status: 'no_cap_found', priceCap: null, proposedPrice, supportItem: item };
    }
    const isValid = proposedPrice <= cap;
    return {
      isValid,
      status: isValid ? 'valid' : 'exceeds_cap',
      priceCap: cap,
      proposedPrice,
      supportItem: item,
      validationDetails: { priceCapBase: cap, mmmRating: null, mmmMultiplier: 1 },
    };
  });
  mockGetPricingForItem.mockImplementation(async (supportNumber) => {
    const custom = customPrices[supportNumber];
    if (custom != null) {
      return { price: custom, source: 'client-specific', isCustom: true };
    }
    return { price: 0, source: 'missing', isCustom: false };
  });
  mockGenerateInvoiceNumber.mockResolvedValue('INVORG6C01AD');
  mockCreateInvoice.mockImplementation(async (data) => ({
    success: true,
    data: { ...data, _id: 'inv1' },
  }));
  mockSilGenerate.mockResolvedValue({});
}

const run = (overrides = {}) =>
  service.generatePeriodInvoices({
    organizationId: 'org1',
    from: '2026-12-14',
    to: '2026-12-20',
    ...overrides,
  });

describe('clientInvoicePeriodService.generatePeriodInvoices', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    setupDefaults();
  });

  test('weekday daytime shift bills at the cap when no custom price is configured', async () => {
    const result = await run();
    expect(result.success).toBe(true);
    expect(result.invoices).toHaveLength(1);
    const inv = result.invoices[0];
    expect(inv.status).toBe('generated');
    expect(inv.lineItems).toHaveLength(1);
    expect(inv.lineItems[0].supportItemNumber).toBe('04_011_0107_1_1');
    expect(inv.lineItems[0].quantity).toBe(8);
    expect(inv.lineItems[0].unitPrice).toBe(100);
    expect(inv.lineItems[0].totalPrice).toBe(800);
    expect(inv.lineItems[0].pricingMetadata.timeBand).toBe('Weekday Daytime');
    expect(inv.totalAmount).toBe(800);

    expect(mockCreateInvoice).toHaveBeenCalledTimes(1);
    const payload = mockCreateInvoice.mock.calls[0][0];
    expect(payload.organizationId).toBe('org1');
    expect(payload.clientId).toBe('client1');
    expect(payload.clientEmail).toBe('ada@example.com');
    expect(payload.clientName).toBe('Ada Nguyen');
    expect(payload.metadata.periodKey).toBe('2026-12-14_2026-12-20');
    expect(payload.metadata.invoiceType).toBe('client');
    expect(payload.billing.fundingType).toBe('ndia_managed');
    expect(payload.financialSummary.totalAmount).toBe(800);
  });

  test('break minutes reduce paid hours', async () => {
    setupDefaults({
      shifts: [shift({ shiftBreak: '00:30', timeWorked: '07:30:00', totalHours: 7.5 })],
    });
    const result = await run();
    expect(result.invoices[0].lineItems[0].quantity).toBe(7.5);
    expect(result.invoices[0].totalAmount).toBe(750);
  });

  test('a Saturday shift resolves the Saturday band item', async () => {
    // Saturday 19 Dec 2026, 09:00–13:00
    setupDefaults({
      shifts: [
        shift({
          _id: 'wt-sat',
          shiftDate: '2026-12-19',
          workDate: sydney('2026-12-19T00:00:00'),
          startTime: sydney('2026-12-19T09:00:00'),
          endTime: sydney('2026-12-19T13:00:00'),
          totalHours: 4,
        }),
      ],
    });
    const result = await run();
    const line = result.invoices[0].lineItems[0];
    expect(line.supportItemNumber).toBe('04_013_0107_1_1');
    expect(line.unitPrice).toBe(140);
    expect(line.pricingMetadata.timeBand).toBe('Saturday');
    expect(line.date.toISOString()).toBe('2026-12-19T00:00:00.000Z');
    expect(result.invoices[0].totalAmount).toBe(560);
  });

  test('a public holiday overrides the weekend band', async () => {
    setupDefaults({
      shifts: [
        shift({
          _id: 'wt-ph',
          shiftDate: '2026-12-19',
          workDate: sydney('2026-12-19T00:00:00'),
          startTime: sydney('2026-12-19T09:00:00'),
          endTime: sydney('2026-12-19T12:00:00'),
          totalHours: 3,
        }),
      ],
      holidays: new Set(['2026-12-19']),
    });
    const result = await run();
    const line = result.invoices[0].lineItems[0];
    expect(line.supportItemNumber).toBe('04_012_0107_1_1');
    expect(line.unitPrice).toBe(180);
    expect(line.pricingMetadata.timeBand).toBe('Public Holiday');
  });

  test('an overnight shift splits into evening and night band items', async () => {
    // Tuesday 15 Dec 2026 22:00 → Wednesday 16 Dec 06:00
    setupDefaults({
      shifts: [
        shift({
          shiftDate: '2026-12-15',
          workDate: sydney('2026-12-15T00:00:00'),
          startTime: sydney('2026-12-15T22:00:00'),
          endTime: sydney('2026-12-16T06:00:00'),
          totalHours: 8,
        }),
      ],
      from: '2026-12-14',
      to: '2026-12-20',
    });
    const result = await run();
    const lines = result.invoices[0].lineItems;
    expect(lines).toHaveLength(2);
    expect(lines[0].supportItemNumber).toBe('04_015_0107_1_1');
    expect(lines[0].quantity).toBe(2);
    expect(lines[0].unitPrice).toBe(90);
    expect(lines[1].supportItemNumber).toBe('04_002_0107_1_1');
    expect(lines[1].quantity).toBe(6);
    expect(lines[1].unitPrice).toBe(80);
    // Line dates are the Sydney calendar dates of each segment, not the UTC
    // instant of midnight Sydney (which is the previous day).
    expect(lines[0].date.toISOString()).toBe('2026-12-15T00:00:00.000Z');
    expect(lines[1].date.toISOString()).toBe('2026-12-16T00:00:00.000Z');
    expect(result.invoices[0].totalAmount).toBe(660);
  });

  test('uses approved custom pricing when within the cap', async () => {
    setupDefaults({ customPrices: { '04_011_0107_1_1': 85 } });
    const result = await run();
    expect(result.invoices[0].lineItems[0].unitPrice).toBe(85);
    expect(result.invoices[0].lineItems[0].pricingMetadata.pricingSource).toBe('client-specific');
    expect(result.invoices[0].totalAmount).toBe(680);
  });

  test('clamps a custom price above the NDIS cap and warns', async () => {
    setupDefaults({ customPrices: { '04_011_0107_1_1': 150 } });
    const result = await run();
    expect(result.invoices[0].lineItems[0].unitPrice).toBe(100);
    expect(result.warnings.some((w) => w.code === 'price_capped')).toBe(true);
  });

  test('unregistered org: participation category is clamped to cap × 0.8 (2027 policy)', async () => {
    // Tuesday 5 Jan 2027, 09:00–13:00
    setupDefaults({
      registration: unregistered,
      from: '2027-01-04',
      to: '2027-01-10',
      shifts: [
        shift({
          shiftDate: '2027-01-05',
          workDate: sydney('2027-01-05T00:00:00'),
          startTime: sydney('2027-01-05T09:00:00'),
          endTime: sydney('2027-01-05T13:00:00'),
          totalHours: 4,
        }),
      ],
    });
    const result = await run({ from: '2027-01-04', to: '2027-01-10' });
    const line = result.invoices[0].lineItems[0];
    expect(line.unitPrice).toBe(80);
    expect(line.totalPrice).toBe(320);
    expect(line.pricingMetadata.registrationAdjustment.factor).toBe(0.8);
    expect(line.pricingMetadata.registrationAdjustment.adjustedFrom).toBe(100);
    expect(result.warnings.some((w) => w.code === 'registration_clamped')).toBe(true);
  });

  test('unregistered org: blocked SIL category is skipped with a warning', async () => {
    setupDefaults({
      registration: unregistered,
      from: '2027-01-04',
      to: '2027-01-10',
      assignments: [{ ...assignmentA, assignedNdisItemNumber: '08_011_0107_1_1' }],
      shifts: [
        shift({
          shiftDate: '2027-01-05',
          workDate: sydney('2027-01-05T00:00:00'),
          startTime: sydney('2027-01-05T09:00:00'),
          endTime: sydney('2027-01-05T13:00:00'),
          totalHours: 4,
        }),
      ],
    });
    const result = await run({ from: '2027-01-04', to: '2027-01-10' });
    expect(result.invoices).toHaveLength(0);
    expect(result.warnings.some((w) => w.code === 'blocked_category')).toBe(true);
    expect(mockCreateInvoice).not.toHaveBeenCalled();
  });

  test('unregistered org: blocked category is included with an explicit override and recorded', async () => {
    setupDefaults({
      registration: unregistered,
      assignments: [{ ...assignmentA, assignedNdisItemNumber: '08_011_0107_1_1' }],
      shifts: [
        shift({
          shiftDate: '2027-01-05',
          workDate: sydney('2027-01-05T00:00:00'),
          startTime: sydney('2027-01-05T09:00:00'),
          endTime: sydney('2027-01-05T13:00:00'),
          totalHours: 4,
        }),
      ],
    });
    const result = await run({
      from: '2027-01-04',
      to: '2027-01-10',
      allowBlockedItems: true,
      overrideReason: 'Approved by director for legacy supports',
    });
    expect(result.invoices).toHaveLength(1);
    const line = result.invoices[0].lineItems[0];
    expect(line.pricingMetadata.registrationBlocked.overridden).toBe(true);
    const payload = mockCreateInvoice.mock.calls[0][0];
    expect(payload.metadata.registrationOverrides).toHaveLength(1);
    expect(payload.metadata.registrationOverrides[0].key).toBe('SIL');
  });

  test('unregistered org override requires a reason of at least 10 characters', async () => {
    const result = await run({
      from: '2027-01-04',
      to: '2027-01-10',
      allowBlockedItems: true,
      overrideReason: 'short',
    });
    expect(result.success).toBe(false);
    expect(result.errorCode).toBe('OVERRIDE_REASON_REQUIRED');
    expect(mockCreateInvoice).not.toHaveBeenCalled();
  });

  test('skips a line with a missing price and warns', async () => {
    setupDefaults({
      assignments: [{ ...assignmentA, assignedNdisItemNumber: '99_999_0107_1_1' }],
    });
    const result = await run();
    expect(result.invoices).toHaveLength(0);
    expect(result.warnings.some((w) => w.code === 'missing_price')).toBe(true);
  });

  test('bills an unbanded item (sleepover) as-is without a band warning', async () => {
    setupDefaults({
      assignments: [{ ...assignmentA, assignedNdisItemNumber: '01_010_0107_1_1' }],
    });
    const result = await run();
    expect(result.invoices[0].lineItems[0].supportItemNumber).toBe('01_010_0107_1_1');
    expect(result.invoices[0].lineItems[0].unitPrice).toBe(50);
    expect(result.warnings.some((w) => w.code === 'unresolved_band_item')).toBe(false);
  });

  test('falls back to the base item and warns when a band sibling is missing', async () => {
    // Saturday 19 Dec 2026 shift assigned the weekday-daytime therapy item,
    // which has no Saturday sibling in the catalogue.
    setupDefaults({
      assignments: [{ ...assignmentA, assignedNdisItemNumber: '04_099_0107_1_1' }],
      shifts: [
        shift({
          shiftDate: '2026-12-19',
          workDate: sydney('2026-12-19T00:00:00'),
          startTime: sydney('2026-12-19T09:00:00'),
          endTime: sydney('2026-12-19T17:00:00'),
          totalHours: 8,
        }),
      ],
    });
    const result = await run();
    expect(result.invoices[0].lineItems[0].supportItemNumber).toBe('04_099_0107_1_1');
    expect(result.invoices[0].lineItems[0].unitPrice).toBe(60);
    expect(result.warnings.some((w) => w.code === 'unresolved_band_item')).toBe(true);
  });

  test('preview mode (persist:false) returns line items without writing invoices', async () => {
    const result = await run({ persist: false });
    expect(result.preview).toBe(true);
    expect(result.invoices[0].status).toBe('preview');
    expect(result.invoices[0].lineItems).toHaveLength(1);
    expect(result.invoices[0].totalAmount).toBe(800);
    expect(mockGenerateInvoiceNumber).not.toHaveBeenCalled();
    expect(mockCreateInvoice).not.toHaveBeenCalled();
  });

  test('is idempotent per client and period: an existing invoice is reported, not recreated', async () => {
    setupDefaults({
      existingInvoice: { _id: 'inv-existing', invoiceNumber: 'INVOLD', financialSummary: { totalAmount: 800 } },
    });
    const result = await run();
    expect(result.invoices).toHaveLength(1);
    expect(result.invoices[0].status).toBe('existing');
    expect(result.invoices[0].invoiceId).toBe('inv-existing');
    expect(mockCreateInvoice).not.toHaveBeenCalled();
  });

  test('filters to clientEmails when provided and warns on unknown emails', async () => {
    const result = await run({ clientEmails: ['ada@example.com', 'nobody@example.com'] });
    expect(result.invoices).toHaveLength(1);
    expect(result.warnings.some((w) => w.code === 'client_not_found')).toBe(true);
  });

  test('SIL client delegates to silBillingService for active rosters of care', async () => {
    const roc = {
      _id: 'roc1',
      clientId: 'client1',
      status: 'active',
      effectiveFrom: new Date('2026-01-01'),
      effectiveTo: null,
    };
    setupDefaults({ rocs: [roc], shifts: [] });
    mockSilGenerate.mockResolvedValue({
      invoice: { _id: 'silInv1', invoiceNumber: 'INVSIL1', financialSummary: { totalAmount: 1234 } },
    });
    const result = await run();
    expect(mockSilGenerate).toHaveBeenCalledTimes(1);
    expect(mockSilGenerate.mock.calls[0][1]).toBe('roc1');
    expect(mockSilGenerate.mock.calls[0][2]).toMatchObject({ from: '2026-12-14', to: '2026-12-20' });
    expect(result.invoices).toHaveLength(1);
    expect(result.invoices[0].kind).toBe('sil');
    expect(result.invoices[0].status).toBe('generated');
    expect(result.invoices[0].invoiceId).toBe('silInv1');
    expect(result.invoices[0].totalAmount).toBe(1234);
    expect(result.summary.silInvoices).toBe(1);
  });

  test('unregistered org: SIL client is blocked with a warning', async () => {
    const roc = {
      _id: 'roc1',
      clientId: 'client1',
      status: 'active',
      effectiveFrom: new Date('2026-01-01'),
      effectiveTo: null,
    };
    setupDefaults({ rocs: [roc], shifts: [], registration: unregistered });
    const result = await run();
    expect(mockSilGenerate).not.toHaveBeenCalled();
    expect(result.invoices).toHaveLength(0);
    expect(result.warnings.some((w) => w.code === 'sil_blocked_unregistered')).toBe(true);
  });

  test('invalid period returns a validation error', async () => {
    const result = await run({ from: '2026-12-20', to: '2026-12-14' });
    expect(result.success).toBe(false);
    expect(result.errorCode).toBe('INVALID_PERIOD');
  });

  test('records an invoice_failed warning when createInvoice rejects', async () => {
    mockCreateInvoice.mockResolvedValue({
      success: false,
      statusCode: 422,
      errorCode: 'PLAN_BUDGET_EXCEEDED',
      error: 'Plan budget exceeded',
    });
    const result = await run();
    expect(result.invoices[0].status).toBe('failed');
    expect(result.invoices[0].errorCode).toBe('PLAN_BUDGET_EXCEEDED');
    expect(result.warnings.some((w) => w.code === 'invoice_failed')).toBe(true);
  });
});

describe('clientInvoicePeriodService._internal.resolveShiftWindow', () => {
  test('builds Sydney wall-clock instants from shiftDate + HH:mm strings', () => {
    const win = service._internal.resolveShiftWindow({
      shiftDate: '2026-12-14',
      shiftStartTime: '09:00',
      shiftEndTime: '17:00',
    });
    expect(win.start.toISOString()).toBe(sydney('2026-12-14T09:00:00').toISOString());
    expect(win.end.toISOString()).toBe(sydney('2026-12-14T17:00:00').toISOString());
  });

  test('rolls the end past midnight for overnight clock shifts', () => {
    const win = service._internal.resolveShiftWindow({
      shiftDate: '2026-12-15',
      shiftStartTime: '22:00',
      shiftEndTime: '06:00',
    });
    expect(win.start.toISOString()).toBe(sydney('2026-12-15T22:00:00').toISOString());
    expect(win.end.toISOString()).toBe(sydney('2026-12-16T06:00:00').toISOString());
  });

  test('prefers stored start/end Date fields', () => {
    const start = sydney('2026-12-14T09:00:00');
    const end = sydney('2026-12-14T17:00:00');
    const win = service._internal.resolveShiftWindow({ startTime: start, endTime: end });
    expect(win.start.getTime()).toBe(start.getTime());
    expect(win.end.getTime()).toBe(end.getTime());
  });
});
