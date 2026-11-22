/**
 * Verification test for Session 5 remaining security fixes:
 * 1. Invoice line items: scope client lookup by organizationId
 * 2. Requests list: restrict non-elevated members to their own requests
 */

const requestController = require('../../controllers/requestController');
const requestService = require('../../services/requestService');
const invoiceGenerationService = require('../../services/invoiceGenerationService');
const Client = require('../../models/Client');
const ClientAssignment = require('../../models/ClientAssignment');

jest.mock('../../services/requestService');
jest.mock('../../models/Client');
jest.mock('../../models/ClientAssignment');
jest.mock('../../config/logger', () => ({
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  business: jest.fn(),
  security: jest.fn(),
  debug: jest.fn(),
}));

function mockRes() {
  const res = {};
  res.status = jest.fn().mockReturnValue(res);
  res.json = jest.fn().mockReturnValue(res);
  return res;
}

describe('Session 5 Remaining Fixes', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('Requests list scoping (requestController.getRequests)', () => {
    test('non-elevated employee is restricted to their own userId', async () => {
      const req = {
        params: { organizationId: 'org123' },
        query: { userId: 'victim@example.com' }, // Employee trying to snoop on someone else
        user: {
          userId: 'emp_uid_1',
          email: 'employee@example.com',
          role: 'employee',
          roles: ['employee'],
        },
      };
      const res = mockRes();
      requestService.getRequests.mockResolvedValue([{ _id: 'req1', userId: 'emp_uid_1' }]);

      await requestController.getRequests(req, res);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(requestService.getRequests).toHaveBeenCalledWith(
        'org123',
        expect.objectContaining({ userId: 'emp_uid_1' })
      );
    });

    test('admin/owner/manager can view all requests or filter by requested userId', async () => {
      const req = {
        params: { organizationId: 'org123' },
        query: { userId: 'target@example.com' },
        user: {
          userId: 'owner_uid_1',
          email: 'owner@example.com',
          role: 'owner',
          roles: ['owner'],
        },
      };
      const res = mockRes();
      requestService.getRequests.mockResolvedValue([{ _id: 'req2', userId: 'target@example.com' }]);

      await requestController.getRequests(req, res);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(requestService.getRequests).toHaveBeenCalledWith(
        'org123',
        expect.objectContaining({ userId: 'target@example.com' })
      );
    });
  });

  describe('Invoice line items client lookup scoping (invoiceGenerationService)', () => {
    test('generateInvoiceLineItems includes organizationId in Client query', async () => {
      Client.findOne.mockResolvedValue({
        _id: 'client_1',
        clientEmail: 'client@example.com',
        organizationId: 'org_target',
      });
      ClientAssignment.findOne.mockResolvedValue(null);
      jest.spyOn(invoiceGenerationService, 'getWorkedTimeData').mockResolvedValue([]);

      try {
        await invoiceGenerationService.generateInvoiceLineItems(
          'worker@example.com',
          'client@example.com',
          '2026-11-20',
          '2026-11-25',
          { organizationId: 'org_target' }
        );
      } catch (err) {
        // May throw no shifts/assignments found in this mock, which is fine
      }

      expect(Client.findOne).toHaveBeenCalledWith(
        expect.objectContaining({
          clientEmail: 'client@example.com',
          organizationId: 'org_target',
          isActive: true,
        })
      );
    });

    test('generateInvoiceLineItems resolves organizationId from ClientAssignment when omitted from options', async () => {
      ClientAssignment.findOne.mockResolvedValueOnce({ organizationId: 'org_from_assignment' });
      Client.findOne.mockResolvedValue({
        _id: 'client_1',
        clientEmail: 'client@example.com',
        organizationId: 'org_from_assignment',
      });
      jest.spyOn(invoiceGenerationService, 'getWorkedTimeData').mockResolvedValue([]);

      try {
        await invoiceGenerationService.generateInvoiceLineItems(
          'worker@example.com',
          'client@example.com',
          '2026-11-20',
          '2026-11-25'
        );
      } catch (err) {}

      expect(Client.findOne).toHaveBeenCalledWith(
        expect.objectContaining({
          clientEmail: 'client@example.com',
          organizationId: 'org_from_assignment',
          isActive: true,
        })
      );
    });
  });
});
