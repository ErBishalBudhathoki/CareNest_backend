/**
 * Expense Service
 * Business logic for expense management operations
 */

const mongoose = require('mongoose');
const Expense = require('../models/Expense');
const User = require('../models/User');
const { createAuditLog, AUDIT_ACTIONS, AUDIT_ENTITIES } = require('./auditService');
const logger = require('../config/logger');

/**
 * Create a new expense record
 */
async function createExpense(expenseData) {
  try {
    const {
      organizationId,
      clientId,
      expenseDate,
      amount,
      description,
      category,
      subcategory,
      supportItemNumber,
      supportItemName,
      receiptUrl,
      receiptMetadata,
      receiptFiles,
      receiptPhotos,
      fileDescription,
      photoDescription,
      isReimbursable = true,
      requiresApproval = false,
      userEmail,
      notes,
      isRecurring = false,
      recurringFrequency = null,
      recurringTemplateId = null
    } = expenseData;

    // Validation
    if (!organizationId || !expenseDate || !amount || !description || !category || !userEmail) {
      throw new Error('Missing required fields: organizationId, expenseDate, amount, description, category, userEmail');
    }

    if (amount <= 0) {
      throw new Error('Amount must be greater than 0');
    }

    // Verify user belongs to organization
    const { toSafeString } = require('../utils/security');
    const user = await User.findOne({
      email: toSafeString(userEmail),
      organizationId: toSafeString(organizationId)
    });

    if (!user) {
      throw new Error('User not authorized for this organization');
    }

    // Create expense document
    const expenseDoc = {
      organizationId,
      clientId: clientId || null,
      expenseDate: new Date(expenseDate),
      amount: parseFloat(amount),
      description,
      category,
      subcategory: subcategory || null,
      supportItemNumber: supportItemNumber || null,
      supportItemName: supportItemName || null,
      receiptUrl: receiptUrl || null,
      receiptMetadata: receiptMetadata || null,
      receiptFiles: receiptFiles || null,
      receiptPhotos: receiptPhotos || null,
      fileDescription: fileDescription || null,
      photoDescription: photoDescription || null,
      isReimbursable,
      requiresApproval,
      approvalStatus: requiresApproval ? 'pending' : 'approved',
      submittedBy: userEmail,
      submittedAt: new Date(),
      createdBy: userEmail,
      updatedBy: userEmail,
      isActive: true,
      status: 'submitted',
      version: 1,
      notes: notes || null,
      isRecurring: Boolean(isRecurring),
      recurringFrequency: recurringFrequency || null,
      recurringTemplateId: recurringTemplateId || null,
      auditTrail: [{
        action: 'created',
        performedBy: userEmail,
        timestamp: new Date(),
        changes: 'Initial expense record creation',
        reason: 'New expense submission'
      }]
    };

    const newExpense = await Expense.create(expenseDoc);

    // Create audit log for expense creation
    try {
      await createAuditLog({
        action: AUDIT_ACTIONS.CREATE,
        entityType: AUDIT_ENTITIES.EXPENSE,
        entityId: newExpense._id.toString(),
        userEmail,
        organizationId,
        newValues: newExpense.toObject(),
        reason: 'New expense record created',
        metadata: {
          category,
          subcategory,
          amount,
          isReimbursable,
          requiresApproval
        }
      });
    } catch (auditError) {
      logger.error('Audit log creation failed for expense', {
        error: auditError.message,
        stack: auditError.stack,
        expenseId: newExpense._id.toString(),
        organizationId,
        userEmail
      });
    }

    return {
      statusCode: 201,
      message: 'Expense created successfully',
      data: {
        expenseId: newExpense._id,
        expense: newExpense
      }
    };

  } catch (error) {
    logger.error('Expense creation failed', {
      error: error.message,
      stack: error.stack,
      organizationId: expenseData.organizationId,
      userEmail: expenseData.userEmail,
      amount: expenseData.amount
    });
    throw error;
  }
}

/**
 * Get expense categories
 */
async function getExpenseCategories() {
  try {
    // Define standard expense categories
    const categories = {
      'travel': {
        name: 'Travel',
        subcategories: ['Transportation', 'Accommodation', 'Meals', 'Parking', 'Tolls']
      },
      'supplies': {
        name: 'Supplies',
        subcategories: ['Office Supplies', 'Medical Supplies', 'Equipment', 'Materials']
      },
      'professional_services': {
        name: 'Professional Services',
        subcategories: ['Consulting', 'Training', 'Legal', 'Accounting', 'IT Services']
      },
      'client_support': {
        name: 'Client Support',
        subcategories: ['Direct Support', 'Therapy', 'Equipment', 'Modifications']
      },
      'administration': {
        name: 'Administration',
        subcategories: ['Communications', 'Utilities', 'Insurance', 'Licenses']
      },
      'other': {
        name: 'Other',
        subcategories: ['Miscellaneous']
      }
    };

    return {
      statusCode: 200,
      data: categories
    };

  } catch (error) {
    logger.error('Expense categories retrieval failed', {
      error: error.message,
      stack: error.stack
    });
    throw error;
  }
}

