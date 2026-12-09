const Client = require('../models/Client');
const User = require('../models/User');
const UserOrganization = require('../models/UserOrganization');
const ClientAssignment = require('../models/ClientAssignment');
const mongoose = require('mongoose');
const GeofenceLocation = require('../models/GeofenceLocation');
const CustomPricing = require('../models/CustomPricing');
const auditService = require('./auditService');
const { processCustomPricing } = require('../utils/pricingHelpers');
const { normalizeToIsoDate } = require('../utils/dateHelpers');
const { admin } = require('../firebase-admin-config');

class ClientService {
  createServiceError(message, statusCode = 400) {
    const error = new Error(message);
    error.statusCode = statusCode;
    return error;
  }

  buildNonDeletedClientQuery(baseQuery = {}) {
    return {
      ...baseQuery,
      $or: [
        { deletedAt: null },
        { deletedAt: { $exists: false } }
      ]
    };
  }

  buildDeletedClientQuery(baseQuery = {}) {
    return {
      ...baseQuery,
      deletedAt: { $ne: null }
    };
  }

  _normalizeEmail(email) {
    return String(email || '').trim().toLowerCase();
  }

  _retentionDays() {
    const raw = Number.parseInt(
      process.env.CLIENT_SOFT_DELETE_RETENTION_DAYS || '90',
      10
    );
    if (Number.isNaN(raw) || raw <= 0) {
      return 90;
    }
    return raw;
  }

  _buildPurgeAfter(now = new Date()) {
    const days = this._retentionDays();
    return new Date(now.getTime() + days * 24 * 60 * 60 * 1000);
  }

  async _deactivateClientAccess(clientEmail, organizationId) {
    const { toSafeString } = require('../utils/security');
    const normalizedEmail = this._normalizeEmail(clientEmail);
    if (!normalizedEmail) return;

    const now = new Date();
    const mongoUser = await User.findOneAndUpdate(
      { email: normalizedEmail, role: 'client' },
      { $set: { isActive: false, updatedAt: now } },
      { new: true }
    );

    if (mongoUser) {
      const userOrgQuery = { userId: toSafeString(mongoUser._id) };
      if (organizationId) {
        userOrgQuery.organizationId = toSafeString(organizationId);
      }
      await UserOrganization.updateMany(userOrgQuery, {
        $set: { isActive: false, updatedAt: now }
      });
    }

    try {
      const firebaseUser = await admin.auth().getUserByEmail(normalizedEmail);
      await admin.auth().updateUser(firebaseUser.uid, { disabled: true });
      await admin.auth().revokeRefreshTokens(firebaseUser.uid);
    } catch (firebaseError) {
      if (firebaseError.code !== 'auth/user-not-found') {
        console.error(
          '[ClientService] Failed to disable Firebase client account:',
          firebaseError.message
        );
      }
    }
  }

  async logAuditSafe(auditData, context) {
    try {
      await auditService.createAuditLog(auditData);
    } catch (auditError) {
      console.error(`[ClientService] Audit log failed during ${context}:`, auditError.message);
    }
  }

