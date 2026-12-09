const clientService = require('../services/clientService');
const logger = require('../config/logger');
const clientAuthService = require('../services/clientAuthService');
const catchAsync = require('../utils/catchAsync');
const ndisRegistrationPricingService = require('../services/ndisRegistrationPricingService');
const { isHighIntensityNdisItem } = require('../utils/ndisHighIntensity');

class ClientController {
  activateClient = catchAsync(async (req, res) => {
    const { email } = req.body;
    if (!email) {
      return res.status(400).json({ statusCode: 400, message: "Client email is required" });
    }

    const forwardedProto = req.header('x-forwarded-proto');
    const forwardedHost = req.header('x-forwarded-host');
    const protocol = String(forwardedProto || req.protocol || 'https')
      .split(',')[0]
      .trim();
    const host = String(forwardedHost || req.get('host') || '')
      .split(',')[0]
      .trim();
    const webBaseUrl = host ? `${protocol}://${host}` : null;

    const result = await clientAuthService.activateClientByAdmin(email, {
      webBaseUrl
    });
    const activationMessage = result.emailSent
      ? (result.alreadyActivated
          ? 'Activation email sent again. Client account is now pending setup.'
          : 'Activation email sent. Client account is pending setup.')
      : 'Activation email could not be sent. Please retry.';
    
    res.status(200).json({
      statusCode: 200,
      message: activationMessage,
      data: result
    });
  });

  addClient = catchAsync(async (req, res) => {
    const result = await clientService.addClient(req.body);
    res.status(201).json({
      statusCode: 201,
      ...result
    });
  });

  getClients = catchAsync(async (req, res) => {
    // Tenant isolation: the organization comes from the validated membership
    // context, never from the query string. Previously a missing
    // `?organizationId` skipped the org filter entirely and returned every
    // tenant's clients, and a supplied one was trusted at face value.
    const contextOrgId = req.organizationContext && req.organizationContext.organizationId;
    const requestedOrgId = req.query && req.query.organizationId;

    if (!contextOrgId) {
      return res.status(400).json({
        statusCode: 400,
        success: false,
        code: 'ORG_CONTEXT_REQUIRED',
        message: 'Organization context required'
      });
    }

    if (requestedOrgId && String(requestedOrgId) !== String(contextOrgId)) {
      logger.security('Client list requested for a different organization', {
        userId: req.user ? req.user.userId : 'unknown',
        requestedOrganizationId: String(requestedOrgId),
        contextOrganizationId: String(contextOrgId),
        path: req.originalUrl || req.path,
        ip: req.ip
      });
      return res.status(403).json({
        statusCode: 403,
        success: false,
        code: 'ORGANIZATION_MISMATCH',
        message: 'Requested organization does not match the active organization'
      });
    }

    // Membership was already validated by organizationContextMiddleware; the
    // service's email/primary-org check would wrongly reject a multi-org user,
    // so org scoping is enforced by the context id alone.
    const result = await clientService.getClients(String(contextOrgId));
    res.status(200).json({
      statusCode: 200,
      ...result
    });
  });

  getClientById = catchAsync(async (req, res) => {
    const { clientId } = req.params;
    const { organizationId } = req.query;
    const { userEmail } = req.body;
    
    const result = await clientService.getClientById(clientId, organizationId, userEmail);
    res.status(200).json({
      statusCode: 200,
      ...result
    });
  });

  updateCareNotes = catchAsync(async (req, res) => {
    const { clientId } = req.params;
    const { organizationId, userEmail, careNotes } = req.body;
    
    const result = await clientService.updateCareNotes(clientId, careNotes, organizationId, userEmail);
    res.status(200).json({
      statusCode: 200,
      ...result
    });
  });

  updateClient = catchAsync(async (req, res) => {
    const { clientId } = req.params;
    const { organizationId, userEmail, ...updateData } = req.body;
    
    const result = await clientService.updateClient(clientId, updateData, organizationId, userEmail);
    res.status(200).json({
      statusCode: 200,
      ...result
    });
  });

  updateClientPlan = catchAsync(async (req, res) => {
    const { clientId } = req.params;
    const { organizationId, userEmail, ...planData } = req.body;

    const result = await clientService.updateClientPlan(
      clientId,
      planData,
      organizationId,
      userEmail,
    );
    res.status(200).json({ statusCode: 200, ...result });
  });

  deleteClient = catchAsync(async (req, res) => {    const { clientId } = req.params;
    const { organizationId, userEmail, forceDelete } = req.body;
    const forceDeleteFlag =
      forceDelete === true || String(forceDelete).toLowerCase() == 'true';
    
    const result = await clientService.deleteClient(
      clientId,
      organizationId,
      userEmail,
      forceDeleteFlag
    );
    res.status(200).json({
      statusCode: 200,
      ...result
    });
  });

