const ServiceAgreement = require('../models/ServiceAgreement');
const logger = require('../config/logger');
const calcService = require('./serviceAgreementCalcService');
const clauseLibrary = require('../config/serviceAgreementClauses');

function agreementError(message, statusCode, code, details) {
  const err = new Error(message);
  err.statusCode = statusCode;
  err.code = code;
  if (details) err.details = details;
  return err;
}

function normalizeString(value, max = 0) {
  const s = typeof value === 'string' ? value.trim() : value == null ? '' : String(value);
  return max > 0 ? s.slice(0, max) : s;
}

function normalizeSections(sections) {
  if (!Array.isArray(sections)) return [];
  return sections
    .map((section) => ({
      key: normalizeString(section?.key, 80),
      title: normalizeString(section?.title, 200),
      body: normalizeString(section?.body),
    }))
    .filter((section) => section.title || section.body);
}

function displayName(client) {
  const parts = [client?.clientFirstName, client?.clientLastName]
    .map((p) => normalizeString(p))
    .filter(Boolean);
  return parts.join(' ');
}

function isoDate(value) {
  if (!value) return '';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toISOString().slice(0, 10);
}

async function leanResult(query) {
  if (!query) return null;
  if (typeof query.lean === 'function') return query.lean();
  if (typeof query.then === 'function') return query;
  return query;
}

async function loadClientInOrg(organizationId, clientId) {
  if (!organizationId || !clientId) return null;
  const Client = require('../models/Client');
  if (!Client || typeof Client.findOne !== 'function') return null;
  const filter = { _id: clientId, organizationId };
  const query = Client.findOne(filter);
  if (query && typeof query.select === 'function') {
    return leanResult(query.select('clientFirstName clientLastName clientEmail clientState'));
  }
  return leanResult(query);
}

async function loadOrganization(organizationId) {
  if (!organizationId) return null;
  try {
    const Organization = require('../models/Organization');
    if (!Organization || typeof Organization.findById !== 'function') return null;
    const query = Organization.findById(organizationId);
    if (query && typeof query.select === 'function') {
      return leanResult(query.select('name organizationName address.state'));
    }
    return leanResult(query);
  } catch {
    return null;
  }
}

function appendHistory(agreement, { by = '', action = '', note = '' } = {}) {
  if (!agreement.custom) agreement.custom = {};
  if (!Array.isArray(agreement.custom.history)) agreement.custom.history = [];
  agreement.custom.history.push({
    at: new Date(),
    by: normalizeString(by, 200),
    action: normalizeString(action, 80),
    note: normalizeString(note),
  });
}

function customFieldsPresent(data = {}) {
  const custom = data.custom && typeof data.custom === 'object' ? data.custom : {};
  return Boolean(
    data.source !== undefined ||
      custom.source !== undefined ||
      data.sections !== undefined ||
      custom.sections !== undefined ||
      data.lines !== undefined ||
      custom.lines !== undefined ||
      data.calculation !== undefined ||
      custom.calculation !== undefined ||
      data.externalSignedPdfUrl !== undefined ||
      custom.externalSignedPdfUrl !== undefined ||
      data.clauseLibraryIds !== undefined ||
      custom.clauseLibraryIds !== undefined,
  );
}