  async addClient(clientData) {
    const { 
      clientFirstName, 
      clientLastName, 
      clientEmail, 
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
      riskAssessment,
      ndisNumber,
      fundingType,
      organizationId,
      userEmail 
    } = clientData;
    try {
      const normalizedClientEmail = this._normalizeEmail(clientEmail);
      if (!normalizedClientEmail) {
        throw this.createServiceError('Valid client email is required', 400);
      }

      // CRITICAL: Require organizationId for multi-tenant isolation
      if (!organizationId) {
        throw this.createServiceError('Organization ID is required for client creation', 400);
      }

      // Verify user belongs to organization
      const { toSafeString } = require('../utils/security');
      if (userEmail) {
        const userOrg = await UserOrganization.findOne({
          organizationId: toSafeString(organizationId),
          isActive: true
        }).populate('userId');
        
        if (!userOrg || userOrg.userId.email !== userEmail) {
          throw this.createServiceError('User not authorized for this organization', 403);
        }
      }
      
      // Check if client email already exists in this organization
      const existingClient = await Client.findOne(
        this.buildNonDeletedClientQuery({
          clientEmail: normalizedClientEmail,
          organizationId: toSafeString(organizationId)
        })
      );
      
      if (existingClient) {
        throw this.createServiceError(
          'Client with this email already exists in your organization',
          409
        );
      }

      // If a matching client was soft-deleted, restore it instead of creating a duplicate.
      const softDeletedClient = await Client.findOne({
        clientEmail: normalizedClientEmail,
        organizationId: organizationId,
        deletedAt: { $ne: null }
      });
      if (softDeletedClient) {
        const restoredClient = await Client.findOneAndUpdate(
          { _id: softDeletedClient._id },
          {
            $set: {
              clientFirstName,
              clientLastName,
              clientEmail: normalizedClientEmail,
              clientPhone,
              clientAddress,
              clientCity,
              clientState,
              clientZip,
              businessName,
              preferences: preferences || {},
              careNotes: careNotes || '',
              emergencyContact: emergencyContact || {},
              medicalConditions: medicalConditions || [],
              riskAssessment: riskAssessment || {},
              isActive: true,
              isActivated: false,
              activationPending: false,
              activationEmailSentAt: null,
              activatedAt: null,
              updatedAt: new Date()
            },
            $unset: {
              deletedAt: '',
              deletedBy: '',
              purgeAfter: ''
            }
          },
          { new: true }
        );

        if (restoredClient) {
          await this.logAuditSafe(
            {
              userEmail,
              action: auditService.AUDIT_ACTIONS.UPDATE,
              entityType: auditService.AUDIT_ENTITIES.CLIENT,
              entityId: restoredClient._id,
              organizationId: organizationId || 'unknown',
              metadata: {
                additionalInfo: {
                  clientId: restoredClient._id,
                  clientName: `${clientFirstName} ${clientLastName}`,
                  restoredFromSoftDelete: true
                }
              }
            },
            'restoreSoftDeletedClient'
          );

          return {
            success: true,
            clientId: restoredClient._id,
            message: 'Soft-deleted client restored successfully'
          };
        }
      }
      
      // Create client document with organization context
      const clientDoc = {
        clientFirstName,
        clientLastName,
        clientEmail: normalizedClientEmail,
        clientPhone,
        clientAddress,
        clientCity,
        clientState,
        clientZip,
        businessName,
        preferences: preferences || {}, // Default to empty object
        careNotes: careNotes || "", // Default to empty string
        emergencyContact: emergencyContact || {},
        medicalConditions: medicalConditions || [],
        riskAssessment: riskAssessment || {},
        ndisNumber: ndisNumber || '',
        fundingType: fundingType || 'plan_managed',
        organizationId: organizationId, // Always required
        isActive: true,
        isActivated: false,
        activationPending: false,
        activationEmailSentAt: null,
        activatedAt: null
      };
      
      const result = await Client.create(clientDoc);
      
      // Log audit trail
      if (userEmail) {
        await this.logAuditSafe({
          userEmail,
          action: auditService.AUDIT_ACTIONS.CREATE,
          entityType: auditService.AUDIT_ENTITIES.CLIENT,
          entityId: result._id,
          organizationId: organizationId || 'unknown',
          newValues: {
            clientFirstName,
            clientLastName,
            clientEmail,
            clientPhone
          },
          metadata: {
            additionalInfo: {
              clientId: result._id,
              clientName: `${clientFirstName} ${clientLastName}`,
              organizationId
            }
          }
        }, 'addClient');
      }
      
      return {
        success: true,
        clientId: result._id,
        message: "Client added successfully"
      };
      
    } catch (error) {
      throw error;
    }
  }

  async getClients(organizationId, userEmail) {
    try {
      const { toSafeString } = require('../utils/security');
      const safeEmail = toSafeString(userEmail);
      const safeOrgId = toSafeString(organizationId);

      // Verify user belongs to organization
      if (organizationId && userEmail) {
        const user = await User.findOne({ 
          email: safeEmail,
          organizationId: safeOrgId 
        });
        
        if (!user) {
          throw new Error('User not authorized for this organization');
        }
      }
      
      // Tenant isolation (B55): never list clients without an organisation
      // filter. An empty organizationId used to drop the filter and return
      // every tenant's clients.
      if (!safeOrgId) {
        throw this.createServiceError('Organization context required', 400);
      }
      const query = this.buildNonDeletedClientQuery({ organizationId: safeOrgId });

      const clients = await Client.find(query).lean();

      if (!clients || clients.length === 0) {
        return {
          success: true,
          clients: []
        };
      }

      const normalizedClients = clients.map(client => ({
        ...client,
        isActivated: Boolean(client.isActivated),
        activationPending: Boolean(client.activationPending)
      }));
      
      return {
        success: true,
        clients: normalizedClients
      };
      
    } catch (error) {
      throw error;
    }
  }

  async getClientById(clientId, organizationId, userEmail) {
    try {
      // Verify user belongs to organization
      const { toSafeString } = require('../utils/security');
      if (organizationId && userEmail) {
        const user = await User.findOne({ 
          email: toSafeString(userEmail),
          organizationId: toSafeString(organizationId) 
        });
        
        if (!user) {
          throw new Error('User not authorized for this organization');
        }
      }
      
      const query = this.buildNonDeletedClientQuery({
        _id: toSafeString(clientId)
      });
      
      if (organizationId) {
        query.organizationId = toSafeString(organizationId);
      }
      
      const clientDoc = await Client.findOne(query);
      
      if (!clientDoc) {
        throw new Error('Client not found');
      }
      
      return {
        success: true,
        client: clientDoc
      };
      
    } catch (error) {
      throw error;
    }
  }

