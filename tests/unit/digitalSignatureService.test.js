/**
 * Service confirmation + signature persistence (MongoDB-backed).
 */

jest.mock('fs', () => ({
  existsSync: () => true,
  mkdirSync: jest.fn(),
  writeFileSync: jest.fn(),
  createWriteStream: jest.fn(() => ({ on: jest.fn() })),
}));

const mockSigCreate = jest.fn();
const mockSigFindById = jest.fn();
jest.mock('../../models/DigitalSignature', () => ({
  create: (...args) => mockSigCreate(...args),
  findById: (...args) => mockSigFindById(...args),
}));

const mockConfFindOneAndUpdate = jest.fn();
const mockConfUpdateOne = jest.fn().mockResolvedValue({ modifiedCount: 1 });
const mockConfFindOne = jest.fn();
jest.mock('../../models/ServiceConfirmation', () => ({
  findOneAndUpdate: (...args) => mockConfFindOneAndUpdate(...args),
  updateOne: (...args) => mockConfUpdateOne(...args),
  findOne: (...args) => mockConfFindOne(...args),
}));

const service = require('../../services/digitalSignatureService');

const lean = (value) => ({ lean: async () => value });

describe('digitalSignatureService persistence', () => {
  beforeEach(() => jest.clearAllMocks());

  test('saveSignature persists and returns id alongside data', async () => {
    mockSigCreate.mockImplementation(async (doc) => ({
      _id: '64b000000000000000000001',
      ...doc,
    }));

    const result = await service.saveSignature({
      appointmentId: 'appt-1',
      clientId: 'client-1',
      signatureData: 'base64-png-data',
      timestamp: new Date('2026-12-20T01:00:00.000Z'),
      ipAddress: '1.2.3.4',
      deviceInfo: 'Android',
    });

    expect(mockSigCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        appointmentId: 'appt-1',
        clientId: 'client-1',
        signatureData: 'base64-png-data',
        verified: true,
      })
    );
    expect(result.id).toBe('64b000000000000000000001');
    expect(result._id).toBe('64b000000000000000000001');
    expect(result.hash).toHaveLength(64);
    expect(result.verified).toBe(true);
  });

  test('saveSignature rejects oversized signatures', async () => {
    await expect(
      service.saveSignature({
        appointmentId: 'a',
        clientId: 'c',
        signatureData: 'x'.repeat(500001),
        timestamp: new Date(),
      })
    ).rejects.toThrow('Signature data too large');
    expect(mockSigCreate).not.toHaveBeenCalled();
  });

  test('submitServiceConfirmation upserts by appointmentId and returns id', async () => {
    const saved = {
      _id: '64b000000000000000000002',
      appointmentId: 'appt-1',
      clientId: 'client-1',
      workerId: 'worker-1',
      signatureId: '64b000000000000000000001',
      rating: 5,
      feedback: 'Great',
      checklist: [{ id: 1, item: 'Done', required: true, completed: true }],
      photos: [],
      incidents: [],
      timestamp: new Date('2026-12-20T02:00:00.000Z'),
      status: 'confirmed',
    };
    mockConfFindOneAndUpdate.mockResolvedValue({
      _id: saved._id,
      toObject: () => saved,
    });
    mockConfFindOne.mockReturnValue(lean({ ...saved, reportUrl: '/reports/service-report-appt-1.json' }));

    const result = await service.submitServiceConfirmation({
      appointmentId: 'appt-1',
      clientId: 'client-1',
      workerId: 'worker-1',
      signatureId: '64b000000000000000000001',
      rating: 5,
      feedback: 'Great',
      checklist: saved.checklist,
      photos: [],
      incidents: [],
      timestamp: saved.timestamp,
    });

    expect(mockConfFindOneAndUpdate).toHaveBeenCalledWith(
      { appointmentId: 'appt-1' },
      expect.objectContaining({ $set: expect.objectContaining({ status: 'confirmed', rating: 5 }) }),
      expect.objectContaining({ upsert: true })
    );
    expect(result.id).toBe('64b000000000000000000002');
    expect(result._id).toBe('64b000000000000000000002');
    expect(result.reportUrl).toContain('service-report-appt-1');
    expect(mockConfUpdateOne).toHaveBeenCalled();
  });

  test('getServiceConfirmation returns null when absent and attaches signature when present', async () => {
    mockConfFindOne.mockReturnValue(lean(null));
    await expect(service.getServiceConfirmation('missing')).resolves.toBeNull();

    mockConfFindOne.mockReturnValue(
      lean({
        _id: '64b000000000000000000002',
        appointmentId: 'appt-1',
        clientId: 'client-1',
        workerId: 'worker-1',
        signatureId: '64b000000000000000000001',
        status: 'confirmed',
        timestamp: new Date(),
      })
    );
    mockSigFindById.mockReturnValue(
      lean({
        _id: '64b000000000000000000001',
        appointmentId: 'appt-1',
        clientId: 'client-1',
        signatureData: 'sig',
        hash: 'h',
        verified: true,
        timestamp: new Date(),
      })
    );

    const result = await service.getServiceConfirmation('appt-1');
    expect(result.id).toBe('64b000000000000000000002');
    expect(result.signature.id).toBe('64b000000000000000000001');
  });

  test('home_care checklist template is served for the portal default', async () => {
    const items = await service.getChecklistTemplate('home_care');
    expect(items.length).toBeGreaterThan(0);
    expect(items[0]).toEqual(
      expect.objectContaining({ id: 1, item: expect.any(String), required: true })
    );
    const fallback = await service.getChecklistTemplate('unknown_type');
    expect(fallback.length).toBeGreaterThan(0);
  });
});