function extractCustomRequest(data = {}) {
  const custom = data.custom && typeof data.custom === 'object' ? data.custom : {};
  const calc =
    (custom.calculation && typeof custom.calculation === 'object' && custom.calculation) ||
    (data.calculation && typeof data.calculation === 'object' && data.calculation) ||
    {};
  const linesSource = data.lines ?? custom.lines ?? calc.lines;
  const periodSource =
    data.period !== undefined
      ? data.period
      : custom.period !== undefined
        ? custom.period
        : calc.period;
  const stateSource = data.state ?? custom.state ?? calc.state;
  const sourceRaw = data.source ?? custom.source;
  const source = ['built', 'external'].includes(sourceRaw) ? sourceRaw : undefined;
  return {
    source,
    sections: data.sections !== undefined ? data.sections : custom.sections,
    lines: Array.isArray(linesSource) ? linesSource : undefined,
    period: periodSource,
    state: stateSource,
    externalSignedPdfUrl:
      data.externalSignedPdfUrl !== undefined
        ? data.externalSignedPdfUrl
        : custom.externalSignedPdfUrl,
    clauseLibraryIds:
      data.clauseLibraryIds !== undefined
        ? data.clauseLibraryIds
        : custom.clauseLibraryIds,
    hasCalculationInput:
      Array.isArray(linesSource) ||
      (periodSource !== undefined && periodSource !== null) ||
      (calc.state !== undefined && calc.state !== null),
  };
}

function normalizeClauseIds(ids) {
  if (!Array.isArray(ids)) return [];
  return ids.map((id) => normalizeString(id, 120)).filter(Boolean);
}

function contributionFrom(data, fallback = {}) {
  const contribution =
    data.participantContribution && typeof data.participantContribution === 'object'
      ? data.participantContribution
      : {};
  const rawWeekly =
    contribution.boardAndLodgingWeekly !== undefined
      ? contribution.boardAndLodgingWeekly
      : fallback.boardAndLodgingWeekly;
  const rawFrequency =
    contribution.paymentFrequency !== undefined
      ? contribution.paymentFrequency
      : fallback.paymentFrequency;
  const weekly = Number(rawWeekly);
  const frequency = ['weekly', 'fortnightly', 'monthly'].includes(rawFrequency)
    ? rawFrequency
    : 'fortnightly';
  return {
    boardAndLodgingWeekly: Number.isFinite(weekly) && weekly > 0 ? Math.round(weekly * 100) / 100 : 0,
    paymentFrequency: frequency,
  };
}

/**
 * ServiceAgreementService (Milestone 4.2)
 * Manages NDIS Service Agreements and evaluates consent gates before
 * activating SIL Rosters of Care or converting quotes.
 */
class ServiceAgreementService {
  /**
   * List service agreements for an organization.
   * @param {string} organizationId
   * @param {Object} filter - { clientId, status, agreementType }
   * @returns {Promise<Array>}
   */
  async list(organizationId, { clientId, status, agreementType } = {}) {
    const query = { organizationId };
    if (clientId) query.clientId = clientId;
    if (status) query.status = status;
    if (agreementType) query.agreementType = agreementType;
    return ServiceAgreement.find(query).sort({ effectiveFrom: -1 });
  }

  /**
   * Get a single service agreement by ID.
   * @param {string} organizationId
   * @param {string} id
   * @returns {Promise<Object|null>}
   */
  async get(organizationId, id) {
    return ServiceAgreement.findOne({ _id: id, organizationId });
  }