/**
 * Get expenses for an organization with filtering and pagination
 */
async function getOrganizationExpenses(organizationId, options = {}) {
  try {
    const { 
      clientId,
      category,
      subcategory,
      status,
      approvalStatus,
      isReimbursable,
      hasReceipt,
      submittedBy,
      startDate,
      endDate,
      minAmount,
      maxAmount,
      page = 1,
      limit = 50,
      search,
      sortBy = 'expenseDate',
      sortOrder = 'desc'
    } = options;

    // Build query
    const { toSafeString } = require('../utils/security');
    const query = { 
      organizationId: toSafeString(organizationId), 
      isActive: true 
    };
    
    if (clientId) {
      query.clientId = toSafeString(clientId);
    }
    
    if (category) {
      query.category = toSafeString(category);
    }
    
    if (subcategory) {
      query.subcategory = toSafeString(subcategory);
    }
    
    if (status) {
      query.status = toSafeString(status);
    }
    
    if (approvalStatus) {
      query.approvalStatus = toSafeString(approvalStatus);
    }
    
    if (isReimbursable !== undefined) {
      query.isReimbursable = isReimbursable === 'true' || isReimbursable === true;
    }
    
    if (submittedBy) {
      query.submittedBy = toSafeString(submittedBy);
    }

    if (hasReceipt === 'true' || hasReceipt === true) {
      query.$and = query.$and || [];
      query.$and.push({
        $or: [
          { receiptUrl: { $nin: [null, ''] } },
          { receiptFiles: { $exists: true, $ne: null, $not: { $size: 0 } } },
          { receiptPhotos: { $exists: true, $ne: null, $not: { $size: 0 } } }
        ]
      });
    } else if (hasReceipt === 'false' || hasReceipt === false) {
      query.$and = query.$and || [];
      query.$and.push({
        $and: [
          { $or: [{ receiptUrl: { $in: [null, ''] } }, { receiptUrl: { $exists: false } }] },
          { $or: [{ receiptFiles: { $exists: false } }, { receiptFiles: null }, { receiptFiles: { $size: 0 } }] },
          { $or: [{ receiptPhotos: { $exists: false } }, { receiptPhotos: null }, { receiptPhotos: { $size: 0 } }] }
        ]
      });
    }
    
    // Date range filter
    if (startDate || endDate) {
      query.expenseDate = {};
      if (startDate) {
        query.expenseDate.$gte = new Date(startDate);
      }
      if (endDate) {
        query.expenseDate.$lte = new Date(endDate);
      }
    }
    
    // Amount range filter
    if (minAmount || maxAmount) {
      query.amount = {};
      if (minAmount) {
        query.amount.$gte = parseFloat(minAmount);
      }
      if (maxAmount) {
        query.amount.$lte = parseFloat(maxAmount);
      }
    }
    
    if (search) {
      const escapedSearch = toSafeString(search).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      query.$or = [
        { description: { $regex: escapedSearch, $options: 'i' } },
        { supportItemName: { $regex: escapedSearch, $options: 'i' } },
        { supportItemNumber: { $regex: escapedSearch, $options: 'i' } },
        { notes: { $regex: escapedSearch, $options: 'i' } }
      ];
    }

    // Calculate pagination
    const skip = (parseInt(page) - 1) * parseInt(limit);
    
    // Build sort object
    const sort = {};
    sort[sortBy] = sortOrder === 'desc' ? -1 : 1;
    
    // Get total count
    const totalCount = await Expense.countDocuments(query);
    
    // Get expense records
    const expenses = await Expense.find(query)
      .sort(sort)
      .skip(skip)
      .limit(parseInt(limit));

    // Calculate summary statistics
    const summaryPipeline = [
      { $match: query },
      {
        $group: {
          _id: null,
          totalAmount: { $sum: '$amount' },
          averageAmount: { $avg: '$amount' },
          reimbursableAmount: {
            $sum: {
              $cond: [{ $eq: ['$isReimbursable', true] }, '$amount', 0]
            }
          },
          pendingApprovalAmount: {
            $sum: {
              $cond: [{ $eq: ['$approvalStatus', 'pending'] }, '$amount', 0]
            }
          },
          approvedAmount: {
            $sum: {
              $cond: [{ $eq: ['$approvalStatus', 'approved'] }, '$amount', 0]
            }
          },
          rejectedAmount: {
            $sum: {
              $cond: [{ $eq: ['$approvalStatus', 'rejected'] }, '$amount', 0]
            }
          },
          totalCount: { $sum: 1 },
          pendingCount: {
            $sum: { $cond: [{ $eq: ['$approvalStatus', 'pending'] }, 1, 0] }
          },
          approvedCount: {
            $sum: { $cond: [{ $eq: ['$approvalStatus', 'approved'] }, 1, 0] }
          },
          rejectedCount: {
            $sum: { $cond: [{ $eq: ['$approvalStatus', 'rejected'] }, 1, 0] }
          },
          withReceiptsCount: {
            $sum: {
              $cond: [
                {
                  $or: [
                    { $and: [{ $ne: ['$receiptUrl', null] }, { $ne: ['$receiptUrl', ''] }] },
                    { $and: [{ $isArray: '$receiptFiles' }, { $gt: [{ $size: { $ifNull: ['$receiptFiles', []] } }, 0] }] },
                    { $and: [{ $isArray: '$receiptPhotos' }, { $gt: [{ $size: { $ifNull: ['$receiptPhotos', []] } }, 0] }] }
                  ]
                },
                1,
                0
              ]
            }
          }
        }
      }
    ];
    
    const summaryResult = await Expense.aggregate(summaryPipeline);
    const summary = summaryResult[0] || {
      totalAmount: 0,
      averageAmount: 0,
      reimbursableAmount: 0,
      pendingApprovalAmount: 0,
      approvedAmount: 0,
      rejectedAmount: 0,
      totalCount: 0,
      pendingCount: 0,
      approvedCount: 0,
      rejectedCount: 0,
      withReceiptsCount: 0
    };
    delete summary._id;
    summary.missingReceiptsCount = Math.max(0, (summary.totalCount || 0) - (summary.withReceiptsCount || 0));

    return {
      statusCode: 200,
      data: expenses,
      summary: summary,
      pagination: {
        currentPage: parseInt(page),
        totalPages: Math.ceil(totalCount / parseInt(limit)),
        totalRecords: totalCount,
        hasNext: skip + expenses.length < totalCount,
        hasPrev: parseInt(page) > 1
      }
    };

  } catch (error) {
    logger.error('Organization expenses retrieval failed', {
      error: error.message,
      stack: error.stack,
      organizationId,
      filters: options
    });
    throw error;
  }
}

