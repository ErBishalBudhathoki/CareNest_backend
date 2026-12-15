/**
 * Custom service agreements (#4, P2): clause starter library, live
 * calculation preview (holidays + PH substitution + overrides), custom
 * create/update, and the single-confirm external-sign flow.
 */

jest.mock('../../config/logger', () => ({
  warn: jest.fn(),
  error: jest.fn(),
  info: jest.fn(),
  business: jest.fn(),
}));

const mockAgreementCreate = jest.fn();
const mockAgreementFindOne = jest.fn();
const mockAgreementFind = jest.fn();
jest.mock('../../models/ServiceAgreement', () => ({
  create: (...args) => mockAgreementCreate(...args),
  findOne: (...args) => mockAgreementFindOne(...args),
  find: (...args) => mockAgreementFind(...args),
}));

const mockClientFindOne = jest.fn();
jest.mock('../../models/Client', () => ({
  findOne: (...args) => mockClientFindOne(...args),
}));

const mockOrgFindById = jest.fn();
jest.mock('../../models/Organization', () => ({
  findById: (...args) => mockOrgFindById(...args),
}));

const mockSupportItemFindOne = jest.fn();
jest.mock('../../models/SupportItem', () => ({
  findOne: (...args) => mockSupportItemFindOne(...args),
}));

const mockGetPricingLookup = jest.fn();
jest.mock('../../services/pricingService', () => ({
  getPricingLookup: (...args) => mockGetPricingLookup(...args),
}));

const mockGetHolidayDateKeys = jest.fn();
jest.mock('../../services/holidayService', () => ({
  getHolidayDateKeys: (...args) => mockGetHolidayDateKeys(...args),
}));

const serviceAgreementService = require('../../services/serviceAgreementService');
const clauses = require('../../config/serviceAgreementClauses');

const CLIENT = {
  _id: 'client123',
  organizationId: 'org1',
  clientFirstName: 'Nadia',
  clientLastName: 'Nguyen',
  clientEmail: 'nadia@example.com',
  clientState: 'NSW',
};

const ORG = {
  _id: 'org1',
  name: 'CareNest SIL',
  address: { state: 'NSW' },
};

const CATALOG = [
  {
    supportItemNumber: '01_801_0138_1_1',
    supportItemName: 'Supported Independent Living - Standard - Weekday Daytime',
    price: 73.58,
    unit: 'H',
  },
  {
    supportItemNumber: '01_806_0138_1_1',
    supportItemName: 'Supported Independent Living - Standard - Public Holiday',
    price: 163.46,
    unit: 'H',
  },
];

const STD_LINE = {
  supportNumber: '01_801_0138_1_1',
  supportItemName: 'Supported Independent Living - Standard - Weekday Daytime',
  shiftType: 'day',
  hoursPerWeek: 10,
  days: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'],
};

function chainLean(value, sort = false) {
  const result = { lean: async () => value };
  const promise = Promise.resolve(value);
  if (sort) {
    return {
      sort: () => ({
        lean: async () => value,
        then: (resolve, reject) => promise.then(resolve, reject),
      }),
      lean: async () => value,
      then: (resolve, reject) => promise.then(resolve, reject),
    };
  }
  return Object.assign({
    select: () => chainLean(value, sort),
    lean: async () => value,
    then: (resolve, reject) => promise.then(resolve, reject),
  }, result);
}

function supportItemQuery(filter) {
  const match = CATALOG.find((row) =>
    Object.entries(filter).every(([key, value]) => {
      if (key === '$or' || key === 'isActive' || key === 'isLegacy' || key === 'startDate') return true;
      return row[key] === value;
    }),
  );
  return {
    sort: () => ({
      lean: async () => match || null,
    }),
  };
}

function setDateInputs() {
  mockSupportItemFindOne.mockImplementation(supportItemQuery);
  mockGetPricingLookup.mockResolvedValue({ source: 'ndis_default', price: null });
  mockGetHolidayDateKeys.mockResolvedValue(new Set(['2026-01-07']));
  mockClientFindOne.mockReturnValue(chainLean(CLIENT));
  mockOrgFindById.mockReturnValue(chainLean(ORG));
}