  async updateClient(clientId, updateData, organizationId, userEmail) {
    try {
      const { toSafeString } = require('../utils/security');
      const safeOrgId = toSafeString(organizationId);
      const safeUserEmail = toSafeString(userEmail);

      // Verify user belongs to organization
      if (organizationId && userEmail) {
        const user = await User.findOne({ 
          email: safeUserEmail,
          organizationId: safeOrgId 
        });
        
        if (!user) {
          throw new Error('User not authorized for this organization');
        }
      }
      
      const query = this.buildNonDeletedClientQuery({
        _id: toSafeString(clientId)
      });
      
      if (organizationId) {
        query.organizationId = toSafeString(organizationId);
      }
      
      // NDIS plan changes must go through updateClientPlan so the period and
      // budget are validated; strip it from the general update payload.
      const { plan: _ignoredPlan, ...safeUpdateData } = updateData;

      const updateDoc = {
        ...safeUpdateData,
        updatedAt: new Date()
      };
      
      const result = await Client.findOneAndUpdate(
        query,
        { $set: updateDoc },
        { new: true }
      );
      
      if (!result) {
        throw new Error('Client not found');
      }
      
      // Log audit trail
      if (userEmail) {
        await this.logAuditSafe({
          userEmail,
          action: auditService.AUDIT_ACTIONS.UPDATE,
          entityType: auditService.AUDIT_ENTITIES.CLIENT,
          entityId: clientId,
          organizationId: organizationId || 'unknown',
          newValues: safeUpdateData,
          metadata: {
            additionalInfo: {
              clientId,
              organizationId,
              updatedFields: Object.keys(safeUpdateData)
            }
          }
        }, 'updateClient');
      }
      
      return {
        success: true,
        message: "Client updated successfully"
      };
      
    } catch (error) {
      throw error;
    }
  }

  /**
   * Update the participant's NDIS plan envelope. Kept separate from the
   * general client update so the budget/period can be validated and audited.
   */
  async updateClientPlan(clientId, planData = {}, organizationId, userEmail) {
    const { toSafeString } = require('../utils/security');
    const safeOrgId = toSafeString(organizationId);
    const safeUserEmail = toSafeString(userEmail);

    if (organizationId && userEmail) {
      const user = await User.findOne({
        email: safeUserEmail,
        organizationId: safeOrgId,
      });
      if (!user) {
        const err = new Error('User not authorized for this organization');
        err.statusCode = 403;
        throw err;
      }
    }

    const patch = {};
    const stringFields = [
      'documentUrl',
      'documentName',
      'notes',
      'source',
      'status',
    ];
    for (const field of stringFields) {
      if (Object.prototype.hasOwnProperty.call(planData, field)) {
        const value = planData[field];
        patch[`plan.${field}`] = value == null ? '' : String(value);
      }
    }

    if (Object.prototype.hasOwnProperty.call(planData, 'totalBudget')) {
      const budget = Number(planData.totalBudget);
      if (!Number.isFinite(budget) || budget < 0) {
        const err = new Error('totalBudget must be a non-negative number');
        err.statusCode = 400;
        throw err;
      }
      patch['plan.totalBudget'] = budget;
    }

    if (Array.isArray(planData.categories)) {
      const seen = new Set();
      const categories = [];
      for (const raw of planData.categories) {
        if (!raw || typeof raw !== 'object') continue;
        const categoryNumber = String(raw.categoryNumber || '').trim();
        if (!categoryNumber || !/^\d{2,4}$/.test(categoryNumber)) {
          const err = new Error(
            'Each plan category requires a 2–4 digit categoryNumber',
          );
          err.statusCode = 400;
          throw err;
        }
        if (seen.has(categoryNumber)) continue;
        seen.add(categoryNumber);
        const budget = Number(raw.budget) || 0;
        if (!Number.isFinite(budget) || budget < 0) {
          const err = new Error(
            `Category ${categoryNumber} budget must be a non-negative number`,
          );
          err.statusCode = 400;
          throw err;
        }
        categories.push({
          categoryNumber,
          name: String(raw.name || '').trim().slice(0, 120),
          budget,
        });
      }
      patch['plan.categories'] = categories;
    }

    for (const field of ['startDate', 'endDate']) {
      if (Object.prototype.hasOwnProperty.call(planData, field)) {
        if (planData[field] == null || planData[field] === '') {
          patch[`plan.${field}`] = null;
        } else {
          const date = new Date(planData[field]);
          if (Number.isNaN(date.getTime())) {
            const err = new Error(`${field} must be a valid date`);
            err.statusCode = 400;
            throw err;
          }
          patch[`plan.${field}`] = date;
        }
      }
    }

    if (patch['plan.startDate'] || patch['plan.endDate']) {
      const query = { _id: toSafeString(clientId), organizationId: safeOrgId };
      const existing = await Client.findOne(query).select('plan').lean();
      const start = patch['plan.startDate'] ?? existing?.plan?.startDate;
      const end = patch['plan.endDate'] ?? existing?.plan?.endDate;
      if (start && end && new Date(start) > new Date(end)) {
        const err = new Error('plan startDate must be before endDate');
        err.statusCode = 400;
        throw err;
      }
    }

    // Derive status when the caller did not set one.
    if (!patch['plan.status']) {
      const start = patch['plan.startDate'];
      const end = patch['plan.endDate'];
      if (start && end) {
        patch['plan.status'] = new Date(end) < new Date() ? 'expired' : 'active';
      }
    }

    patch['plan.updatedAt'] = new Date();
    patch['plan.updatedBy'] = userEmail || 'system';

    const query = {
      _id: toSafeString(clientId),
      organizationId: safeOrgId,
    };
    const updated = await Client.findOneAndUpdate(
      query,
      { $set: patch },
      { new: true, runValidators: true },
    ).select('plan fundingType');

    if (!updated) {
      const err = new Error('Client not found');
      err.statusCode = 404;
      throw err;
    }

    if (userEmail) {
      await this.logAuditSafe({
        userEmail,
        action: auditService.AUDIT_ACTIONS.UPDATE,
        entityType: auditService.AUDIT_ENTITIES.CLIENT,
        entityId: clientId,
        organizationId,
        newValues: { plan: updated.plan },
        metadata: {
          additionalInfo: { clientId, organizationId, updatedFields: ['plan'] },
        },
      }, 'updateClientPlan');
    }

    return { success: true, data: { plan: updated.plan, fundingType: updated.fundingType } };
  }

