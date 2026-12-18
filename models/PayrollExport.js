const mongoose = require('mongoose');

/**
 * A generated payroll export file (CSV) for an organisation and pay period.
 * Listed in the app's Generated Payroll view; the CSV is kept so it can be
 * downloaded or shared again later.
 */
const payrollExportSchema = new mongoose.Schema(
  {
    organizationId: { type: String, required: true, index: true },
    filename: { type: String, required: true },
    format: {
      type: String,
      enum: ['standard', 'quickbooks'],
      default: 'standard',
      index: true,
    },
    periodStart: { type: String, required: true },
    periodEnd: { type: String, required: true },
    payDate: { type: String },
    payFrequency: { type: String },
    summary: { type: mongoose.Schema.Types.Mixed, default: {} },
    totals: { type: mongoose.Schema.Types.Mixed, default: {} },
    csv: { type: String, required: true },
    createdBy: { type: String },
  },
  { timestamps: true, collection: 'payroll_exports' }
);

payrollExportSchema.index({ organizationId: 1, createdAt: -1 });

module.exports = mongoose.model('PayrollExport', payrollExportSchema);
