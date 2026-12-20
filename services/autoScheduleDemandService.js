const mongoose = require('mongoose');
const ClientServicePattern = require('../models/ClientServicePattern');
const ClientAssignment = require('../models/ClientAssignment');
const Client = require('../models/Client');
const Shift = require('../models/Shift');
const SILRosterOfCare = require('../models/SILRosterOfCare');
const SILOccupancy = require('../models/SILOccupancy');
const silRatioService = require('./silRatioService');
const dateHelpers = require('../utils/dateHelpers');
const { getOrgTimeZone, DEFAULT_TIME_ZONE } = require('../utils/orgTimeZone');

const TZ = DEFAULT_TIME_ZONE; // kept for _internal exports; buildDemand resolves the org's state zone
const DAY_KEYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const pad2 = (n) => String(n).padStart(2, '0');
const toDateKey = (parts) => `${parts.year}-${pad2(parts.month)}-${pad2(parts.day)}`;

const parseDateKey = (dateKey) => {
  const [y, m, d] = String(dateKey).split('-').map(Number);
  return { y, m, d };
};

const addDaysToKey = (dateKey, delta) => {
  const { y, m, d } = parseDateKey(dateKey);
  const next = new Date(Date.UTC(y, m - 1, d + delta));
  return `${next.getUTCFullYear()}-${pad2(next.getUTCMonth() + 1)}-${pad2(next.getUTCDate())}`;
};

const dayDiff = (aKey, bKey) => {
  const a = parseDateKey(aKey);
  const b = parseDateKey(bKey);
  return Math.round(
    (Date.UTC(b.y, b.m - 1, b.d) - Date.UTC(a.y, a.m - 1, a.d)) / (24 * 60 * 60 * 1000)
  );
};