  _extractRestorableFields(updateData = {}) {
    const allowedFields = [
      'clientFirstName',
      'clientLastName',
      'clientPhone',
      'clientAddress',
      'clientCity',
      'clientState',
      'clientZip',
      'businessName',
      'preferences',
      'careNotes',
      'emergencyContact',
      'medicalConditions',
      'riskAssessment'
    ];

    return allowedFields.reduce((acc, field) => {
      if (
        Object.prototype.hasOwnProperty.call(updateData, field) &&
        updateData[field] !== undefined
      ) {
        acc[field] = updateData[field];
      }
      return acc;
    }, Object.create(null));
  }

  async restoreClient(clientId, organizationId, userEmail, restoreData = {}) {
    try {
      const { toSafeString } = require('../utils/security');
      const safeClientId = toSafeString(clientId);
      const safeOrgId = toSafeString(organizationId);
      const safeUserEmail = toSafeString(userEmail);

      if (organizationId && userEmail) {
        const user = await User.findOne({
          email: safeUserEmail,
          organizationId: safeOrgId
        });

        if (!user) {
          throw new Error('User not authorized for this organization');
        }
      }

      const query = this.buildDeletedClientQuery({ _id: safeClientId });
      if (organizationId) {
        query.organizationId = safeOrgId;
      }

      const now = new Date();
      const restoreFields = this._extractRestorableFields(restoreData);
      const restoredClient = await Client.findOneAndUpdate(
        query,
        {
          $set: {
            ...restoreFields,
            isActive: true,
            isActivated: false,
            activationPending: false,
            activationEmailSentAt: null,
            activatedAt: null,
            updatedAt: now
          },
          $unset: {
            deletedAt: '',
            deletedBy: '',
            purgeAfter: ''
          }
        },
        { new: true }
      );

      if (!restoredClient) {
        const existingQuery = { _id: clientId };
        if (organizationId) {
          existingQuery.organizationId = organizationId;
        }
        const existingClient = await Client.findOne(existingQuery).lean();
        if (existingClient && !existingClient.deletedAt) {
          return {
            success: true,
            message: 'Client is already active'
          };
        }
        throw new Error('Deleted client not found');
      }

      // Keep login blocked until admin explicitly activates again.
      await this._deactivateClientAccess(restoredClient.clientEmail, organizationId);

      if (userEmail) {
        await this.logAuditSafe(
          {
            userEmail,
            action: auditService.AUDIT_ACTIONS.UPDATE,
            entityType: auditService.AUDIT_ENTITIES.CLIENT,
            entityId: clientId,
            organizationId: organizationId || 'unknown',
            metadata: {
              additionalInfo: {
                clientId,
                organizationId,
                restoredFromHistory: true,
                reactivationRequired: true,
                updatedFields: Object.keys(restoreFields)
              }
            }
          },
          'restoreClient'
        );
      }

      return {
        success: true,
        message:
          'Client restored successfully. Activate the client account to grant app access again.'
      };
    } catch (error) {
      throw error;
    }
  }