describe('serviceAgreementClauses — starter library', () => {
  test('every AU state has a starter set and state-specific privacy wording', () => {
    for (const state of clauses.AU_STATES) {
      const starter = clauses.getStarterClauses(state);
      expect(starter.state).toBe(state);
      expect(starter.clauses.length).toBeGreaterThanOrEqual(8);
      const keys = starter.clauses.map((c) => c.key);
      expect(keys).toEqual(
        expect.arrayContaining([
          'parties',
          'supports_and_fees',
          'public_holidays',
          'privacy',
          'complaints',
          'guardianship',
          'signatures',
        ]),
      );
      const privacy = starter.clauses.find((c) => c.key === 'privacy').body;
      expect(privacy).toContain(clauses.STATE_DETAILS[state].privacyAct);
    }
  });

  test('unknown/blank state falls back to the national set and code is null', () => {
    const starter = clauses.getStarterClauses('NZ');
    expect(starter.state).toBeNull();
    expect(starter.stateName).toBe('Australia');
    const holidays = starter.clauses.find((c) => c.key === 'public_holidays').body;
    expect(holidays).toContain('public holiday');
    expect(holidays).toContain('not cancelled, removed or replaced');
  });

  test('placeholders render when context is supplied and stay visible otherwise', () => {
    const withCtx = clauses.getStarterClauses('VIC', {
      providerName: 'CareNest',
      participantName: 'Nadia Nguyen',
      effectiveFrom: '2026-01-01',
      paymentFrequency: 'fortnightly',
    });
    const parties = withCtx.clauses.find((c) => c.key === 'parties').body;
    expect(parties).toContain('CareNest');
    expect(parties).toContain('Nadia Nguyen');
    const noCtx = clauses.getStarterClauses('VIC');
    expect(noCtx.clauses.find((c) => c.key === 'parties').body).toContain('{{providerName}}');
  });

  test('state normalisation handles AU- prefixes and full state names', () => {
    expect(clauses.normalizeState('au-nsw')).toBe('NSW');
    expect(clauses.normalizeState('Victoria')).toBe('VIC');
    expect(clauses.normalizeState('Queensland')).toBe('QLD');
    expect(clauses.normalizeState('..')).toBeNull();
  });
});

