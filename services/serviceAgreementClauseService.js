const ServiceAgreementClause = require('../models/ServiceAgreementClause');
const clauseLibrary = require('../config/serviceAgreementClauses');
const logger = require('../config/logger');

function agreementError(message, statusCode, code) {
  const err = new Error(message);
  err.statusCode = statusCode;
  err.code = code;
  return err;
}

function normalizeString(value, max = 0) {
  const s = typeof value === 'string' ? value.trim() : value == null ? '' : String(value);
  return max > 0 ? s.slice(0, max) : s;
}

function normalizeClausePayload(data = {}) {
  const title = normalizeString(data.title, 200);
  const body = normalizeString(data.body);
  if (!title) {
    throw agreementError('A clause title is required.', 422, 'CLAUSE_TITLE_REQUIRED');
  }
  if (!body) {
    throw agreementError('Clause text is required.', 422, 'CLAUSE_BODY_REQUIRED');
  }
  return {
    key: normalizeString(data.key, 120),
    title,
    body,
    state: clauseLibrary.normalizeState(data.state) || '',
    order: Number.isFinite(Number(data.order)) ? Number(data.order) : 0,
  };
}

/**
 * Organisation-owned reusable clause library for custom service agreements.
 * The clauses are templates: agreement sections are always snapshotted copies,
 * so the library can evolve without touching a signed agreement.
 */
class ServiceAgreementClauseService {
  async list(organizationId, { includeInactive = false, state = null } = {}) {
    const filter = { organizationId };
    if (!includeInactive) filter.isActive = true;
    const normalizedState = clauseLibrary.normalizeState(state);
    if (normalizedState) {
      filter.$or = [{ state: '' }, { state: normalizedState }];
    }
    return ServiceAgreementClause.find(filter).sort({ order: 1, title: 1 });
  }

  async get(organizationId, id) {
    return ServiceAgreementClause.findOne({ _id: id, organizationId });
  }

  async create(organizationId, data, actor = '') {
    const payload = normalizeClausePayload(data);
    const doc = await ServiceAgreementClause.create({
      organizationId,
      ...payload,
      createdBy: actor,
      updatedBy: actor,
    });
    logger.business('Service Agreement Clause Created', {
      event: 'service_agreement_clause_created',
      organizationId,
      clauseId: doc._id.toString(),
      title: doc.title,
    });
    return doc;
  }

  async update(organizationId, id, data, actor = '') {
    const clause = await ServiceAgreementClause.findOne({
      _id: id,
      organizationId,
    });
    if (!clause) return null;

    // Partial updates are allowed (e.g. just isActive); validate only the
    // fields that are supplied.
    const patch = {};
    if (data.title !== undefined || data.body !== undefined) {
      const payload = normalizeClausePayload({
        title: data.title !== undefined ? data.title : clause.title,
        body: data.body !== undefined ? data.body : clause.body,
        key: data.key !== undefined ? data.key : clause.key,
        state: data.state !== undefined ? data.state : clause.state,
        order: data.order !== undefined ? data.order : clause.order,
      });
      Object.assign(patch, payload);
    } else {
      if (data.key !== undefined) patch.key = normalizeString(data.key, 120);
      if (data.state !== undefined) {
        patch.state = clauseLibrary.normalizeState(data.state) || '';
      }
      if (data.order !== undefined && Number.isFinite(Number(data.order))) {
        patch.order = Number(data.order);
      }
    }
    if (data.isActive !== undefined) patch.isActive = Boolean(data.isActive);
    patch.updatedBy = actor;

    const updated = await ServiceAgreementClause.findOneAndUpdate(
      { _id: id, organizationId },
      patch,
      { new: true, runValidators: true },
    );
    if (updated) {
      logger.business('Service Agreement Clause Updated', {
        event: 'service_agreement_clause_updated',
        organizationId,
        clauseId: updated._id.toString(),
        title: updated.title,
      });
    }
    return updated;
  }

  /** Soft-delete: inactive clauses stay as provenance for already-signed
   * agreements (which only reference ids in history/metadata). */
  async deactivate(organizationId, id, actor = '') {
    const clause = await ServiceAgreementClause.findOneAndUpdate(
      { _id: id, organizationId, isActive: true },
      { isActive: false, updatedBy: actor },
      { new: true },
    );
    return clause;
  }

  /**
   * Import the built-in starter set for a state into the organisation's
   * reusable library. Idempotent: existing `key`s are skipped, so re-running
   * after adding local clauses does not duplicate them.
   */
  async importStarter(organizationId, { state = null, actor = '' } = {}) {
    const starter = clauseLibrary.getStarterClauses(state);
    const stateCode = starter.state || clauseLibrary.normalizeState(state) || '';
    const existing = await ServiceAgreementClause.find({
      organizationId,
      key: { $in: starter.clauses.map((c) => `${stateCode || 'AU'}:${c.key}`) },
    })
      .select('key')
      .lean();
    const existingKeys = new Set(existing.map((row) => row.key));

    const toCreate = [];
    starter.clauses.forEach((clause, index) => {
      const key = `${stateCode || 'AU'}:${clause.key}`;
      if (existingKeys.has(key)) return;
      toCreate.push({
        organizationId,
        key,
        title: clause.title,
        body: clause.body,
        state: stateCode,
        order: index + 1,
        createdBy: actor,
        updatedBy: actor,
      });
    });

    const created = toCreate.length
      ? await ServiceAgreementClause.insertMany(toCreate)
      : [];
    logger.business('Service Agreement Clause Starter Imported', {
      event: 'service_agreement_clause_starter_imported',
      organizationId,
      state: stateCode,
      createdCount: created.length,
      skippedCount: starter.clauses.length - created.length,
    });
    return {
      state: stateCode,
      createdCount: created.length,
      skippedCount: starter.clauses.length - created.length,
      clauses: await this.list(organizationId),
    };
  }
}

module.exports = new ServiceAgreementClauseService();
module.exports.ServiceAgreementClauseService = ServiceAgreementClauseService;