  async markClientActivatedByAdmin(clientId, organizationId, userEmail) {
    try {
      if (organizationId && userEmail) {
        const user = await User.findOne({
          email: userEmail,
          organizationId: organizationId
        });

        if (!user) {
          throw new Error('User not authorized for this organization');
        }
      }

      const query = this.buildNonDeletedClientQuery({ _id: clientId });
      if (organizationId) {
        query.organizationId = organizationId;
      }

      const existingClient = await Client.findOne(query).lean();
      if (!existingClient) {
        throw new Error('Client not found');
      }

      if (
        existingClient.isActivated === true &&
        existingClient.activationPending !== true
      ) {
        return {
          success: true,
          message: 'Client already activated'
        };
      }

      const now = new Date();
      await Client.updateOne(
        { _id: existingClient._id },
        {
          $set: {
            isActivated: true,
            activationPending: false,
            activatedAt: now,
            isActive: true,
            updatedAt: now
          },
          $unset: {
            deletedAt: '',
            deletedBy: '',
            purgeAfter: ''
          }
        }
      );

      if (userEmail) {
        await this.logAuditSafe(
          {
            userEmail,
            action: auditService.AUDIT_ACTIONS.UPDATE,
            entityType: auditService.AUDIT_ENTITIES.CLIENT,
            entityId: clientId,
            organizationId: organizationId || 'unknown',
            metadata: {
              additionalInfo: {
                clientId,
                organizationId,
                manualActivationOverride: true
              }
            }
          },
          'markClientActivatedByAdmin'
        );
      }

      return {
        success: true,
        message:
          'Client marked as activated by admin. Client login is not required for this status.'
      };
    } catch (error) {
      throw error;
    }
  }

  async deleteClient(clientId, organizationId, userEmail, forceDelete = false) {
    if (forceDelete) {
      return this.forceDeleteClient(clientId, organizationId, userEmail);
    }

    try {
      const { toSafeString } = require('../utils/security');
      const safeClientId = toSafeString(clientId);
      const safeOrgId = toSafeString(organizationId);
      const safeUserEmail = toSafeString(userEmail);

      // Verify user belongs to organization
      if (organizationId && userEmail) {
        const user = await User.findOne({ 
          email: safeUserEmail,
          organizationId: safeOrgId 
        });
        
        if (!user) {
          throw new Error('User not authorized for this organization');
        }
      }
      
      const query = this.buildNonDeletedClientQuery({
        _id: safeClientId
      });
      
      if (organizationId) {
        query.organizationId = safeOrgId;
      }

      const now = new Date();
      const purgeAfter = this._buildPurgeAfter(now);
      const retentionDays = this._retentionDays();
      
      const result = await Client.findOneAndUpdate(
        query,
        { 
          $set: { 
            isActive: false,
            isActivated: false,
            activationPending: false,
            deletedAt: now,
            deletedBy: userEmail ? this._normalizeEmail(userEmail) : null,
            purgeAfter,
            updatedAt: now
          }
        },
        { new: true }
      );
      
      if (!result) {
        const existingQuery = { _id: clientId };
        if (organizationId) {
          existingQuery.organizationId = organizationId;
        }
        const existingClient = await Client.findOne(existingQuery).lean();
        if (existingClient && existingClient.deletedAt) {
          return {
            success: true,
            message: 'Client already deleted'
          };
        }
        throw new Error('Client not found');
      }

      await this._deactivateClientAccess(result.clientEmail, organizationId);
      
      // Log audit trail
      if (userEmail) {
        await this.logAuditSafe({
          userEmail,
          action: auditService.AUDIT_ACTIONS.DELETE,
          entityType: auditService.AUDIT_ENTITIES.CLIENT,
          entityId: clientId,
          organizationId: organizationId || 'unknown',
          metadata: {
            additionalInfo: {
              clientId,
              organizationId,
              retentionDays,
              purgeAfter: purgeAfter.toISOString()
            }
          }
        }, 'deleteClient');
      }
      
      return {
        success: true,
        message: `Client deleted successfully. Retained for ${retentionDays} days.`
      };
      
    } catch (error) {
      throw error;
    }
  }