/**
 * Get expense by ID
 */
async function getExpenseById(expenseId) {
  try {
    if (!mongoose.Types.ObjectId.isValid(expenseId)) {
      throw new Error('Invalid expense ID format');
    }

    const expense = await Expense.findById(expenseId);

    if (!expense) {
      throw new Error('Expense record not found');
    }

    return {
      statusCode: 200,
      data: expense
    };

  } catch (error) {
    logger.error('Expense retrieval by ID failed', {
      error: error.message,
      stack: error.stack,
      expenseId
    });
    throw error;
  }
}

/**
 * Update existing expense record
 */
async function updateExpense(expenseId, updateData) {
  try {
    const {
      expenseDate,
      amount,
      description,
      category,
      subcategory,
      supportItemNumber,
      supportItemName,
      receiptUrl,
      receiptMetadata,
      receiptFiles,
      receiptPhotos,
      fileDescription,
      photoDescription,
      isReimbursable,
      requiresApproval,
      notes,
      userEmail,
      updateReason
    } = updateData;

    if (!mongoose.Types.ObjectId.isValid(expenseId)) {
      throw new Error('Invalid expense ID format');
    }

    if (!userEmail) {
      throw new Error('userEmail is required');
    }

    const { toSafeString } = require('../utils/security');
    const safeExpenseId = toSafeString(expenseId);
    const safeUserEmail = toSafeString(userEmail);

    // Get existing record
    const existingRecord = await Expense.findById(safeExpenseId);

    if (!existingRecord) {
      throw new Error('Expense record not found');
    }

    // Verify user belongs to organization
    const user = await User.findOne({
      email: safeUserEmail,
      organizationId: existingRecord.organizationId
    });

    if (!user) {
      throw new Error('User not authorized for this organization');
    }

    // Check if expense can be updated (not if already approved and processed)
    if (existingRecord.status === 'processed') {
      throw new Error('Cannot update processed expense');
    }

    // Build update object
    const updateDoc = {
      updatedBy: userEmail,
      updatedAt: new Date(),
      version: (existingRecord.version || 0) + 1
    };

    // Track changes for audit trail
    const changes = [];
    
    if (expenseDate && new Date(expenseDate).getTime() !== new Date(existingRecord.expenseDate).getTime()) {
      updateDoc.expenseDate = new Date(expenseDate);
      changes.push(`expenseDate: ${existingRecord.expenseDate} → ${new Date(expenseDate)}`);
    }
    
    if (amount !== undefined && parseFloat(amount) !== existingRecord.amount) {
      updateDoc.amount = parseFloat(amount);
      changes.push(`amount: ${existingRecord.amount} → ${amount}`);
    }
    
    if (description && description !== existingRecord.description) {
      updateDoc.description = description;
      changes.push(`description updated`);
    }
    
    if (category && category !== existingRecord.category) {
      updateDoc.category = category;
      changes.push(`category: ${existingRecord.category} → ${category}`);
    }
    
    if (subcategory !== undefined && subcategory !== existingRecord.subcategory) {
      updateDoc.subcategory = subcategory;
      changes.push(`subcategory: ${existingRecord.subcategory} → ${subcategory}`);
    }
    
    if (supportItemNumber !== undefined && supportItemNumber !== existingRecord.supportItemNumber) {
      updateDoc.supportItemNumber = supportItemNumber;
      changes.push(`supportItemNumber: ${existingRecord.supportItemNumber} → ${supportItemNumber}`);
    }
    
    if (supportItemName !== undefined && supportItemName !== existingRecord.supportItemName) {
      updateDoc.supportItemName = supportItemName;
      changes.push(`supportItemName updated`);
    }
    
    if (receiptUrl !== undefined && receiptUrl !== existingRecord.receiptUrl) {
      updateDoc.receiptUrl = receiptUrl;
      changes.push(`receiptUrl updated`);
    }
    
    if (receiptMetadata !== undefined) {
      updateDoc.receiptMetadata = receiptMetadata;
      changes.push(`receiptMetadata updated`);
    }
    
    if (receiptFiles !== undefined) {
      updateDoc.receiptFiles = receiptFiles;
      changes.push(`receiptFiles updated`);
    }
    
    if (receiptPhotos !== undefined) {
      updateDoc.receiptPhotos = receiptPhotos;
      changes.push(`receiptPhotos updated`);
    }
    
    if (fileDescription !== undefined) {
      updateDoc.fileDescription = fileDescription;
      changes.push(`fileDescription updated`);
    }
    
    if (photoDescription !== undefined) {
      updateDoc.photoDescription = photoDescription;
      changes.push(`photoDescription updated`);
    }
    
    if (isReimbursable !== undefined && isReimbursable !== existingRecord.isReimbursable) {
      updateDoc.isReimbursable = isReimbursable;
      changes.push(`isReimbursable: ${existingRecord.isReimbursable} → ${isReimbursable}`);
    }
    
    if (requiresApproval !== undefined && requiresApproval !== existingRecord.requiresApproval) {
      updateDoc.requiresApproval = requiresApproval;
      // If approval requirement changes, update approval status
      if (requiresApproval && existingRecord.approvalStatus === 'approved') {
        updateDoc.approvalStatus = 'pending';
        changes.push(`approvalStatus: approved → pending (due to approval requirement change)`);
      }
      changes.push(`requiresApproval: ${existingRecord.requiresApproval} → ${requiresApproval}`);
    }
    
    if (notes !== undefined && notes !== existingRecord.notes) {
      updateDoc.notes = notes;
      changes.push(`notes updated`);
    }

    // Add audit trail entry
    const auditEntry = {
      action: 'updated',
      performedBy: userEmail,
      timestamp: new Date(),
      changes: changes.join(', '),
      reason: updateReason || 'No reason provided'
    };

    const updatedExpense = await Expense.findByIdAndUpdate(
      expenseId,
      { 
        $set: updateDoc,
        $push: { auditTrail: auditEntry }
      },
      { new: true }
    );

    // Create audit log for expense update
    try {
      await createAuditLog({
        action: AUDIT_ACTIONS.UPDATE,
        entityType: AUDIT_ENTITIES.EXPENSE,
        entityId: expenseId,
        userEmail,
        organizationId: existingRecord.organizationId,
        oldValues: existingRecord.toObject(),
        newValues: updatedExpense.toObject(),
        reason: updateReason || 'Expense record updated',
        metadata: {
          changesCount: changes.length,
          changes: changes
        }
      });
    } catch (auditError) {
      logger.error('Audit log creation failed for expense update', {
        error: auditError.message,
        stack: auditError.stack,
        expenseId,
        organizationId: existingRecord.organizationId,
        userEmail
      });
    }

    return {
      statusCode: 200,
      message: 'Expense record updated successfully',
      changesCount: changes.length,
      approvalRequired: updateDoc.requiresApproval,
      data: {
        expense: updatedExpense
      }
    };

  } catch (error) {
    logger.error('Expense update failed', {
      error: error.message,
      stack: error.stack,
      expenseId,
      userEmail: updateData.userEmail
    });
    throw error;
  }
}