describe('serviceAgreementService — custom agreements', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    setDateInputs();
  });

  test('getClauseStarter resolves the org state and fills provider/participant', async () => {
    const starter = await serviceAgreementService.getClauseStarter('org1', null, {
      clientId: 'client123',
      effectiveFrom: '2026-01-01',
      effectiveTo: '2026-12-31',
      paymentFrequency: 'fortnightly',
    });
    expect(starter.stateCode).toBe('NSW');
    expect(starter.states.map((s) => s.code)).toEqual(
      expect.arrayContaining(['NSW', 'VIC', 'QLD', 'WA', 'SA', 'TAS', 'ACT', 'NT']),
    );
    const parties = starter.clauses.find((c) => c.key === 'parties').body;
    expect(parties).toContain('CareNest SIL');
    expect(parties).toContain('Nadia Nguyen');
    expect(parties).toContain('New South Wales');
    const privacy = starter.clauses.find((c) => c.key === 'privacy').body;
    expect(privacy).toContain('Privacy and Personal Information Protection Act 1998 (NSW)');
  });

  test('previewCalculation replaces weekday PH dates with the PH item price and uses actual period weeks', async () => {
    const preview = await serviceAgreementService.previewCalculation('org1', {
      clientId: 'client123',
      lines: [STD_LINE],
      period: { from: '2026-01-05', to: '2026-01-11' },
      participantContribution: { boardAndLodgingWeekly: 200, paymentFrequency: 'fortnightly' },
    });
    expect(mockGetHolidayDateKeys).toHaveBeenCalledWith(
      'org1',
      expect.objectContaining({ startDate: '2026-01-05', endDate: '2026-01-11' }),
    );
    expect(preview.state).toBe('NSW');
    expect(preview.lines[0]).toMatchObject({
      unitPrice: 73.58,
      phSupportNumber: '01_806_0138_1_1',
      phUnitPrice: 163.46,
      baseOccurrences: 4,
      phOccurrences: 1,
      periodAmount: 915.56,
      gstFree: true,
    });
    expect(preview.totals).toMatchObject({
      periodDays: 7,
      periodWeeks: 1,
      gstAmount: 0,
      periodAmount: 915.56,
      boardAndLodgingWeekly: 200,
      boardAndLodgingPeriod: 200,
      paymentFrequency: 'fortnightly',
    });
    expect(preview.totals.years).toBeCloseTo(7 / 365.25, 4);
    expect(preview.phOccurrences).toHaveLength(1);
    expect(preview.phOccurrences[0]).toMatchObject({
      date: '2026-01-07',
      supportNumber: '01_801_0138_1_1',
      phSupportNumber: '01_806_0138_1_1',
      phUnitPrice: 163.46,
    });
  });

  test('previewCalculation applies a client PH override over the catalogue price', async () => {
    mockGetPricingLookup.mockImplementation(async (_org, supportNumber) =>
      supportNumber === '01_806_0138_1_1'
        ? { source: 'client_specific', price: 180, pricingType: 'fixed' }
        : { source: 'ndis_default', price: null },
    );
    const preview = await serviceAgreementService.previewCalculation('org1', {
      clientId: 'client123',
      lines: [STD_LINE],
      period: { from: '2026-01-05', to: '2026-01-11' },
    });
    expect(preview.lines[0].phUnitPrice).toBe(180);
    expect(preview.lines[0].phPriceSource).toBe('client_specific');
    expect(preview.lines[0].phAmount).toBe(360);
    expect(preview.totals.periodAmount).toBe(948.64);
  });

  test('previewCalculation without a period reports the 52-week baseline', async () => {
    const preview = await serviceAgreementService.previewCalculation('org1', {
      clientId: 'client123',
      lines: [STD_LINE],
    });
    expect(preview.totals.periodWeeks).toBe(52);
    expect(preview.totals.periodDays).toBe(364);
    expect(preview.totals.annualisedAmount).toBe(38261.6);
    expect(preview.totals.baselineAnnualisedAmount).toBe(38261.6);
    expect(preview.phOccurrences).toHaveLength(0);
  });

  test('previewCalculation rejects a cross-org client and a half-given period', async () => {
    mockClientFindOne.mockReturnValue(chainLean(null));
    await expect(
      serviceAgreementService.previewCalculation('org1', { clientId: 'other', lines: [] }),
    ).rejects.toMatchObject({ statusCode: 403, code: 'CROSS_ORG_CLIENT' });

    mockClientFindOne.mockReturnValue(chainLean(CLIENT));
    await expect(
      serviceAgreementService.previewCalculation('org1', {
        clientId: 'client123',
        lines: [STD_LINE],
        period: { from: '2026-01-05' },
      }),
    ).rejects.toMatchObject({ statusCode: 400, code: 'INVALID_PERIOD' });
  });

  test('create builds the custom block with state starter sections + calculation snapshot', async () => {
    mockAgreementCreate.mockImplementation(async (payload) => ({ _id: 'sa1', ...payload }));

    const created = await serviceAgreementService.create(
      'org1',
      {
        clientId: 'client123',
        effectiveFrom: '2026-01-05',
        effectiveTo: '2026-06-30',
        participantContribution: { boardAndLodgingWeekly: 150, paymentFrequency: 'monthly' },
        lines: [STD_LINE],
        period: { from: '2026-01-05', to: '2026-01-11' },
      },
      'admin@org.com',
    );

    const payload = mockAgreementCreate.mock.calls[0][0];
    expect(payload.status).toBe('draft');
    expect(payload.participantContribution).toEqual({
      boardAndLodgingWeekly: 150,
      paymentFrequency: 'monthly',
    });
    expect(payload.custom.source).toBe('built');
    expect(payload.custom.sections.length).toBeGreaterThanOrEqual(8);
    expect(payload.custom.sections.find((s) => s.key === 'public_holidays').body).toContain(
      'not cancelled, removed or replaced',
    );
    expect(payload.custom.calculation.state).toBe('NSW');
    expect(payload.custom.calculation.totals.periodAmount).toBe(915.56);
    expect(payload.custom.calculation.phOccurrences).toHaveLength(1);
    expect(payload.custom.history).toEqual([
      expect.objectContaining({ by: 'admin@org.com', action: 'created' }),
    ]);
    expect(created.agreementNumber).toEqual(expect.stringMatching(/^SA-/));
  });

  test('create with externalSigned + PDF activates directly and records history', async () => {
    mockAgreementCreate.mockImplementation(async (payload) => ({ _id: 'sa2', ...payload }));

    await serviceAgreementService.create(
      'org1',
      {
        clientId: 'client123',
        effectiveFrom: '2026-01-05',
        source: 'external',
        externalSignedPdfUrl: 'https://files.example/download?url=signed.pdf',
        externalSigned: true,
        signedBy: 'Nadia Nguyen',
        role: 'participant',
      },
      'admin@org.com',
    );

    const payload = mockAgreementCreate.mock.calls[0][0];
    expect(payload.status).toBe('signed');
    expect(payload.custom.source).toBe('external');
    expect(payload.custom.externalSignedPdfUrl).toBe(
      'https://files.example/download?url=signed.pdf',
    );
    expect(payload.custom.externalSignedConfirmedBy).toBe('admin@org.com');
    expect(payload.custom.externalSignedConfirmedAt).toBeInstanceOf(Date);
    expect(payload.custom.history.map((h) => h.action)).toEqual([
      'created',
      'marked_externally_signed',
    ]);
    expect(payload.signedAt).toBeUndefined(); // signedAt is not set on create
  });

  test('create refuses a cross-org client before writing', async () => {
    mockClientFindOne.mockReturnValue(chainLean(null));
    await expect(
      serviceAgreementService.create('org1', { clientId: 'other', effectiveFrom: '2026-01-05' }, 'a'),
    ).rejects.toMatchObject({ statusCode: 403, code: 'CROSS_ORG_CLIENT' });
    expect(mockAgreementCreate).not.toHaveBeenCalled();
  });

  test('update refuses changing supports/period on a signed agreement', async () => {
    const agreement = {
      _id: 'sa1',
      status: 'signed',
      clientId: 'client123',
      custom: { sections: [], source: 'built', history: [] },
      save: jest.fn(),
    };
    mockAgreementFindOne.mockResolvedValue(agreement);

    await expect(
      serviceAgreementService.update(
        'org1',
        'sa1',
        { lines: [STD_LINE], period: { from: '2026-01-05', to: '2026-01-11' } },
        'admin@org.com',
      ),
    ).rejects.toMatchObject({ statusCode: 409, code: 'AGREEMENT_LOCKED' });
    expect(agreement.save).not.toHaveBeenCalled();
  });

  test('update refuses changing clauses/provenance on a signed agreement (frozen)', async () => {
    const agreement = {
      _id: 'sa1',
      status: 'signed',
      clientId: 'client123',
      custom: { sections: [], source: 'built', history: [] },
      save: jest.fn(),
    };
    mockAgreementFindOne.mockResolvedValue(agreement);

    await expect(
      serviceAgreementService.update(
        'org1',
        'sa1',
        {
          sections: [{ key: 'parties', title: 'Parties', body: 'edited' }],
          clauseLibraryIds: ['clause1'],
        },
        'admin@org.com',
      ),
    ).rejects.toMatchObject({ statusCode: 409, code: 'AGREEMENT_LOCKED' });
    expect(agreement.save).not.toHaveBeenCalled();
  });

  test('update on a draft recomputes the snapshot and appends history', async () => {
    const agreement = {
      _id: 'sa1',
      status: 'draft',
      clientId: 'client123',
      effectiveFrom: new Date('2026-01-05'),
      effectiveTo: null,
      custom: {
        sections: [],
        source: 'built',
        createdBy: 'admin@org.com',
        createdAt: new Date('2026-01-01'),
        history: [{ at: new Date('2026-01-01'), by: 'admin@org.com', action: 'created', note: '' }],
      },
      save: jest.fn().mockResolvedValue(true),
    };
    mockAgreementFindOne.mockResolvedValue(agreement);

    const updated = await serviceAgreementService.update(
      'org1',
      'sa1',
      {
        lines: [STD_LINE],
        period: { from: '2026-01-05', to: '2026-01-11' },
        sections: [{ key: 'custom', title: 'Custom clause', body: 'Edited body' }],
        notes: 'Updated draft',
      },
      'admin2@org.com',
    );

    expect(agreement.custom.calculation.totals.periodAmount).toBe(915.56);
    expect(agreement.custom.sections).toEqual([
      { key: 'custom', title: 'Custom clause', body: 'Edited body' },
    ]);
    expect(agreement.custom.history.map((h) => h.action)).toEqual(['created', 'updated']);
    expect(agreement.notes).toBe('Updated draft');
    expect(agreement.save).toHaveBeenCalledTimes(1);
    expect(updated).toBe(agreement);
  });

  test('markExternallySigned requires a PDF and is a single-confirm activation with history', async () => {
    const agreement = {
      _id: 'sa1',
      agreementNumber: 'SA-1',
      status: 'draft',
      custom: { source: 'external', history: [] },
      save: jest.fn().mockResolvedValue(true),
    };
    mockAgreementFindOne.mockResolvedValue(agreement);

    await expect(
      serviceAgreementService.markExternallySigned('org1', 'sa1', {}, 'admin@org.com'),
    ).rejects.toMatchObject({ statusCode: 422, code: 'EXTERNAL_SIGNED_PDF_REQUIRED' });
    expect(agreement.save).not.toHaveBeenCalled();

    const result = await serviceAgreementService.markExternallySigned(
      'org1',
      'sa1',
      {
        externalSignedPdfUrl: 'https://files.example/download?url=signed.pdf',
        signedBy: 'Nadia Nguyen',
        role: 'participant',
      },
      'admin@org.com',
    );

    expect(result.status).toBe('signed');
    expect(result.signedPdfUrl).toBe('https://files.example/download?url=signed.pdf');
    expect(result.custom.externalSignedPdfUrl).toBe('https://files.example/download?url=signed.pdf');
    expect(result.custom.externalSignedConfirmedBy).toBe('admin@org.com');
    expect(result.custom.externalSignedConfirmedAt).toBeInstanceOf(Date);
    expect(result.signedAt).toBeInstanceOf(Date);
    expect(result.signedBy).toMatchObject({ name: 'Nadia Nguyen', role: 'participant' });
    expect(result.custom.history).toEqual([
      expect.objectContaining({ by: 'admin@org.com', action: 'marked_externally_signed' }),
    ]);
    expect(result.save).toHaveBeenCalledTimes(1);

    // Consent gate parity: a single-confirmed external agreement is 'signed',
    // which the consent gate accepts (status check below mirrors the gate query).
    expect(['signed', 'active']).toContain(result.status);
  });

  test('plain agreements (no custom payload) keep the legacy create shape', async () => {
    mockAgreementCreate.mockImplementation(async (payload) => ({ _id: 'sa3', ...payload }));
    await serviceAgreementService.create(
      'org1',
      {
        clientId: 'client123',
        agreementNumber: 'SA-2026-001',
        status: 'active',
        effectiveFrom: '2026-01-05',
      },
      'admin@org.com',
    );
    const payload = mockAgreementCreate.mock.calls[0][0];
    expect(payload.custom).toBeNull();
    expect(payload.status).toBe('active');
    expect(payload.agreementNumber).toBe('SA-2026-001');
    expect(payload.participantContribution).toEqual({
      boardAndLodgingWeekly: 0,
      paymentFrequency: 'fortnightly',
    });
  });
});