  async forceDeleteClient(clientId, organizationId, userEmail) {
    try {
      const { toSafeString } = require('../utils/security');
      const safeClientId = toSafeString(clientId);
      const safeOrgId = toSafeString(organizationId);
      const safeUserEmail = toSafeString(userEmail);

      if (organizationId && userEmail) {
        const user = await User.findOne({
          email: safeUserEmail,
          organizationId: safeOrgId
        });

        if (!user) {
          throw new Error('User not authorized for this organization');
        }
      }

      const query = { _id: safeClientId };
      if (organizationId) {
        query.organizationId = safeOrgId;
      }

      const client = await Client.findOne(query);
      if (!client) {
        throw new Error('Client not found');
      }

      await this._deactivateClientAccess(client.clientEmail, organizationId);

      await Promise.all([
        ClientAssignment.deleteMany({
          $or: [{ clientId: client._id }, { clientEmail: client.clientEmail }],
          ...(organizationId ? { organizationId } : {})
        }),
        CustomPricing.deleteMany({
          ...(organizationId ? { organizationId } : {}),
          clientId: String(client._id)
        }),
        Client.deleteOne({ _id: client._id })
      ]);

      if (userEmail) {
        await this.logAuditSafe(
          {
            userEmail,
            action: auditService.AUDIT_ACTIONS.DELETE,
            entityType: auditService.AUDIT_ENTITIES.CLIENT,
            entityId: clientId,
            organizationId: organizationId || 'unknown',
            metadata: {
              additionalInfo: {
                clientId,
                organizationId,
                forceDeleted: true
              }
            }
          },
          'forceDeleteClient'
        );
      }

      return {
        success: true,
        message: 'Client permanently deleted successfully'
      };
    } catch (error) {
      throw error;
    }
  }

  async getClientPricing(clientId, organizationId, userEmail) {
    try {
      // Verify user belongs to organization
      if (organizationId && userEmail) {
        const user = await User.findOne({ 
          email: userEmail,
          organizationId: organizationId 
        });
        
        if (!user) {
          throw new Error('User not authorized for this organization');
        }
      }
      
      const query = { 
        clientId: clientId,
        isActive: true
      };
      
      if (organizationId) {
        query.organizationId = organizationId;
      }
      
      const pricing = await CustomPricing.find(query);
      
      return {
        success: true,
        pricing
      };
      
    } catch (error) {
      throw error;
    }
  }

  async updateClientPricing(clientId, pricingData, organizationId, userEmail) {
    try {
      // Verify user belongs to organization
      if (organizationId && userEmail) {
        const user = await User.findOne({ 
          email: userEmail,
          organizationId: organizationId 
        });
        
        if (!user) {
          throw new Error('User not authorized for this organization');
        }
      }
      
      // Process custom pricing
      const processedPricing = await processCustomPricing(pricingData, clientId, organizationId);
      
      // Log audit trail
      if (userEmail) {
        await this.logAuditSafe({
          userEmail,
          action: auditService.AUDIT_ACTIONS.UPDATE,
          entityType: auditService.AUDIT_ENTITIES.PRICING,
          entityId: clientId, // Using Client ID as the entity ID reference
          organizationId: organizationId || 'unknown',
          metadata: {
            additionalInfo: {
              clientId,
              organizationId,
              pricingCount: processedPricing.length
            }
          }
        }, 'updateClientPricing');
      }
      
      return {
        success: true,
        message: "Client pricing updated successfully",
        pricing: processedPricing
      };
      
    } catch (error) {
      throw error;
    }
  }

  async getMultipleClients(emails) {
    try {
      // Split emails if multiple are provided (comma-separated)
      const emailList = emails.split(',').map(email => email.trim());
      
      // Find clients with matching emails
      const clients = await Client.find({
        ...this.buildNonDeletedClientQuery(),
        clientEmail: { $in: emailList }
      });
      
      return clients;
    } catch (error) {
      throw error;
    }
  }

