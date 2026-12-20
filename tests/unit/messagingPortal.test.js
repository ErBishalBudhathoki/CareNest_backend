/**
 * Realtime portal messaging: per-user unread, mark-as-read, and admin
 * provisioning of conversations for the selected client.
 */

const mockConvFindById = jest.fn();
const mockConvUpdateOne = jest.fn().mockResolvedValue({ modifiedCount: 1 });
const mockConvFind = jest.fn();
jest.mock('../../models/MessageConversation', () => ({
  findById: (...args) => mockConvFindById(...args),
  updateOne: (...args) => mockConvUpdateOne(...args),
  find: (...args) => mockConvFind(...args),
}));

const mockMsgUpdateMany = jest.fn().mockResolvedValue({ modifiedCount: 2 });
const mockMsgFind = jest.fn();
jest.mock('../../models/SecureMessage', () => ({
  updateMany: (...args) => mockMsgUpdateMany(...args),
  find: (...args) => mockMsgFind(...args),
  create: jest.fn(),
}));

const mockAssignmentFind = jest.fn();
jest.mock('../../models/ClientAssignment', () => ({
  find: (...args) => mockAssignmentFind(...args),
}));

const mockClientFindOne = jest.fn();
const mockClientFind = jest.fn();
jest.mock('../../models/Client', () => ({
  findOne: (...args) => mockClientFindOne(...args),
  find: (...args) => mockClientFind(...args),
}));

const mockUserFind = jest.fn();
const mockUserFindOne = jest.fn();
jest.mock('../../models/User', () => ({
  find: (...args) => mockUserFind(...args),
  findOne: (...args) => mockUserFindOne(...args),
}));

const messagingService = require('../../services/messagingService');

const chain = (value) => {
  const result = { lean: async () => value, select: () => chain(value), sort: () => chain(value), limit: () => chain(value) };
  return result;
};

describe('realtime portal messaging', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockClientFind.mockReturnValue(chain([]));
    mockUserFindOne.mockReturnValue(chain(null));
  });

  test('markConversationRead marks messages from others and resets caller unread', async () => {
    mockConvFindById.mockResolvedValue({
      toObject: () => ({
        _id: 'conv-1',
        participants: ['worker-1', 'client-1'],
        workerId: 'worker-1',
        clientId: 'client-1',
        unreadCount: { 'worker-1': 3, 'client-1': 1 },
      }),
    });

    const result = await messagingService.markConversationRead({
      conversationId: 'conv-1',
      authUser: { userId: 'worker-1', email: 'worker@example.com', roles: ['employee'] },
    });

    expect(mockMsgUpdateMany).toHaveBeenCalledWith(
      {
        conversationId: 'conv-1',
        read: { $ne: true },
        senderId: { $nin: expect.arrayContaining(['worker-1', 'worker@example.com']) },
      },
      expect.objectContaining({ $set: expect.objectContaining({ read: true }) })
    );
    const setCall = mockConvUpdateOne.mock.calls[0][1].$set;
    expect(setCall.unreadCount['worker-1']).toBe(0);
    expect(setCall.unreadCount['client-1']).toBe(1);
    expect(result).toEqual(
      expect.objectContaining({ conversationId: 'conv-1', markedRead: 2, unreadForUser: 0 })
    );
  });

  test('getUserConversations adds unreadForUser for the caller only', async () => {
    mockAssignmentFind.mockReturnValue(chain([]));
    mockConvFind.mockReturnValue(
      chain([
        {
          _id: 'conv-1',
          appointmentId: 'appt-1',
          participants: ['worker-1', 'client-1'],
          workerId: 'worker-1',
          clientId: 'client-1',
          unreadCount: { 'worker-1': 2, 'client-1': 5 },
          createdAt: new Date(),
        },
      ])
    );
    mockUserFind.mockReturnValue(chain([]));
    mockUserFindOne.mockReturnValue(chain({ _id: 'worker-1', firstName: 'W', lastName: 'One', email: 'w@x.com' }));
    mockClientFindOne.mockReturnValue(chain({ _id: 'client-1', clientFirstName: 'C', clientLastName: 'One', clientEmail: 'c@x.com' }));

    const conversations = await messagingService.getUserConversations('worker-1', {
      authUser: { userId: 'worker-1', email: 'w@x.com', roles: ['employee'] },
      provisionFromAssignments: true,
    });

    expect(conversations).toHaveLength(1);
    expect(conversations[0].unreadForUser).toBe(2);
    expect(conversations[0].workerName).toBe('W One');
  });

  test('admin loading a client id provisions conversations from that client assignments', async () => {
    const clientId = '64b000000000000000000010';
    mockAssignmentFind.mockReturnValue(chain([]));
    mockClientFindOne.mockReturnValue(chain({ _id: clientId, clientEmail: 'client@example.com' }));
    mockConvFind.mockReturnValue(chain([]));

    await messagingService.getUserConversations(clientId, {
      authUser: { userId: 'admin-1', email: 'admin@example.com', roles: ['admin'] },
      provisionFromAssignments: true,
    });

    // First call is the admin's own email provisioning (no assignments),
    // second is the client provisioning lookup by clientId/clientEmail.
    const clientProvisionCall = mockAssignmentFind.mock.calls.find(
      (call) => call[0]?.$or?.some((clause) => clause.clientId === clientId)
    );
    expect(clientProvisionCall).toBeDefined();
  });

  test('provisioning a client creates one conversation per scheduled shift', async () => {
    const clientId = '64b000000000000000000010';
    mockClientFindOne.mockReturnValue(chain({ _id: clientId, clientEmail: 'client@example.com' }));
    mockAssignmentFind.mockReturnValue(
      chain([
        {
          _id: '64b000000000000000000099',
          userEmail: 'worker@example.com',
          clientEmail: 'client@example.com',
          organizationId: 'org-1',
          schedule: [{ _id: 'shift-1', date: '2026-12-20', startTime: '09:00', endTime: '11:00' }],
        },
      ])
    );
    mockUserFind.mockReturnValue(chain([{ _id: 'worker-1', email: 'worker@example.com' }]));
    mockClientFind.mockReturnValue(chain([{ _id: clientId, clientEmail: 'client@example.com' }]));
    mockConvFind.mockReturnValue(chain([]));

    await messagingService.getUserConversations(clientId, {
      authUser: { userId: 'admin-1', email: 'admin@example.com', roles: ['admin'] },
      provisionFromAssignments: true,
    });

    const upsert = mockConvUpdateOne.mock.calls.find((call) => call[0]?._id === 'conv-shift-1');
    expect(upsert).toBeDefined();
    expect(upsert[1].$set).toEqual(
      expect.objectContaining({
        appointmentId: 'shift-1',
        clientId,
        workerId: 'worker-1',
        organizationId: 'org-1',
      })
    );
    expect(upsert[2]).toEqual({ upsert: true });
  });
});
