const express = require('express');
const router = express.Router();

// Import Routes
const activeTimerRoutesV1 = require('./v1/activeTimers');
const auditRoutesV1 = require('./v1/audit');
const pricePromptRoutesV1 = require('./v1/pricePrompt');
const pricingRoutesV1 = require('./v1/pricing');
const invoiceRoutesV1 = require('./v1/invoice');
const organizationRoutesV1 = require('./v1/organization');
// NOTE: metricsRoutes is intentionally not mounted here. Prometheus cannot
// satisfy the App Check gate applied to /api, so it is mounted in app.js before
// that gate and protected by its own scrape token.
const invoiceManagementRoutes = require('./invoiceManagement');
const authRoutes = require('./auth');
const authRoutesV2 = require('./auth_v2');
const authTestRoutes = require('./authTest');
const initRoutes = require('./initRoutes');
const userRoutes = require('./user');
const securityDashboardRoutes = require('./securityDashboard');
const ocrRoutes = require('./ocrRoutes');
const schedulerRoutes = require('./scheduler_routes');
const apiUsageRoutes = require('./apiUsageRoutes');
const analyticsRoutes = require('./analyticsRoutes');
const appointmentRoutes = require('./appointment');
const workerRoutes = require('./workerRoutes');
const complianceRoutes = require('./complianceRoutes');
const multiOrgRoutes = require('./multiOrgRoutes');
const adminInvoiceProfileRoutes = require('./adminInvoiceProfile');
const leaveRoutes = require('./leave');
const requestRoutes = require('./request');
const tripRoutes = require('./tripRoutes');
const payrollRoutes = require('./payrollRoutes');
const timesheetReminderRoutes = require('./timesheetReminderRoutes');
const earningsRoutes = require('./earningsRoutes');
const expenseRoutes = require('./expense');
const recurringExpenseRoutes = require('./recurringExpense');
const expenseReminderRoutes = require('./expenseReminderRoutes');
const onboardingRoutes = require('./onboarding');
const webhookRoutes = require('./webhookRoutes');
const businessRoutes = require('./business');
const clientRoutes = require('./client');
const assignmentRoutes = require('./assignmentRoutes');
const workedTimeRoutes = require('./workedTimeRoutes');
const settingsRoutes = require('./settingsRoutes');
const configRoutes = require('./config');
const clientPortalRoutes = require('./clientPortalRoutes');
const timesheetRoutes = require('./timesheetRoutes');
const paymentRoutes = require('./paymentRoutes');
const billingRoutes = require('./billing/billingRoutes');
const accountingRoutes = require('./accounting.routes');
const aiTimingRoutes = require('./aiTimingRoutes');
const calendarRoutes = require('./calendarRoutes');
const snoozeRoutes = require('./snoozeRoutes');
const voiceRoutes = require('./voiceRoutes');
const teamRoutes = require('./teamRoutes');
const emergencyRoutes = require('./emergencyRoutes');
const bankDetailsRoutes = require('./bankDetails');
const geofenceRoutes = require('./geofenceRoutes');
const holidayRoutes = require('./holidayRoutes');
const supportItemsRoutes = require('./supportItems');
const notesRoutes = require('./notesRoutes');
const noteTemplateRoutes = require('./noteTemplateRoutes');
const silRoutes = require('./silRoutes'); // SIL management (Phase 4)
const autoScheduleRoutes = require('./autoScheduleRoutes'); // Smart Scheduling (draft auto-schedule)
const servicePatternRoutes = require('./servicePatternRoutes'); // Client service expectations
const availabilityRoutes = require('./availabilityRoutes'); // Employee availability
const serviceAgreementRoutes = require('./serviceAgreementRoutes'); // Service agreements (general)
const stakeholderRoutes = require('./stakeholderRoutes'); // Multi-stakeholder CRM (Phase 5)
const ndisClaimRoutes = require('./ndisClaimRoutes'); // NDIS claiming/export (Phase 6)
const notificationRoutes = require('./notificationRoutes');
const filesRoutes = require('./files');
const employeeTrackingRoutes = require('./employeeTracking');
const scheduleRoutes = require('./schedule'); // Import schedule routes
const jwtKeyRotationRoutes = require('./jwtKeyRotation'); // JWT Key Rotation admin routes
const integrationRoutes = require('./integrations'); // Integration routes
const dashboardRoutes = require('./dashboardRoutes'); // Dashboard routes
const bulkActionsRoutes = require('./bulkActionsRoutes'); // Bulk actions routes
const schedulingRoutes = require('./schedulingRoutes'); // Scheduling routes (Phase 2)
const invoiceAIRoutes = require('./invoiceAIRoutes'); // Invoice AI routes (Phase 2)
const complianceAutomationRoutes = require('./complianceAutomationRoutes'); // Compliance automation (Phase 3)
const smartExpenseRoutes = require('./smartExpenseRoutes'); // Smart expenses (Phase 3)
const offlineSyncRoutes = require('./offlineSyncRoutes'); // Offline sync (Phase 3)
const clientPortalEnhancedRoutes = require('./clientPortalRoutes'); // Client portal (Phase 4)
const advancedPayrollRoutes = require('./advancedPayrollRoutes'); // Advanced payroll (Phase 4)
const payrollAdjustmentRoutes = require('./payrollAdjustmentRoutes'); // Org-scoped pay adjustments + cost-model benchmarks (audit-trailed)
const priceChangeConsentRoutes = require('./priceChangeConsentRoutes'); // Org-scoped price-change consent tracking (NDIA participant agreement)
const communicationHubRoutes = require('./communicationHubRoutes'); // Communication hub (Phase 4)
const realtimePortalRoutes = require('./realtimePortalRoutes'); // Realtime portal (Phase 7)
const firebaseAuthRoutes = require('./firebaseAuth'); // Firebase authentication
const workforceOptimizationRoutes = require('./workforceOptimizationRoutes'); // Workforce optimization (Phase 8)
const financialIntelligenceRoutes = require('./financialIntelligenceRoutes'); // Financial intelligence (Phase 10)
const careIntelligenceRoutes = require('./careIntelligenceRoutes'); // Care intelligence
const invoicingEmailLegacyRoutes = require('./invoicingEmailLegacyRoutes'); // Legacy invoicing email endpoints
const trainingComplianceRoutes = require('./trainingComplianceRoutes'); // Training & compliance hub routes
const documentRoutes = require('./documentRoutes'); // Unified document email delivery

