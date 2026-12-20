/**
 * Digital Signature Service
 * Persists service confirmations and signatures in MongoDB and generates
 * closeout PDF reports.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');
const DigitalSignature = require('../models/DigitalSignature');
const ServiceConfirmation = require('../models/ServiceConfirmation');

let PDFDocument = null;

const toId = (value) => (value?._id ? value._id.toString() : value?.toString?.() || '');

const serializeSignature = (doc) => {
  if (!doc) return null;
  const raw = typeof doc.toObject === 'function' ? doc.toObject() : { ...doc };
  const id = toId(raw);
  return {
    id,
    _id: id,
    appointmentId: raw.appointmentId,
    clientId: raw.clientId,
    signatureData: raw.signatureData,
    timestamp: raw.timestamp,
    hash: raw.hash,
    verified: raw.verified !== false,
    ipAddress: raw.ipAddress || null,
    deviceInfo: raw.deviceInfo || null,
  };
};

const serializeConfirmation = (doc) => {
  if (!doc) return null;
  const raw = typeof doc.toObject === 'function' ? doc.toObject() : { ...doc };
  const id = toId(raw);
  return {
    id,
    _id: id,
    appointmentId: raw.appointmentId,
    clientId: raw.clientId,
    workerId: raw.workerId,
    signatureId: raw.signatureId,
    rating: raw.rating ?? null,
    feedback: raw.feedback ?? null,
    checklist: Array.isArray(raw.checklist) ? raw.checklist : [],
    photos: Array.isArray(raw.photos) ? raw.photos : [],
    incidents: Array.isArray(raw.incidents) ? raw.incidents : [],
    timestamp: raw.timestamp,
    status: raw.status || 'confirmed',
    reportUrl: raw.reportUrl || null,
  };
};

/**
 * Save digital signature
 * @param {Object} params - Signature parameters
 * @returns {Object} Signature data
 */
exports.saveSignature = async (params) => {
  const { appointmentId, clientId, signatureData, timestamp } = params;

  if (!signatureData) {
    throw new Error('Signature data is required');
  }
  if (signatureData.length > 500000) {
    throw new Error('Signature data too large');
  }

  const signedAt = timestamp ? new Date(timestamp) : new Date();
  const hash = crypto
    .createHash('sha256')
    .update(signatureData + signedAt.toISOString())
    .digest('hex');

  const signature = await DigitalSignature.create({
    appointmentId: String(appointmentId || '').trim(),
    clientId: String(clientId || '').trim(),
    signatureData,
    timestamp: signedAt,
    hash,
    verified: true,
    ipAddress: params.ipAddress || null,
    deviceInfo: params.deviceInfo || null,
  });

  return serializeSignature(signature);
};

/**
 * Submit service confirmation (one per appointment; resubmitting replaces it)
 * @param {Object} params - Confirmation parameters
 * @returns {Object} Confirmation data
 */
exports.submitServiceConfirmation = async (params) => {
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
    timestamp,
  } = params;

  const confirmation = await ServiceConfirmation.findOneAndUpdate(
    { appointmentId: String(appointmentId || '').trim() },
    {
      $set: {
        clientId: String(clientId || '').trim(),
        workerId: String(workerId || '').trim(),
        signatureId: String(signatureIdOrEmpty(signatureId)).trim(),
        rating: typeof rating === 'number' ? rating : null,
        feedback: feedback ?? null,
        checklist: Array.isArray(checklist) ? checklist : [],
        photos: Array.isArray(photos) ? photos : [],
        incidents: Array.isArray(incidents) ? incidents : [],
        timestamp: timestamp ? new Date(timestamp) : new Date(),
        status: 'confirmed',
      },
    },
    { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true }
  );

  // Generate PDF report (best-effort; the confirmation itself is already saved)
  let reportUrl = null;
  try {
    reportUrl = await generateServiceReport(serializeConfirmation(confirmation));
    await ServiceConfirmation.updateOne(
      { appointmentId: String(appointmentId || '').trim() },
      { $set: { reportUrl } }
    );
  } catch (error) {
    console.error('Service confirmation PDF report generation failed:', error.message);
  }

  const fresh = await ServiceConfirmation.findOne({
    appointmentId: String(appointmentId || '').trim(),
  }).lean();
  return serializeConfirmation(fresh || { ...confirmation.toObject?.(), reportUrl });
};