  /**
   * Create a new service agreement.
   * @param {string} organizationId
   * @param {Object} data
   * @param {string} actor
   * @returns {Promise<Object>}
   */
  async create(organizationId, data, actor = '') {
    const client = await loadClientInOrg(organizationId, data.clientId);
    if (!client) {
      throw agreementError('Client not found in this organization.', 403, 'CROSS_ORG_CLIENT');
    }

    const customRequest = extractCustomRequest(data);
    const wantsCustom =
      data.source !== undefined ||
      data.custom !== undefined ||
      data.sections !== undefined ||
      data.lines !== undefined ||
      data.calculation !== undefined;

    let customBlock = null;
    let status = data.status || 'draft';
    if (wantsCustom) {
      const prepared = await this._buildCustomBlock(organizationId, data.clientId, customRequest, {
        effectiveFrom: data.effectiveFrom,
        effectiveTo: data.effectiveTo,
        participantContribution: data.participantContribution,
      });
      customBlock = {
        ...prepared.custom,
        createdBy: actor,
        createdAt: new Date(),
        history: [
          {
            at: new Date(),
            by: actor,
            action: 'created',
            note: prepared.custom.source === 'external' ? 'Recorded external agreement.' : 'Created custom agreement.',
          },
        ],
      };
      // Externally signed agreements may be recorded as signed/active straight
      // away when the admin confirms the signed PDF in the create payload.
      if (
        customBlock.source === 'external' &&
        customBlock.externalSignedPdfUrl &&
        data.externalSigned === true
      ) {
        status = data.status || 'signed';
        customBlock.externalSignedConfirmedAt = new Date();
        customBlock.externalSignedConfirmedBy = actor;
        customBlock.history.push({
          at: new Date(),
          by: actor,
          action: 'marked_externally_signed',
          note: 'Externally signed PDF attached and confirmed.',
        });
      }
    }

    const agreementNumber =
      data.agreementNumber ||
      `SA-${Date.now().toString(36).toUpperCase()}-${Math.floor(1000 + Math.random() * 9000)}`;

    const doc = await ServiceAgreement.create({
      organizationId,
      clientId: data.clientId,
      propertyId: data.propertyId || null,
      quoteId: data.quoteId || null,
      rosterOfCareId: data.rosterOfCareId || null,
      agreementNumber,
      agreementType: data.agreementType || 'sil',
      status,
      effectiveFrom: data.effectiveFrom ? new Date(data.effectiveFrom) : new Date(),
      effectiveTo: data.effectiveTo ? new Date(data.effectiveTo) : null,
      participantContribution: contributionFrom(data),
      nomineeConsent: data.nomineeConsent || {},
      notes: data.notes || '',
      custom: customBlock,
      createdBy: actor,
      updatedBy: actor,
    });

    logger.business('Service Agreement Created', {
      event: 'service_agreement_created',
      organizationId,
      agreementId: doc._id.toString(),
      agreementNumber: doc.agreementNumber,
      clientId: String(doc.clientId),
    });

    return doc;
  }

  /**
   * Built-in starter clause set for an AU state/territory, with placeholders
   * filled from the participant, provider and agreement period when known.
   */
  async getClauseStarter(organizationId, state = null, options = {}) {
    const [organization, client] = await Promise.all([
      loadOrganization(organizationId),
      options.clientId ? loadClientInOrg(organizationId, options.clientId) : null,
    ]);
    const rawState =
      state ||
      organization?.address?.state ||
      client?.clientState ||
      null;
    const resolvedCode = clauseLibrary.normalizeState(rawState);
    const context = {
      providerName:
        normalizeString(organization?.organizationName) ||
        normalizeString(organization?.name) ||
        'the provider',
      participantName: displayName(client) || 'the participant',
      nomineeName: normalizeString(options.nomineeName) || 'not applicable',
      effectiveFrom: normalizeString(options.effectiveFrom) || 'the start date',
      effectiveTo: normalizeString(options.effectiveTo) || 'the end date',
      paymentFrequency:
        normalizeString(options.paymentFrequency) || 'fortnightly',
    };
    const starter = clauseLibrary.getStarterClauses(resolvedCode, context);
    return {
      ...starter,
      stateCode: resolvedCode,
      states: clauseLibrary.listStateOptions(),
    };
  }