/**
 * Delete expense record (soft delete)
 */
async function deleteExpense(expenseId, userEmail, deleteReason) {
  try {
    if (!mongoose.Types.ObjectId.isValid(expenseId)) {
      throw new Error('Invalid expense ID format');
    }

    if (!userEmail) {
      throw new Error('userEmail is required');
    }

    const { toSafeString } = require('../utils/security');
    const safeExpenseId = toSafeString(expenseId);
    const safeUserEmail = toSafeString(userEmail);

    // Get existing record
    const existingRecord = await Expense.findById(safeExpenseId);

    if (!existingRecord) {
      throw new Error('Expense record not found');
    }

    // Verify user belongs to organization
    const user = await User.findOne({
      email: safeUserEmail,
      organizationId: existingRecord.organizationId
    });

    if (!user) {
      throw new Error('User not authorized for this organization');
    }

    // Check if expense can be deleted
    if (existingRecord.status === 'processed') {
      throw new Error('Cannot delete processed expense');
    }

    // Soft delete by setting isActive to false
    const auditEntry = {
      action: 'deleted',
      performedBy: userEmail,
      timestamp: new Date(),
      changes: 'Expense record deactivated',
      reason: deleteReason || 'No reason provided'
    };

    await Expense.findByIdAndUpdate(
      expenseId,
      {
        $set: {
          isActive: false,
          status: 'cancelled',
          deletedBy: userEmail,
          deletedAt: new Date(),
          updatedBy: userEmail,
          updatedAt: new Date(),
          version: (existingRecord.version || 0) + 1
        },
        $push: {
          auditTrail: auditEntry
        }
      }
    );

    return {
      statusCode: 200,
      message: 'Expense record deleted successfully'
    };

  } catch (error) {
    logger.error('Expense deletion failed', {
      error: error.message,
      stack: error.stack,
      expenseId,
      userEmail
    });
    throw error;
  }
}

