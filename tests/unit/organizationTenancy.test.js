/**
 * P0 tenant-isolation regression tests for the organization roster endpoints.
 *
 * Before the fix, `organizationContextMiddleware` validated membership in the
 * organisation named by the x-organization-id header, while the controllers
 * read `req.params.organizationId` and never compared the two. Any
 * authenticated user could read another organisation's participants,
 * employees, businesses and client history.
 */
jest.mock('../../services/organizationService', () => ({
  getOrganizationById: jest.fn(),
  getOrganizationMembers: jest.fn(),
  getOrganizationBusinesses: jest.fn(),
  getOrganizationClients: jest.fn(),
  getOrganizationDeletedClients: jest.fn(),
  getOrganizationEmployees: jest.fn(),
  getOrganizationBranding: jest.fn(),
}));

jest.mock('../../config/logger', () => ({
  info: jest.fn(),
  error: jest.fn(),
  warn: jest.fn(),
  debug: jest.fn(),
  security: jest.fn(),
  business: jest.fn(),
}));

const organizationService = require('../../services/organizationService');
const controller = require('../../controllers/organizationController');

function mockRes() {
  const res = {};
  res.statusCode = 200;
  res.payload = null;
  res.status = jest.fn((code) => {
    res.statusCode = code;
    return res;
  });
  res.json = jest.fn((payload) => {
    res.payload = payload;
    return res;
  });
  return res;
}

function requestFor(paramOrgId, contextOrgId) {
  return {
    params: { organizationId: paramOrgId },
    organizationContext: contextOrgId
      ? { organizationId: contextOrgId, userRole: 'employee' }
      : undefined,
    user: { userId: 'user-1', email: 'user@example.com' },
    originalUrl: `/api/organization/${paramOrgId}/clients`,
    ip: '127.0.0.1',
    query: {},
    body: {},
  };
}

// catchAsync is fire-and-forget, so direct handler invocations must let the
// microtask queue drain before asserting.
const flush = () => new Promise((resolve) => setTimeout(resolve, 20));

const ROSTER_HANDLERS = [
  ['getOrganizationMembers', 'members'],
  ['getOrganizationBusinesses', 'businesses'],
  ['getOrganizationClients', 'clients'],
  ['getOrganizationDeletedClients', 'clients'],
  ['getOrganizationEmployees', 'employees'],
];

describe('organization roster tenancy', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test.each(ROSTER_HANDLERS)(
    '%s rejects a param org that differs from the validated membership',
    async (handler) => {
      const res = mockRes();
      const next = jest.fn();

      await controller[handler](requestFor('victim-org', 'attacker-org'), res, next);

      expect(res.status).toHaveBeenCalledWith(403);
      expect(res.payload).toMatchObject({ code: 'ORGANIZATION_MISMATCH' });
      expect(next).not.toHaveBeenCalled();
      expect(organizationService[handler]).not.toHaveBeenCalled();
    }
  );

  test.each(ROSTER_HANDLERS)(
    '%s refuses to read without a validated organization context',
    async (handler) => {
      const res = mockRes();
      const next = jest.fn();

      await controller[handler](requestFor('some-org', null), res, next);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.payload).toMatchObject({ code: 'ORG_CONTEXT_REQUIRED' });
      expect(organizationService[handler]).not.toHaveBeenCalled();
    }
  );

  test('getOrganizationClients reads the context org, not the raw param', async () => {
    const res = mockRes();
    organizationService.getOrganizationClients.mockResolvedValue([{ id: 'c1' }]);

    await controller.getOrganizationClients(requestFor('org-a', 'org-a'), res, jest.fn());
    await flush();

    expect(organizationService.getOrganizationClients).toHaveBeenCalledWith('org-a');
    expect(res.status).toHaveBeenCalledWith(200);
  });

  test('getOrganizationById uses the validated organization id', async () => {
    const res = mockRes();
    organizationService.getOrganizationById.mockResolvedValue({ organizationId: 'org-a' });

    await controller.getOrganizationById(requestFor('org-a', 'org-a'), res, jest.fn());
    await flush();

    expect(organizationService.getOrganizationById).toHaveBeenCalledWith('org-a', {
      skipCache: false,
    });
  });

  test('getBranding rejects a cross-organization param', async () => {
    const res = mockRes();

    await controller.getBranding(requestFor('org-b', 'org-a'), res, jest.fn());

    expect(res.status).toHaveBeenCalledWith(403);
    expect(organizationService.getOrganizationBranding).not.toHaveBeenCalled();
  });
});
