const mongoose = require('mongoose');

const checklistItemSchema = new mongoose.Schema(
  {
    id: { type: Number },
    item: { type: String, required: true },
    required: { type: Boolean, default: false },
    completed: { type: Boolean, default: false },
    completedAt: { type: Date, default: null },
    notes: { type: String, default: null },
  },
  { _id: false }
);

const serviceConfirmationSchema = new mongoose.Schema(
  {
    appointmentId: { type: String, required: true, unique: true, index: true, trim: true },
    clientId: { type: String, required: true, trim: true },
    workerId: { type: String, required: true, trim: true },
    signatureId: { type: String, required: true, trim: true },
    rating: { type: Number, min: 1, max: 5, default: null },
    feedback: { type: String, default: null },
    checklist: { type: [checklistItemSchema], default: [] },
    photos: { type: [String], default: [] },
    incidents: { type: [mongoose.Schema.Types.Mixed], default: [] },
    timestamp: { type: Date, default: Date.now },
    status: { type: String, default: 'confirmed' },
    reportUrl: { type: String, default: null },
  },
  { timestamps: true }
);

module.exports = mongoose.model('ServiceConfirmation', serviceConfirmationSchema);
