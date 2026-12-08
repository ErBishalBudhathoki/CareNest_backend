const InvoiceGenerationService = require('../../services/invoiceGenerationService');
const ClientAssignment = require('../../models/ClientAssignment');
const Client = require('../../models/Client');
const auditService = require('../../services/auditService');
const logger = require('../../config/logger');
const catchAsync = require('../../utils/catchAsync');

class InvoiceController {
  /**
   * Generate invoice line items based on clientAssignment data
   * POST /api/invoice/generate-line-items
   */
  generateInvoiceLineItems = catchAsync(async (req, res) => {
    const service = InvoiceGenerationService;
    
    try {
      const {
        userEmail,
        clientEmail,
        startDate,
        endDate,
        includeExpenses = false,
        invoiceType = 'client'
      } = req.body;
      
      // Security Check: IDOR Prevention
      // Ensure the authenticated user is generating invoice for themselves OR has admin role
      const requestingUserEmail = req.user.email;
      const requestingUserRoles = req.user.roles || [];
      
      if (
        userEmail !== requestingUserEmail &&
        !requestingUserRoles.includes('admin') &&
        !requestingUserRoles.includes('superadmin') &&
        !requestingUserRoles.includes('owner')
      ) {
         logger.security('Unauthorized invoice generation attempt (IDOR)', {
            requestingUser: requestingUserEmail,
            targetUser: userEmail,
            ip: req.ip
         });
         return res.status(403).json({
           success: false,
           code: 'FORBIDDEN',
           message: 'You are not authorized to generate invoices for this user.'
         });
      }

      logger.business('Starting invoice line items generation', {
        userEmail,
        clientEmail,
        startDate,
        endDate,
        includeExpenses,
        invoiceType
      });
      
      // Validate input parameters
      const validationErrors = service.validateGenerationParams(userEmail, clientEmail, startDate, endDate);
      if (validationErrors.length > 0) {
        logger.business('Invoice generation validation failed', {
          userEmail,
          clientEmail,
          validationErrors
        });
        return res.status(400).json({
          success: false,
          code: 'VALIDATION_ERROR',
          message: 'Validation failed',
          errors: validationErrors
        });
      }

      // Generate line items using clientAssignment-based extraction
      const targetOrgId = req.body.organizationId || req.user?.organizationId;
      const result = await service.generateInvoiceLineItems(userEmail, clientEmail, startDate, endDate, { organizationId: targetOrgId });
      
      // Get expenses and convert to line items if requested
      let expenses = [];
      let expenseLineItems = [];
      if (includeExpenses) {
        logger.debug('Querying expenses for invoice generation', {
          organizationId: result.metadata.organizationId,
          clientId: result.metadata.clientId,
          startDate,
          endDate,
          assignmentId: result.metadata.assignmentId
        });
        
        expenses = await service.getApprovedExpensesForInvoice(
          result.metadata.organizationId,
          result.metadata.clientId,
          startDate,
          endDate,
          {
            invoiceType,
            submittedBy: userEmail
          }
        );
        
        // Convert expenses to line items and add to main line items array
        const expenseLineItemPromises = expenses.map(expense => service.convertExpenseToLineItem(expense));
        const expenseLineItemResults = await Promise.all(expenseLineItemPromises);
        expenseLineItems = expenseLineItemResults.filter(item => item !== null);
        result.lineItems.push(...expenseLineItems);
      }
      
      // Enhanced validation with integrated price validation (after expenses are merged)
      const validation = await service.validateInvoiceLineItems(result.lineItems, {
        defaultState: req.body.defaultState || 'NSW',
        defaultProviderType: req.body.defaultProviderType || 'standard'
      });
      
      // Create audit log for invoice generation
      await auditService.createAuditLog({
        entityType: auditService.AUDIT_ENTITIES.INVOICE,
        entityId:
          result.metadata.assignmentId ||
          result.metadata.clientId ||
          'no-assignment',
        action: auditService.AUDIT_ACTIONS.CREATE,
        userEmail: userEmail,
        // Zero line items (no matched worked time) leaves lineItems empty;
        // fall back so the audit never 500s the whole generation.
        organizationId:
          result.lineItems[0]?.organizationId ||
          result.metadata.organizationId ||
          targetOrgId,
        metadata: {
          clientEmail,
          startDate,
          endDate,
          itemCount: result.lineItems.length,
          validItems: validation.validItems,
          invalidItems: validation.invalidItems,
          extractionMethod: 'clientAssignment-based',
          ndisCompliant: validation.isValid,
          actionDetail: 'generate_line_items'
        }
      });

      logger.business('Invoice line items generated successfully', {
        userEmail,
        clientEmail,
        itemCount: result.lineItems.length,
        validItems: validation.validItems,
        invalidItems: validation.invalidItems,
        ndisCompliant: validation.isValid
      });

      res.status(200).json({
        success: true,
        code: 'INVOICE_LINE_ITEMS_GENERATED',
        message: 'Invoice line items generated successfully',
        data: {
          ...result,
          expenses: expenses,
          validation,
          summary: {
            totalItems: result.lineItems.length,
            serviceItems: result.lineItems.filter(item => item.type !== 'expense').length,
            expenseItems: expenseLineItems.length,
            validItems: validation.validItems,
            invalidItems: validation.invalidItems,
            totalAmount: result.lineItems.reduce((sum, item) => sum + item.totalPrice, 0),
            serviceAmount: result.lineItems.filter(item => item.type !== 'expense').reduce((sum, item) => sum + item.totalPrice, 0),
            expenseAmount: expenseLineItems.reduce((sum, item) => sum + item.totalPrice, 0),
            generatedAt: new Date().toISOString(),
            method: 'clientAssignment-based',
            ndisCompliant: validation.isValid,
            includeExpenses: includeExpenses
          }
        }
      });

    } catch (error) {
      logger.error('Invoice line items generation failed', {
        error: error.message,
        stack: error.stack,
        assignmentId: req.body.assignmentId,
        userEmail: req.body.userEmail
      });
      
      // Handle specific error types
      if (error.message.includes('No active assignment found')) {
        return res.status(404).json({
          success: false,
          code: 'ASSIGNMENT_NOT_FOUND',
          message: 'No active client assignment found',
          error: error.message
        });
      }
      
      if (error.message.includes('Client not found')) {
        return res.status(404).json({
          success: false,
          code: 'CLIENT_NOT_FOUND',
          message: 'Client not found or inactive',
          error: error.message
        });
      }

      res.status(500).json({
        success: false,
        code: 'INTERNAL_ERROR',
        message: 'Error generating invoice line items',
        error: process.env.NODE_ENV === 'development' ? error.message : 'Internal server error'
      });
    }
  });

