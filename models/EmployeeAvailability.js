const mongoose = require('mongoose');

const TIME_RE = /^([0-1]?[0-9]|2[0-3]):[0-5][0-9]$/;

const windowSchema = new mongoose.Schema(
  {
    day: { type: Number, required: true, min: 0, max: 6 }, // 0 = Sunday .. 6 = Saturday
    startTime: { type: String, required: true, match: TIME_RE },
    endTime: { type: String, required: true, match: TIME_RE },
  },
  { _id: false }
);

const exceptionSchema = new mongoose.Schema(
  {
    date: { type: String, required: true, trim: true }, // YYYY-MM-DD
    available: { type: Boolean, default: false },
    startTime: { type: String, default: '', match: /^([0-1]?[0-9]|2[0-3]):[0-5][0-9]$|^$/ },
    endTime: { type: String, default: '', match: /^([0-1]?[0-9]|2[0-3]):[0-5][0-9]$|^$/ },
    note: { type: String, default: '', trim: true },
  },
  { _id: false }
);

/**
 * Employee working availability used by Smart Scheduling. A record with no
 * weekly windows means "no window restriction" (existing employees are not
 * blocked); hard blockers (leave, existing shifts, timers) always apply.
 */
const employeeAvailabilitySchema = new mongoose.Schema(
  {
    organizationId: { type: String, required: true, index: true },
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    userEmail: { type: String, trim: true, lowercase: true, default: '' },
    weeklyWindows: { type: [windowSchema], default: [] },
    exceptions: { type: [exceptionSchema], default: [] },
    maxWeeklyHours: { type: Number, default: 38, min: 0, max: 168 },
    updatedBy: { type: String, default: '' },
  },
  {
    timestamps: true,
    collection: 'employeeAvailabilities',
    toJSON: {
      transform: function (doc, ret) {
        ret.id = ret._id.toString();
        delete ret._id;
        delete ret.__v;
        if (ret.userId) ret.userId = ret.userId.toString();
        if (ret.createdAt) ret.createdAt = new Date(ret.createdAt).toISOString();
        if (ret.updatedAt) ret.updatedAt = new Date(ret.updatedAt).toISOString();
        return ret;
      },
    },
  }
);

employeeAvailabilitySchema.index({ organizationId: 1, userId: 1 }, { unique: true });

module.exports = mongoose.model('EmployeeAvailability', employeeAvailabilitySchema);
