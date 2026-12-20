const mongoose = require('mongoose');
const AutoScheduleDraft = require('../models/AutoScheduleDraft');
const ClientAssignment = require('../models/ClientAssignment');
const Shift = require('../models/Shift');
const demandService = require('./autoScheduleDemandService');
const matcher = require('./autoScheduleMatcher');

const httpError = (statusCode, message) => {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
};

const pad2 = (n) => String(n).padStart(2, '0');

const breakToLegacyString = (minutes) => {
  const m = Math.max(0, Math.round(Number(minutes) || 0));
  if (m === 0) return 'No';
  return `${pad2(Math.floor(m / 60))}:${pad2(m % 60)}`;
};

const summarizeSlots = (slots = []) => ({
  totalSlots: slots.length,
  filledSlots: slots.filter((s) => s.status === 'proposed').length,
  unfilledSlots: slots.filter((s) => s.status === 'unfilled').length,
  approvedSlots: slots.filter((s) => s.status === 'approved').length,
});

class AutoScheduleService {
  async previewDemand({ organizationId, from, to, includeSil = true, includeNonSil = true, now = new Date() }) {
    const demand = await demandService.buildDemand({
      organizationId,
      from,
      to,
      includeSil,
      includeNonSil,
      now,
    });
    return {
      from: demand.from,
      to: demand.to,
      summary: demand.summary,
      slots: demand.slots.map((s) => ({
        kind: s.kind,
        clientId: String(s.clientId),
        clientEmail: s.clientEmail,
        clientName: s.clientName,
        date: s.date,
        startTime: s.startTime,
        endTime: s.endTime,
        ndisItem: s.ndisItem,
        shiftType: s.shiftType,
        requiredStaffIndex: s.requiredStaffIndex,
      })),
      covered: demand.covered,
      skipped: demand.skipped,
    };
  }

  async createDraft({ organizationId, from, to, options = {}, actor = '', now = new Date() }) {
    const orgId = String(organizationId);
    const includeSil = options.includeSil !== false;
    const includeNonSil = options.includeNonSil !== false;
    const demand = await demandService.buildDemand({
      organizationId: orgId,
      from,
      to,
      includeSil,
      includeNonSil,
      now,
    });

    const runOptions = {
      maxWeeklyHours: options.maxWeeklyHours || null,
      respectCertifications: options.respectCertifications !== false,
    };
    const ctx = await matcher.buildContext({ organizationId: orgId, options: runOptions });
    const assigned = matcher.assignRun(demand.slots, ctx).map((slot, index) => ({
      ...slot,
      slotId: `slot-${index + 1}`,
    }));

    const draft = await AutoScheduleDraft.create({
      organizationId: orgId,
      createdBy: actor,
      periodStart: new Date(demand.from + 'T00:00:00.000Z'),
      periodEnd: new Date(demand.to + 'T00:00:00.000Z'),
      options: {
        includeSil,
        includeNonSil,
        maxWeeklyHours: runOptions.maxWeeklyHours,
        respectCertifications: runOptions.respectCertifications,
      },
      status: 'draft',
      slots: assigned,
      summary: summarizeSlots(assigned),
    });

    return { draft, demand };
  }

  async getDraft(organizationId, draftId) {
    if (!mongoose.Types.ObjectId.isValid(String(draftId))) throw httpError(400, 'Invalid draft ID');
    const draft = await AutoScheduleDraft.findOne({ _id: draftId, organizationId: String(organizationId) });
    if (!draft) throw httpError(404, 'Draft not found');
    return draft;
  }

  async listDrafts(organizationId, { status, limit = 20 } = {}) {
    const query = { organizationId: String(organizationId) };
    if (status) query.status = status;
    return AutoScheduleDraft.find(query)
      .sort({ createdAt: -1 })
      .limit(Math.min(Math.max(Number(limit) || 20, 1), 100));
  }