// Mount Routes

// V1 Modular Routes
router.use('/active-timers', activeTimerRoutesV1);
router.use('/audit', auditRoutesV1);
router.use('/invoice', pricePromptRoutesV1); // Note: mounted under /invoice
router.use('/pricing', pricingRoutesV1);
router.use('/invoice', invoiceRoutesV1); // Note: also mounted under /invoice, express merges them
router.use('/organization', organizationRoutesV1);
router.use('/organisation', organizationRoutesV1);

// Core Feature Routes
router.use('/webhooks', webhookRoutes);
// Metrics are mounted directly on the app in app.js, before the security gate,
// so Prometheus can reach them. See routes/metrics.js for why.
router.use('/', invoiceManagementRoutes);
router.use('/auth', authRoutes);
router.use('/auth/v2', authRoutesV2);
router.use('/auth-test', authTestRoutes);
router.use('/', initRoutes);
router.use('/user', userRoutes);
router.use('/security', securityDashboardRoutes);
router.use('/ocr', ocrRoutes);
router.use('/scheduler', schedulerRoutes);
router.use('/analytics', apiUsageRoutes);
router.use('/analytics', analyticsRoutes);
router.use('/', appointmentRoutes);
router.use('/worker', workerRoutes);
router.use('/compliance', complianceRoutes);
router.use('/multiorg', multiOrgRoutes);
router.use('/admin-invoice-profile', adminInvoiceProfileRoutes);
router.use('/leave', leaveRoutes);
router.use('/requests', requestRoutes);
router.use('/trips', tripRoutes);
router.use('/documents', documentRoutes);
router.use('/payroll', payrollRoutes);
router.use('/reminders', timesheetReminderRoutes);
router.use('/earnings', earningsRoutes);
router.use('/expenses', expenseRoutes);
router.use('/', recurringExpenseRoutes);
router.use('/reminders', expenseReminderRoutes); // Merges with timesheetReminderRoutes
router.use('/onboarding', onboardingRoutes);
router.use('/', businessRoutes);
router.use('/', clientRoutes);
router.use('/assignments', assignmentRoutes);
router.use('/worked-time', workedTimeRoutes);
router.use('/settings', settingsRoutes);
router.use('/config', configRoutes);
router.use('/client-portal', clientPortalRoutes);
router.use('/timesheets', timesheetRoutes);
router.use('/payments', paymentRoutes);
router.use('/billing', billingRoutes);
router.use('/accounting', accountingRoutes);
router.use('/ai-timing', aiTimingRoutes);
router.use('/calendar', calendarRoutes);
router.use('/snooze', snoozeRoutes);
router.use('/voice', voiceRoutes);
router.use('/teams', teamRoutes);
router.use('/emergency', emergencyRoutes);
router.use('/bank-details', bankDetailsRoutes);
router.use('/geofence', geofenceRoutes);
router.use('/holidays', holidayRoutes);
router.use('/support-items', supportItemsRoutes);
router.use('/notes/templates', noteTemplateRoutes); // Progress-note templates (Phase 2) — before /notes
router.use('/notes', notesRoutes);
router.use('/sil', silRoutes); // SIL management (Phase 4)
router.use('/auto-schedule', autoScheduleRoutes); // Smart Scheduling
router.use('/service-patterns', servicePatternRoutes); // Client service expectations
router.use('/availability', availabilityRoutes); // Employee availability
router.use('/service-agreements', serviceAgreementRoutes); // Service agreements (general)
router.use('/stakeholders', stakeholderRoutes); // Multi-stakeholder CRM (Phase 5)
router.use('/ndis-claims', ndisClaimRoutes); // NDIS claiming/export (Phase 6)
router.use('/notifications', notificationRoutes);
router.use('/files', filesRoutes);
router.use('/employee-tracking', employeeTrackingRoutes);
router.use('/schedule', scheduleRoutes); // Mount schedule routes
router.use('/admin/jwt-keys', jwtKeyRotationRoutes); // JWT Key Rotation admin API
router.use('/integrations', integrationRoutes); // Integration API
router.use('/dashboard', dashboardRoutes); // Dashboard API
router.use('/bulk', bulkActionsRoutes); // Bulk actions API
router.use('/scheduling', schedulingRoutes); // Scheduling API (Phase 2)
router.use('/invoice-ai', invoiceAIRoutes); // Invoice AI API (Phase 2)
router.use('/compliance', complianceAutomationRoutes); // Compliance automation API (Phase 3)
router.use('/expenses', smartExpenseRoutes); // Smart expenses API (Phase 3)
router.use('/offline', offlineSyncRoutes); // Offline sync API (Phase 3)
router.use('/client-portal-enhanced', clientPortalEnhancedRoutes); // Client portal API (Phase 4)
router.use('/payroll-advanced', advancedPayrollRoutes); // Advanced payroll API (Phase 4)
router.use('/payroll-adjustments', payrollAdjustmentRoutes); // Org-scoped bulk pay adjustments + NDIA cost-model benchmarks
router.use('/price-change-consents', priceChangeConsentRoutes); // Org-scoped price-change consent tracking
router.use('/communication-hub', communicationHubRoutes); // Communication hub API (Phase 4)
router.use('/realtime-portal', realtimePortalRoutes); // Realtime portal API (Phase 7)
router.use('/firebase-auth', firebaseAuthRoutes); // Firebase authentication API
router.use('/workforce', workforceOptimizationRoutes); // Workforce optimization API (Phase 8)
router.use('/financial-intelligence', financialIntelligenceRoutes); // Financial intelligence API (Phase 10)
router.use('/care-intelligence', careIntelligenceRoutes); // Care intelligence API
router.use('/training-compliance', trainingComplianceRoutes); // Training & certification API
router.use('/', invoicingEmailLegacyRoutes); // Legacy invoicing email compatibility API
// router.use('/upload', uploadRoutes); // TODO: Add uploadRoutes import if needed

module.exports = router;
