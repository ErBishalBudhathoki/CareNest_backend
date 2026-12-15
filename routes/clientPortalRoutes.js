const express = require('express');
const router = express.Router();
const clientPortalController = require('../controllers/clientPortalController');
const priceChangeConsentController = require('../controllers/priceChangeConsentController');
const { authenticateUser } = require('../middleware/auth');

router.use(authenticateUser);

// Appointments
router.get('/appointments', clientPortalController.getAppointments);
router.get(
  '/appointments/:assignmentId/:scheduleId',
  clientPortalController.getAppointmentDetail
);
router.post('/appointments/request', clientPortalController.requestAppointment);

// Invoices
router.get('/invoices', clientPortalController.getInvoices);
router.get('/invoices/:id', clientPortalController.getInvoiceDetail);
router.post('/invoices/:id/approve', clientPortalController.approveInvoice);
router.post('/invoices/:id/dispute', clientPortalController.disputeInvoice);
router.post('/invoices/:id/payment-link', clientPortalController.getInvoicePaymentLink);

// Backward-compatible singular aliases
router.get('/appointment/:assignmentId/:scheduleId', clientPortalController.getAppointmentDetail);
router.get('/invoice/:id', clientPortalController.getInvoiceDetail);
router.post('/invoice/:id/approve', clientPortalController.approveInvoice);
router.post('/invoice/:id/dispute', clientPortalController.disputeInvoice);
router.post('/invoice/:id/payment-link', clientPortalController.getInvoicePaymentLink);
router.post('/appointment/request', clientPortalController.requestAppointment);

// Get client dashboard
router.get('/dashboard/:clientId', clientPortalController.getClientDashboard);

// Get worker location
router.get('/worker-location/:appointmentId', clientPortalController.getWorkerLocation);

// Get appointment status
router.get('/appointment-status/:appointmentId', clientPortalController.getAppointmentStatus);

// Send message
router.post('/message', clientPortalController.sendClientMessage);

// Submit feedback
router.post('/feedback', clientPortalController.submitServiceFeedback);
router.get('/feedback-feed', clientPortalController.getFeedbackFeed);

// SIL quote self-signing (client-portal): identity resolved from the
// authenticated account; a client can only ever see/sign their own quotes.
router.get('/sil-quotes', clientPortalController.getMySilQuotes);
router.post(
  '/sil-quotes/:id/sign',
  clientPortalController.signMySilQuote,
);

// SIL service agreements (client-portal): view + sign agreements the
// provider sent for signature. Identity is resolved from the authenticated
// account, so a participant can only ever see/sign their own agreements.
router.get('/sil-agreements', clientPortalController.getMySilAgreements);
router.post(
  '/sil-agreements/:id/sign',
  clientPortalController.signMySilAgreement,
);

// Get service history
router.get('/service-history/:clientId', clientPortalController.getServiceHistory);

// Price-change consents (NDIA participant agreement). Participant identity
// is resolved from the authenticated account's own client profile inside the
// controller/service, so a client can only ever see/answer their own.
router.get('/price-changes', priceChangeConsentController.myPriceChanges);
router.post(
  '/price-changes/:campaignId/respond',
  priceChangeConsentController.respondMyPriceChange
);

module.exports = router;
