const mongoose = require('mongoose');
const EmployeeAvailability = require('../models/EmployeeAvailability');
const User = require('../models/User');

const TIME_RE = /^([0-1]?[0-9]|2[0-3]):[0-5][0-9]$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const httpError = (statusCode, message) => {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
};

const normalizeTime = (value) => {
  const raw = String(value || '').trim();
  const m = raw.match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return '';
  return `${String(Number(m[1])).padStart(2, '0')}:${m[2]}`;
};

const toMinutes = (time) => {
  const [h, m] = String(time || '0:0').split(':').map(Number);
  return (Number(h) || 0) * 60 + (Number(m) || 0);
};

const weekdayOfDateKey = (dateKey) => {
  const [y, m, d] = String(dateKey).split('-').map(Number);
  if (!y || !m || !d) return null;
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0=Sun..6=Sat
};

const sanitizeAvailabilityInput = (input = {}) => {
  const windows = Array.isArray(input.weeklyWindows) ? input.weeklyWindows : [];
  const weeklyWindows = [];
  for (const raw of windows) {
    const day = Number(raw?.day);
    const startTime = normalizeTime(raw?.startTime);
    const endTime = normalizeTime(raw?.endTime);
    if (!Number.isInteger(day) || day < 0 || day > 6) {
      throw httpError(400, 'Window day must be 0 (Sunday) to 6 (Saturday)');
    }
    if (!TIME_RE.test(startTime) || !TIME_RE.test(endTime)) {
      throw httpError(400, 'Window start and end time must be HH:MM');
    }
    if (startTime === endTime) throw httpError(400, 'Window start and end time cannot be the same');
    weeklyWindows.push({ day, startTime, endTime });
  }
  const exceptions = Array.isArray(input.exceptions) ? input.exceptions : [];
  const normalizedExceptions = [];
  for (const raw of exceptions) {
    const date = String(raw?.date || '').trim();
    if (!DATE_RE.test(date)) throw httpError(400, 'Exception date must be YYYY-MM-DD');
    const available = raw?.available === true;
    const startTime = normalizeTime(raw?.startTime);
    const endTime = normalizeTime(raw?.endTime);
    if (available && ((startTime && !TIME_RE.test(startTime)) || (endTime && !TIME_RE.test(endTime)))) {
      throw httpError(400, 'Exception times must be HH:MM');
    }
    normalizedExceptions.push({
      date,
      available,
      startTime: available ? startTime : '',
      endTime: available ? endTime : '',
      note: String(raw?.note || '').trim().slice(0, 200),
    });
  }
  const maxRaw = Number(input.maxWeeklyHours);
  const maxWeeklyHours = Number.isFinite(maxRaw)
    ? Math.min(Math.max(maxRaw, 0), 168)
    : 38;
  return { weeklyWindows, exceptions: normalizedExceptions, maxWeeklyHours };
};

const windowCovers = (day, startMin, endMin, windows) => {
  return windows.some((w) => {
    if (Number(w.day) !== day) return false;
    const ws = toMinutes(w.startTime);
    let we = toMinutes(w.endTime);
    if (we <= ws) we += 24 * 60;
    // Window on this day (possibly wrapping past midnight).
    if (startMin >= ws && endMin <= we) return true;
    // Window from the previous day extending into this day.
    return startMin >= ws - 24 * 60 && endMin <= we - 24 * 60;
  });
};

/**
 * Whether a slot (start/end minutes from midnight of `dateKey`, Sydney wall
 * clock; endMin may exceed 1440 for overnight) fits the employee's availability.
 */
const slotWithinAvailability = (availability, dateKey, startMin, endMin) => {
  if (!availability) return true;
  const exceptions = Array.isArray(availability.exceptions) ? availability.exceptions : [];
  const exception = exceptions.find((e) => e.date === dateKey);
  if (exception) {
    if (!exception.available) return false;
    if (exception.startTime && exception.endTime) {
      const es = toMinutes(exception.startTime);
      let ee = toMinutes(exception.endTime);
      if (ee <= es) ee += 24 * 60;
      return startMin >= es && endMin <= ee;
    }
    return true;
  }

  const windows = Array.isArray(availability.weeklyWindows) ? availability.weeklyWindows : [];
  if (windows.length === 0) return true;

  const day = weekdayOfDateKey(dateKey);
  if (day == null) return true;

  return windowCovers(day, startMin, endMin, windows);
};

class AvailabilityService {
  async getForUser(organizationId, userId) {
    const orgId = String(organizationId);
    const record = await EmployeeAvailability.findOne({ organizationId: orgId, userId }).lean();
    if (record) return record;
    const user = await User.findById(userId).select('_id email firstName lastName').lean();
    return {
      organizationId: orgId,
      userId,
      userEmail: user?.email || '',
      weeklyWindows: [],
      exceptions: [],
      maxWeeklyHours: 38,
      hasRecord: false,
    };
  }

  async upsert(organizationId, userId, data, actor = '') {
    const orgId = String(organizationId);
    if (!mongoose.Types.ObjectId.isValid(String(userId))) throw httpError(400, 'Invalid userId');
    const user = await User.findById(userId).select('_id email organizationId').lean();
    if (!user) throw httpError(404, 'Employee not found');
    const sanitized = sanitizeAvailabilityInput(data);
    const record = await EmployeeAvailability.findOneAndUpdate(
      { organizationId: orgId, userId: user._id },
      {
        $set: {
          organizationId: orgId,
          userId: user._id,
          userEmail: String(user.email || '').toLowerCase(),
          ...sanitized,
          updatedBy: actor,
        },
      },
      { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true }
    );
    return record;
  }

  async list(organizationId) {
    return EmployeeAvailability.find({ organizationId: String(organizationId) }).lean();
  }
}

const instance = new AvailabilityService();
module.exports = instance;
module.exports.AvailabilityService = AvailabilityService;
module.exports.sanitizeAvailabilityInput = sanitizeAvailabilityInput;
module.exports.slotWithinAvailability = slotWithinAvailability;
module.exports.toMinutes = toMinutes;
module.exports.weekdayOfDateKey = weekdayOfDateKey;