  /**
   * Live calculation preview for the builder wizard. Resolves the holiday
   * calendar (HolidayService), PH sibling items + prices, client/org
   * overrides, then runs the pure calculation engine. No persistence.
   */
  async previewCalculation(organizationId, payload = {}) {
    const client = payload.clientId
      ? await loadClientInOrg(organizationId, payload.clientId)
      : null;
    if (payload.clientId && !client) {
      throw agreementError('Client not found in this organization.', 403, 'CROSS_ORG_CLIENT');
    }
    const organization = await loadOrganization(organizationId);
    const explicitState = normalizeString(payload.state) || null;
    const resolvedState =
      clauseLibrary.normalizeState(explicitState) ||
      clauseLibrary.normalizeState(organization?.address?.state) ||
      clauseLibrary.normalizeState(client?.clientState) ||
      null;
    const period =
      payload.period &&
      (payload.period.from || payload.period.to)
        ? { from: payload.period.from, to: payload.period.to }
        : null;
    if (period && (!normalizeString(period.from) || !normalizeString(period.to))) {
      throw agreementError('Both period.from and period.to are required.', 400, 'INVALID_PERIOD');
    }
    const contribution = contributionFrom(payload);
    const calc = await calcService.buildCustomAgreementCalculation({
      organizationId,
      clientId: payload.clientId || null,
      lines: Array.isArray(payload.lines) ? payload.lines : [],
      period,
      state: resolvedState,
      asOf: payload.asOf || new Date(),
      holidays: payload.holidays !== undefined ? payload.holidays : null,
      boardAndLodgingWeekly: contribution.boardAndLodgingWeekly,
      paymentFrequency: contribution.paymentFrequency,
      deps: payload.deps || {},
    });
    return {
      ...calc,
      state: resolvedState,
      clientId: payload.clientId || null,
      boardAndLodgingWeekly: contribution.boardAndLodgingWeekly,
      paymentFrequency: contribution.paymentFrequency,
    };
  }

  /**
   * Mark an externally signed agreement as signed + attach the PDF. A single
   * admin confirmation is enough (resolved decision 2026-12-15); history
   * records who/when. Idempotent for an already-confirmed agreement.
   */
  async markExternallySigned(organizationId, id, payload = {}, actor = '') {
    const agreement = await ServiceAgreement.findOne({ _id: id, organizationId });
    if (!agreement) return null;

    const pdfUrl = normalizeString(
      payload.externalSignedPdfUrl ??
        payload.signedPdfUrl ??
        agreement.custom?.externalSignedPdfUrl ??
        agreement.signedPdfUrl,
    );
    if (!pdfUrl) {
      throw agreementError(
        'Attach the externally signed PDF before marking the agreement signed.',
        422,
        'EXTERNAL_SIGNED_PDF_REQUIRED',
      );
    }
    if (!agreement.custom) agreement.custom = {};
    const alreadyConfirmed = Boolean(agreement.custom.externalSignedConfirmedAt);
    if (!['signed', 'active'].includes(agreement.status)) {
      agreement.status = 'signed';
    }
    agreement.signedPdfUrl = pdfUrl;
    agreement.custom.source = 'external';
    agreement.custom.externalSignedPdfUrl = pdfUrl;
    agreement.custom.externalSignedConfirmedAt =
      agreement.custom.externalSignedConfirmedAt || new Date();
    agreement.custom.externalSignedConfirmedBy =
      agreement.custom.externalSignedConfirmedBy || actor;
    if (payload.signedBy || payload.role || !agreement.signedBy?.name) {
      agreement.signedBy = {
        name:
          normalizeString(payload.signedBy ?? payload.name) ||
          agreement.signedBy?.name ||
          '',
        role: ['participant', 'guardian', 'nominee', 'advocate', 'provider', ''].includes(
          payload.role ?? payload.signedByRole,
        )
          ? payload.role ?? payload.signedByRole
          : agreement.signedBy?.role || 'participant',
        signatureData: normalizeString(payload.signatureData) || agreement.signedBy?.signatureData || '',
        ipAddress: normalizeString(payload.ipAddress) || agreement.signedBy?.ipAddress || '',
      };
    }
    if (!agreement.signedAt) agreement.signedAt = new Date();
    agreement.updatedBy = actor;
    appendHistory(agreement, {
      by: actor,
      action: alreadyConfirmed ? 'external_sign_reedited' : 'marked_externally_signed',
      note:
        normalizeString(payload.note) ||
        (alreadyConfirmed
          ? 'Externally signed PDF updated.'
          : 'Externally signed PDF attached and confirmed.'),
    });

    await agreement.save();

    logger.business('Service Agreement Marked Externally Signed', {
      event: 'service_agreement_external_signed',
      organizationId,
      agreementId: agreement._id.toString(),
      agreementNumber: agreement.agreementNumber,
      by: actor,
    });

    return agreement;
  }