  async getCandidatesForSlot(organizationId, draftId, slotId, { limit = 5 } = {}) {
    const draft = await this.getDraft(organizationId, draftId);
    const slot = draft.slots.find((s) => s.slotId === slotId);
    if (!slot) throw httpError(404, 'Slot not found in this draft');
    const ctx = await matcher.buildContext({
      organizationId: String(organizationId),
      options: draft.options || {},
    });
    const result = matcher.rankCandidates(slot.toObject ? slot.toObject() : slot, ctx, { limit });
    return { slotId, ...result };
  }

  async updateSlot({ organizationId, draftId, slotId, employeeEmail, actor = '' }) {
    const draft = await this.getDraft(organizationId, draftId);
    if (!['draft', 'partially_approved'].includes(draft.status)) {
      throw httpError(400, 'This draft can no longer be edited');
    }
    const slot = draft.slots.find((s) => s.slotId === slotId);
    if (!slot) throw httpError(404, 'Slot not found in this draft');
    if (slot.status === 'approved') throw httpError(400, 'This slot is already approved');

    const email = String(employeeEmail || '').trim().toLowerCase();
    if (!email) {
      slot.status = 'skipped';
      slot.skipReason = 'Skipped by admin';
      slot.employeeId = null;
      slot.employeeEmail = '';
      slot.employeeName = '';
      slot.score = null;
      slot.factors = [];
      slot.warnings = [];
    } else {
      const ctx = await matcher.buildContext({
        organizationId: String(organizationId),
        options: draft.options || {},
      });
      const validation = matcher.validateEmployeeForSlot(slot.toObject ? slot.toObject() : slot, email, ctx);
      if (!validation.ok) {
        throw httpError(409, `Cannot assign ${email}: ${validation.reasons.join(', ')}`);
      }
      slot.employeeId = validation.employeeId;
      slot.employeeEmail = validation.employeeEmail;
      slot.employeeName = validation.employeeName;
      slot.score = validation.score;
      slot.factors = validation.factors;
      slot.warnings = [];
      slot.status = 'proposed';
      slot.skipReason = '';
    }
    draft.summary = summarizeSlots(draft.slots);
    draft.updatedBy = actor;
    await draft.save();
    return draft;
  }

  async discardDraft({ organizationId, draftId, actor = '' }) {
    const draft = await this.getDraft(organizationId, draftId);
    if (draft.status === 'approved') throw httpError(400, 'An approved draft cannot be discarded');
    draft.status = 'discarded';
    draft.updatedBy = actor;
    await draft.save();
    return draft;
  }

