/**
 * Unit tests for org-scoped price-change consent tracking.
 *
 * Covers the owner's hard requirements:
 *  - organisation isolation (cross-org create/send/close/record are impossible)
 *  - both consent streams (in-app participant response + admin-recorded with
 *    provenance/evidence)
 *  - notification fan-out reaches only participants with app accounts
 *  - close sweeps pending consents to no_response
 *  - validation gates (documented WHY, evidence note, single response)
 */

jest.mock('../../models/Client');
jest.mock('../../models/User');
jest.mock('../../models/Notification');
jest.mock('../../models/PriceChangeCampaign');
jest.mock('../../models/PriceChangeConsent');
jest.mock('../../services/clientPortalService', () => ({
  resolveClientContext: jest.fn(),
}));
jest.mock('../../config/firebase', () => ({
  firebaseConfig: { getMessaging: () => ({ send: jest.fn().mockResolvedValue({}) }) },
}));
jest.mock('../../utils/logger', () => ({
  createLogger: () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }),
}));

const Client = require('../../models/Client');
const User = require('../../models/User');
const Notification = require('../../models/Notification');
const PriceChangeCampaign = require('../../models/PriceChangeCampaign');
const PriceChangeConsent = require('../../models/PriceChangeConsent');
const clientPortalService = require('../../services/clientPortalService');
const service = require('../../services/priceChangeConsentService');

const ACTOR = { userId: 'admin1', email: 'admin@org-a.test', name: 'Org A Admin' };

function makeCampaign(over = {}) {
  return {
    _id: over._id || 'camp1',
    organizationId: over.organizationId || 'orgA',
    title: over.title || 'NDIS December 2026 price update',
    description: over.description || 'Annual NDIS price schedule increase effective 1 Dec 2026.',
    effectiveDate: over.effectiveDate || new Date('2026-12-01T00:00:00Z'),
    status: over.status || 'draft',
    supportItemNumbers: over.supportItemNumbers || ['01_004_0107_1_1'],
    affectedClientIds: over.affectedClientIds || ['c1', 'c2'],
    save: over.save || jest.fn(async function () { return this; }),
  };
}

function makeConsent(over = {}) {
  return {
    _id: over._id || 'con1',
    organizationId: over.organizationId || 'orgA',
    campaignId: over.campaignId || 'camp1',
    clientId: over.clientId || 'c1',
    status: over.status || 'pending',
    method: over.method || null,
    evidenceNote: over.evidenceNote,
    recordedBy: over.recordedBy,
    save: over.save || jest.fn(async function () { return this; }),
  };
}

function mockClients(ids) {
  Client.find.mockReturnValue({
    select: jest.fn().mockReturnValue({
      lean: jest.fn().mockResolvedValue(ids.map((id) => ({ _id: id }))),
    }),
  });
}

