/**
 * Organisation-owned reusable clause library for custom service agreements.
 *
 * Clauses are templates: inserting one copies its text into the agreement's
 * inline sections, so editing the library never mutates a drafted/signed
 * agreement.
 */

jest.mock('../../config/logger', () => ({
  warn: jest.fn(),
  error: jest.fn(),
  info: jest.fn(),
  business: jest.fn(),
}));

const mockClauseCreate = jest.fn();
const mockClauseInsertMany = jest.fn();
const mockClauseFindOne = jest.fn();
const mockClauseFind = jest.fn();
const mockClauseFindOneAndUpdate = jest.fn();
jest.mock('../../models/ServiceAgreementClause', () => ({
  create: (...args) => mockClauseCreate(...args),
  insertMany: (...args) => mockClauseInsertMany(...args),
  findOne: (...args) => mockClauseFindOne(...args),
  find: (...args) => mockClauseFind(...args),
  findOneAndUpdate: (...args) => mockClauseFindOneAndUpdate(...args),
}));

const clauseService = require('../../services/serviceAgreementClauseService');

function findChain(rows) {
  return {
    sort: () => ({ lean: async () => rows, then: (r) => Promise.resolve(rows).then(r) }),
    select: () => ({ lean: async () => rows }),
    lean: async () => rows,
    then: (resolve, reject) => Promise.resolve(rows).then(resolve, reject),
  };
}

describe('clause library — CRUD', () => {
  beforeEach(() => jest.clearAllMocks());

  test('create trims fields, normalises state, and records the actor', async () => {
    mockClauseCreate.mockImplementation(async (payload) => ({ _id: 'c1', ...payload }));

    const created = await clauseService.create(
      'org1',
      {
        title: '  After-hours contact  ',
        body: '  Call the on-call number.  ',
        state: 'au-nsw',
        order: 9,
      },
      'admin@org.com',
    );

    expect(mockClauseCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: 'org1',
        title: 'After-hours contact',
        body: 'Call the on-call number.',
        state: 'NSW',
        order: 9,
        createdBy: 'admin@org.com',
        updatedBy: 'admin@org.com',
      }),
    );
    expect(created.title).toBe('After-hours contact');
  });

  test('create rejects a blank title/body (422)', async () => {
    await expect(
      clauseService.create('org1', { title: '   ', body: 'x' }, 'a'),
    ).rejects.toMatchObject({ statusCode: 422, code: 'CLAUSE_TITLE_REQUIRED' });
    await expect(
      clauseService.create('org1', { title: 'x', body: '  ' }, 'a'),
    ).rejects.toMatchObject({ statusCode: 422, code: 'CLAUSE_BODY_REQUIRED' });
    expect(mockClauseCreate).not.toHaveBeenCalled();
  });

  test('update allows partial flags (deactivate/reactivate) without requiring body', async () => {
    mockClauseFindOne.mockResolvedValue({
      _id: 'c1',
      organizationId: 'org1',
      title: 'T',
      body: 'B',
      key: '',
      state: '',
      order: 1,
    });
    mockClauseFindOneAndUpdate.mockResolvedValue({ _id: 'c1', title: 'T', isActive: false });

    const updated = await clauseService.update(
      'org1',
      'c1',
      { isActive: false },
      'admin@org.com',
    );

    expect(mockClauseFindOneAndUpdate).toHaveBeenCalledWith(
      { _id: 'c1', organizationId: 'org1' },
      { isActive: false, updatedBy: 'admin@org.com' },
      expect.objectContaining({ new: true }),
    );
    expect(updated.isActive).toBe(false);
  });

  test('update on a missing clause returns null', async () => {
    mockClauseFindOne.mockResolvedValue(null);
    await expect(
      clauseService.update('org1', 'missing', { title: 'T' }, 'a'),
    ).resolves.toBeNull();
    expect(mockClauseFindOneAndUpdate).not.toHaveBeenCalled();
  });

  test('deactivate only matches an active clause owned by the org', async () => {
    mockClauseFindOneAndUpdate.mockResolvedValue({ _id: 'c1', isActive: false });
    await clauseService.deactivate('org1', 'c1', 'admin@org.com');
    expect(mockClauseFindOneAndUpdate).toHaveBeenCalledWith(
      { _id: 'c1', organizationId: 'org1', isActive: true },
      { isActive: false, updatedBy: 'admin@org.com' },
      { new: true },
    );
  });

  test('list excludes inactive by default and filters state applicability', async () => {
    mockClauseFind.mockReturnValue(findChain([]));
    await clauseService.list('org1', { state: 'VIC' });
    const filter = mockClauseFind.mock.calls[0][0];
    expect(filter).toMatchObject({ organizationId: 'org1', isActive: true });
    expect(filter.$or).toEqual([{ state: '' }, { state: 'VIC' }]);

    mockClauseFind.mockReturnValue(findChain([]));
    await clauseService.list('org1', { includeInactive: true });
    expect(mockClauseFind.mock.calls[1][0]).toEqual({ organizationId: 'org1' });
  });
});

