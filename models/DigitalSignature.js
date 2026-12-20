const mongoose = require('mongoose');

const digitalSignatureSchema = new mongoose.Schema(
  {
    appointmentId: { type: String, required: true, index: true, trim: true },
    clientId: { type: String, required: true, trim: true },
    signatureData: { type: String, required: true },
    timestamp: { type: Date, default: Date.now },
    hash: { type: String, required: true },
    verified: { type: Boolean, default: true },
    ipAddress: { type: String, default: null },
    deviceInfo: { type: String, default: null },
  },
  { timestamps: true }
);

digitalSignatureSchema.index({ appointmentId: 1, timestamp: -1 });

module.exports = mongoose.model('DigitalSignature', digitalSignatureSchema);