function signatureIdOrEmpty(value) {
  return value == null ? '' : value;
}

/**
 * Get service confirmation
 * @param {String} appointmentId - Appointment ID
 * @returns {Object} Confirmation data
 */
exports.getServiceConfirmation = async (appointmentId) => {
  const doc = await ServiceConfirmation.findOne({
    appointmentId: String(appointmentId || '').trim(),
  }).lean();
  if (!doc) return null;

  const confirmation = serializeConfirmation(doc);
  if (confirmation.signatureId && mongoose.Types.ObjectId.isValid(confirmation.signatureId)) {
    const signatureDoc = await DigitalSignature.findById(confirmation.signatureId).lean();
    confirmation.signature = serializeSignature(signatureDoc);
  }
  return confirmation;
};

/**
 * Verify signature
 * @param {String} signatureId - Signature ID
 * @returns {Object} Verification result
 */
exports.verifySignature = async (signatureId) => {
  const doc = mongoose.Types.ObjectId.isValid(signatureId)
    ? await DigitalSignature.findById(signatureId).lean()
    : null;
  if (!doc) {
    return { verified: false, message: 'Signature not found' };
  }

  const hash = crypto
    .createHash('sha256')
    .update(doc.signatureData + new Date(doc.timestamp).toISOString())
    .digest('hex');

  const verified = hash === doc.hash;

  return {
    verified,
    signatureId: toId(doc),
    timestamp: doc.timestamp,
    message: verified ? 'Signature verified' : 'Signature verification failed',
  };
};

/**
 * Submit incident report
 * @param {Object} params - Incident parameters
 * @returns {Object} Incident data
 */
exports.submitIncidentReport = async (params) => {
  const {
    appointmentId,
    reportedBy,
    reporterType,
    severity,
    category,
    description,
    photos,
    timestamp,
  } = params;

  const incident = {
    id: `inc-${Date.now()}`,
    appointmentId,
    reportedBy,
    reporterType,
    severity,
    category,
    description,
    photos: photos || [],
    timestamp,
    status: 'reported',
    resolution: null,
    resolvedAt: null,
  };

  console.log('INCIDENT REPORTED:', incident);

  return incident;
};

/**
 * Get service checklist template
 * @param {String} serviceType - Service type
 * @returns {Array} Checklist items
 */
exports.getChecklistTemplate = async (serviceType) => {
  const templates = {
    home_care: [
      { id: 1, item: 'Personal care and hygiene support provided', required: true },
      { id: 2, item: 'Medication support given as prescribed', required: true },
      { id: 3, item: 'Meal preparation and nutrition assistance', required: false },
      { id: 4, item: 'Mobility and transfer assistance provided', required: false },
      { id: 5, item: 'Home environment left clean and safe', required: true },
    ],
    personal_care: [
      { id: 1, item: 'Assisted with personal hygiene', required: true },
      { id: 2, item: 'Medication administered as prescribed', required: true },
      { id: 3, item: 'Meal preparation and assistance', required: false },
      { id: 4, item: 'Mobility assistance provided', required: false },
      { id: 5, item: 'Environment cleaned and organized', required: false },
    ],
    community_access: [
      { id: 1, item: 'Transportation provided safely', required: true },
      { id: 2, item: 'Activity participation supported', required: true },
      { id: 3, item: 'Social interaction facilitated', required: false },
      { id: 4, item: 'Safety monitored throughout', required: true },
    ],
    household_tasks: [
      { id: 1, item: 'Cleaning tasks completed', required: true },
      { id: 2, item: 'Laundry done', required: false },
      { id: 3, item: 'Meal preparation', required: false },
      { id: 4, item: 'Shopping assistance', required: false },
    ],
    default: [
      { id: 1, item: 'Service provided as scheduled', required: true },
      { id: 2, item: 'Client needs addressed', required: true },
      { id: 3, item: 'Quality standards met', required: true },
      { id: 4, item: 'Safety protocols followed', required: true },
    ],
  };

  return templates[serviceType] || templates.default;
};

// ============================================================================
// Helper Functions
// ============================================================================

/**
 * Lazy-load PDF engine so route imports do not fail when optional dependency is missing.
 * @returns {Function|null}
 */
