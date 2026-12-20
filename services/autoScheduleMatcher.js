const mongoose = require('mongoose');
const User = require('../models/User');
const UserOrganization = require('../models/UserOrganization');
const ClientAssignment = require('../models/ClientAssignment');
const Client = require('../models/Client');
const Shift = require('../models/Shift');
const Request = require('../models/Request');
const LeaveRequest = require('../models/LeaveRequest');
const Certification = require('../models/Certification');
const EmployeeAvailability = require('../models/EmployeeAvailability');
const dateHelpers = require('../utils/dateHelpers');
const { slotWithinAvailability, toMinutes, weekdayOfDateKey } = require('./availabilityService');
const { getOrgTimeZone, DEFAULT_TIME_ZONE } = require('../utils/orgTimeZone');

const TZ = DEFAULT_TIME_ZONE;
const DEFAULT_MAX_WEEKLY_HOURS = 38;

const pad2 = (n) => String(n).padStart(2, '0');
const parseKey = (k) => String(k).split('-').map(Number);
const addDays = (dateKey, delta) => {
  const [y, m, d] = parseKey(dateKey);
  const next = new Date(Date.UTC(y, m - 1, d + delta));
  return `${next.getUTCFullYear()}-${pad2(next.getUTCMonth() + 1)}-${pad2(next.getUTCDate())}`;
};
const weekKeyForDateKey = (dateKey) => {
  const [y, m, d] = parseKey(dateKey);
  const jsDay = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  const diff = (jsDay + 6) % 7; // days since Monday
  return addDays(dateKey, -diff);
};
const dateKeyOfSydney = (date, timeZone = TZ) => {
  const p = dateHelpers.getZonedDateParts(new Date(date), timeZone);
  return `${p.year}-${pad2(p.month)}-${pad2(p.day)}`;
};
const hhmmOf = (value) => {
  const m = String(value || '').trim().match(/^(\d{1,2}):(\d{2})/);
  if (!m) return '';
  return `${pad2(Number(m[1]))}:${m[2]}`;
};
const instantRange = (dateKey, startTime, endTime, timeZone = TZ) => {
  const [y, m, d] = parseKey(dateKey);
  const s = toMinutes(startTime);
  const e = toMinutes(endTime);
  const startAt = dateHelpers.zonedWallClockToUtc(y, m, d, Math.floor(s / 60), s % 60, timeZone);
  let endAt = dateHelpers.zonedWallClockToUtc(y, m, d, Math.floor(e / 60), e % 60, timeZone);
  if (endAt <= startAt) endAt = new Date(endAt.getTime() + 24 * 60 * 60 * 1000);
  return { startAt, endAt };
};