  /**
   * Get invoice generation preview
   * GET /api/invoice/preview/:userEmail/:clientEmail
   */
  getInvoicePreview = catchAsync(async (req, res) => {
    const service = InvoiceGenerationService;
    
    try {
      const { userEmail, clientEmail } = req.params;
      const { startDate, endDate } = req.query;
      
      // Security Check: IDOR Prevention
      const requestingUserEmail = req.user.email;
      const requestingUserRoles = req.user.roles || [];
      
      if (
        userEmail !== requestingUserEmail &&
        !requestingUserRoles.includes('admin') &&
        !requestingUserRoles.includes('superadmin') &&
        !requestingUserRoles.includes('owner')
      ) {
         logger.security('Unauthorized invoice preview attempt (IDOR)', {
            requestingUser: requestingUserEmail,
            targetUser: userEmail,
            ip: req.ip
         });
         return res.status(403).json({
           success: false,
           code: 'FORBIDDEN',
           message: 'You are not authorized to view this invoice preview.'
         });
      }

      logger.business('Generating invoice preview', {
        userEmail,
        clientEmail,
        startDate,
        endDate
      });
      
      if (!startDate || !endDate) {
        return res.status(400).json({
          success: false,
          code: 'MISSING_PARAMETERS',
          message: 'startDate and endDate query parameters are required'
        });
      }

      // Validate input parameters
      const validationErrors = service.validateGenerationParams(userEmail, clientEmail, startDate, endDate);
      if (validationErrors.length > 0) {
        return res.status(400).json({
          success: false,
          code: 'VALIDATION_ERROR',
          message: 'Validation failed',
          errors: validationErrors
        });
      }

      // Generate preview without creating audit logs
      // Zero-trust: prefer the middleware-validated organization context;
      // fall back to the raw query/user org only when no context is set.
      // (Org-tenancy guard requires req.organizationContext in any controller
      // that reads req.query.organizationId.)
      const targetOrgId =
        (req.organizationContext && req.organizationContext.organizationId) ||
        req.query.organizationId ||
        req.user?.organizationId;
      const result = await service.generateInvoiceLineItems(userEmail, clientEmail, startDate, endDate, { organizationId: targetOrgId });
      
      // Validate the generated line items for NDIS compliance
      const validation = await service.validateInvoiceLineItems(result.lineItems);
      
      // Calculate totals for preview
      const totals = result.lineItems.reduce((acc, item) => {
        acc.totalAmount += item.totalPrice;
        acc.totalHours += item.hoursWorked || 0;
        acc.totalItems += 1;
        return acc;
      }, { totalAmount: 0, totalHours: 0, totalItems: 0 });

      logger.business('Invoice preview generated successfully', {
        userEmail,
        clientEmail,
        totalItems: totals.totalItems,
        totalAmount: totals.totalAmount,
        ndisCompliant: validation.isValid
      });

      res.status(200).json({
        success: true,
        code: 'INVOICE_PREVIEW_GENERATED',
        message: 'Invoice preview generated successfully',
        data: {
          ...result,
          validation: {
            isValid: validation.isValid,
            errors: validation.errors,
            warnings: validation.warnings,
            summary: {
              totalItems: validation.totalItems,
              validItems: validation.validItems,
              invalidItems: validation.invalidItems
            }
          },
          totals: {
            totalAmount: parseFloat(totals.totalAmount.toFixed(2)),
            totalHours: parseFloat(totals.totalHours.toFixed(2)),
            totalItems: totals.totalItems,
            validItems: validation.validItems,
            invalidItems: validation.invalidItems
          },
          isPreview: true,
          ndisCompliant: validation.isValid
        }
      });

    } catch (error) {
      logger.error('Invoice preview generation failed', {
        error: error.message,
        stack: error.stack,
        assignmentId: req.body.assignmentId,
        userEmail: req.body.userEmail
      });
      
      res.status(500).json({
        success: false,
        code: 'INTERNAL_ERROR',
        message: 'Error generating invoice preview',
        error: process.env.NODE_ENV === 'development' ? error.message : 'Internal server error'
      });
    }
  });