/**
 * Update approval status for expense record
 */
async function updateExpenseApproval(expenseId, approvalData) {
  try {
    const { approvalStatus, userEmail, approvalNotes } = approvalData;

    if (!mongoose.Types.ObjectId.isValid(expenseId)) {
      throw new Error('Invalid expense ID format');
    }

    if (!approvalStatus || !userEmail) {
      throw new Error('approvalStatus and userEmail are required');
    }

    const { toSafeString } = require('../utils/security');
    const safeExpenseId = toSafeString(expenseId);
    const safeUserEmail = toSafeString(userEmail);
    const safeApprovalStatus = toSafeString(approvalStatus);

    if (!['pending', 'approved', 'rejected'].includes(safeApprovalStatus)) {
      throw new Error('approvalStatus must be pending, approved, or rejected');
    }

    // Get existing record
    const existingRecord = await Expense.findById(safeExpenseId);

    if (!existingRecord) {
      throw new Error('Expense record not found');
    }

    // Verify user belongs to organization
    const user = await User.findOne({
      email: safeUserEmail,
      organizationId: existingRecord.organizationId
    });

    if (!user) {
      throw new Error('User not authorized for this organization');
    }

    // Add audit trail entry
    const auditEntry = {
      action: 'approval_updated',
      performedBy: userEmail,
      timestamp: new Date(),
      changes: `approvalStatus: ${existingRecord.approvalStatus} → ${approvalStatus}`,
      reason: approvalNotes || 'No notes provided'
    };

    const updateDoc = {
      approvalStatus: approvalStatus,
      approvedBy: approvalStatus === 'approved' ? userEmail : existingRecord.approvedBy,
      approvedAt: approvalStatus === 'approved' ? new Date() : existingRecord.approvedAt,
      rejectedBy: approvalStatus === 'rejected' ? userEmail : existingRecord.rejectedBy,
      rejectedAt: approvalStatus === 'rejected' ? new Date() : existingRecord.rejectedAt,
      approvalNotes: approvalNotes,
      status: approvalStatus === 'approved' ? 'approved' : (approvalStatus === 'rejected' ? 'rejected' : existingRecord.status),
      updatedBy: userEmail,
      updatedAt: new Date(),
      version: (existingRecord.version || 0) + 1
    };

    await Expense.findByIdAndUpdate(
      expenseId,
      {
        $set: updateDoc,
        $push: {
          auditTrail: auditEntry
        }
      }
    );

    return {
      statusCode: 200,
      message: `Expense ${approvalStatus} successfully`,
      approvalStatus: approvalStatus
    };

  } catch (error) {
    logger.error('Expense approval update failed', {
      error: error.message,
      stack: error.stack,
      expenseId,
      approvalStatus: approvalData.approvalStatus,
      userEmail: approvalData.userEmail
    });
    throw error;
  }
}

/**
 * Bulk import expense records
 */
