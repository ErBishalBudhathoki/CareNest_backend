const mongoose = require('mongoose');

const payslipSchema = new mongoose.Schema(
  {
    organizationId: { type: String, required: true, index: true },
    employeeId: { type: String, required: true, index: true },
    employeeEmail: { type: String, required: true, lowercase: true, trim: true, index: true },
    firstName: { type: String, default: '' },
    lastName: { type: String, default: '' },
    employmentType: { type: String, default: '' },
    baseRate: { type: Number, default: 0 },
    payFrequency: {
      type: String,
      enum: ['weekly', 'fortnightly', 'monthly'],
      default: 'fortnightly',
    },
    periodStart: { type: Date, required: true },
    periodEnd: { type: Date, required: true },
    payDate: { type: Date, required: true },
    periodKey: { type: String, required: true, index: true },
    earnings: {
      ordinaryHours: { type: Number, default: 0 },
      ordinaryPay: { type: Number, default: 0 },
      afternoonHours: { type: Number, default: 0 },
      afternoonPay: { type: Number, default: 0 },
      nightHours: { type: Number, default: 0 },
      nightPay: { type: Number, default: 0 },
      saturdayHours: { type: Number, default: 0 },
      saturdayPay: { type: Number, default: 0 },
      sundayHours: { type: Number, default: 0 },
      sundayPay: { type: Number, default: 0 },
      publicHolidayHours: { type: Number, default: 0 },
      publicHolidayPay: { type: Number, default: 0 },
      overtime15Hours: { type: Number, default: 0 },
      overtime15Pay: { type: Number, default: 0 },
      overtime20Hours: { type: Number, default: 0 },
      overtime20Pay: { type: Number, default: 0 },
      weeklyOvertimeHours: { type: Number, default: 0 },
      weeklyOvertimePay: { type: Number, default: 0 },
      totalHours: { type: Number, default: 0 },
      grossPay: { type: Number, default: 0 },
    },
    allowances: {
      meal: { type: Number, default: 0 },
      sleepover: { type: Number, default: 0 },
      firstAid: { type: Number, default: 0 },
      total: { type: Number, default: 0 },
    },
    grossPay: { type: Number, default: 0 },
    paygTax: { type: Number, default: 0 },
    superannuation: { type: Number, default: 0 },
    netPay: { type: Number, default: 0 },
    superFund: { type: String, default: '' },
    superMemberNumber: { type: String, default: '' },
    employer: {
      name: { type: String, default: '' },
      abn: { type: String, default: '' },
    },
    employeeAddress: { type: mongoose.Schema.Types.Mixed, default: null },
    ytd: {
      gross: { type: Number, default: 0 },
      tax: { type: Number, default: 0 },
      super: { type: Number, default: 0 },
    },
    leave: {
      annualTaken: { type: Number, default: 0 },
      personalTaken: { type: Number, default: 0 },
      annualAccrued: { type: Number, default: 0 },
      personalAccrued: { type: Number, default: 0 },
      annualBalance: { type: Number, default: 0 },
      personalBalance: { type: Number, default: 0 },
    },
    anomalies: { type: [String], default: [] },
    status: {
      type: String,
      enum: ['issued', 'superseded'],
      default: 'issued',
      index: true,
    },
    generatedBy: { type: String, default: '' },
    generatedAt: { type: Date, default: Date.now },
    delivery: {
      lastSentAt: { type: Date, default: null },
      lastSentTo: { type: String, default: '' },
      sentCount: { type: Number, default: 0 },
    },
  },
  {
    timestamps: true,
    collection: 'payslips',
    toJSON: {
      transform: function (doc, ret) {
        ret.id = ret._id.toString();
        delete ret._id;
        delete ret.__v;
        return ret;
      },
    },
  },
);

payslipSchema.index(
  { organizationId: 1, employeeId: 1, periodStart: 1, periodEnd: 1 },
  { unique: true, name: 'uniq_payslip_org_employee_period' },
);

module.exports = mongoose.model('Payslip', payslipSchema);