  /**
   * Get available assignments for invoice generation
   * GET /api/invoice/available-assignments/:userEmail
   */
  getAvailableAssignments = catchAsync(async (req, res) => {
    const service = InvoiceGenerationService;
    
    try {
      const { userEmail } = req.params;
      
      // Security Check: IDOR Prevention
      const requestingUserEmail = req.user.email;
      const requestingUserRoles = req.user.roles || [];
      
      if (
        userEmail !== requestingUserEmail &&
        !requestingUserRoles.includes('admin') &&
        !requestingUserRoles.includes('superadmin') &&
        !requestingUserRoles.includes('owner')
      ) {
         logger.security('Unauthorized assignments access attempt (IDOR)', {
            requestingUser: requestingUserEmail,
            targetUser: userEmail,
            ip: req.ip
         });
         return res.status(403).json({
           success: false,
           code: 'FORBIDDEN',
           message: 'You are not authorized to view assignments for this user.'
         });
      }

      logger.business('Retrieving available assignments', {
        userEmail
      });
      
      if (!userEmail) {
        return res.status(400).json({
          success: false,
          code: 'MISSING_PARAMETERS',
          message: 'userEmail parameter is required'
        });
      }

      // Get all active assignments for the user
      const assignments = await ClientAssignment.find({
        userEmail: userEmail,
        isActive: true
      }).lean();

      // Enrich with client details
      const enrichedAssignments = [];
      for (const assignment of assignments) {
        const client = await Client.findOne({
          clientEmail: assignment.clientEmail,
          isActive: true
        }).lean();
        
        if (client) {
          enrichedAssignments.push({
            assignmentId: assignment._id,
            clientEmail: assignment.clientEmail,
            clientName: `${client.clientFirstName} ${client.clientLastName}`,
            organizationId: assignment.organizationId,
            assignedNdisItemNumber: assignment.assignedNdisItemNumber,
            scheduleCount: assignment.schedule ? assignment.schedule.length : 0,
            createdAt: assignment.createdAt,
            hasScheduleData: !!(assignment.schedule && assignment.schedule.length > 0)
          });
        }
      }

      logger.business('Available assignments retrieved successfully', {
        userEmail,
        totalCount: enrichedAssignments.length
      });

      res.status(200).json({
        success: true,
        code: 'ASSIGNMENTS_RETRIEVED',
        message: 'Available assignments retrieved successfully',
        data: {
          assignments: enrichedAssignments,
          totalCount: enrichedAssignments.length
        }
      });

    } catch (error) {
      logger.error('Failed to get available assignments', {
        error: error.message,
        stack: error.stack,
        organizationId: req.params.organizationId,
        userEmail: req.query.userEmail
      });
      
      res.status(500).json({
        success: false,
        code: 'INTERNAL_ERROR',
        message: 'Error retrieving available assignments',
        error: process.env.NODE_ENV === 'development' ? error.message : 'Internal server error'
      });
    }
  });