async function bulkImportExpenses(importData) {
  try {
    const { organizationId, expenses, userEmail, importNotes } = importData;

    if (!organizationId || !expenses || !Array.isArray(expenses) || !userEmail) {
      throw new Error('organizationId, expenses array, and userEmail are required');
    }

    // Verify user belongs to organization
    const user = await User.findOne({
      email: userEmail,
      organizationId: organizationId
    });

    if (!user) {
      throw new Error('User not authorized for this organization');
    }

    const results = {
      successful: 0,
      failed: 0,
      errors: []
    };

    const expenseDocs = [];
    
    for (let i = 0; i < expenses.length; i++) {
      const expense = expenses[i];
      
      try {
        // Validate required fields
        if (!expense.expenseDate || !expense.amount || !expense.description || !expense.category) {
          results.failed++;
          results.errors.push({
            row: i + 1,
            error: 'Missing required fields: expenseDate, amount, description, category'
          });
          continue;
        }

        if (expense.amount <= 0) {
          results.failed++;
          results.errors.push({
            row: i + 1,
            error: 'Amount must be greater than 0'
          });
          continue;
        }

        const expenseDoc = {
          organizationId,
          clientId: expense.clientId || null,
          expenseDate: new Date(expense.expenseDate),
          amount: parseFloat(expense.amount),
          description: expense.description,
          category: expense.category,
          subcategory: expense.subcategory || null,
          supportItemNumber: expense.supportItemNumber || null,
          supportItemName: expense.supportItemName || null,
          receiptUrl: expense.receiptUrl || null,
          receiptMetadata: expense.receiptMetadata || null,
          isReimbursable: expense.isReimbursable !== undefined ? expense.isReimbursable : true,
          requiresApproval: expense.requiresApproval || false,
          approvalStatus: expense.requiresApproval ? 'pending' : 'approved',
          submittedBy: userEmail,
          submittedAt: new Date(),
          createdBy: userEmail,
          createdAt: new Date(),
          updatedBy: userEmail,
          updatedAt: new Date(),
          isActive: true,
          status: 'submitted',
          version: 1,
          notes: expense.notes || null,
          auditTrail: [{
            action: 'bulk_imported',
            performedBy: userEmail,
            timestamp: new Date(),
            changes: 'Bulk import',
            reason: importNotes || 'Bulk import operation'
          }]
        };

        expenseDocs.push(expenseDoc);
        results.successful++;
        
      } catch (error) {
        results.failed++;
        results.errors.push({
          row: i + 1,
          error: error.message
        });
      }
    }

    // Execute bulk insert
    if (expenseDocs.length > 0) {
      await Expense.insertMany(expenseDocs, { ordered: false });
    }

    return {
      statusCode: 200,
      message: 'Bulk import completed',
      results: results
    };

  } catch (error) {
    logger.error('Bulk expense import failed', {
      error: error.message,
      stack: error.stack,
      organizationId: importData.organizationId,
      userEmail: importData.userEmail,
      expenseCount: importData.expenses?.length
    });
    throw error;
  }
}

/**
 * Dashboard analytics for expense management.
 *
 * Role scoping is enforced by the caller through `options.submittedBy`
 * (employees only see their own expenses; admins omit it for org-wide data).
 * `options.includePeople` controls whether top submitters / client allocation
 * are returned (admin only).
 */