  /**
   * Update a custom agreement draft (or edit its sections/PDF/calculation).
   * Signed/active agreements cannot have their calculation changed; status
   * transitions to active/terminated are allowed.
   */
  async update(organizationId, id, data = {}, actor = '') {
    const agreement = await ServiceAgreement.findOne({ _id: id, organizationId });
    if (!agreement) return null;
    const wasLocked = ['signed', 'active', 'expired', 'terminated'].includes(
      agreement.status,
    );

    if (data.effectiveFrom !== undefined) {
      const parsed = data.effectiveFrom ? new Date(data.effectiveFrom) : null;
      if (parsed && Number.isNaN(parsed.getTime())) {
        throw agreementError('effectiveFrom is not a valid date.', 400, 'INVALID_DATE');
      }
      if (parsed) agreement.effectiveFrom = parsed;
    }
    if (data.effectiveTo !== undefined) {
      const parsed = data.effectiveTo ? new Date(data.effectiveTo) : null;
      if (parsed && Number.isNaN(parsed.getTime())) {
        throw agreementError('effectiveTo is not a valid date.', 400, 'INVALID_DATE');
      }
      agreement.effectiveTo = parsed;
    }
    if (data.status !== undefined) {
      const allowed = ['draft', 'pending_signature', 'signed', 'active', 'expired', 'terminated'];
      if (!allowed.includes(data.status)) {
        throw agreementError('Invalid agreement status.', 400, 'INVALID_STATUS');
      }
      agreement.status = data.status;
    }
    if (data.agreementType !== undefined) {
      const allowed = ['sil', 'core_supports', 'capacity_building', 'general'];
      if (allowed.includes(data.agreementType)) agreement.agreementType = data.agreementType;
    }
    if (data.notes !== undefined) agreement.notes = normalizeString(data.notes);
    if (data.participantContribution !== undefined) {
      const current = agreement.participantContribution || {};
      agreement.participantContribution = contributionFrom(data, {
        boardAndLodgingWeekly: current.boardAndLodgingWeekly || 0,
        paymentFrequency: current.paymentFrequency || 'fortnightly',
      });
    }
    if (data.nomineeConsent !== undefined && data.nomineeConsent && typeof data.nomineeConsent === 'object') {
      agreement.nomineeConsent = {
        nomineeName: normalizeString(data.nomineeConsent.nomineeName, 200),
        relationship: normalizeString(data.nomineeConsent.relationship, 120),
        paceEndorsed: Boolean(data.nomineeConsent.paceEndorsed),
      };
    }

    if (customFieldsPresent(data)) {
      const request = extractCustomRequest(data);
      // Editing the actual supports/calculation of a signed/active agreement
      // is refused; updating notes/PDF on an already-signed record is allowed.
      const changesSupports =
        request.lines !== undefined ||
        (request.period !== undefined && request.period !== null);
      if (wasLocked && changesSupports) {
        throw agreementError(
          'This agreement is already signed/active; its supports and calculation can no longer change.',
          409,
          'AGREEMENT_LOCKED',
        );
      }
      const next = await this._buildCustomBlock(
        organizationId,
        agreement.clientId,
        request,
        {
          effectiveFrom: agreement.effectiveFrom,
          effectiveTo: agreement.effectiveTo,
          participantContribution: agreement.participantContribution,
        },
        agreement.custom,
      );
      agreement.custom = next.custom;
      if (!agreement.custom.createdAt) agreement.custom.createdAt = new Date();
      if (!agreement.custom.createdBy) agreement.custom.createdBy = agreement.createdBy || actor;
      if (data.externalSigned === true && agreement.custom.source === 'external' && agreement.custom.externalSignedPdfUrl) {
        if (!['signed', 'active'].includes(agreement.status)) agreement.status = 'signed';
        agreement.signedPdfUrl = agreement.custom.externalSignedPdfUrl;
        agreement.custom.externalSignedConfirmedAt =
          agreement.custom.externalSignedConfirmedAt || new Date();
        agreement.custom.externalSignedConfirmedBy =
          agreement.custom.externalSignedConfirmedBy || actor;
        if (!agreement.signedAt) agreement.signedAt = new Date();
        appendHistory(agreement, {
          by: actor,
          action: 'marked_externally_signed',
          note: normalizeString(data.note) || 'Externally signed PDF attached and confirmed.',
        });
      } else {
        appendHistory(agreement, {
          by: actor,
          action: 'updated',
          note: normalizeString(data.note) || 'Agreement updated.',
        });
      }
    }
    if (data.externalSignedPdfUrl !== undefined && !agreement.custom) {
      // Keep the simple path predictable: a PDF on a plain agreement is the
      // signed copy; custom content is optional.
      agreement.signedPdfUrl = normalizeString(data.externalSignedPdfUrl);
    }
    agreement.updatedBy = actor;
    await agreement.save();
    return agreement;
  }