  /**
   * Validate invoice generation data with enhanced NDIS compliance checking
   * POST /api/invoice/validate-generation-data
   */
  validateInvoiceGenerationData = catchAsync(async (req, res) => {
    const service = InvoiceGenerationService;
    
    try {
      const { userEmail, clientEmail, startDate, endDate, validatePricing = true } = req.body;
      
      logger.business('Validating invoice generation data', {
        userEmail,
        clientEmail,
        startDate,
        endDate,
        validatePricing
      });
      
      // Validate input parameters
      const validationErrors = service.validateGenerationParams(userEmail, clientEmail, startDate, endDate);
      if (validationErrors.length > 0) {
        return res.status(400).json({
          success: false,
          code: 'VALIDATION_ERROR',
          message: 'Validation failed',
          errors: validationErrors
        });
      }

      // Check if assignment exists
      const assignment = await ClientAssignment.findOne({
        userEmail: userEmail,
        clientEmail: clientEmail,
        isActive: true
      }).lean();

      // Check if client exists
      const targetOrgId = req.body.organizationId || req.user?.organizationId;
      const clientQuery = {
        clientEmail: clientEmail,
        isActive: true
      };
      if (targetOrgId) {
        clientQuery.organizationId = targetOrgId;
      }
      const client = await Client.findOne(clientQuery).lean();

      // Check for worked time data
      const workedTimeData = await service.getWorkedTimeData(userEmail, clientEmail, startDate, endDate);
      
      let pricingValidation = null;
      if (validatePricing && assignment && client) {
        try {
          // Generate a preview to validate pricing
          const previewResult = await service.generateInvoiceLineItems(userEmail, clientEmail, startDate, endDate, { organizationId: targetOrgId });
          
          // Enhanced validation with integrated price validation
          pricingValidation = await service.validateInvoiceLineItems(previewResult.lineItems, {
            defaultState: req.body.defaultState || 'NSW',
            defaultProviderType: req.body.defaultProviderType || 'standard'
          });
        } catch (pricingError) {
          logger.warn('Pricing validation failed during invoice validation', {
            error: pricingError.message,
            assignmentId: req.body.assignmentId,
            lineItemCount: req.body.lineItems ? req.body.lineItems.length : 0
          });
          pricingValidation = {
            isValid: false,
            errors: [pricingError.message],
            warnings: [],
            totalItems: 0,
            validItems: 0,
            invalidItems: 0
          };
        }
      }
      
      // Validation results
      const validation = {
        hasAssignment: !!assignment,
        hasClient: !!client,
        hasScheduleData: !!(assignment && assignment.schedule && assignment.schedule.length > 0),
        hasWorkedTimeData: workedTimeData.length > 0,
        hasNdisItem: !!(assignment && assignment.assignedNdisItemNumber),
        dateRangeValid: new Date(startDate) <= new Date(endDate),
        canGenerateInvoice: false,
        pricingValidation: pricingValidation ? {
          isValid: pricingValidation.isValid,
          totalItems: pricingValidation.totalItems,
          validItems: pricingValidation.validItems,
          invalidItems: pricingValidation.invalidItems,
          errorCount: pricingValidation.errors.length,
          warningCount: pricingValidation.warnings.length,
          ndisCompliant: pricingValidation.isValid
        } : null,
        recommendations: []
      };

      // Determine if invoice can be generated
      validation.canGenerateInvoice = validation.hasAssignment && 
                                     validation.hasClient && 
                                     validation.dateRangeValid && 
                                     (validation.hasScheduleData || validation.hasWorkedTimeData) &&
                                     (!pricingValidation || pricingValidation.isValid);

      const warnings = [];
      if (!validation.hasNdisItem) {
        warnings.push('No NDIS item assigned to this client assignment');
      }
      if (!validation.hasScheduleData && !validation.hasWorkedTimeData) {
        warnings.push('No schedule or worked time data found for the specified period');
      }

      // Add recommendations based on validation results
      if (!validation.hasAssignment) {
        validation.recommendations.push({
          type: 'error',
          message: 'No active client assignment found',
          action: 'Create or activate a client assignment for this user-client pair'
        });
      }

      if (!validation.hasClient) {
        validation.recommendations.push({
          type: 'error',
          message: 'Client not found or inactive',
          action: 'Verify client exists and is active in the system'
        });
      }

      if (pricingValidation && !pricingValidation.isValid) {
        validation.recommendations.push({
          type: 'error',
          message: `${pricingValidation.errors.length} pricing issues found`,
          action: 'Review custom pricing and NDIS compliance before generating invoice'
        });
      }

      if (pricingValidation && pricingValidation.warnings.length > 0) {
        validation.recommendations.push({
          type: 'warning',
          message: `${pricingValidation.warnings.length} pricing warnings found`,
          action: 'Review custom pricing compliance'
        });
      }

      logger.business('Invoice generation data validation completed', {
        userEmail,
        clientEmail,
        canGenerateInvoice: validation.canGenerateInvoice,
        hasAssignment: validation.hasAssignment,
        hasClient: validation.hasClient
      });

      res.status(200).json({
        success: true,
        code: 'VALIDATION_COMPLETED',
        message: 'Validation completed',
        data: {
          validation,
          warnings,
          assignmentDetails: assignment ? {
            assignmentId: assignment._id,
            organizationId: assignment.organizationId,
            assignedNdisItemNumber: assignment.assignedNdisItemNumber,
            scheduleCount: assignment.schedule ? assignment.schedule.length : 0
          } : null,
          clientDetails: client ? {
            clientId: client._id,
            clientName: `${client.clientFirstName} ${client.clientLastName}`,
            organizationId: client.organizationId
          } : null
        }
      });

    } catch (error) {
      logger.error('Invoice generation data validation failed', {
        error: error.message,
        stack: error.stack,
        userEmail: req.body.userEmail,
        clientEmail: req.body.clientEmail
      });
      
      res.status(500).json({
        success: false,
        code: 'INTERNAL_ERROR',
        message: 'Error validating invoice generation data',
        error: process.env.NODE_ENV === 'development' ? error.message : 'Internal server error'
      });
    }
  });