describe('clause library — starter import', () => {
  beforeEach(() => jest.clearAllMocks());

  test('imports the state starter set idempotently and skips existing keys', async () => {
    mockClauseFind.mockReturnValue({
      select: () => ({
        lean: async () => [{ key: 'NSW:parties' }, { key: 'NSW:privacy' }],
      }),
      sort: () => ({ lean: async () => [] }),
    });
    mockClauseInsertMany.mockImplementation(async (rows) => rows);

    const result = await clauseService.importStarter('org1', {
      state: 'NSW',
      actor: 'admin@org.com',
    });

    expect(mockClauseInsertMany).toHaveBeenCalledTimes(1);
    const rows = mockClauseInsertMany.mock.calls[0][0];
    expect(rows.length).toBeGreaterThan(5);
    expect(rows[0]).toMatchObject({
      organizationId: 'org1',
      key: expect.stringMatching(/^NSW:/),
      state: 'NSW',
      createdBy: 'admin@org.com',
    });
    expect(rows.map((r) => r.key)).not.toContain('NSW:parties');
    expect(rows.map((r) => r.key)).not.toContain('NSW:privacy');
    expect(result.state).toBe('NSW');
    expect(result.createdCount).toBe(rows.length);
    expect(result.skippedCount).toBe(2);
  });

  test('second import creates nothing when every key already exists', async () => {
    const starterKeys = [
      'NSW:parties',
      'NSW:supports_and_fees',
      'NSW:public_holidays',
      'NSW:period_review',
      'NSW:cancellation',
      'NSW:obligations',
      'NSW:privacy',
      'NSW:complaints',
      'NSW:guardianship',
      'NSW:signatures',
    ];
    mockClauseFind.mockReturnValue({
      select: () => ({ lean: async () => starterKeys.map((key) => ({ key })) }),
      sort: () => ({ lean: async () => [] }),
    });

    const result = await clauseService.importStarter('org1', {
      state: 'NSW',
      actor: 'admin@org.com',
    });

    expect(mockClauseInsertMany).not.toHaveBeenCalled();
    expect(result.createdCount).toBe(0);
    expect(result.skippedCount).toBe(starterKeys.length);
  });

  test('blank state imports the national starter set with AU keys', async () => {
    mockClauseFind.mockReturnValue({
      select: () => ({ lean: async () => [] }),
      sort: () => ({ lean: async () => [] }),
    });
    mockClauseInsertMany.mockImplementation(async (rows) => rows);
    const result = await clauseService.importStarter('org1', { state: null, actor: 'a' });
    expect(result.state).toBe('');
    expect(mockClauseInsertMany.mock.calls[0][0][0].key).toMatch(/^AU:/);
  });
});