  markClientActivated = catchAsync(async (req, res) => {
    const { clientId } = req.params;
    const { organizationId, userEmail } = req.body;

    const result = await clientService.markClientActivatedByAdmin(
      clientId,
      organizationId,
      userEmail
    );

    res.status(200).json({
      statusCode: 200,
      ...result
    });
  });

  restoreClient = catchAsync(async (req, res) => {
    const { clientId } = req.params;
    const {
      organizationId,
      userEmail,
      clientFirstName,
      clientLastName,
      clientPhone,
      clientAddress,
      clientCity,
      clientState,
      clientZip,
      businessName,
      preferences,
      careNotes,
      emergencyContact,
      medicalConditions,
      riskAssessment
    } = req.body;

    const restoreData = {
      clientFirstName,
      clientLastName,
      clientPhone,
      clientAddress,
      clientCity,
      clientState,
      clientZip,
      businessName,
      preferences,
      careNotes,
      emergencyContact,
      medicalConditions,
      riskAssessment
    };

    const result = await clientService.restoreClient(
      clientId,
      organizationId,
      userEmail,
      restoreData
    );

    res.status(200).json({
      statusCode: 200,
      ...result
    });
  });

  getClientPricing = catchAsync(async (req, res) => {
    const { clientId } = req.params;
    const { organizationId } = req.query;
    const { userEmail } = req.body;
    
    const result = await clientService.getClientPricing(clientId, organizationId, userEmail);
    res.status(200).json({
      statusCode: 200,
      ...result
    });
  });

  updateClientPricing = catchAsync(async (req, res) => {
    const { clientId } = req.params;
    const { organizationId, userEmail, ...pricingData } = req.body;
    
    const result = await clientService.updateClientPricing(clientId, pricingData, organizationId, userEmail);
    res.status(200).json({
      statusCode: 200,
      ...result
    });
  });

  getMultipleClients = catchAsync(async (req, res) => {
    const { emails } = req.params;
    
    const clients = await clientService.getMultipleClients(emails);
    
    res.status(200).json(clients);
  });

  assignClientToUser = catchAsync(async (req, res) => {
    const { 
      userEmail, 
      clientEmail, 
      dateList, 
      startTimeList, 
      endTimeList, 
      breakList, 
      highIntensityList 
    } = req.body;
    
    // Basic validation
    if (!userEmail || !clientEmail || !dateList) {
      return res.status(400).json({
        success: false,
        message: 'Missing required fields: userEmail, clientEmail, dateList'
      });
    }

    // SIL submissions: registered-org gate (fail-closed, parity with the rest
    // of the SIL module) + server-side high-intensity ↔ NDIS item validation so
    // the picker's client-side filter cannot be bypassed.
    const silContext = req.body.silContext || null;
    if (silContext) {
      const orgId =
        req.organizationContext?.organizationId || req.body.organizationId;
      const reg =
        await ndisRegistrationPricingService.getRegistrationStatus(orgId);
      if (!reg.found || reg.status !== 'registered') {
        return res.status(403).json({
          success: false,
          code: 'SIL_REQUIRES_REGISTERED_ORG',
          message: reg.found
            ? `SIL shift assignment requires an NDIS-registered organisation (current status: ${reg.status}).`
            : 'SIL shift assignment requires an NDIS-registered organisation.',
        });
      }
      const entries = Array.isArray(req.body.scheduleWithNdisItems)
        ? req.body.scheduleWithNdisItems
        : [];
      const hiList = Array.isArray(highIntensityList) ? highIntensityList : [];
      const fallbackItem = req.body.ndisItem;
      for (let i = 0; i < hiList.length; i++) {
        if (hiList[i] !== true) continue;
        const item = (entries[i] && entries[i].ndisItem) || fallbackItem;
        if (!isHighIntensityNdisItem(item)) {
          return res.status(422).json({
            success: false,
            code: 'HIGH_INTENSITY_ITEM_REQUIRED',
            message: `Schedule entry ${
              i + 1
            } is flagged high intensity but its NDIS item is not a high-intensity item.`,
          });
        }
      }
    }

    const result = await clientService.assignClientToUser(req.body);
    
    res.status(200).json(result);
  });

  getUserAssignments = catchAsync(async (req, res) => {
    const { userEmail } = req.params;
    
    const assignments = await clientService.getUserAssignments(userEmail);
    
    res.status(200).json({
      success: true,
      assignments: assignments
    });
  });
}

module.exports = new ClientController();