  /**
   * Generate bulk invoices for multiple clients with pre-configured pricing
   */
  generateBulkInvoices = catchAsync(async (req, res) => {
    const service = InvoiceGenerationService;
    
    try {
      const {
        organizationId,
        userEmail,
        clients,
        usePreConfiguredPricing = true,
        skipPricePrompts = true,
        includeExpenses = true,
        batchSize = 10,
        allowBlockedItems = false,
        blockedOverrideReason = '',
      } = req.body;
      
      logger.business('Starting bulk invoice generation', {
        organizationId,
        userEmail,
        totalClients: clients?.length,
        usePreConfiguredPricing,
        skipPricePrompts,
        includeExpenses,
        batchSize
      });
      
      // Validate required parameters
      if (!organizationId) {
        return res.status(400).json({
          success: false,
          code: 'MISSING_ORGANIZATION_ID',
          message: 'Organization ID is required'
        });
      }
      
      if (!userEmail) {
        return res.status(400).json({
          success: false,
          code: 'MISSING_USER_EMAIL',
          message: 'User email is required'
        });
      }
      
      if (!clients || !Array.isArray(clients) || clients.length === 0) {
        return res.status(400).json({
          success: false,
          code: 'MISSING_CLIENTS',
          message: 'At least one client is required for bulk generation'
        });
      }
      
      // Create audit log entry for bulk generation start
      await auditService.createAuditLog({
        entityType: auditService.AUDIT_ENTITIES.INVOICE,
        entityId: organizationId,
        action: 'bulk_invoice_generation_started',
        userEmail: userEmail,
        organizationId: organizationId,
        metadata: {
          totalClients: clients.length,
          usePreConfiguredPricing,
          skipPricePrompts,
          includeExpenses,
          batchSize,
          allowBlockedItems,
          blockedOverrideReason: allowBlockedItems ? blockedOverrideReason : null,
        }
      });
      
      // Generate bulk invoices
      const result = await service.generateBulkInvoices({
        organizationId,
        userEmail,
        clients,
        usePreConfiguredPricing,
        skipPricePrompts,
        includeExpenses,
        batchSize,
        allowBlockedItems,
        blockedOverrideReason,
      });
      
      // Create audit log entry for bulk generation completion
      await auditService.createAuditLog({
        entityType: auditService.AUDIT_ENTITIES.INVOICE,
        entityId: organizationId,
        action: 'bulk_invoice_generation_completed',
        userEmail: userEmail,
        organizationId: organizationId,
        metadata: {
          success: result.success,
          totalClients: result.totalClients || 0,
          processedClients: result.processedClients || 0,
          successfulInvoices: result.successfulInvoices?.length || 0,
          failedInvoices: result.failedInvoices?.length || 0,
          totalAmount: result.summary?.totalAmount || 0,
          processingTime: result.summary?.processingTime || 0
        }
      });
      
      if (result.success) {
        logger.business('Bulk invoice generation completed successfully', {
          organizationId,
          userEmail,
          totalClients: result.totalClients,
          processedClients: result.processedClients,
          successfulInvoices: result.successfulInvoices?.length,
          failedInvoices: result.failedInvoices?.length,
          totalAmount: result.summary?.totalAmount
        });
        
        res.status(200).json({
          success: true,
          code: 'BULK_INVOICES_GENERATED',
          message: 'Bulk invoice generation completed successfully',
          data: result
        });
      } else {
        logger.business('Bulk invoice generation failed', {
          organizationId,
          userEmail,
          message: result.message,
          errors: result.errors
        });
        
        res.status(400).json({
          success: false,
          code: 'BULK_GENERATION_FAILED',
          message: result.message || 'Bulk invoice generation failed',
          error: result.error,
          errors: result.errors
        });
      }
      
    } catch (error) {
      logger.error('Bulk invoice generation failed', {
        error: error.message,
        stack: error.stack,
        organizationId: req.body.organizationId,
        userEmail: req.body.userEmail
      });
      
      // Create audit log entry for error
      try {
        await auditService.createAuditLog({
          entityType: auditService.AUDIT_ENTITIES.INVOICE,
          entityId: req.body.organizationId || 'unknown',
          action: 'bulk_invoice_generation_error',
          userEmail: req.body.userEmail || 'unknown',
          organizationId: req.body.organizationId || 'unknown',
          metadata: {
            error: error.message,
            stack: error.stack
          }
        });
      } catch (auditError) {
        logger.error('Failed to create error audit log', {
          error: auditError.message,
          stack: auditError.stack
        });
      }
      
      res.status(500).json({
        success: false,
        code: 'INTERNAL_ERROR',
        message: 'Internal server error during bulk invoice generation',
        error: process.env.NODE_ENV === 'development' ? error.message : 'Internal server error'
      });
    }
  });

