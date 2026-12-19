const OnboardingService = require('../services/onboardingService');
const { normalizeDocumentType } = require('../utils/onboardingDocumentTypes');
const logger = require('../config/logger');
const catchAsync = require('../utils/catchAsync');
const { ObjectId } = require('mongodb');

class OnboardingController {

    static getStatus = catchAsync(async (req, res) => {
        const { userId, organizationId } = req.user;
        const uid = userId || req.user.id;
        const orgId = organizationId || req.user.organizationId;
        
        const status = await OnboardingService.getOnboardingStatus(uid, orgId);
        
        logger.business('Onboarding Status Retrieved', {
            event: 'onboarding_status_retrieved',
            userId: uid,
            organizationId: orgId,
            status: status?.status,
            timestamp: new Date().toISOString()
        });
        
        res.json({ success: true, data: status });
    });

    static updateStep = catchAsync(async (req, res) => {
        const { userId } = req.user;
        const uid = userId || req.user.id;
        const { stepName } = req.params;
        const stepData = req.body;

        const allowedSteps = ['personalDetails', 'bankDetails', 'taxDetails', 'superannuation'];
        if (!allowedSteps.includes(stepName)) {
            return res.status(400).json({ success: false, code: 'INVALID_STEP', message: 'Invalid step name' });
        }

        const { currentStep, ...data } = stepData;

        const updatedRecord = await OnboardingService.updateStep(uid, stepName, data, currentStep);
        
        logger.business('Onboarding Step Updated', {
            event: 'onboarding_step_updated',
            userId: uid,
            stepName,
            currentStep,
            timestamp: new Date().toISOString()
        });
        
        res.json({ success: true, code: 'STEP_UPDATED', data: updatedRecord });
    });

    static handleFileUpload = catchAsync(async (req, res) => {
        if (!req.file) {
            return res.status(400).json({ success: false, message: 'No file uploaded' });
        }

        let fileUrl;
        if (req.file.location) {
            fileUrl = req.file.location;
        } else {
            const protocol = req.secure ? 'https' : 'http';
            const host = req.get('host');
            fileUrl = `${protocol}://${host}/uploads/${req.file.filename}`;
        }

        res.json({ 
            success: true, 
            data: { 
                url: fileUrl,
                filename: req.file.originalname,
                mimetype: req.file.mimetype
            } 
        });
    });

    static uploadDocument = catchAsync(async (req, res) => {
        const { userId, organizationId } = req.user;
        const uid = userId || req.user.id;
        const orgId = organizationId || req.user.organizationId;
        
        const { type, fileUrl, expiryDate, documentNumber } = req.body;

        if (!type || !fileUrl) {
            return res.status(400).json({ success: false, message: 'Type and File URL are required' });
        }

        const normalizedType = normalizeDocumentType(type);
        if (!normalizedType) {
            return res.status(400).json({ success: false, message: 'Invalid document type' });
        }

        const doc = await OnboardingService.saveDocument({
            userId: uid,
            organizationId: orgId,
            type: normalizedType,
            fileUrl,
            expiryDate: expiryDate ? new Date(expiryDate) : null,
            documentNumber
        });

        res.json({ success: true, data: doc });
    });

    static getDocuments = catchAsync(async (req, res) => {
        const { userId } = req.user;
        const uid = userId || req.user.id;
        
        const docs = await OnboardingService.getUserDocuments(uid);
        res.json({ success: true, data: docs });
    });

    static deleteDocument = catchAsync(async (req, res) => {
        const { userId } = req.user;
        const uid = userId || req.user.id;
        const { docId } = req.params;

        await OnboardingService.deleteDocument(docId, uid);
        res.json({ success: true, message: 'Document deleted successfully' });
    });

    static submitOnboarding = catchAsync(async (req, res) => {
        const { userId, organizationId } = req.user;
        const uid = userId || req.user.id;
        const orgId = organizationId || req.user.organizationId;
        
        const result = await OnboardingService.submitOnboarding(uid);
        
        logger.business('Onboarding Submitted', {
            event: 'onboarding_submitted',
            userId: uid,
            organizationId: orgId,
            timestamp: new Date().toISOString()
        });

        // Signal the Temporal workflow that onboarding is complete (non-blocking).
        const TemporalManager = require('../core/TemporalManager');
        TemporalManager.getClient().then(async (client) => {
            try {
                const handle = client.workflow.getHandle(`employee-onboarding-${uid}`);
                await handle.signal('onboardingCompletedSignal');
                logger.info('[Onboarding] Sent onboardingCompletedSignal', { userId: uid });
            } catch (err) {
                logger.warn('[Onboarding] Could not signal onboardingCompletedSignal (non-fatal)', {
                    userId: uid, error: err.message,
                });
            }
        }).catch(() => {});
        
        res.json({ success: true, code: 'ONBOARDING_SUBMITTED', data: result });
    });

    // --- Admin Endpoints ---

    static getPendingOnboardings = catchAsync(async (req, res) => {
        const { organizationId } = req.user;
        const orgId = organizationId || req.user.organizationId;
        
        if (!orgId) {
            return res.status(400).json({ success: false, message: 'Organization ID not found for user' });
        }

        // if (!ObjectId.isValid(orgId)) { ... } // Org ID in OnboardingRecord is String in our new schema, so no ObjectId check

        const records = await OnboardingService.getPendingOnboardings(orgId);
        res.json({ success: true, data: records });
    });

