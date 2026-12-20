/**
 * Real-Time Portal Controller
 * Handles API endpoints for real-time client portal features
 */

const realtimeTrackingService = require('../services/realtimeTrackingService');
const messagingService = require('../services/messagingService');
const digitalSignatureService = require('../services/digitalSignatureService');
const familyAccessService = require('../services/familyAccessService');

// ============================================================================
// Real-Time Tracking Endpoints
// ============================================================================

/**
 * Start tracking session
 * POST /api/realtime-portal/tracking/start
 */
exports.startTracking = async (req, res) => {
  try {
    const { appointmentId, workerId, clientLocation } = req.body;

    if (!appointmentId || !workerId) {
      return res.status(400).json({
        success: false,
        message: 'appointmentId and workerId are required',
      });
    }

    const session = await realtimeTrackingService.startTrackingSession({
      appointmentId,
      workerId,
      clientLocation,
    });

    res.json({
      success: true,
      data: session,
    });
  } catch (error) {
    console.error('Error starting tracking:', error);
    res.status(Number(error?.statusCode) || 500).json({
      success: false,
      message: error?.message || 'Error starting tracking session',
      error: error.message,
    });
  }
};

/**
 * Update worker location
 * POST /api/realtime-portal/tracking/update
 */
exports.updateLocation = async (req, res) => {
  try {
    const { appointmentId, workerId, latitude, longitude, accuracy } = req.body;

    if (!appointmentId || latitude == null || longitude == null) {
      return res.status(400).json({
        success: false,
        message: 'appointmentId, latitude, and longitude are required',
      });
    }

    const locationData = await realtimeTrackingService.updateWorkerLocation({
      appointmentId,
      workerId,
      latitude,
      longitude,
      accuracy: accuracy || 10,
      timestamp: new Date(),
    });

    res.json({
      success: true,
      data: locationData,
    });
  } catch (error) {
    console.error('Error updating location:', error);
    res.status(Number(error?.statusCode) || 500).json({
      success: false,
      message: error?.message || 'Error updating location',
      error: error.message,
    });
  }
};

/**
 * Stop tracking session
 * POST /api/realtime-portal/tracking/stop
 */
exports.stopTracking = async (req, res) => {
  try {
    const { appointmentId } = req.body;

    if (!appointmentId) {
      return res.status(400).json({
        success: false,
        message: 'appointmentId is required',
      });
    }

    const summary = await realtimeTrackingService.stopTrackingSession({
      appointmentId,
    });

    res.json({
      success: true,
      data: summary,
    });
  } catch (error) {
    console.error('Error stopping tracking:', error);
    res.status(500).json({
      success: false,
      message: 'Error stopping tracking session',
      error: error.message,
    });
  }
};

/**
 * Get live tracking data
 * GET /api/realtime-portal/tracking/live/:appointmentId
 */
exports.getLiveTracking = async (req, res) => {
  try {
    const { appointmentId } = req.params;

    const trackingData = await realtimeTrackingService.getLiveTrackingData(appointmentId);

    if (!trackingData) {
      return res.status(404).json({
        success: false,
        message: 'No active tracking session found',
      });
    }

    res.json({
      success: true,
      data: trackingData,
    });
  } catch (error) {
    console.error('Error getting live tracking:', error);
    res.status(500).json({
      success: false,
      message: 'Error getting live tracking data',
      error: error.message,
    });
  }
};

// ============================================================================
// Messaging Endpoints
// ============================================================================

/**
 * Send message
 * POST /api/realtime-portal/messages/send
 */
exports.sendMessage = async (req, res) => {
  try {
    const { conversationId, senderId, senderType, recipientId, message, attachments } = req.body;

    if (!conversationId || !senderId || !recipientId || !message) {
      return res.status(400).json({
        success: false,
        message: 'conversationId, senderId, recipientId, and message are required',
      });
    }

    const messageData = await messagingService.sendMessage({
      conversationId,
      senderId,
      senderType: senderType || 'client',
      recipientId,
      message,
      attachments,
      timestamp: new Date(),
      authUser: req.user,
    });

    res.json({
      success: true,
      data: messageData,
    });
  } catch (error) {
    console.error('Error sending message:', error);
    res.status(Number(error?.statusCode) || 500).json({
      success: false,
      message: error?.message || 'Error sending message',
      error: error.message,
    });
  }
};

