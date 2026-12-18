/**
 * Regression tests for the two onboarding follow-ups:
 *  1. Document upload accepted only canonical codes while the app sent UI
 *     labels, and rejected a null expiry date.
 *  2. Admin pending-onboardings listed nothing because the aggregation
 *     looked up the legacy `login` collection instead of `users`.
 */
jest.mock('../../config/logger', () => ({
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  business: jest.fn(),
  security: jest.fn(),
  debug: jest.fn(),
}));
jest.mock('../../models/OnboardingRecord', () => ({
  aggregate: jest.fn(async () => []),
  updateOne: jest.fn(),
  findOne: jest.fn(),
  findOneAndUpdate: jest.fn(),
  countDocuments: jest.fn(async () => 0),
}));

const { normalizeDocumentType } = require('../../utils/onboardingDocumentTypes');
const OnboardingController = require('../../controllers/onboardingController');
const OnboardingService = require('../../services/onboardingService');
const OnboardingRecord = require('../../models/OnboardingRecord');

beforeEach(() => {
  jest
    .spyOn(OnboardingService, 'saveDocument')
    .mockImplementation(async (doc) => ({ _id: 'doc-1', ...doc }));
});

afterEach(() => {
  jest.restoreAllMocks();
});

function mockRes() {
  const res = {};
  res.status = jest.fn ? jest.fn() : null;
  return res;
}

describe('onboarding document types', () => {
  test('accepts canonical codes and the app labels, case-insensitively', () => {
    expect(normalizeDocumentType('passport')).toBe('passport');
    expect(normalizeDocumentType('Passport / ID')).toBe('passport');
    expect(normalizeDocumentType('Visa Grant (if applicable)')).toBe('visa');
    expect(normalizeDocumentType('Police Check')).toBe('police_check');
    expect(normalizeDocumentType('Qualifications / Certifications')).toBe('qualifications');
    expect(normalizeDocumentType('WWCC (Working With Children Check)')).toBe('wwcc');
    expect(normalizeDocumentType('NDIS Worker Screening')).toBe('ndis_screening');
    expect(normalizeDocumentType('First Aid Certificate')).toBe('first_aid');
  });

  test('rejects unknown or empty types', () => {
    expect(normalizeDocumentType('')).toBeNull();
    expect(normalizeDocumentType(null)).toBeNull();
    expect(normalizeDocumentType('selfie')).toBeNull();
  });
});

describe('uploadDocument controller', () => {
  const req = {
    user: { userId: 'u1', organizationId: 'org-1' },
    body: { type: 'Passport / ID', fileUrl: 'https://files/x.png', expiryDate: null },
  };

  function res() {
    return {
      statusCode: 200,
      body: null,
      status(code) { this.statusCode = code; return this; },
      json(payload) { this.body = payload; return this; },
    };
  }

  test('normalises an app label to its canonical code before saving', async () => {
    const r = res();
    await OnboardingController.uploadDocument(req, r, jest.fn ? jest.fn() : () => {});
    expect(OnboardingService.saveDocument).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'passport', expiryDate: null }),
    );
    expect(r.statusCode).toBe(200);
  });

  test('rejects an unknown document type with 400', async () => {
    const r = res();
    await OnboardingController.uploadDocument(
      { ...req, body: { ...req.body, type: 'selfie' } },
      r,
      () => {},
    );
    expect(r.statusCode).toBe(400);
    expect(r.body.message).toBe('Invalid document type');
  });
});

describe('getPendingOnboardings aggregation', () => {
  test('looks up the users collection (with legacy login fallback) and keeps records without a user', async () => {
    OnboardingRecord.aggregate.mockClear();
    await OnboardingService.getPendingOnboardings('org-1');
    const pipeline = OnboardingRecord.aggregate.mock.calls[0][0];
    const lookups = pipeline.filter((s) => s.$lookup);
    expect(lookups.map((l) => l.$lookup.from)).toEqual(['users', 'login']);
    const unwind = pipeline.find((s) => s.$unwind);
    expect(unwind.$unwind).toEqual(
      expect.objectContaining({ path: '$user', preserveNullAndEmptyArrays: true }),
    );
    const match = pipeline.find((s) => s.$match);
    expect(match.$match.organizationId).toBe('org-1');
  });
});