    static getAdminDocuments = catchAsync(async (req, res) => {
        const { userId } = req.params;
        const docs = await OnboardingService.getUserDocuments(userId);
        res.json({ success: true, data: docs });
    });

    static verifyDocument = catchAsync(async (req, res) => {
        const adminId = req.user.id;
        const { docId } = req.params;
        const { status, reason } = req.body;

        if (!ObjectId.isValid(docId)) {
            return res.status(400).json({ success: false, message: 'Invalid Document ID format' });
        }

        if (!['verified', 'rejected'].includes(status)) {
            return res.status(400).json({ success: false, message: 'Invalid status' });
        }

        const doc = await OnboardingService.verifyDocument(docId, status, reason, adminId);
        res.json({ success: true, data: doc });
    });

    static finalizeOnboarding = catchAsync(async (req, res) => {
        const adminId = req.user.id;
        const { userId } = req.params;

        if (!ObjectId.isValid(userId)) {
            return res.status(400).json({ success: false, code: 'INVALID_USER_ID', message: 'Invalid User ID format' });
        }

        const result = await OnboardingService.finalizeOnboarding(userId, adminId);
        
        logger.business('Onboarding Finalized', {
            event: 'onboarding_finalized',
            userId,
            adminId,
            timestamp: new Date().toISOString()
        });

        // Signal the Temporal workflow that admin has finalized onboarding (non-blocking).
        const TemporalManager = require('../core/TemporalManager');
        TemporalManager.getClient().then(async (client) => {
            try {
                const handle = client.workflow.getHandle(`employee-onboarding-${userId}`);
                await handle.signal('onboardingFinalizedSignal');
                logger.info('[Onboarding] Sent onboardingFinalizedSignal', { userId });
            } catch (err) {
                logger.warn('[Onboarding] Could not signal onboardingFinalizedSignal (non-fatal)', {
                    userId, error: err.message,
                });
            }
        }).catch(() => {});
        
        res.json({ success: true, code: 'ONBOARDING_FINALIZED', data: result });
    });

    static checkProbationStatus = catchAsync(async (req, res) => {
        const result = await OnboardingService.checkProbationPeriods();
        res.json({ success: true, data: result });
    });
    static _adminOrgId(req) {
        return (
            req.headers['x-organization-id'] ||
            req.user?.lastActiveOrganizationId ||
            req.user?.organizationId ||
            null
        );
    }

    static _sanitizeSuperannuationPayload(body = {}) {
        const allowed = [
            'fundType',
            'fundName',
            'fundAbn',
            'usi',
            'memberNumber',
            'employeeName',
            'smsfEsa',
            'smsfBsb',
            'smsfAccountNumber',
            'skipped',
        ];
        const data = {};
        for (const key of allowed) {
            if (body[key] !== undefined) data[key] = body[key];
        }
        return data;
    }

    /**
     * Admin: read an employee's superannuation details (organisation-scoped).
     */
    static getEmployeeSuperannuation = catchAsync(async (req, res) => {
        const orgId = OnboardingController._adminOrgId(req);
        if (!orgId) {
            return res.status(400).json({ success: false, message: 'Organization context is required' });
        }
        const { userId } = req.params;
        const User = require('../models/User');
        const user = await User.findOne({
            _id: userId,
            organizationId: String(orgId),
        }).select('_id email firstName lastName role employmentType').lean();
        if (!user) {
            return res.status(404).json({ success: false, message: 'Employee not found in this organization' });
        }
        // String() matters: OnboardingService.toSafeString returns '' for a
        // raw ObjectId instance, which fails OnboardingRecord's ObjectId cast.
        const record = await OnboardingService.getOnboardingStatus(String(user._id), orgId);
        const superStep = record?.steps?.superannuation || {};
        return res.json({
            success: true,
            data: {
                userId: String(user._id),
                email: user.email || '',
                firstName: user.firstName || '',
                lastName: user.lastName || '',
                role: user.role || '',
                superannuation: superStep,
            },
        });
    });

    /**
     * Admin: update an employee's superannuation details (organisation-scoped).
     */
    static updateEmployeeSuperannuation = catchAsync(async (req, res) => {
        const orgId = OnboardingController._adminOrgId(req);
        if (!orgId) {
            return res.status(400).json({ success: false, message: 'Organization context is required' });
        }
        const { userId } = req.params;
        const User = require('../models/User');
        const user = await User.findOne({
            _id: userId,
            organizationId: String(orgId),
        }).select('_id').lean();
        if (!user) {
            return res.status(404).json({ success: false, message: 'Employee not found in this organization' });
        }
        const data = OnboardingController._sanitizeSuperannuationPayload(req.body || {});
        // Ensure the record exists (org-scoped) before updating the step.
        await OnboardingService.getOnboardingStatus(String(user._id), orgId);
        const updated = await OnboardingService.updateStep(String(user._id), 'superannuation', data);
        logger.business('Employee Superannuation Updated', {
            event: 'employee_superannuation_updated',
            userId: String(user._id),
            organizationId: String(orgId),
            updatedBy: req.user?.email || '',
            timestamp: new Date().toISOString(),
        });
        return res.json({
            success: true,
            code: 'STEP_UPDATED',
            data: { superannuation: updated?.steps?.superannuation || {} },
        });
    });
}

module.exports = OnboardingController;