  /**
   * Validate existing invoice line items with comprehensive price validation
   * POST /api/invoice/validate-line-items
   */
  validateExistingInvoiceLineItems = catchAsync(async (req, res) => {
    const service = InvoiceGenerationService;
    
    try {
      const { 
        lineItems, 
        defaultState = 'NSW', 
        defaultProviderType = 'standard',
        skipPriceValidation = false 
      } = req.body;
      
      logger.business('Validating existing invoice line items', {
        lineItemCount: lineItems?.length,
        defaultState,
        defaultProviderType,
        skipPriceValidation
      });
      
      // Input validation
      if (!Array.isArray(lineItems) || lineItems.length === 0) {
        return res.status(400).json({
          success: false,
          code: 'MISSING_LINE_ITEMS',
          message: 'Line items array is required and must not be empty'
        });
      }

      // Validate line items with enhanced price validation
      const validation = await service.validateInvoiceLineItems(lineItems, {
        defaultState,
        defaultProviderType,
        skipPriceValidation
      });

      // Create audit log for validation
      await auditService.createAuditLog({
        entityType: auditService.AUDIT_ENTITIES.INVOICE,
        entityId: 'validation_request',
        action: 'validate_line_items',
        userEmail: req.body.userEmail || 'system',
        organizationId:
          lineItems[0]?.organizationId ||
          req.body.organizationId ||
          (req.organizationContext && req.organizationContext.organizationId) ||
          'unknown',
        metadata: {
          itemCount: lineItems.length,
          validItems: validation.validItems,
          invalidItems: validation.invalidItems,
          hasNonCompliantItems: validation.priceValidationSummary?.hasNonCompliantItems || false,
          compliancePercentage: validation.priceValidationSummary?.compliancePercentage || 100
        }
      });

      logger.business('Line items validation completed', {
        totalItems: validation.totalItems,
        validItems: validation.validItems,
        invalidItems: validation.invalidItems,
        isValid: validation.isValid
      });

      res.status(200).json({
        success: true,
        code: 'LINE_ITEMS_VALIDATED',
        message: 'Line items validation completed',
        data: {
          validation,
          summary: {
            totalItems: validation.totalItems,
            validItems: validation.validItems,
            invalidItems: validation.invalidItems,
            errorCount: validation.errors.length,
            warningCount: validation.warnings.length,
            isValid: validation.isValid,
            priceValidation: validation.priceValidationSummary
          }
        }
      });

    } catch (error) {
      logger.error('Existing invoice line items validation failed', {
        error: error.message,
        stack: error.stack,
        lineItemCount: req.body.lineItems ? req.body.lineItems.length : 0
      });
      
      res.status(500).json({
        success: false,
        code: 'INTERNAL_ERROR',
        message: 'Error validating invoice line items',
        error: process.env.NODE_ENV === 'development' ? error.message : 'Internal server error'
      });
    }
  });