  /**
   * Build the persisted `custom` block from a request: sections (or the
   * state starter set), clause ids, source, external PDF, and the calculation
   * snapshot when lines/period are supplied.
   */
  async _buildCustomBlock(organizationId, clientId, request = {}, context = {}, existing = null) {
    const previous = existing || {};
    const client = await loadClientInOrg(organizationId, clientId);
    const organization = await loadOrganization(organizationId);
    const stateRaw =
      request.state ??
      previous.calculation?.state ??
      organization?.address?.state ??
      client?.clientState ??
      null;
    const state =
      clauseLibrary.normalizeState(stateRaw) ||
      normalizeString(stateRaw).toUpperCase() ||
      null;

    const source = request.source ?? previous.source ?? 'built';
    const externalSignedPdfUrl =
      request.externalSignedPdfUrl !== undefined
        ? normalizeString(request.externalSignedPdfUrl)
        : normalizeString(previous.externalSignedPdfUrl);

    let sections;
    if (request.sections !== undefined) {
      sections = normalizeSections(request.sections);
    } else if (Array.isArray(previous.sections)) {
      sections = normalizeSections(previous.sections);
    } else {
      const starter = await this.getClauseStarter(organizationId, state, {
        clientId,
        nomineeName: undefined,
        effectiveFrom: isoDate(context.effectiveFrom),
        effectiveTo: isoDate(context.effectiveTo),
        paymentFrequency: context.participantContribution?.paymentFrequency,
      });
      sections = normalizeSections(clauseLibrary.toSections(starter.clauses));
    }

    let calculation = previous.calculation || null;
    const hasCalculationInput =
      Array.isArray(request.lines) ||
      (request.period !== undefined && request.period !== null) ||
      (request.state !== undefined && request.state !== null);
    if (hasCalculationInput) {
      calculation = await this.previewCalculation(organizationId, {
        clientId,
        state,
        lines: Array.isArray(request.lines)
          ? request.lines
          : previous.calculation?.lines || [],
        period:
          request.period !== undefined
            ? request.period
            : previous.calculation?.period || null,
        participantContribution: context.participantContribution,
      });
    } else if (previous.calculation && state && previous.calculation.state !== state) {
      calculation = { ...previous.calculation, state };
    }

    const custom = {
      ...previous,
      createdBy: previous.createdBy || '',
      createdAt: previous.createdAt || null,
      sections,
      clauseLibraryIds: normalizeClauseIds(
        request.clauseLibraryIds ?? previous.clauseLibraryIds,
      ),
      calculation,
      source,
      externalSignedPdfUrl,
      externalSignedConfirmedAt: previous.externalSignedConfirmedAt || null,
      externalSignedConfirmedBy: previous.externalSignedConfirmedBy || '',
      history: Array.isArray(previous.history) ? previous.history : [],
    };
    return { custom };
  }