const normalizeKey = (value, timeZone = TZ) => {
  const iso = dateHelpers.normalizeToIsoDate(value);
  if (iso && /^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso;
  if (value) {
    const d = new Date(value);
    if (!Number.isNaN(d.getTime())) return dateKeyOfSydney(d, timeZone);
  }
  return '';
};

/**
 * Load everything the matcher needs for an organisation once per run.
 */
async function buildContext({ organizationId, options = {}, excludeDraftId = null }) {
  const orgId = String(organizationId);
  const timeZone = await getOrgTimeZone(orgId);

  const memberships = await UserOrganization.find({ organizationId: orgId, isActive: true })
    .select('userId')
    .lean();
  const memberIds = memberships.map((m) => String(m.userId));
  const users = await User.find({
    isActive: true,
    $or: [
      { organizationId: orgId },
      ...(memberIds.length ? [{ _id: { $in: memberIds } }] : []),
    ],
  })
    .select('_id email firstName lastName employmentType award homePostcode organizationId role roles')
    .lean();

  const rosterableUsers = users.filter((u) => {
    const tags = new Set(
      [...(Array.isArray(u.roles) ? u.roles : []), u.role]
        .map((r) => String(r || '').toLowerCase().trim())
        .filter(Boolean)
    );
    const isEmployee = ['employee', 'worker', 'support_worker', 'normal'].some((t) => tags.has(t));
    const isAdmin = ['admin', 'superadmin', 'owner'].some((t) => tags.has(t));
    const isClientOrFamily = ['client', 'family'].some((t) => tags.has(t));
    if (isEmployee) return true;
    if (isAdmin || isClientOrFamily) return false;
    return true;
  });

  const employees = rosterableUsers.map((u) => ({
    id: String(u._id),
    email: String(u.email || '').toLowerCase(),
    name: `${u.firstName || ''} ${u.lastName || ''}`.trim() || u.email || 'Employee',
    employmentType: String(u.employmentType || u.award?.employmentType || '').toLowerCase(),
    homePostcode: String(u.homePostcode || '').trim(),
  }));

  const availabilityRows = await EmployeeAvailability.find({ organizationId: orgId }).lean();
  const availabilityByUser = new Map(availabilityRows.map((a) => [String(a.userId), a]));

  // Approved leave (TimeOff requests + legacy LeaveRequest).
  const leave = [];
  const timeOff = await Request.find({ organizationId: orgId, type: 'TimeOff', status: 'Approved' }).lean();
  for (const req of timeOff) {
    const details = req.details || {};
    const startKey = normalizeKey(details.startDate, timeZone);
    const endKey = normalizeKey(details.endDate, timeZone) || startKey;
    if (!startKey) continue;
    leave.push({ userId: String(req.userId), userEmail: String(req.createdBy || '').toLowerCase(), startKey, endKey });
  }
  const legacyLeave = await LeaveRequest.find({ organizationId: orgId, status: 'Approved' }).lean();
  for (const l of legacyLeave) {
    const startKey = normalizeKey(l.startDate, timeZone);
    const endKey = normalizeKey(l.endDate, timeZone) || startKey;
    if (!startKey) continue;
    leave.push({ userId: String(l.userId), userEmail: String(l.createdBy || '').toLowerCase(), startKey, endKey });
  }

  // Existing scheduled work: assignment schedule items + Shift docs.
  const intervalsByEmail = new Map(); // email -> [{startMs, endMs, source}]
  const hoursByEmailWeek = new Map(); // email -> Map(weekKey -> hours)
  const addInterval = (email, startAt, endAt, source) => {
    if (!email || !startAt || !endAt) return;
    const key = String(email).toLowerCase();
    if (!intervalsByEmail.has(key)) intervalsByEmail.set(key, []);
    intervalsByEmail.get(key).push({ startMs: new Date(startAt).getTime(), endMs: new Date(endAt).getTime(), source });
  };
  const addHours = (email, dateKey, hours) => {
    if (!email || !dateKey || !(hours > 0)) return;
    const key = String(email).toLowerCase();
    if (!hoursByEmailWeek.has(key)) hoursByEmailWeek.set(key, new Map());
    const map = hoursByEmailWeek.get(key);
    const wk = weekKeyForDateKey(dateKey);
    map.set(wk, (map.get(wk) || 0) + hours);
  };

  const assignments = await ClientAssignment.find({ organizationId: orgId, isActive: true })
    .select('userEmail clientId clientEmail schedule')
    .lean();
  const clientByEmployee = new Map(); // email -> Set(clientId)
  for (const assignment of assignments) {
    const email = String(assignment.userEmail || '').toLowerCase();
    if (!clientByEmployee.has(email)) clientByEmployee.set(email, new Set());
    clientByEmployee.get(email).add(String(assignment.clientId));
    for (const item of assignment.schedule || []) {
      const dateKey = normalizeKey(item.date, timeZone);
      const start = hhmmOf(item.startTime);
      const end = hhmmOf(item.endTime);
      if (!dateKey || !start || !end) continue;
      const { startAt, endAt } = instantRange(dateKey, start, end, timeZone);
      const breakMins = Number.parseInt(String(item.break || '0'), 10) || 0;
      const hours = Math.max(0, (endAt - startAt) / 3600000 - breakMins / 60);
      addInterval(email, startAt, endAt, 'assignment');
      addHours(email, dateKey, hours);
    }
  }

  const shifts = await Shift.find({
    organizationId: orgId,
    status: { $nin: ['cancelled'] },
    isActive: { $ne: false },
  })
    .select('employeeEmail employeeId startTime endTime breakDuration')
    .lean();
  for (const shift of shifts) {
    const email = String(shift.employeeEmail || '').toLowerCase();
    if (!email || !shift.startTime || !shift.endTime) continue;
    const startAt = new Date(shift.startTime);
    const endAt = new Date(shift.endTime);
    if (Number.isNaN(startAt.getTime()) || Number.isNaN(endAt.getTime())) continue;
    const hours = Math.max(0, (endAt - startAt) / 3600000 - (Number(shift.breakDuration) || 0) / 60);
    addInterval(email, startAt, endAt, 'shift');
    addHours(email, dateKeyOfSydney(startAt, timeZone), hours);
  }

  // Active certifications by user.
  const certRows = await Certification.find({
    userId: { $in: employees.map((e) => e.id) },
    status: 'active',
  })
    .select('userId requirementId name expiryDate')
    .lean();
  const certsByUser = new Map();
  for (const cert of certRows) {
    const key = String(cert.userId);
    if (!certsByUser.has(key)) certsByUser.set(key, []);
    certsByUser.get(key).push({
      requirementId: cert.requirementId ? String(cert.requirementId) : '',
      name: String(cert.name || '').toLowerCase(),
      expiryMs: cert.expiryDate ? new Date(cert.expiryDate).getTime() : null,
    });
  }

  // Client postcodes for proximity scoring.
  const clientIds = [...new Set([...clientByEmployee.values()].flatMap((s) => [...s]))];
  const clients = await Client.find({ organizationId: orgId, _id: { $in: clientIds } })
    .select('_id clientZip')
    .lean();
  const postcodeByClient = new Map(clients.map((c) => [String(c._id), String(c.clientZip || '').trim()]));

  return {
    organizationId: orgId,
    timeZone,
    options: {
      maxWeeklyHours: options.maxWeeklyHours || null,
      respectCertifications: options.respectCertifications !== false,
    },
    employees,
    availabilityByUser,
    leave,
    intervalsByEmail,
    hoursByEmailWeek,
    clientByEmployee,
    certsByUser,
    postcodeByClient,
    // In-run state: email -> intervals / hours added by this run.
    runIntervalsByEmail: new Map(),
    runHoursByEmailWeek: new Map(),
  };
}

const employeeOnLeave = (ctx, employee, dateKey) =>
  ctx.leave.some((l) => {
    const sameUser = l.userId === employee.id || (l.userEmail && l.userEmail === employee.email);
    if (!sameUser) return false;
    return dateKey >= l.startKey && dateKey <= l.endKey;
  });

const hasOverlap = (ctx, employee, startMs, endMs) => {
  const list = ctx.intervalsByEmail.get(employee.email) || [];
  const runList = ctx.runIntervalsByEmail.get(employee.email) || [];
  return [...list, ...runList].some((i) => startMs < i.endMs && endMs > i.startMs);
};

const weeklyHoursFor = (ctx, employee, weekKey) => {
  const existing = ctx.hoursByEmailWeek.get(employee.email)?.get(weekKey) || 0;
  const run = ctx.runHoursByEmailWeek.get(employee.email)?.get(weekKey) || 0;
  return existing + run;
};

const maxHoursFor = (ctx, employee) => {
  const avail = ctx.availabilityByUser.get(employee.id);
  if (ctx.options.maxWeeklyHours) return ctx.options.maxWeeklyHours;
  if (avail && Number.isFinite(Number(avail.maxWeeklyHours))) return Number(avail.maxWeeklyHours);
  return DEFAULT_MAX_WEEKLY_HOURS;
};

const hasRequiredCertifications = (ctx, employee, slot, slotStartMs) => {
  if (!ctx.options.respectCertifications) return true;
  const required = (slot.requiredCertificationIds || []).map(String);
  if (required.length === 0) return true;
  const certs = ctx.certsByUser.get(employee.id) || [];
  return required.every((reqId) =>
    certs.some((c) => c.requirementId === reqId && (c.expiryMs == null || c.expiryMs >= slotStartMs))
  );
};

/**
 * Hard-constraint check. Returns { ok, reasons }.
 */
function checkHardConstraints(ctx, slot, employee) {
  const reasons = [];
  const dateKey = slot.date;
  const startMs = new Date(slot.startAt).getTime();
  const endMs = new Date(slot.endAt).getTime();
  const { startMin, endMin } = (() => {
    const s = toMinutes(slot.startTime);
    let e = toMinutes(slot.endTime);
    if (e <= s) e += 24 * 60;
    return { startMin: s, endMin: e };
  })();

  if (employeeOnLeave(ctx, employee, dateKey)) reasons.push('On approved leave');

  const availability = ctx.availabilityByUser.get(employee.id);
  if (!slotWithinAvailability(availability, dateKey, startMin, endMin)) {
    reasons.push('Outside availability');
  }

  if (hasOverlap(ctx, employee, startMs, endMs)) reasons.push('Time conflict with another shift');

  const hours = Math.max(0, (endMs - startMs) / 3600000 - (Number(slot.breakMinutes) || 0) / 60);
  const weekKey = weekKeyForDateKey(dateKey);
  const cap = maxHoursFor(ctx, employee);
  if (weeklyHoursFor(ctx, employee, weekKey) + hours > cap + 1e-6) {
    reasons.push(`Exceeds weekly hours limit (${cap}h)`);
  }

  if (!hasRequiredCertifications(ctx, employee, slot, startMs)) {
    reasons.push('Missing required certification');
  }

  return { ok: reasons.length === 0, reasons };
}

function scoreCandidate(ctx, slot, employee) {
  const dateKey = slot.date;
  const startMs = new Date(slot.startAt).getTime();
  const endMs = new Date(slot.endAt).getTime();
  const hours = Math.max(0, (endMs - startMs) / 3600000 - (Number(slot.breakMinutes) || 0) / 60);
  const weekKey = weekKeyForDateKey(dateKey);
  const cap = maxHoursFor(ctx, employee);
  const factors = [];

  const preferred = (slot.preferredEmployeeEmails || []).map((e) => String(e).toLowerCase());
  const preferredScore = preferred.includes(employee.email) ? 100 : 0;
  factors.push({
    name: 'Preferred worker',
    score: preferredScore,
    weight: 30,
    detail: preferredScore ? 'Client requested this employee' : 'Not a preferred worker',
  });

  const clientId = String(slot.clientId || '');
  const continuityScore = (ctx.clientByEmployee.get(employee.email) || new Set()).has(clientId) ? 100 : 0;
  factors.push({
    name: 'Client continuity',
    score: continuityScore,
    weight: 25,
    detail: continuityScore ? 'Already works with this client' : 'No existing assignment with this client',
  });

  const currentHours = weeklyHoursFor(ctx, employee, weekKey);
  const loadScore = cap > 0 ? Math.max(0, Math.min(100, 100 * (1 - currentHours / cap))) : 0;
  factors.push({
    name: 'Weekly load balance',
    score: Math.round(loadScore),
    weight: 25,
    detail: `${Math.round(currentHours * 10) / 10}h of ${cap}h already scheduled this week`,
  });

  const clientPostcode = ctx.postcodeByClient.get(clientId) || '';
  let proximityScore = 50;
  let proximityDetail = 'Postcode not available';
  if (employee.homePostcode && clientPostcode) {
    proximityScore = employee.homePostcode === clientPostcode ? 100 : 50;
    proximityDetail =
      employee.homePostcode === clientPostcode
        ? `Same postcode (${clientPostcode})`
        : `Home ${employee.homePostcode}, client ${clientPostcode}`;
  }
  factors.push({ name: 'Proximity', score: proximityScore, weight: 10, detail: proximityDetail });

  const isPermanent = employee.employmentType.startsWith('permanent');
  const employmentScore = isPermanent ? 100 : employee.employmentType === 'casual' ? 60 : 50;
  factors.push({
    name: 'Employment type',
    score: employmentScore,
    weight: 10,
    detail: employee.employmentType
      ? isPermanent
        ? 'Permanent employee'
        : 'Casual employee'
      : 'Employment type not set',
  });

  const totalWeight = factors.reduce((sum, f) => sum + f.weight, 0);
  const score = totalWeight
    ? Math.round((factors.reduce((sum, f) => sum + f.score * f.weight, 0) / totalWeight) * 10) / 10
    : 0;

  return { score, factors, hours };
}

function rankCandidates(slot, ctx, { limit = 5 } = {}) {
  const candidates = [];
  const rejectionCounts = new Map();
  for (const employee of ctx.employees) {
    const hard = checkHardConstraints(ctx, slot, employee);
    if (!hard.ok) {
      for (const reason of hard.reasons) {
        rejectionCounts.set(reason, (rejectionCounts.get(reason) || 0) + 1);
      }
      continue;
    }
    const { score, factors, hours } = scoreCandidate(ctx, slot, employee);
    candidates.push({
      employeeId: employee.id,
      employeeEmail: employee.email,
      employeeName: employee.name,
      score,
      factors,
      warnings: [],
      _hours: hours,
    });
  }
  candidates.sort((a, b) => b.score - a.score || a.employeeEmail.localeCompare(b.employeeEmail));
  const top = candidates.slice(0, limit).map(({ _hours, ...rest }) => rest);
  const rejectionSummary = [...rejectionCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([reason, count]) => `${count} × ${reason}`)
    .join(', ');
  return { candidates: top, totalEligible: candidates.length, rejectionSummary };
}

function commitAssignment(slot, ctx, candidate) {
  const email = candidate.employeeEmail;
  const startMs = new Date(slot.startAt).getTime();
  const endMs = new Date(slot.endAt).getTime();
  if (!ctx.runIntervalsByEmail.has(email)) ctx.runIntervalsByEmail.set(email, []);
  ctx.runIntervalsByEmail.get(email).push({ startMs, endMs, source: 'draft' });
  if (!ctx.runHoursByEmailWeek.has(email)) ctx.runHoursByEmailWeek.set(email, new Map());
  const map = ctx.runHoursByEmailWeek.get(email);
  const wk = weekKeyForDateKey(slot.date);
  const hours = Math.max(0, (endMs - startMs) / 3600000 - (Number(slot.breakMinutes) || 0) / 60);
  map.set(wk, (map.get(wk) || 0) + hours);
}

/**
 * Greedily assign employees to chronological slots. Returns the enriched slots.
 */
function assignRun(slots, ctx) {
  const ordered = [...slots].sort((a, b) => new Date(a.startAt) - new Date(b.startAt));
  return ordered.map((slot) => {
    const { candidates, rejectionSummary } = rankCandidates(slot, ctx, { limit: 1 });
    if (candidates.length === 0) {
      return {
        ...slot,
        employeeId: null,
        employeeEmail: '',
        employeeName: '',
        score: null,
        factors: [],
        warnings: [],
        status: 'unfilled',
        skipReason: ctx.employees.length === 0
          ? 'No active employees in this organisation'
          : rejectionSummary
            ? `No eligible employee (${rejectionSummary})`
            : 'No eligible employee',
      };
    }
    const best = candidates[0];
    commitAssignment(slot, ctx, best);
    return {
      ...slot,
      employeeId: best.employeeId,
      employeeEmail: best.employeeEmail,
      employeeName: best.employeeName,
      score: best.score,
      factors: best.factors,
      warnings: best.warnings,
      status: 'proposed',
      skipReason: '',
    };
  });
}

/**
 * Validate a specific employee for a slot against current data (manual
 * override and approval re-validation). `excludeEmployeeRun` is not needed
 * because approval contexts start with an empty in-run state.
 */
function validateEmployeeForSlot(slot, employeeEmail, ctx) {
  const email = String(employeeEmail || '').trim().toLowerCase();
  const employee = ctx.employees.find((e) => e.email === email);
  if (!employee) return { ok: false, reasons: ['Employee is not an active member of this organisation'] };
  const hard = checkHardConstraints(ctx, slot, employee);
  if (!hard.ok) return { ok: false, reasons: hard.reasons };
  const { score, factors } = scoreCandidate(ctx, slot, employee);
  return {
    ok: true,
    reasons: [],
    employeeId: employee.id,
    employeeEmail: employee.email,
    employeeName: employee.name,
    score,
    factors,
  };
}

module.exports = {
  buildContext,
  rankCandidates,
  assignRun,
  commitAssignment,
  checkHardConstraints,
  validateEmployeeForSlot,
  scoreCandidate,
  _internal: { weekKeyForDateKey, instantRange, normalizeKey, dateKeyOfSydney, DEFAULT_MAX_WEEKLY_HOURS },
};
