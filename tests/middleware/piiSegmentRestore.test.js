/**
 * The app moves emails out of request URLs into the X-Pii-Segments header so
 * they never reach access logs. These tests pin the restore contract: the
 * middleware must put path and query placeholders back before routing, strip
 * the header, and ignore malformed payloads without throwing.
 */
const restorePiiSegments = require('../../middleware/piiSegmentRestore');

function headerFor(payload) {
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64');
}

function makeReq(url, header) {
  const headers = {};
  if (header !== undefined) headers['x-pii-segments'] = header;
  return { url, headers };
}

function run(req) {
  const next = jest.fn();
  restorePiiSegments(req, {}, next);
  return next;
}

describe('piiSegmentRestore middleware', () => {
  test('restores path placeholders and deletes the header', () => {
    const req = makeReq(
      '/api/initData/~0',
      headerFor({ path: ['alice@example.com'], query: {} })
    );
    const next = run(req);
    expect(next).toHaveBeenCalledWith();
    expect(req.url).toBe('/api/initData/alice%40example.com');
    expect(req.headers['x-pii-segments']).toBeUndefined();
  });

  test('restores multiple path placeholders in order', () => {
    const req = makeReq(
      '/api/loadAppointmentDetails/~0/~1',
      headerFor({
        path: ['alice@example.com', 'client+tag@example.org'],
        query: {},
      })
    );
    run(req);
    expect(req.url).toBe(
      '/api/loadAppointmentDetails/alice%40example.com/client%2Btag%40example.org'
    );
  });

  test('restores email query values, leaving other params untouched', () => {
    const req = makeReq(
      '/api/bank-details/getBankDetails?userEmail=~&organizationId=abc123',
      headerFor({ path: [], query: { userEmail: 'alice@example.com' } })
    );
    run(req);
    expect(req.url).toBe(
      '/api/bank-details/getBankDetails?userEmail=alice%40example.com&organizationId=abc123'
    );
  });

  test('passes through untouched when the header is absent', () => {
    const req = makeReq('/api/initData/alice%40example.com');
    run(req);
    expect(req.url).toBe('/api/initData/alice%40example.com');
  });

  test('ignores malformed headers and non-email values', () => {
    for (const bad of ['not-base64-json', headerFor(null), headerFor({})]) {
      const req = makeReq('/api/initData/~0', bad);
      const next = run(req);
      expect(next).toHaveBeenCalledWith();
      expect(req.url).toBe('/api/initData/~0');
    }
    const req = makeReq(
      '/api/initData/~0',
      headerFor({ path: ['not-an-email'], query: {} })
    );
    run(req);
    expect(req.url).toBe('/api/initData/~0');
  });

  test('re-parses req.query for the restored query string', () => {
    const req = makeReq(
      '/api/bank-details/getBankDetails?userEmail=~&organizationId=abc123',
      headerFor({ path: [], query: { userEmail: 'alice@example.com' } })
    );
    // Express's query middleware has already materialised req.query.
    req.query = { userEmail: '~', organizationId: 'abc123' };
    run(req);
    expect(req.query).toEqual({
      userEmail: 'alice@example.com',
      organizationId: 'abc123',
    });
  });
});