  async assignClientToUser(assignmentData) {
    try {
      const { 
        userEmail, 
        clientEmail, 
        dateList, 
        startTimeList, 
        endTimeList, 
        breakList, 
        ndisItem, 
        highIntensityList, 
        scheduleWithNdisItems,
        silContext
      } = assignmentData;
      
      // Verify client exists
      const clientExists = await Client.findOne({ 
        ...this.buildNonDeletedClientQuery(),
        clientEmail: clientEmail
      });

      if (!clientExists) {
        throw new Error('Client not found or inactive');
      }
      if (clientExists.isActive === false) {
        throw new Error('Client is inactive');
      }

      // Parse ndisItem if it's a string
      let parsedNdisItem = ndisItem;
      if (typeof ndisItem === 'string') {
        try {
          parsedNdisItem = JSON.parse(ndisItem);
        } catch {
          throw new Error('Invalid NDIS item format');
        }
      }

      // Extract customPricing from ndisItem if it exists
      if (parsedNdisItem && parsedNdisItem.customPricing) {
        delete parsedNdisItem.customPricing;
      }

      // Parse scheduleWithNdisItems if provided
      let parsedScheduleWithNdisItems = [];
      if (scheduleWithNdisItems && Array.isArray(scheduleWithNdisItems)) {
        for (let i = 0; i < scheduleWithNdisItems.length; i++) {
          let scheduleItem = scheduleWithNdisItems[i];
          if (typeof scheduleItem === 'string') {
            try {
              scheduleItem = JSON.parse(scheduleItem);
            } catch {
              throw new Error(`Invalid schedule item format at index ${i}`);
            }
          }
          parsedScheduleWithNdisItems.push(scheduleItem);
        }
      }

      // Update client with NDIS information
      let clientNdisItem = parsedNdisItem;
      if (parsedScheduleWithNdisItems.length > 0 && parsedScheduleWithNdisItems[0].ndisItem) {
        clientNdisItem = parsedScheduleWithNdisItems[0].ndisItem;
      }
      
      if (clientNdisItem) {
        await Client.updateOne(
          { clientEmail: clientEmail },
          { 
            $set: {
              ndisItem: clientNdisItem
            }
          }
        );
      }

      // Get user's organizationId if client doesn't have one
      let organizationId = clientExists.organizationId;
      if (!organizationId) {
        const user = await User.findOne({ 
          email: userEmail,
          isActive: true 
        });

        if (user && user.organizationId) {
          organizationId = user.organizationId;
          
          await Client.updateOne(
            { _id: clientExists._id },
            { 
              $set: {
                organizationId: organizationId,
                updatedAt: new Date()
              }
            }
          );
        }
      }
      
      // Create assignment data. Stored dates stay ISO (YYYY-MM-DD) so Mongo
      // range queries and the Flutter `DateTime.parse` readers keep working;
      // any day-first input is normalised here. DD/MM/YYYY is applied only
      // when the date is shown to a user.
      const scheduleData = dateList.map((date, i) => {
        let scheduleEntry = {
          date: normalizeToIsoDate(date) || date,
          startTime: startTimeList[i],
          endTime: endTimeList[i],
          break: breakList[i],
          highIntensity: highIntensityList[i],
        };
        
        if (parsedScheduleWithNdisItems.length > i && parsedScheduleWithNdisItems[i].ndisItem) {
          scheduleEntry.ndisItem = parsedScheduleWithNdisItems[i].ndisItem;
        } else if (parsedNdisItem) {
          scheduleEntry.ndisItem = parsedNdisItem;
        }
        
        return scheduleEntry;
      });
      
      const newAssignmentData = {
        userEmail: userEmail,
        clientEmail: clientEmail,
        clientId: clientExists._id,
        organizationId: organizationId,
        schedule: scheduleData,
        assignedNdisItemNumber: parsedNdisItem?.itemNumber || (parsedScheduleWithNdisItems.length > 0 ? parsedScheduleWithNdisItems[0].ndisItem?.itemNumber : null),
        isActive: true,
        ...(silContext != null ? { silContext } : {}),
      };

      // Check if assignment already exists
      const existingAssignment = await ClientAssignment.findOne({
        userEmail: userEmail,
        clientEmail: clientEmail,
        isActive: true
      });

      let finalAssignmentId;
      // SIL submissions write the Shift store alongside the ClientAssignment
      // doc; both must land together, so use a transaction when a replica set
      // is available. Non-SIL calls keep the original single-writer path.
      const useSilTx = !!(silContext && silContext.rosterOfCareId && organizationId);
      const session = useSilTx ? await mongoose.startSession() : null;
      const runWrites = async () => {
      if (existingAssignment) {
        // Update existing assignment
        const existingSchedules = existingAssignment.schedule || [];
        const combinedSchedules = [...existingSchedules];
        
        scheduleData.forEach(newSchedule => {
          const conflictingScheduleIndex = combinedSchedules.findIndex(existingSchedule => 
            existingSchedule.date === newSchedule.date &&
            existingSchedule.startTime === newSchedule.startTime &&
            existingSchedule.endTime === newSchedule.endTime
          );
          
          if (conflictingScheduleIndex > -1) {
            combinedSchedules[conflictingScheduleIndex] = newSchedule;
          } else {
            combinedSchedules.push(newSchedule);
          }
        });

        const updateResult = await ClientAssignment.findOneAndUpdate(
          { _id: existingAssignment._id },
          { 
            $set: {
              schedule: combinedSchedules,
              updatedAt: new Date(),
              ...(silContext != null ? { silContext } : {}),
            }
          },
          { new: true, ...(session ? { session } : {}) }
        );
        
        if (!updateResult) {
          throw new Error('Assignment not found for update');
        }
        
        finalAssignmentId = existingAssignment._id;
      } else {
        // Create new assignment
        const insertResult = await ClientAssignment.create(
          newAssignmentData,
          session ? { session } : undefined,
        );
        
        finalAssignmentId = insertResult._id;
      }
      };

      try {
        if (session) {
          await session.withTransaction(async () => {
            await runWrites();
            await this._syncSilShifts(
              {
                organizationId,
                userEmail,
                clientId: clientExists._id,
                scheduleData,
                silContext,
              },
              session,
            );
          });
        } else {
          await runWrites();
        }
      } finally {
        if (session) await session.endSession();
      }

      return {
        success: true,
        message: existingAssignment ? 'Assignment updated successfully' : 'Assignment created successfully',
        assignmentId: finalAssignmentId
      };
    } catch (error) {
      throw error;
    }
  }