const sydneyHHMM = (date, timeZone = TZ) => {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(new Date(date));
  const hour = parts.find((p) => p.type === 'hour')?.value ?? '00';
  const minute = parts.find((p) => p.type === 'minute')?.value ?? '00';
  const hh = hour === '24' ? '00' : hour;
  return `${String(hh).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
};

const weekdayOfKey = (dateKey) => {
  const { y, m, d } = parseDateKey(dateKey);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
};

const normalizeHHMM = (value) => {
  const m = String(value || '').trim().match(/^(\d{1,2}):(\d{2})/);
  if (!m) return '';
  return `${pad2(Number(m[1]))}:${m[2]}`;
};

const minutesOf = (hhmm) => {
  const [h, m] = String(hhmm).split(':').map(Number);
  return (Number(h) || 0) * 60 + (Number(m) || 0);
};

const slotInstants = (dateKey, startTime, endTime, timeZone = TZ) => {
  const { y, m, d } = parseDateKey(dateKey);
  const sh = minutesOf(startTime);
  const eh = minutesOf(endTime);
  const startAt = dateHelpers.zonedWallClockToUtc(y, m, d, Math.floor(sh / 60), sh % 60, timeZone);
  let endAt = dateHelpers.zonedWallClockToUtc(y, m, d, Math.floor(eh / 60), eh % 60, timeZone);
  if (endAt <= startAt) endAt = new Date(endAt.getTime() + 24 * 60 * 60 * 1000);
  return { startAt, endAt };
};

const slotMinutes = (startTime, endTime) => {
  const s = minutesOf(startTime);
  let e = minutesOf(endTime);
  if (e <= s) e += 24 * 60;
  return { startMin: s, endMin: e };
};

class AutoScheduleDemandService {
  /**
   * Build the required service slots for [from, to] from active service
   * patterns, skipping slots already covered by an assignment schedule item
   * or a SIL Shift.
   */
  async buildDemand({ organizationId, from, to, includeSil = true, includeNonSil = true, now = new Date() }) {
    const orgId = String(organizationId);
    if (!from || !to) {
      const err = new Error('from and to dates are required');
      err.statusCode = 400;
      throw err;
    }
    const fromDate = new Date(from);
    const toDate = new Date(to);
    if (Number.isNaN(fromDate.getTime()) || Number.isNaN(toDate.getTime())) {
      const err = new Error('Invalid from/to date');
      err.statusCode = 400;
      throw err;
    }
    const timeZone = await getOrgTimeZone(orgId);
    const fromKey = toDateKey(dateHelpers.getZonedDateParts(fromDate, timeZone));
    const toKey = toDateKey(dateHelpers.getZonedDateParts(toDate, timeZone));
    if (fromKey > toKey) {
      const err = new Error('from must be before to');
      err.statusCode = 400;
      throw err;
    }
    if (dayDiff(fromKey, toKey) > 62) {
      const err = new Error('Planning window cannot exceed 62 days');
      err.statusCode = 400;
      throw err;
    }

    const patterns = await ClientServicePattern.find({ organizationId: orgId, isActive: true }).lean();
    const relevant = patterns.filter((p) => {
      const isSil = p.source === 'sil_roc' || Boolean(p.rosterOfCareId);
      return isSil ? includeSil : includeNonSil;
    });
    if (relevant.length === 0) {
      return { from: fromKey, to: toKey, slots: [], covered: [], skipped: [], summary: { total: 0, gaps: 0, covered: 0 } };
    }

    // Coverage: existing assignment schedule items + SIL shifts in the window.
    const coverage = new Set();
    const clientIds = [...new Set(relevant.map((p) => String(p.clientId)))];
    const assignments = await ClientAssignment.find({
      organizationId: orgId,
      isActive: true,
      clientId: { $in: clientIds.map((id) => new mongoose.Types.ObjectId(id)) },
    })
      .select('clientId schedule')
      .lean();
    for (const assignment of assignments) {
      for (const item of assignment.schedule || []) {
        const dateKey = dateHelpers.normalizeToIsoDate(item.date);
        const start = normalizeHHMM(item.startTime);
        if (!dateKey || !start) continue;
        coverage.add(`${String(assignment.clientId)}|${dateKey}|${start}`);
      }
    }
    const windowStartUtc = slotInstants(fromKey, '00:00', '00:01', timeZone).startAt;
    const windowEndUtc = new Date(slotInstants(addDaysToKey(toKey, 1), '00:00', '00:01', timeZone).startAt.getTime() + 24 * 60 * 60 * 1000);
    const shifts = await Shift.find({
      organizationId: orgId,
      silRosterOfCareId: { $ne: null },
      status: { $ne: 'cancelled' },
      isActive: { $ne: false },
      startTime: { $gte: windowStartUtc, $lte: windowEndUtc },
    })
      .select('clientId startTime')
      .lean();
    for (const shift of shifts) {
      if (!shift.clientId || !shift.startTime) continue;
      const parts = dateHelpers.getZonedDateParts(new Date(shift.startTime), timeZone);
      const dateKey = toDateKey(parts);
      const hhmm = sydneyHHMM(shift.startTime, timeZone);
      coverage.add(`${String(shift.clientId)}|${dateKey}|${hhmm}`);
    }

    // Client names + SIL context for ratio computation.
    const clients = await Client.find({ _id: { $in: clientIds }, organizationId: orgId })
      .select('_id clientEmail clientFirstName clientLastName sil')
      .lean();
    const clientById = new Map(clients.map((c) => [String(c._id), c]));

    const rocIds = [...new Set(relevant.filter((p) => p.rosterOfCareId).map((p) => String(p.rosterOfCareId)))];
    const rocs = rocIds.length
      ? await SILRosterOfCare.find({ _id: { $in: rocIds }, organizationId: orgId }).select('_id propertyId clientId').lean()
      : [];
    const rocById = new Map(rocs.map((r) => [String(r._id), r]));

    const occupancyByProperty = new Map();
    const loadParticipants = async (propertyId) => {
      if (!propertyId) return 1;
      const key = String(propertyId);
      if (!occupancyByProperty.has(key)) {
        const count = await SILOccupancy.countDocuments({
          organizationId: orgId,
          propertyId: new mongoose.Types.ObjectId(key),
          status: 'active',
        });
        occupancyByProperty.set(key, count);
      }
      return Math.max(1, occupancyByProperty.get(key));
    };

    const slots = [];
    const covered = [];
    const skipped = [];
    const nowMs = new Date(now).getTime();

    for (const pattern of relevant) {
      const isSil = pattern.source === 'sil_roc' || Boolean(pattern.rosterOfCareId);
      const client = clientById.get(String(pattern.clientId));
      const clientName = client
        ? `${client.clientFirstName || ''} ${client.clientLastName || ''}`.trim() || client.clientEmail || pattern.clientEmail
        : pattern.clientEmail;
      const days = new Set((pattern.days || []).map((d) => String(d)));
      const startTime = normalizeHHMM(pattern.startTime);
      const endTime = normalizeHHMM(pattern.endTime);
      if (!startTime || !endTime || days.size === 0) continue;

      const effectiveFromKey = pattern.effectiveFrom
        ? toDateKey(dateHelpers.getZonedDateParts(new Date(pattern.effectiveFrom), timeZone))
        : null;
      const effectiveToKey = pattern.effectiveTo
        ? toDateKey(dateHelpers.getZonedDateParts(new Date(pattern.effectiveTo), timeZone))
        : null;

      const roc = pattern.rosterOfCareId ? rocById.get(String(pattern.rosterOfCareId)) : null;
      const propertyId = roc?.propertyId || client?.sil?.propertyId || null;

      for (let dateKey = fromKey; dateKey <= toKey; dateKey = addDaysToKey(dateKey, 1)) {
        if (effectiveFromKey && dateKey < effectiveFromKey) continue;
        if (effectiveToKey && dateKey > effectiveToKey) continue;
        const dayName = DAY_KEYS[weekdayOfKey(dateKey)];
        if (!days.has(dayName)) continue;
        if (pattern.frequency === 'fortnightly') {
          const anchor = effectiveFromKey || fromKey;
          const diff = dayDiff(anchor, dateKey);
          if (((Math.floor(diff / 7) % 2) + 2) % 2 !== 0) continue;
        }

        const coverageKey = `${String(pattern.clientId)}|${dateKey}|${startTime}`;
        if (coverage.has(coverageKey)) {
          covered.push({ clientId: String(pattern.clientId), clientEmail: pattern.clientEmail, date: dateKey, startTime, endTime });
          continue;
        }

        const { startAt, endAt } = slotInstants(dateKey, startTime, endTime, timeZone);
        if (startAt.getTime() <= nowMs) {
          skipped.push({ clientId: String(pattern.clientId), date: dateKey, startTime, reason: 'In the past' });
          continue;
        }

        let requiredStaff = 1;
        if (isSil) {
          const participants = await loadParticipants(propertyId);
          const ratio = await silRatioService.requiredStaff(orgId, {
            propertyId,
            shiftType: pattern.shiftType || 'day',
            participants,
          });
          requiredStaff = Math.max(1, Number(ratio.requiredStaff) || 1);
        }

        for (let staffIndex = 0; staffIndex < requiredStaff; staffIndex += 1) {
          slots.push({
            kind: isSil ? 'sil_shift' : 'assignment',
            clientId: pattern.clientId,
            clientEmail: pattern.clientEmail || client?.clientEmail || '',
            clientName,
            patternId: pattern._id,
            serviceAgreementId: pattern.serviceAgreementId || null,
            rosterOfCareId: pattern.rosterOfCareId || pattern.rosterOfCareId || null,
            propertyId: isSil ? propertyId : null,
            ndisItem: pattern.ndisItem || null,
            supportItems: Array.isArray(pattern.supportItems) ? pattern.supportItems : [],
            date: dateKey,
            startTime,
            endTime,
            startAt,
            endAt,
            breakMinutes: Number(pattern.breakMinutes) || 0,
            highIntensity: pattern.highIntensity === true,
            shiftType: isSil ? pattern.shiftType || 'day' : null,
            requiredStaffIndex: staffIndex,
            requiredCertificationIds: pattern.requiredCertificationIds || [],
            preferredEmployeeEmails: pattern.preferredEmployeeEmails || [],
          });
        }
      }
    }

    slots.sort((a, b) => a.startAt - b.startAt || String(a.clientId).localeCompare(String(b.clientId)));

    return {
      from: fromKey,
      to: toKey,
      slots,
      covered,
      skipped,
      summary: { total: slots.length + covered.length, gaps: slots.length, covered: covered.length },
    };
  }
}

const instance = new AutoScheduleDemandService();
module.exports = instance;
module.exports.AutoScheduleDemandService = AutoScheduleDemandService;
module.exports._internal = { addDaysToKey, dayDiff, weekdayOfKey, normalizeHHMM, slotInstants, slotMinutes, toDateKey, TZ };