  /**
   * Real-time price validation for invoice creation
   * POST /api/invoice/validate-pricing-realtime
   */
  validatePricingRealtime = catchAsync(async (req, res) => {
    const service = InvoiceGenerationService;
    
    try {
      const { 
        lineItems, 
        state = 'NSW', 
        providerType = 'standard' 
      } = req.body;
      
      logger.business('Starting real-time price validation', {
        lineItemCount: lineItems?.length,
        state,
        providerType
      });
      
      // Input validation
      if (!Array.isArray(lineItems) || lineItems.length === 0) {
        return res.status(400).json({
          success: false,
          code: 'MISSING_LINE_ITEMS',
          message: 'Line items array is required and must not be empty'
        });
      }

      // Perform real-time price validation
      const priceValidationResult = await service.validateLineItemPricing(
        lineItems,
        state,
        providerType,
        (req.organizationContext && req.organizationContext.organizationId) ||
          req.body.organizationId ||
          (lineItems[0] && lineItems[0].organizationId) ||
          null
      );

      // Create audit log for real-time validation
      await auditService.createAuditLog({
        entityType: auditService.AUDIT_ENTITIES.INVOICE,
        entityId: 'realtime_validation',
        action: 'validate_pricing_realtime',
        userEmail: req.body.userEmail || 'system',
        organizationId:
          lineItems[0]?.organizationId ||
          (req.organizationContext && req.organizationContext.organizationId) ||
          req.body.organizationId ||
          'unknown',
        metadata: {
          itemCount: lineItems.length,
          validItems: priceValidationResult.summary.validItems,
          invalidItems: priceValidationResult.summary.invalidItems,
          totalInvoiceAmount: priceValidationResult.summary.totalInvoiceAmount,
          totalCompliantAmount: priceValidationResult.summary.totalCompliantAmount,
          compliancePercentage: priceValidationResult.summary.compliancePercentage
        }
      });

      logger.business('Real-time price validation completed', {
        totalItems: priceValidationResult.summary.totalItems,
        validItems: priceValidationResult.summary.validItems,
        invalidItems: priceValidationResult.summary.invalidItems,
        compliancePercentage: priceValidationResult.summary.compliancePercentage
      });

      res.status(200).json({
        success: true,
        code: 'PRICING_VALIDATED',
        message: 'Real-time price validation completed',
        data: priceValidationResult
      });

    } catch (error) {
      logger.error('Real-time price validation failed', {
        error: error.message,
        stack: error.stack,
        lineItemCount: req.body.lineItems ? req.body.lineItems.length : 0
      });
      
      res.status(500).json({
        success: false,
        code: 'INTERNAL_ERROR',
        message: 'Error performing real-time price validation',
        error: process.env.NODE_ENV === 'development' ? error.message : 'Internal server error'
      });
    }
  });

