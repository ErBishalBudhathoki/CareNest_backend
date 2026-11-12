/**
 * P0 regression tests for GET /api/client/getClients.
 *
 * Before the fix the controller passed `req.query.organizationId` straight to
 * the service. A missing query param removed the organisation filter entirely
 * (returning every tenant's clients) and a supplied one was trusted, so any
 * authenticated user could read another organisation's client list.
 */
jest.mock('../../services/clientService', () => ({
  getClients: jest.fn(),
}));

jest.mock('../../services/clientAuthService', () => ({
  activateClientByAdmin: jest.fn(),
}));

jest.mock('../../config/logger', () => ({
  info: jest.fn(),
  error: jest.fn(),
  warn: jest.fn(),
  debug: jest.fn(),
  security: jest.fn(),
  business: jest.fn(),
}));

const clientService = require('../../services/clientService');
const controller = require('../../controllers/clientController');

// catchAsync is fire-and-forget, so direct handler invocations must let the
// microtask queue drain before asserting.
const flush = () => new Promise((resolve) => setTimeout(resolve, 20));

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

function requestFor({ queryOrgId, contextOrgId }) {
  return {
    params: {},
    query: queryOrgId ? { organizationId: queryOrgId } : {},
    body: {},
    organizationContext: contextOrgId ? { organizationId: contextOrgId } : undefined,
    user: { userId: 'user-1', email: 'user@example.com' },
    originalUrl: '/api/client/getClients',
    ip: '127.0.0.1',
  };
}

describe('getClients tenancy', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('never queries without an organization (no cross-tenant dump)', async () => {
    const res = mockRes();
    clientService.getClients.mockResolvedValue({ success: true, clients: [] });

    await controller.getClients(requestFor({ contextOrgId: null }), res, jest.fn());
    await flush();

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.payload).toMatchObject({ code: 'ORG_CONTEXT_REQUIRED' });
    expect(clientService.getClients).not.toHaveBeenCalled();
  });

  test('rejects a query-string organization that differs from the context', async () => {
    const res = mockRes();

    await controller.getClients(
      requestFor({ queryOrgId: 'victim-org', contextOrgId: 'attacker-org' }),
      res,
      jest.fn()
    );
    await flush();

    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.payload).toMatchObject({ code: 'ORGANIZATION_MISMATCH' });
    expect(clientService.getClients).not.toHaveBeenCalled();
  });

  test('scopes the query to the validated context organization', async () => {
    const res = mockRes();
    clientService.getClients.mockResolvedValue({ success: true, clients: [{ id: 'c1' }] });

    await controller.getClients(requestFor({ contextOrgId: 'org-a' }), res, jest.fn());
    await flush();

    expect(clientService.getClients).toHaveBeenCalledWith('org-a');
    expect(res.status).toHaveBeenCalledWith(200);
  });

  test('accepts a query-string organization that matches the context', async () => {
    const res = mockRes();
    clientService.getClients.mockResolvedValue({ success: true, clients: [] });

    await controller.getClients(
      requestFor({ queryOrgId: 'org-a', contextOrgId: 'org-a' }),
      res,
      jest.fn()
    );
    await flush();

    expect(clientService.getClients).toHaveBeenCalledWith('org-a');
    expect(res.status).toHaveBeenCalledWith(200);
  });
});