async function getExpenseAnalytics(organizationId, options = {}) {
  const {
    startDate,
    endDate,
    submittedBy,
    category,
    trendMonths = 6,
    includePeople = true
  } = options;

  const { toSafeString } = require('../utils/security');
  const orgId = toSafeString(organizationId);
  const baseQuery = { organizationId: orgId, isActive: true };
  if (submittedBy) baseQuery.submittedBy = toSafeString(submittedBy);

  const periodQuery = { ...baseQuery };
  if (startDate || endDate) {
    periodQuery.expenseDate = {};
    if (startDate) periodQuery.expenseDate.$gte = new Date(startDate);
    if (endDate) periodQuery.expenseDate.$lte = new Date(endDate);
  }
  if (category) periodQuery.category = toSafeString(category);

  const hasReceiptExpr = {
    $or: [
      { $and: [{ $ne: ['$receiptUrl', null] }, { $ne: ['$receiptUrl', ''] }] },
      { $and: [{ $isArray: '$receiptFiles' }, { $gt: [{ $size: { $ifNull: ['$receiptFiles', []] } }, 0] }] },
      { $and: [{ $isArray: '$receiptPhotos' }, { $gt: [{ $size: { $ifNull: ['$receiptPhotos', []] } }, 0] }] }
    ]
  };

  const [summaryRows, categoryRows, submitterRows, clientRows, oldestPending] = await Promise.all([
    Expense.aggregate([
      { $match: periodQuery },
      {
        $group: {
          _id: null,
          totalAmount: { $sum: '$amount' },
          averageAmount: { $avg: '$amount' },
          reimbursableAmount: { $sum: { $cond: [{ $eq: ['$isReimbursable', true] }, '$amount', 0] } },
          approvedAmount: { $sum: { $cond: [{ $eq: ['$approvalStatus', 'approved'] }, '$amount', 0] } },
          pendingAmount: { $sum: { $cond: [{ $eq: ['$approvalStatus', 'pending'] }, '$amount', 0] } },
          rejectedAmount: { $sum: { $cond: [{ $eq: ['$approvalStatus', 'rejected'] }, '$amount', 0] } },
          totalCount: { $sum: 1 },
          approvedCount: { $sum: { $cond: [{ $eq: ['$approvalStatus', 'approved'] }, 1, 0] } },
          pendingCount: { $sum: { $cond: [{ $eq: ['$approvalStatus', 'pending'] }, 1, 0] } },
          rejectedCount: { $sum: { $cond: [{ $eq: ['$approvalStatus', 'rejected'] }, 1, 0] } },
          withReceiptsCount: { $sum: { $cond: [hasReceiptExpr, 1, 0] } },
          recurringCount: { $sum: { $cond: [{ $eq: ['$isRecurring', true] }, 1, 0] } }
        }
      }
    ]),
    Expense.aggregate([
      { $match: periodQuery },
      { $group: { _id: '$category', amount: { $sum: '$amount' }, count: { $sum: 1 } } },
      { $sort: { amount: -1 } }
    ]),
    includePeople
      ? Expense.aggregate([
          { $match: periodQuery },
          { $group: { _id: '$submittedBy', amount: { $sum: '$amount' }, count: { $sum: 1 } } },
          { $sort: { amount: -1 } },
          { $limit: 5 }
        ])
      : Promise.resolve([]),
    includePeople
      ? Expense.aggregate([
          { $match: { ...periodQuery, clientId: { $nin: [null, ''] } } },
          { $group: { _id: '$clientId', amount: { $sum: '$amount' }, count: { $sum: 1 } } },
          { $sort: { amount: -1 } },
          { $limit: 5 }
        ])
      : Promise.resolve([]),
    Expense.findOne({ ...periodQuery, approvalStatus: 'pending' })
      .sort({ expenseDate: 1, createdAt: 1 })
      .select('description amount submittedBy expenseDate createdAt category')
      .lean()
  ]);

  const summary = summaryRows[0] || {
    totalAmount: 0, averageAmount: 0, reimbursableAmount: 0,
    approvedAmount: 0, pendingAmount: 0, rejectedAmount: 0,
    totalCount: 0, approvedCount: 0, pendingCount: 0, rejectedCount: 0,
    withReceiptsCount: 0, recurringCount: 0
  };
  delete summary._id;
  summary.missingReceiptsCount = Math.max(0, (summary.totalCount || 0) - (summary.withReceiptsCount || 0));

  // Monthly trend for the last N months ending at the period end (or now).
  const months = Math.max(1, Math.min(24, parseInt(trendMonths, 10) || 6));
  const end = endDate ? new Date(endDate) : new Date();
  const trendStart = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth() - (months - 1), 1));
  const trendRows = await Expense.aggregate([
    { $match: { ...baseQuery, expenseDate: { $gte: trendStart } } },
    {
      $group: {
        _id: { $dateToString: { format: '%Y-%m', date: '$expenseDate' } },
        amount: { $sum: '$amount' },
        count: { $sum: 1 }
      }
    },
    { $sort: { _id: 1 } }
  ]);
  const trendByMonth = new Map(trendRows.map((r) => [r._id, r]));
  const trend = [];
  for (let i = 0; i < months; i += 1) {
    const d = new Date(Date.UTC(trendStart.getUTCFullYear(), trendStart.getUTCMonth() + i, 1));
    const key = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
    const row = trendByMonth.get(key);
    trend.push({ month: key, amount: row ? row.amount : 0, count: row ? row.count : 0 });
  }

  // Resolve client names for the client allocation breakdown.
  let clients = [];
  if (clientRows.length > 0) {
    const Client = require('../models/Client');
    const ids = clientRows.map((c) => c._id).filter((id) => mongoose.Types.ObjectId.isValid(id));
    const docs = ids.length
      ? await Client.find({ _id: { $in: ids } })
          .select('clientFirstName clientLastName clientEmail')
          .lean()
      : [];
    const nameById = new Map(
      docs.map((c) => [
        c._id.toString(),
        `${c.clientFirstName || ''} ${c.clientLastName || ''}`.trim() || c.clientEmail || 'Client'
      ])
    );
    clients = clientRows.map((c) => ({
      clientId: c._id,
      clientName: nameById.get(String(c._id)) || 'Unknown client',
      amount: c.amount,
      count: c.count
    }));
  }

  // Recurring templates overview.
  let recurring = { active: 0, paused: 0, monthlyAmount: 0, nextRunDate: null };
  try {
    const RecurringExpense = require('../models/RecurringExpense');
    const templates = await RecurringExpense.find({ organizationId: orgId }).lean();
    const factor = { daily: 30, weekly: 52 / 12, biweekly: 26 / 12, monthly: 1, quarterly: 1 / 3, yearly: 1 / 12 };
    const scoped = submittedBy
      ? templates.filter((t) => String(t.submittedBy || '').toLowerCase() === String(submittedBy).toLowerCase())
      : templates;
    recurring.active = scoped.filter((t) => t.status === 'active').length;
    recurring.paused = scoped.filter((t) => t.status === 'paused').length;
    recurring.monthlyAmount = scoped
      .filter((t) => t.status === 'active')
      .reduce((sum, t) => sum + (Number(t.amount) || 0) * (factor[t.frequency] || 1), 0);
    const nextDates = scoped
      .filter((t) => t.status === 'active' && t.nextRunDate)
      .map((t) => new Date(t.nextRunDate).getTime());
    recurring.nextRunDate = nextDates.length ? new Date(Math.min(...nextDates)).toISOString() : null;
  } catch (e) {
    logger.warn('Recurring expense overview failed', { error: e.message, organizationId: orgId });
  }

  return {
    statusCode: 200,
    success: true,
    data: {
      period: {
        startDate: startDate || null,
        endDate: endDate || null
      },
      scope: submittedBy ? 'self' : 'organization',
      summary,
      categories: categoryRows.map((r) => ({ category: r._id || 'Other', amount: r.amount, count: r.count })),
      trend,
      topSubmitters: submitterRows.map((r) => ({ email: r._id || 'unknown', amount: r.amount, count: r.count })),
      clients,
      approvals: {
        pendingCount: summary.pendingCount,
        pendingAmount: summary.pendingAmount,
        oldestPending: oldestPending
          ? {
              id: oldestPending._id.toString(),
              description: oldestPending.description,
              amount: oldestPending.amount,
              submittedBy: oldestPending.submittedBy,
              category: oldestPending.category,
              expenseDate: oldestPending.expenseDate,
              createdAt: oldestPending.createdAt
            }
          : null
      },
      recurring
    }
  };
}