/**
 * Get messages
 * GET /api/realtime-portal/messages/:conversationId
 */
exports.getMessages = async (req, res) => {
  try {
    const { conversationId } = req.params;
    const { limit, before } = req.query;

    const messages = await messagingService.getMessages(
      conversationId,
      {
        limit: limit ? parseInt(limit, 10) : 50,
        before,
      },
      req.user
    );

    res.json({
      success: true,
      data: messages,
    });
  } catch (error) {
    console.error('Error getting messages:', error);
    res.status(Number(error?.statusCode) || 500).json({
      success: false,
      message: error?.message || 'Error getting messages',
      error: error.message,
    });
  }
};

/**
 * Mark a conversation as read for the authenticated user
 * POST /api/realtime-portal/conversations/:conversationId/read
 */
exports.markConversationRead = async (req, res) => {
  try {
    const { conversationId } = req.params;
    if (!conversationId) {
      return res.status(400).json({ success: false, message: 'conversationId is required' });
    }

    const result = await messagingService.markConversationRead({
      conversationId,
      authUser: req.user,
    });

    res.json({ success: true, data: result });
  } catch (error) {
    console.error('Error marking conversation read:', error);
    res.status(Number(error?.statusCode) || 500).json({
      success: false,
      message: error?.message || 'Error marking conversation read',
      error: error.message,
    });
  }
};

/**
 * Create conversation
 * POST /api/realtime-portal/conversations/create
 */
exports.createConversation = async (req, res) => {
  try {
    const {
      appointmentId,
      assignmentId,
      scheduleId,
      clientId,
      clientEmail,
      workerId,
      workerEmail,
      organizationId,
      shiftStartAt,
      shiftEndAt,
    } = req.body;

    if (!appointmentId || !clientId || !workerId) {
      return res.status(400).json({
        success: false,
        message: 'appointmentId, clientId, and workerId are required',
      });
    }

    const conversation = await messagingService.createConversation({
      appointmentId,
      assignmentId,
      scheduleId,
      clientId,
      clientEmail,
      workerId,
      workerEmail,
      organizationId,
      shiftStartAt,
      shiftEndAt,
    });

    res.json({
      success: true,
      data: conversation,
    });
  } catch (error) {
    console.error('Error creating conversation:', error);
    res.status(Number(error?.statusCode) || 500).json({
      success: false,
      message: error?.message || 'Error creating conversation',
      error: error.message,
    });
  }
};

/**
 * Get user conversations
 * GET /api/realtime-portal/conversations/user/:userId
 */
exports.getUserConversations = async (req, res) => {
  try {
    const { userId } = req.params;

    const authEmail = (req.user?.email || '').toString().trim().toLowerCase();
    const authUserId = (req.user?.userId || '').toString().trim().toLowerCase();
    const requested = (userId || '').toString().trim().toLowerCase();
    const userIsOwner = requested === authEmail || requested === authUserId;
    const userIsAdmin = Array.isArray(req.user?.roles)
      ? req.user.roles
          .map((role) => role.toString().trim().toLowerCase())
          .some((role) => role === 'admin' || role === 'superadmin')
      : false;

    if (!userIsOwner && !userIsAdmin) {
      return res.status(403).json({
        success: false,
        message: 'You can only load your own conversations.',
      });
    }

    const conversations = await messagingService.getUserConversations(userId, {
      authUser: req.user,
      provisionFromAssignments: true,
    });

    res.json({
      success: true,
      data: conversations,
    });
  } catch (error) {
    console.error('Error getting conversations:', error);
    res.status(Number(error?.statusCode) || 500).json({
      success: false,
      message: error?.message || 'Error getting conversations',
      error: error.message,
    });
  }
};

// ============================================================================
// Digital Signature Endpoints
// ============================================================================

/**
 * Save signature
 * POST /api/realtime-portal/signature/save
 */
