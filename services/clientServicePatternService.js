const mongoose = require('mongoose');
const ClientServicePattern = require('../models/ClientServicePattern');
const Client = require('../models/Client');

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const SHIFT_TYPES = ['day', 'evening', 'active_night', 'sleepover', 'split'];
const TIME_RE = /^([0-1]?[0-9]|2[0-3]):[0-5][0-9]$/;

const httpError = (statusCode, message) => {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
};

const normalizeDays = (days) => {
  if (!Array.isArray(days)) return [];
  const seen = new Set();
  const out = [];
  for (const raw of days) {
    const day = String(raw || '').trim();
    const match = DAYS.find((d) => d.toLowerCase() === day.toLowerCase());
    if (match && !seen.has(match)) {
      seen.add(match);
      out.push(match);
    }
  }
  return DAYS.filter((d) => seen.has(d));
};

const normalizeTime = (value) => {
  const raw = String(value || '').trim();
  if (!raw) return '';
  const m = raw.match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return '';
  const hh = String(Number(m[1])).padStart(2, '0');
  return `${hh}:${m[2]}`;
};

const normalizeEmailList = (list) => {
  if (!Array.isArray(list)) return [];
  return [...new Set(list.map((e) => String(e || '').trim().toLowerCase()).filter(Boolean))];
};

const sanitizePatternInput = (input = {}) => {
  const days = normalizeDays(input.days);
  const startTime = normalizeTime(input.startTime);
  const endTime = normalizeTime(input.endTime);
  if (days.length === 0) throw httpError(400, 'Select at least one day');
  if (!TIME_RE.test(startTime) || !TIME_RE.test(endTime)) {
    throw httpError(400, 'Start and end time must be HH:MM');
  }
  if (startTime === endTime) {
    throw httpError(400, 'Start and end time cannot be the same');
  }
  const shiftType = input.shiftType == null || input.shiftType === ''
    ? null
    : String(input.shiftType).trim();
  if (shiftType && !SHIFT_TYPES.includes(shiftType)) {
    throw httpError(400, 'Invalid shift type');
  }
  const frequency = input.frequency === 'fortnightly' ? 'fortnightly' : 'weekly';
  const breakMinutes = Number(input.breakMinutes);
  const effectiveFrom = input.effectiveFrom ? new Date(input.effectiveFrom) : null;
  const effectiveTo = input.effectiveTo ? new Date(input.effectiveTo) : null;
  if (effectiveFrom && Number.isNaN(effectiveFrom.getTime())) {
    throw httpError(400, 'Invalid effectiveFrom date');
  }
  if (effectiveTo && Number.isNaN(effectiveTo.getTime())) {
    throw httpError(400, 'Invalid effectiveTo date');
  }
  const certIds = Array.isArray(input.requiredCertificationIds)
    ? input.requiredCertificationIds
        .map((id) => String(id || '').trim())
        .filter((id) => mongoose.Types.ObjectId.isValid(id))
    : [];
  return {
    label: String(input.label || '').trim(),
    ndisItem: input.ndisItem && typeof input.ndisItem === 'object' ? input.ndisItem : null,
    supportItems: Array.isArray(input.supportItems) ? input.supportItems : [],
    days,
    startTime,
    endTime,
    breakMinutes: Number.isFinite(breakMinutes) && breakMinutes > 0 ? Math.round(breakMinutes) : 0,
    highIntensity: input.highIntensity === true,
    frequency,
    shiftType,
    preferredEmployeeEmails: normalizeEmailList(input.preferredEmployeeEmails),
    requiredCertificationIds: certIds,
    effectiveFrom: effectiveFrom || new Date(),
    effectiveTo,
  };
};

class ClientServicePatternService {
  async list(organizationId, { clientId, includeInactive = false } = {}) {
    const query = { organizationId: String(organizationId) };
    if (clientId) query.clientId = clientId;
    if (!includeInactive) query.isActive = true;
    return ClientServicePattern.find(query).sort({ createdAt: 1 });
  }

  async get(organizationId, id) {
    const pattern = await ClientServicePattern.findOne({ _id: id, organizationId: String(organizationId) });
    if (!pattern) throw httpError(404, 'Service pattern not found');
    return pattern;
  }

  async createManual(organizationId, data, actor = '') {
    const orgId = String(organizationId);
    const clientId = String(data.clientId || '').trim();
    if (!mongoose.Types.ObjectId.isValid(clientId)) throw httpError(400, 'Invalid clientId');
    const client = await Client.findOne({ _id: clientId, organizationId: orgId }).select('_id clientEmail').lean();
    if (!client) throw httpError(404, 'Client not found in this organization');
    const sanitized = sanitizePatternInput(data);
    return ClientServicePattern.create({
      organizationId: orgId,
      clientId: client._id,
      clientEmail: client.clientEmail || '',
      source: 'manual',
      ...sanitized,
      isActive: true,
      createdBy: actor,
      updatedBy: actor,
    });
  }