// recordConsent chains .lean() on the campaign lookup; send/close do not.
function mockCampaignFindOneLean(campaign) {
  PriceChangeCampaign.findOne.mockReturnValue({
    lean: jest.fn().mockResolvedValue(campaign),
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  // Mongoose query helpers aren't all covered by automock on the model object.
  PriceChangeConsent.updateMany = jest.fn().mockResolvedValue({});
});

describe('createCampaign', () => {
  test('rejects missing/short WHY documentation', async () => {
    await expect(
      service.createCampaign('orgA', { title: 'X', description: 'short' }, ACTOR)
    ).rejects.toMatchObject({ statusCode: 400 });
  });

  test('freezes all active clients and creates one pending consent each', async () => {
    mockClients(['c1', 'c2', 'c3']);
    PriceChangeCampaign.create.mockImplementation(async (doc) => makeCampaign(doc));
    PriceChangeConsent.insertMany.mockResolvedValue([]);

    const campaign = await service.createCampaign(
      'orgA',
      {
        title: 'NDIS December 2026 price update',
        description: 'Annual NDIS price schedule increase effective 1 Dec 2026.',
        effectiveDate: '2026-12-01T00:00:00Z',
      },
      ACTOR
    );

    expect(campaign.status).toBe('draft');
    expect(campaign.affectedClientIds).toEqual(['c1', 'c2', 'c3']);
    const inserted = PriceChangeConsent.insertMany.mock.calls[0][0];
    expect(inserted).toHaveLength(3);
    expect(inserted.every((c) => c.status === 'pending')).toBe(true);
  });
});

describe('recordConsent (admin-recorded stream)', () => {
  test('requires an evidence note for admin_recorded consent', async () => {
    mockCampaignFindOneLean(makeCampaign());
    PriceChangeConsent.findOne.mockResolvedValue(makeConsent());

    await expect(
      service.recordConsent('orgA', 'camp1', 'c1', { status: 'consented', method: 'admin_recorded' }, ACTOR)
    ).rejects.toMatchObject({ statusCode: 400 });
  });

  test('records status, method, provenance and timestamps', async () => {
    mockCampaignFindOneLean(makeCampaign());
    const consent = makeConsent();
    PriceChangeConsent.findOne.mockResolvedValue(consent);

    const result = await service.recordConsent(
      'orgA',
      'camp1',
      'c1',
      { status: 'consented', method: 'paper', evidenceNote: 'Signed paper form on file' },
      ACTOR
    );

    expect(result.status).toBe('consented');
    expect(result.method).toBe('paper');
    expect(result.recordedBy.email).toBe('admin@org-a.test');
    expect(result.consentedAt).toBeInstanceOf(Date);
    expect(result.respondedAt).toBeInstanceOf(Date);
    expect(consent.save).toHaveBeenCalled();
  });

  test('cross-org campaign is invisible (404)', async () => {
    mockCampaignFindOneLean(null);

    await expect(
      service.recordConsent('orgB', 'camp1', 'c1', { status: 'consented', method: 'phone' }, ACTOR)
    ).rejects.toMatchObject({ statusCode: 404 });
  });
});

describe('sendCampaign / reminders', () => {
  test('only drafts can be sent', async () => {
    PriceChangeCampaign.findOne.mockResolvedValue(makeCampaign({ status: 'sent' }));

    await expect(service.sendCampaign('orgA', 'camp1', ACTOR)).rejects.toMatchObject({
      statusCode: 409,
    });
  });

  test('notifies only participants with app accounts and counts the rest', async () => {
    const campaign = makeCampaign({ status: 'draft' });
    PriceChangeCampaign.findOne.mockResolvedValue(campaign);
    PriceChangeConsent.find.mockReturnValue({
      lean: jest.fn().mockResolvedValue([makeConsent({ clientId: 'c1' }), makeConsent({ _id: 'con2', clientId: 'c2' })]),
    });
    Client.findById.mockImplementation((id) => ({
      lean: jest.fn().mockResolvedValue(
        id === 'c1' ? { _id: 'c1', clientEmail: 'p1@example.com' } : { _id: 'c2', clientEmail: 'p2@example.com' }
      ),
    }));
    User.findOne.mockImplementation((filter) => ({
      lean: jest.fn().mockResolvedValue(
        filter.$or[0].email === 'p1@example.com'
          ? { _id: 'u1', email: 'p1@example.com', fcmToken: 'tok' }
          : null
      ),
    }));
    Notification.create.mockResolvedValue({ _id: 'n1' });
    PriceChangeConsent.updateOne.mockResolvedValue({});

    const result = await service.sendCampaign('orgA', 'camp1', ACTOR);

    expect(result.reached).toBe(1);
    expect(result.unreached).toBe(1);
    expect(Notification.create).toHaveBeenCalledTimes(1);
    expect(campaign.status).toBe('sent');
    expect(campaign.sentBy.email).toBe('admin@org-a.test');
  });
});

describe('closeCampaign', () => {
  test('requires a documented reason and sweeps pending to no_response', async () => {
    const campaign = makeCampaign({ status: 'sent' });
    PriceChangeCampaign.findOne.mockResolvedValue(campaign);

    await expect(service.closeCampaign('orgA', 'camp1', ACTOR, 'short')).rejects.toMatchObject({
      statusCode: 400,
    });

    const closed = await service.closeCampaign(
      'orgA',
      'camp1',
      ACTOR,
      'Price update superseded by corrected schedule'
    );
    expect(closed.status).toBe('closed');
    expect(PriceChangeConsent.updateMany).toHaveBeenCalledWith(
      { campaignId: 'camp1', organizationId: 'orgA', status: 'pending' },
      { $set: { status: 'no_response' } }
    );
  });
});

describe('participant (client portal) side', () => {
  const authUser = { userId: 'u9', email: 'p1@example.com' };

  test('403 when the account has no participant profile', async () => {
    clientPortalService.resolveClientContext.mockResolvedValue({ client: null });

    await expect(service.listMyPriceChanges(authUser)).rejects.toMatchObject({
      statusCode: 403,
    });
  });

  test('lists sent/closed campaigns with the participant consent attached', async () => {
    clientPortalService.resolveClientContext.mockResolvedValue({
      client: { _id: 'c1', organizationId: 'orgA' },
    });
    PriceChangeCampaign.find.mockReturnValue({
      sort: jest.fn().mockReturnValue({
        lean: jest.fn().mockResolvedValue([makeCampaign({ status: 'sent' })]),
      }),
    });
    PriceChangeConsent.find.mockReturnValue({
      lean: jest.fn().mockResolvedValue([makeConsent({ status: 'pending' })]),
    });

    const items = await service.listMyPriceChanges(authUser);
    expect(items).toHaveLength(1);
    expect(items[0].myConsent.status).toBe('pending');
  });

  test('in-app response is single-shot (second answer conflicts)', async () => {
    clientPortalService.resolveClientContext.mockResolvedValue({
      client: { _id: 'c1', organizationId: 'orgA' },
    });
    PriceChangeConsent.findOne.mockResolvedValue(makeConsent({ status: 'consented', method: 'in_app' }));

    await expect(
      service.respondMyPriceChange(authUser, 'camp1', true)
    ).rejects.toMatchObject({ statusCode: 409 });
  });

  test('declining records method=in_app with provenance', async () => {
    clientPortalService.resolveClientContext.mockResolvedValue({
      client: { _id: 'c1', organizationId: 'orgA' },
    });
    const consent = makeConsent();
    PriceChangeConsent.findOne.mockResolvedValue(consent);

    const result = await service.respondMyPriceChange(authUser, 'camp1', false);

    expect(result.status).toBe('declined');
    expect(result.method).toBe('in_app');
    expect(result.recordedBy.userId).toBe('u9');
  });
});