  /**
   * Mirror submitted schedule entries into the Shift store that the SIL roster
   * and invoice paths read. Idempotent per (RoC, employee, client, startTime)
   * so re-submitting a pair updates rather than duplicates. Only reached when
   * a silContext was supplied; non-SIL callers never touch this.
   */
  async _syncSilShifts(
    { organizationId, userEmail, clientId, scheduleData, silContext },
    session = null,
  ) {
    const Shift = require('../models/Shift');
    const user = await User.findOne({ email: userEmail, isActive: true })
      .session(session || undefined)
      .lean();
    if (!user) {
      const err = new Error('Employee not found for SIL shift sync.');
      err.statusCode = 422;
      err.code = 'EMPLOYEE_NOT_IN_ORG';
      throw err;
    }
    for (const entry of scheduleData) {
      const [y, m, d] = String(entry.date).split('-').map(Number);
      const [sh, sm] = String(entry.startTime).split(':').map(Number);
      const [eh, em] = String(entry.endTime).split(':').map(Number);
      const start = new Date(Date.UTC(y, m - 1, d, sh || 0, sm || 0));
      let end = new Date(Date.UTC(y, m - 1, d, eh || 0, em || 0));
      if (end <= start) {
        end = new Date(end.getTime() + 24 * 60 * 60 * 1000);
      }
      await Shift.findOneAndUpdate(
        {
          silRosterOfCareId: silContext.rosterOfCareId,
          organizationId,
          employeeId: user._id,
          clientId,
          startTime: start,
        },
        {
          $set: {
            endTime: end,
            highIntensity: entry.highIntensity === true,
            ndisItem: entry.ndisItem || null,
            isActive: true,
          },
          $setOnInsert: {
            organizationId,
            employeeId: user._id,
            clientId,
            silRosterOfCareId: silContext.rosterOfCareId,
          },
        },
        { upsert: true, new: true, session: session || undefined },
      );
    }
  }

  async getUserAssignments(userEmail) {
    try {
      const assignments = await ClientAssignment.aggregate([
        {
          $match: {
            userEmail: userEmail,
            isActive: true
          }
        },
        {
          $lookup: {
            from: "clients",
            localField: "clientEmail",
            foreignField: "clientEmail",
            as: "clientDetails"
          }
        },
        {
          $unwind: "$clientDetails"
        }
      ]);

      if (!assignments.length) {
        return assignments;
      }

      const clientIds = [
        ...new Set(
          assignments
            .map((assignment) => assignment.clientId?.toString?.() || assignment.clientId)
            .filter(Boolean)
        ),
      ];

      const geofences = await GeofenceLocation.find({
        clientId: { $in: clientIds },
        isActive: true,
      })
        .sort({ updatedAt: -1 })
        .lean();

      const geofenceByClientId = new Map();
      for (const geofence of geofences) {
        const key = geofence.clientId?.toString();
        if (!key || geofenceByClientId.has(key)) continue;
        geofenceByClientId.set(key, geofence);
      }

      return assignments.map((assignment) => {
        const clientId = assignment.clientId?.toString?.() || assignment.clientId?.toString();
        const geofence = clientId ? geofenceByClientId.get(clientId) : null;
        const latitude = geofence?.coordinates?.latitude;
        const longitude = geofence?.coordinates?.longitude;

        if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
          return assignment;
        }

        return {
          ...assignment,
          clientLatitude: latitude,
          clientLongitude: longitude,
          clientLocation: {
            lat: latitude,
            lng: longitude,
          },
          geofenceRadius: geofence?.radius,
        };
      });
    } catch (error) {
      throw error;
    }
  }
}

module.exports = new ClientService();