  async approveDraft({ organizationId, draftId, slotIds = null, actor = '' }) {
    const orgId = String(organizationId);
    const draft = await this.getDraft(orgId, draftId);
    if (!['draft', 'partially_approved'].includes(draft.status)) {
      throw httpError(400, `Draft is ${draft.status} and cannot be approved`);
    }

    const requestedIds = Array.isArray(slotIds) && slotIds.length > 0 ? new Set(slotIds.map(String)) : null;
    const targets = draft.slots
      .filter((s) => {
        if (requestedIds) return requestedIds.has(s.slotId) && s.status === 'proposed';
        return s.status === 'proposed';
      })
      .sort((a, b) => new Date(a.startAt) - new Date(b.startAt));

    if (targets.length === 0) {
      throw httpError(400, 'No proposed slots to approve');
    }

    const ctx = await matcher.buildContext({ organizationId: orgId, options: draft.options || {} });
    const approved = [];
    const failed = [];

    for (const slot of targets) {
      const slotPlain = slot.toObject ? slot.toObject() : slot;
      const validation = matcher.validateEmployeeForSlot(slotPlain, slot.employeeEmail, ctx);
      if (!validation.ok) {
        failed.push({ slotId: slot.slotId, employeeEmail: slot.employeeEmail, reasons: validation.reasons });
        slot.warnings = validation.reasons.map((r) => `At approval: ${r}`);
        continue;
      }
      matcher.commitAssignment(slotPlain, ctx, validation);

      try {
        if (slot.kind === 'sil_shift') {
          // A SIL shift can need several staff (ratio rules): each slot is one
          // staff member, so match on the employee first, then reuse an
          // unassigned materialised shift, else create a shift for this employee.
          const shiftQuery = {
            organizationId: orgId,
            silRosterOfCareId: slot.rosterOfCareId,
            clientId: slot.clientId,
            startTime: slot.startAt,
            status: { $ne: 'cancelled' },
          };
          let existing = await Shift.findOne({
            ...shiftQuery,
            employeeEmail: slot.employeeEmail,
          });
          if (!existing) {
            existing = await Shift.findOne({
              ...shiftQuery,
              $or: [{ employeeEmail: { $in: [null, ''] } }, { employeeEmail: { $exists: false } }],
            });
          }
          if (existing) {
            existing.employeeId = slot.employeeId;
            existing.employeeEmail = slot.employeeEmail;
            existing.status = 'approved';
            existing.sourceDraftId = draft._id;
            await existing.save();
            slot.createdShiftId = existing._id;
          } else {
            const created = await Shift.create({
              organizationId: orgId,
              clientId: slot.clientId,
              clientEmail: slot.clientEmail,
              employeeId: slot.employeeId,
              employeeEmail: slot.employeeEmail,
              startTime: slot.startAt,
              endTime: slot.endAt,
              status: 'approved',
              shiftType: slot.shiftType || 'day',
              supportItems: slot.supportItems || [],
              silRosterOfCareId: slot.rosterOfCareId || null,
              highIntensity: slot.highIntensity === true,
              ndisItem: slot.ndisItem || null,
              breakDuration: Number(slot.breakMinutes) || 0,
              notes: 'Smart Scheduling',
              createdBy: actor,
              sourceDraftId: draft._id,
            });
            slot.createdShiftId = created._id;
          }
        } else {
          const item = {
            date: slot.date,
            startTime: slot.startTime,
            endTime: slot.endTime,
            break: breakToLegacyString(slot.breakMinutes),
            highIntensity: slot.highIntensity === true,
            ndisItem: slot.ndisItem || null,
            sourceDraftId: draft._id,
          };
          const existingAssignment = await ClientAssignment.findOne({
            organizationId: orgId,
            userEmail: slot.employeeEmail,
            clientEmail: slot.clientEmail,
            isActive: true,
          });
          if (existingAssignment) {
            const duplicate = (existingAssignment.schedule || []).some(
              (s) => String(s.date) === item.date && String(s.startTime) === item.startTime
            );
            if (!duplicate) {
              existingAssignment.schedule.push(item);
              await existingAssignment.save();
            }
            slot.createdAssignmentId = existingAssignment._id;
          } else {
            const createdAssignment = await ClientAssignment.create({
              userEmail: slot.employeeEmail,
              clientEmail: slot.clientEmail,
              clientId: slot.clientId,
              organizationId: orgId,
              schedule: [item],
              assignedNdisItemNumber: slot.ndisItem?.itemNumber || null,
              isActive: true,
            });
            slot.createdAssignmentId = createdAssignment._id;
          }
        }
        slot.status = 'approved';
        slot.warnings = [];
        approved.push({ slotId: slot.slotId, employeeEmail: slot.employeeEmail });
      } catch (error) {
        failed.push({ slotId: slot.slotId, employeeEmail: slot.employeeEmail, reasons: [error.message] });
      }
    }

    draft.summary = summarizeSlots(draft.slots);
    if (approved.length > 0) {
      draft.approvedAt = new Date();
      draft.approvedBy = actor;
      const remainingProposed = draft.slots.some((s) => s.status === 'proposed');
      draft.status = failed.length === 0 && !remainingProposed ? 'approved' : 'partially_approved';
    }
    await draft.save();

    return { draft, approved, failed };
  }
}

const instance = new AutoScheduleService();
module.exports = instance;
module.exports.AutoScheduleService = AutoScheduleService;
module.exports._internal = { breakToLegacyString, summarizeSlots };