  /**
   * Sign an agreement with participant or nominee signature.
   * Transitions status to 'signed' (or 'active' if effectiveFrom <= now).
   * @param {string} organizationId
   * @param {string} id
   * @param {Object} signatureData - { name, role, signatureData, ipAddress }
   * @param {string} actor
   * @returns {Promise<Object|null>}
   */
  async sign(organizationId, id, signatureData = {}, actor = '') {
    const agreement = await ServiceAgreement.findOne({ _id: id, organizationId });
    if (!agreement) return null;

    agreement.status = 'signed';
    agreement.signedAt = new Date();
    agreement.signedBy = {
      name: signatureData.name || actor,
      role: signatureData.role || 'participant',
      signatureData: signatureData.signatureData || '',
      ipAddress: signatureData.ipAddress || '',
    };
    if (agreement.custom) {
      appendHistory(agreement, {
        by: actor,
        action: 'signed',
        note: `Signed by ${agreement.signedBy.name || 'participant'}.`,
      });
    }
    agreement.updatedBy = actor;

    await agreement.save();

    logger.business('Service Agreement Signed', {
      event: 'service_agreement_signed',
      organizationId,
      agreementId: agreement._id.toString(),
      signedBy: agreement.signedBy.name,
    });

    return agreement;
  }

  /**
   * Check if a participant has an active signed service agreement.
   * Required before activating a SIL Roster of Care (M4.2 Consent Gate).
   * @param {string} organizationId
   * @param {string} clientId
   * @param {Date} [atDate=new Date()]
   * @returns {Promise<{ hasActiveAgreement: boolean, agreement: Object|null, reason?: string }>}
   */
  async checkActiveAgreement(organizationId, clientId, atDate = new Date()) {
    const targetDate = atDate ? new Date(atDate) : new Date();

    const agreement = await ServiceAgreement.findOne({
      organizationId,
      clientId,
      status: { $in: ['signed', 'active'] },
      effectiveFrom: { $lte: targetDate },
      $or: [{ effectiveTo: null }, { effectiveTo: { $gte: targetDate } }],
    }).sort({ effectiveFrom: -1 });

    if (!agreement) {
      // Check if there is an expired or draft agreement to give specific diagnosis
      const anyAgreement = await ServiceAgreement.findOne({
        organizationId,
        clientId,
      }).sort({ createdAt: -1 });

      if (!anyAgreement) {
        return {
          hasActiveAgreement: false,
          agreement: null,
          reason: 'No Service Agreement exists for this participant.',
        };
      }

      if (anyAgreement.status === 'draft' || anyAgreement.status === 'pending_signature') {
        return {
          hasActiveAgreement: false,
          agreement: anyAgreement,
          reason: `Service Agreement (${anyAgreement.agreementNumber}) is in ${anyAgreement.status} status and has not been signed.`,
        };
      }

      if (anyAgreement.effectiveTo && anyAgreement.effectiveTo < targetDate) {
        return {
          hasActiveAgreement: false,
          agreement: anyAgreement,
          reason: `Service Agreement (${anyAgreement.agreementNumber}) expired on ${anyAgreement.effectiveTo.toISOString().slice(0, 10)}.`,
        };
      }

      return {
        hasActiveAgreement: false,
        agreement: anyAgreement,
        reason: `Service Agreement (${anyAgreement.agreementNumber}) is not active for the specified date.`,
      };
    }

    return {
      hasActiveAgreement: true,
      agreement,
    };
  }
}

module.exports = new ServiceAgreementService();
module.exports.ServiceAgreementService = ServiceAgreementService;