  /**
   * Get comprehensive invoice validation report
   * POST /api/invoice/validation-report
   */
  getInvoiceValidationReport = catchAsync(async (req, res) => {
    const service = InvoiceGenerationService;
    
    try {
      const { 
        userEmail, 
        clientEmail, 
        startDate, 
        endDate,
        defaultState = 'NSW',
        defaultProviderType = 'standard'
      } = req.body;
      
      logger.business('Generating invoice validation report', {
        userEmail,
        clientEmail,
        startDate,
        endDate
      });
      
      // Validate input parameters
      const validationErrors = service.validateGenerationParams(userEmail, clientEmail, startDate, endDate);
      if (validationErrors.length > 0) {
        return res.status(400).json({
          success: false,
          code: 'VALIDATION_ERROR',
          message: 'Validation failed',
          errors: validationErrors
        });
      }

      const targetOrgId = req.body.organizationId || req.user?.organizationId;
      // Generate invoice preview for validation
      const invoiceResult = await service.generateInvoiceLineItems(userEmail, clientEmail, startDate, endDate, { organizationId: targetOrgId });
      
      // Comprehensive validation
      const validation = await service.validateInvoiceLineItems(invoiceResult.lineItems, {
        defaultState,
        defaultProviderType
      });

      // Get assignment and client details for context
      const assignmentQuery = {
        userEmail: userEmail,
        clientEmail: clientEmail,
        isActive: true
      };
      if (targetOrgId) {
        assignmentQuery.organizationId = targetOrgId;
      }
      const assignment = await ClientAssignment.findOne(assignmentQuery).lean();

      const clientQuery = {
        clientEmail: clientEmail,
        isActive: true
      };
      if (targetOrgId) {
        clientQuery.organizationId = targetOrgId;
      }
      const client = await Client.findOne(clientQuery).lean();

      // Create comprehensive report
      const report = {
        invoiceDetails: {
          userEmail,
          clientEmail,
          startDate,
          endDate,
          totalLineItems: invoiceResult.lineItems.length,
          totalAmount: invoiceResult.lineItems.reduce((sum, item) => sum + (item.unitPrice * item.quantity), 0)
        },
        validation: {
          isValid: validation.isValid,
          totalItems: validation.totalItems,
          validItems: validation.validItems,
          invalidItems: validation.invalidItems,
          errorCount: validation.errors.length,
          warningCount: validation.warnings.length,
          errors: validation.errors,
          warnings: validation.warnings
        },
        priceValidation: validation.priceValidationSummary,
        itemValidations: validation.itemValidations,
        assignmentContext: assignment ? {
          assignmentId: assignment._id,
          organizationId: assignment.organizationId,
          assignedNdisItemNumber: assignment.assignedNdisItemNumber
        } : null,
        clientContext: client ? {
          clientId: client._id,
          clientName: `${client.clientFirstName} ${client.clientLastName}`,
          organizationId: client.organizationId
        } : null,
        recommendations: []
      };

      // Add recommendations based on validation results
      if (validation.invalidItems > 0) {
        report.recommendations.push({
          type: 'error',
          message: `${validation.invalidItems} items require attention before invoice generation`,
          action: 'Review and fix validation errors'
        });
      }

      if (validation.priceValidationSummary?.hasNonCompliantItems) {
        report.recommendations.push({
          type: 'warning',
          message: 'Some items exceed NDIS price caps',
          action: 'Review pricing or obtain quotes for non-compliant items'
        });
      }

      if (validation.priceValidationSummary?.compliancePercentage < 95) {
        report.recommendations.push({
          type: 'warning',
          message: `Invoice compliance is ${validation.priceValidationSummary.compliancePercentage}%`,
          action: 'Consider adjusting pricing to improve NDIS compliance'
        });
      }

      // Create audit log for validation report
      await auditService.createAuditLog({
        entityType: auditService.AUDIT_ENTITIES.INVOICE,
        entityId: assignment?._id || 'validation_report',
        action: 'generate_validation_report',
        userEmail: userEmail,
        organizationId: assignment?.organizationId,
        metadata: {
          clientEmail,
          startDate,
          endDate,
          totalItems: report.validation.totalItems,
          validItems: report.validation.validItems,
          invalidItems: report.validation.invalidItems,
          compliancePercentage: validation.priceValidationSummary?.compliancePercentage || 100
        }
      });

      logger.business('Invoice validation report generated successfully', {
        userEmail,
        clientEmail,
        totalItems: report.validation.totalItems,
        validItems: report.validation.validItems,
        invalidItems: report.validation.invalidItems,
        compliancePercentage: validation.priceValidationSummary?.compliancePercentage
      });

      res.status(200).json({
        success: true,
        code: 'VALIDATION_REPORT_GENERATED',
        message: 'Invoice validation report generated',
        data: report
      });

    } catch (error) {
      logger.error('Invoice validation report generation failed', {
        error: error.message,
        stack: error.stack,
        userEmail: req.body.userEmail,
        clientEmail: req.body.clientEmail
      });
      
      res.status(500).json({
        success: false,
        code: 'INTERNAL_ERROR',
        message: 'Error generating validation report',
        error: process.env.NODE_ENV === 'development' ? error.message : 'Internal server error'
      });
    }
  });
}

module.exports = new InvoiceController();