exports.saveSignature = async (req, res) => {
  try {
    const { appointmentId, clientId, signatureData } = req.body;

    if (!appointmentId || !clientId || !signatureData) {
      return res.status(400).json({
        success: false,
        message: 'appointmentId, clientId, and signatureData are required',
      });
    }

    const signature = await digitalSignatureService.saveSignature({
      appointmentId,
      clientId,
      signatureData,
      timestamp: new Date(),
      ipAddress: req.ip,
      deviceInfo: req.headers['user-agent'],
    });

    res.json({
      success: true,
      data: signature,
    });
  } catch (error) {
    console.error('Error saving signature:', error);
    res.status(500).json({
      success: false,
      message: 'Error saving signature',
      error: error.message,
    });
  }
};

/**
 * Submit service confirmation
 * POST /api/realtime-portal/service-confirmation/submit
 */
exports.submitServiceConfirmation = async (req, res) => {
  try {
    const {
      appointmentId,
      clientId,
      workerId,
      signatureId,
      rating,
      feedback,
      checklist,
      photos,
      incidents,
    } = req.body;

    if (!appointmentId || !clientId || !workerId || !signatureId) {
      return res.status(400).json({
        success: false,
        message: 'appointmentId, clientId, workerId, and signatureId are required',
      });
    }

    const confirmation = await digitalSignatureService.submitServiceConfirmation({
      appointmentId,
      clientId,
      workerId,
      signatureId,
      rating,
      feedback,
      checklist,
      photos,
      incidents,
      timestamp: new Date(),
    });

    res.json({
      success: true,
      data: confirmation,
    });
  } catch (error) {
    console.error('Error submitting confirmation:', error);
    res.status(500).json({
      success: false,
      message: 'Error submitting service confirmation',
      error: error.message,
    });
  }
};

/**
 * Get service confirmation
 * GET /api/realtime-portal/service-confirmation/:appointmentId
 */
exports.getServiceConfirmation = async (req, res) => {
  try {
    const { appointmentId } = req.params;

    const confirmation = await digitalSignatureService.getServiceConfirmation(appointmentId);

    if (!confirmation) {
      return res.status(404).json({
        success: false,
        message: 'Service confirmation not found',
      });
    }

    res.json({
      success: true,
      data: confirmation,
    });
  } catch (error) {
    console.error('Error getting confirmation:', error);
    res.status(500).json({
      success: false,
      message: 'Error getting service confirmation',
      error: error.message,
    });
  }
};

/**
 * Get checklist template
 * GET /api/realtime-portal/checklist/:serviceType
 */
exports.getChecklistTemplate = async (req, res) => {
  try {
    const { serviceType } = req.params;

    const checklist = await digitalSignatureService.getChecklistTemplate(serviceType);

    res.json({
      success: true,
      data: checklist,
    });
  } catch (error) {
    console.error('Error getting checklist:', error);
    res.status(500).json({
      success: false,
      message: 'Error getting checklist template',
      error: error.message,
    });
  }
};

// ============================================================================
// Family Access Endpoints
// ============================================================================

/**
 * Invite family member
 * POST /api/realtime-portal/family/invite
 */
exports.inviteFamilyMember = async (req, res) => {
  try {
    const { clientId, email, name, relationship, role, permissions } = req.body;
    const normalizedClientId = familyAccessService.assertObjectId(clientId, 'clientId');
    const forwardedProto = req.header('x-forwarded-proto');
    const forwardedHost = req.header('x-forwarded-host');
    const protocol = String(forwardedProto || req.protocol || 'https')
      .split(',')[0]
      .trim();
    const host = String(forwardedHost || req.get('host') || '')
      .split(',')[0]
      .trim();
    const webBaseUrl = host ? `${protocol}://${host}` : null;

    const context = await familyAccessService.authorizeManagementAccess({
      actorUserId: req.user?.userId,
      actorRoles: req.user?.roles,
      clientId: normalizedClientId,
    });

    const invitation = await familyAccessService.inviteFamilyMember({
      clientId: normalizedClientId,
      email,
      name,
      relationship,
      role: role || 'family',
      permissions,
      actor: context.actorSnapshot,
      client: context.client,
      options: {
        webBaseUrl,
        accountType: 'family',
        displayName: name,
        email,
      },
    });

    res.json({
      success: true,
      data: invitation,
      emailSent: invitation.emailSent !== false,
      ...(invitation.warning ? { warning: invitation.warning, message: invitation.warning } : {}),
    });
  } catch (error) {
    console.error('Error inviting family member:', error);
    res.status(error.statusCode || 500).json({
      success: false,
      message: 'Error inviting family member',
      error: error.message,
    });
  }
};