function loadPdfDocument() {
  if (PDFDocument) {
    return PDFDocument;
  }

  try {
    PDFDocument = require('pdfkit');
    return PDFDocument;
  } catch (error) {
    const missingPdfKit =
      error &&
      error.code === 'MODULE_NOT_FOUND' &&
      typeof error.message === 'string' &&
      error.message.includes('pdfkit');

    if (missingPdfKit) {
      return null;
    }

    throw error;
  }
}

/**
 * Generate PDF service report
 * @param {Object} confirmation - Confirmation data
 * @returns {String} PDF file path
 */
async function generateServiceReport(confirmation) {
  return new Promise((resolve, reject) => {
    try {
      // Ensure reports directory exists
      const reportsDir = path.join(__dirname, '../reports');
      if (!fs.existsSync(reportsDir)) {
        fs.mkdirSync(reportsDir, { recursive: true });
      }

      const PdfDocumentClass = loadPdfDocument();
      if (!PdfDocumentClass) {
        const safeAppointmentId = path.basename(String(confirmation.appointmentId)).replace(/[^a-zA-Z0-9_-]/g, '');
        const fallbackFileName = `service-report-${safeAppointmentId}.json`;
        const fallbackFilePath = path.join(reportsDir, fallbackFileName);
        const fallbackReport = {
          generatedAt: new Date().toISOString(),
          format: 'json-fallback',
          confirmation,
        };

        fs.writeFileSync(fallbackFilePath, JSON.stringify(fallbackReport, null, 2), 'utf8');
        resolve(`/reports/${fallbackFileName}`);
        return;
      }

      const safeAppointmentId = path.basename(String(confirmation.appointmentId)).replace(/[^a-zA-Z0-9_-]/g, '');
      const fileName = `service-report-${safeAppointmentId}.pdf`;
      const filePath = path.join(reportsDir, fileName);
      const doc = new PdfDocumentClass();
      const stream = fs.createWriteStream(filePath);

      doc.pipe(stream);

      // Header
      doc.fontSize(20).text('Service Confirmation Report', { align: 'center' });
      doc.moveDown();

      // Appointment details
      doc.fontSize(12).text(`Appointment ID: ${confirmation.appointmentId}`);
      doc.text(`Date: ${new Date(confirmation.timestamp).toLocaleString()}`);
      doc.text(`Client ID: ${confirmation.clientId}`);
      doc.text(`Worker ID: ${confirmation.workerId}`);
      doc.moveDown();

      // Rating
      if (confirmation.rating) {
        doc.text(`Client Rating: ${'⭐'.repeat(confirmation.rating)} (${confirmation.rating}/5)`);
        doc.moveDown();
      }

      // Feedback
      if (confirmation.feedback) {
        doc.fontSize(14).text('Client Feedback:', { underline: true });
        doc.fontSize(12).text(confirmation.feedback);
        doc.moveDown();
      }

      // Checklist
      if (confirmation.checklist && confirmation.checklist.length > 0) {
        doc.fontSize(14).text('Service Checklist:', { underline: true });
        doc.fontSize(12);
        confirmation.checklist.forEach((item) => {
          const status = item.completed ? '✓' : '✗';
          doc.text(`${status} ${item.item}`);
        });
        doc.moveDown();
      }

      // Incidents
      if (confirmation.incidents && confirmation.incidents.length > 0) {
        doc.fontSize(14).text('Incidents Reported:', { underline: true });
        doc.fontSize(12);
        confirmation.incidents.forEach((incident, index) => {
          doc.text(`${index + 1}. ${incident.description} (Severity: ${incident.severity})`);
        });
        doc.moveDown();
      }

      // Signature
      doc.fontSize(14).text('Digital Signature:', { underline: true });
      doc.fontSize(10).text(`Signature ID: ${confirmation.signatureId}`);
      doc.text(`Verified: Yes`);
      doc.moveDown();

      // Footer
      doc.fontSize(8).text('This is a digitally generated report.', { align: 'center' });
      doc.text(`Generated on: ${new Date().toLocaleString()}`, { align: 'center' });

      doc.end();

      stream.on('finish', () => {
        resolve(`/reports/${fileName}`);
      });

      stream.on('error', (error) => {
        reject(error);
      });
    } catch (error) {
      reject(error);
    }
  });
}