  async update(organizationId, id, data, actor = '') {
    const pattern = await this.get(organizationId, id);
    if (pattern.source !== 'manual') {
      throw httpError(400, 'Patterns from a service agreement or SIL roster of care are read-only here');
    }
    const sanitized = sanitizePatternInput({ ...pattern.toObject(), ...data });
    Object.assign(pattern, sanitized, { updatedBy: actor });
    if (data.isActive !== undefined) pattern.isActive = data.isActive === true;
    await pattern.save();
    return pattern;
  }

  async remove(organizationId, id, actor = '') {
    const pattern = await this.get(organizationId, id);
    if (pattern.source !== 'manual') {
      throw httpError(400, 'Patterns from a service agreement or SIL roster of care are read-only here');
    }
    pattern.isActive = false;
    pattern.updatedBy = actor;
    await pattern.save();
    return pattern;
  }

  /** Replace agreement-sourced patterns for a client with the agreement's rows. */
  async syncFromAgreement(organizationId, agreement, actor = '') {
    const orgId = String(organizationId);
    const clientId = agreement.clientId;
    await ClientServicePattern.updateMany(
      { organizationId: orgId, clientId, source: 'agreement', isActive: true },
      { $set: { isActive: false, updatedBy: actor } }
    );
    const rows = Array.isArray(agreement.patterns) ? agreement.patterns : [];
    const created = [];
    for (const row of rows) {
      let sanitized;
      try {
        sanitized = sanitizePatternInput({
          ...row,
          effectiveFrom: row.effectiveFrom || agreement.effectiveFrom || new Date(),
          effectiveTo: row.effectiveTo || agreement.effectiveTo || null,
        });
      } catch (_) {
        continue; // skip incomplete rows rather than failing the signature flow
      }
      created.push(
        await ClientServicePattern.create({
          organizationId: orgId,
          clientId,
          clientEmail: agreement.clientEmail || '',
          source: 'agreement',
          serviceAgreementId: agreement._id,
          ...sanitized,
          isActive: true,
          createdBy: actor,
          updatedBy: actor,
        })
      );
    }
    return created;
  }

  /** Mirror an active SIL Roster of Care's weekly supports into patterns. */
  async syncFromRosterOfCare(organizationId, roc, client, actor = '') {
    const orgId = String(organizationId);
    const clientId = roc.clientId;
    await ClientServicePattern.updateMany(
      {
        organizationId: orgId,
        clientId,
        source: 'sil_roc',
        rosterOfCareId: roc._id,
        isActive: true,
      },
      { $set: { isActive: false, updatedBy: actor } }
    );
    const created = [];
    for (const support of roc.supports || []) {
      if (!Array.isArray(support.days) || support.days.length === 0) continue;
      if (!support.startTime || !support.endTime) continue;
      let sanitized;
      try {
        sanitized = sanitizePatternInput({
          label: support.supportName || support.supportNumber || 'SIL support',
          ndisItem: {
            itemNumber: support.supportNumber,
            itemName: support.supportName || support.supportNumber,
            unit: 'H',
            price: support.unitPrice || 0,
          },
          supportItems: [
            { itemNumber: support.supportNumber, itemName: support.supportName || support.supportNumber, unit: 'H' },
          ],
          days: support.days,
          startTime: support.startTime,
          endTime: support.endTime,
          shiftType: support.shiftType || 'day',
          frequency: 'weekly',
          effectiveFrom: roc.effectiveFrom || new Date(),
          effectiveTo: roc.effectiveTo || null,
        });
      } catch (_) {
        continue;
      }
      created.push(
        await ClientServicePattern.create({
          organizationId: orgId,
          clientId,
          clientEmail: client?.clientEmail || '',
          source: 'sil_roc',
          rosterOfCareId: roc._id,
          ...sanitized,
          isActive: true,
          createdBy: actor,
          updatedBy: actor,
        })
      );
    }
    return created;
  }
}

ClientServicePatternService.prototype.syncFromRosterOfCareById = async function (organizationId, rosterOfCareId, actor = '') {
  const SILRosterOfCare = require('../models/SILRosterOfCare');
  const roc = await SILRosterOfCare.findOne({ _id: rosterOfCareId, organizationId: String(organizationId) });
  if (!roc) return [];
  const client = await Client.findOne({ _id: roc.clientId, organizationId: String(organizationId) })
    .select('clientEmail')
    .lean();
  return this.syncFromRosterOfCare(organizationId, roc, client, actor);
};

ClientServicePatternService.prototype.deactivateRosterOfCarePatterns = async function (organizationId, rosterOfCareId, actor = '') {
  await ClientServicePattern.updateMany(
    { organizationId: String(organizationId), source: 'sil_roc', rosterOfCareId, isActive: true },
    { $set: { isActive: false, updatedBy: actor } }
  );
};

const instance = new ClientServicePatternService();
module.exports = instance;
module.exports.ClientServicePatternService = ClientServicePatternService;
module.exports.sanitizePatternInput = sanitizePatternInput;