/**
 * Get family members
 * GET /api/realtime-portal/family/members/:clientId
 */
exports.getFamilyMembers = async (req, res) => {
  try {
    const { clientId } = req.params;

    await familyAccessService.authorizeManagementAccess({
      actorUserId: req.user?.userId,
      actorRoles: req.user?.roles,
      clientId,
    });

    const members = await familyAccessService.getFamilyMembers(clientId);

    res.json({
      success: true,
      data: members,
    });
  } catch (error) {
    console.error('Error getting family members:', error);
    res.status(error.statusCode || 500).json({
      success: false,
      message: 'Error getting family members',
      error: error.message,
    });
  }
};

/**
 * Get own family permissions (self-lookup)
 * GET /api/realtime-portal/family/my-permissions/:clientId
 */
exports.getMyFamilyPermissions = async (req, res) => {
  try {
    const { clientId } = req.params;

    const member = await familyAccessService.getMyFamilyPermissions({
      userId: req.user?.userId,
      email: req.user?.email,
      clientId,
    });

    res.json({
      success: true,
      data: member,
    });
  } catch (error) {
    console.error('Error getting own family permissions:', error);
    res.status(error.statusCode || 500).json({
      success: false,
      message: 'Error getting own family permissions',
      error: error.message,
    });
  }
};

/**
 * Update permissions
 * PUT /api/realtime-portal/family/permissions
 */
exports.updatePermissions = async (req, res) => {
  try {
    const { clientId, memberId, permissions } = req.body;

    const normalizedClientId = familyAccessService.assertObjectId(clientId, 'clientId');
    const normalizedMemberId = familyAccessService.assertObjectId(memberId, 'memberId');

    const context = await familyAccessService.authorizeManagementAccess({
      actorUserId: req.user?.userId,
      actorRoles: req.user?.roles,
      clientId: normalizedClientId,
    });

    const member = await familyAccessService.updatePermissions({
      clientId: normalizedClientId,
      memberId: normalizedMemberId,
      permissions,
      actor: context.actorSnapshot,
    });

    res.json({
      success: true,
      data: member,
    });
  } catch (error) {
    console.error('Error updating permissions:', error);
    res.status(error.statusCode || 500).json({
      success: false,
      message: 'Error updating permissions',
      error: error.message,
    });
  }
};

/**
 * Update family member status
 * PUT /api/realtime-portal/family/status
 */
exports.updateFamilyMemberStatus = async (req, res) => {
  try {
    const { clientId, memberId, status } = req.body;

    const normalizedClientId = familyAccessService.assertObjectId(clientId, 'clientId');
    const normalizedMemberId = familyAccessService.assertObjectId(memberId, 'memberId');
    const normalizedStatus = familyAccessService.normalizeManageableStatus(status);

    const context = await familyAccessService.authorizeManagementAccess({
      actorUserId: req.user?.userId,
      actorRoles: req.user?.roles,
      clientId: normalizedClientId,
    });

    const member = await familyAccessService.updateMemberStatus({
      clientId: normalizedClientId,
      memberId: normalizedMemberId,
      status: normalizedStatus,
      actor: context.actorSnapshot,
    });

    res.json({
      success: true,
      data: member,
    });
  } catch (error) {
    console.error('Error updating family member status:', error);
    res.status(error.statusCode || 500).json({
      success: false,
      message: 'Error updating family member status',
      error: error.message,
    });
  }
};

/**
 * Get access log
 * GET /api/realtime-portal/family/access-log/:clientId
 */
exports.getAccessLog = async (req, res) => {
  try {
    const { clientId } = req.params;
    const { limit, startDate, endDate } = req.query;

    await familyAccessService.authorizeManagementAccess({
      actorUserId: req.user?.userId,
      actorRoles: req.user?.roles,
      clientId,
    });

    const logs = await familyAccessService.getAccessLog(clientId, {
      limit: limit ? parseInt(limit) : 100,
      startDate,
      endDate,
    });

    res.json({
      success: true,
      data: logs,
    });
  } catch (error) {
    console.error('Error getting access log:', error);
    res.status(error.statusCode || 500).json({
      success: false,
      message: 'Error getting access log',
      error: error.message,
    });
  }
};