/**
 * Export the filtered expense list as CSV (JSON-wrapped so the app can save
 * and share the file). Role scoping uses `options.submittedBy` like the list.
 */
async function exportExpensesCsv(organizationId, options = {}) {
  const { submittedBy, category, status, approvalStatus, startDate, endDate, search, hasReceipt } = options;
  const { toSafeString } = require('../utils/security');
  const query = { organizationId: toSafeString(organizationId), isActive: true };
  if (submittedBy) query.submittedBy = toSafeString(submittedBy);
  if (category) query.category = toSafeString(category);
  if (status) query.status = toSafeString(status);
  if (approvalStatus) query.approvalStatus = toSafeString(approvalStatus);
  if (startDate || endDate) {
    query.expenseDate = {};
    if (startDate) query.expenseDate.$gte = new Date(startDate);
    if (endDate) query.expenseDate.$lte = new Date(endDate);
  }
  if (search) {
    const escaped = toSafeString(search).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    query.$or = [
      { description: { $regex: escaped, $options: 'i' } },
      { supportItemName: { $regex: escaped, $options: 'i' } },
      { notes: { $regex: escaped, $options: 'i' } }
    ];
  }
  if (hasReceipt === 'true' || hasReceipt === true) {
    query.$and = query.$and || [];
    query.$and.push({
      $or: [
        { receiptUrl: { $nin: [null, ''] } },
        { receiptFiles: { $exists: true, $ne: null, $not: { $size: 0 } } }
      ]
    });
  }

  const expenses = await Expense.find(query).sort({ expenseDate: -1 }).limit(5000).lean();
  const Client = require('../models/Client');
  const clientIds = [...new Set(expenses.map((e) => e.clientId).filter((id) => id && mongoose.Types.ObjectId.isValid(id)))];
  const clientDocs = clientIds.length
    ? await Client.find({ _id: { $in: clientIds } }).select('clientFirstName clientLastName clientEmail').lean()
    : [];
  const clientName = new Map(
    clientDocs.map((c) => [
      c._id.toString(),
      `${c.clientFirstName || ''} ${c.clientLastName || ''}`.trim() || c.clientEmail || ''
    ])
  );

  const esc = (v) => {
    const str = v === null || v === undefined ? '' : String(v);
    return /[",\n\r]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str;
  };
  const header = [
    'Date', 'Description', 'Category', 'Subcategory', 'Support Item Number', 'Support Item Name',
    'Client', 'Amount (AUD)', 'Status', 'Reimbursable', 'Recurring', 'Submitted By', 'Approved By',
    'Receipt Attached', 'Notes'
  ];
  const lines = [header.join(',')];
  for (const e of expenses) {
    const hasReceipt = Boolean(
      (e.receiptUrl && String(e.receiptUrl).trim()) ||
      (Array.isArray(e.receiptFiles) && e.receiptFiles.length) ||
      (Array.isArray(e.receiptPhotos) && e.receiptPhotos.length)
    );
    lines.push([
      e.expenseDate ? new Date(e.expenseDate).toISOString().slice(0, 10) : '',
      e.description, e.category, e.subcategory, e.supportItemNumber, e.supportItemName,
      e.clientId ? clientName.get(String(e.clientId)) || '' : '',
      Number(e.amount || 0).toFixed(2), e.approvalStatus, e.isReimbursable ? 'Yes' : 'No',
      e.isRecurring ? 'Yes' : 'No', e.submittedBy, e.approvedBy || '', hasReceipt ? 'Yes' : 'No',
      e.notes || ''
    ].map(esc).join(','));
  }
  const stamp = new Date().toISOString().slice(0, 10);
  return {
    statusCode: 200,
    success: true,
    filename: `expenses-${stamp}.csv`,
    contentType: 'text/csv',
    rowCount: expenses.length,
    csv: lines.join('\n')
  };
}

module.exports = {
  createExpense,
  getExpenseCategories,
  getOrganizationExpenses,
  getExpenseAnalytics,
  exportExpensesCsv,
  getExpenseById,
  updateExpense,
  deleteExpense,
  updateExpenseApproval,
  bulkImportExpenses
};

