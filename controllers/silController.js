const catchAsync = require('../utils/catchAsync');
const silPropertyService = require('../services/silPropertyService');
const silOccupancyService = require('../services/silOccupancyService');
const silRatioService = require('../services/silRatioService');
const silRosterService = require('../services/silRosterService');
const silQuoteService = require('../services/silQuoteService');
const silRosterOfCareService = require('../services/silRosterOfCareService');
const silBillingService = require('../services/silBillingService');
const ndisRegistrationPricingService = require('../services/ndisRegistrationPricingService');
const serviceAgreementService = require('../services/serviceAgreementService');
const serviceAgreementClauseService = require('../services/serviceAgreementClauseService');

/**
 * SIL management API (Phase 4). All handlers are org-scoped via the
 * authenticated user's organizationId.
 */
class SILController {
  _org(req) {
    // Multi-org admins select an organisation through the x-organization-id
    // header; requireOrgMembership validates it and exposes the resolved id.
    return req.organizationContext?.organizationId || req.user?.organizationId;
  }

  _actor(req) {
    return req.user?.email || '';
  }

  _requireOrg(req, res) {
    const org = this._org(req);
    if (!org) {
      res.status(400).json({
        success: false,
        code: 'MISSING_ORGANIZATION',
        message: 'Organization context is required.',
      });
      return null;
    }
    return org;
  }

  _handleError(res, error, fallback = 'Request failed') {
    const code = error.statusCode || 500;
    return res.status(code).json({
      success: false,
      code: error.code || 'SIL_ERROR',
      message: error.message || fallback,
    });
  }

  // ---- Properties ------------------------------------------------------

  listProperties = catchAsync(async (req, res) => {
    const org = this._requireOrg(req, res);
    if (!org) return;
    const properties = await silPropertyService.listProperties(org, {
      active: req.query.active !== undefined ? req.query.active === 'true' : undefined,
      state: req.query.state,
    });
    res.json({ success: true, data: { properties } });
  });

  getProperty = catchAsync(async (req, res) => {
    const org = this._requireOrg(req, res);
    if (!org) return;
    const property = await silPropertyService.getProperty(org, req.params.id);
    if (!property) {
      return res.status(404).json({ success: false, code: 'NOT_FOUND', message: 'Property not found.' });
    }
    res.json({ success: true, data: property });
  });

  createProperty = catchAsync(async (req, res) => {
    const org = this._requireOrg(req, res);
    if (!org) return;
    try {
      const property = await silPropertyService.createProperty(org, req.body, this._actor(req));
      res.status(201).json({ success: true, message: 'Property created.', data: property });
    } catch (error) {
      this._handleError(res, error);
    }
  });

  updateProperty = catchAsync(async (req, res) => {
    const org = this._requireOrg(req, res);
    if (!org) return;
    const property = await silPropertyService.updateProperty(org, req.params.id, req.body, this._actor(req));
    if (!property) {
      return res.status(404).json({ success: false, code: 'NOT_FOUND', message: 'Property not found.' });
    }
    res.json({ success: true, message: 'Property updated.', data: property });
  });

  deleteProperty = catchAsync(async (req, res) => {
    const org = this._requireOrg(req, res);
    if (!org) return;
    const property = await silPropertyService.deactivateProperty(org, req.params.id, this._actor(req));
    if (!property) {
      return res.status(404).json({ success: false, code: 'NOT_FOUND', message: 'Property not found.' });
    }
    res.json({ success: true, message: 'Property deactivated.' });
  });

  getVacancies = catchAsync(async (req, res) => {
    const org = this._requireOrg(req, res);
    if (!org) return;
    const board = await silPropertyService.getVacancies(org, req.params.id);
    if (!board) {
      return res.status(404).json({ success: false, code: 'NOT_FOUND', message: 'Property not found.' });
    }
    res.json({ success: true, data: board });
  });

  // ---- Occupancy -------------------------------------------------------

  listOccupancy = catchAsync(async (req, res) => {
    const org = this._requireOrg(req, res);
    if (!org) return;
    const occupancy = await silOccupancyService.listOccupancy(org, {
      propertyId: req.query.propertyId,
      clientId: req.query.clientId,
      status: req.query.status,
    });
    res.json({ success: true, data: { occupancy } });
  });

  createOccupancy = catchAsync(async (req, res) => {
    const org = this._requireOrg(req, res);
    if (!org) return;
    try {
      const occupancy = await silOccupancyService.createOccupancy(org, req.body, this._actor(req));
      res.status(201).json({ success: true, message: 'Occupancy created.', data: occupancy });
    } catch (error) {
      this._handleError(res, error);
    }
  });

  endOccupancy = catchAsync(async (req, res) => {
    const org = this._requireOrg(req, res);
    if (!org) return;
    try {
      const occupancy = await silOccupancyService.endOccupancy(org, req.params.id, req.body, this._actor(req));
      res.json({ success: true, message: 'Occupancy ended.', data: occupancy });
    } catch (error) {
      this._handleError(res, error);
    }
  });

  // ---- Absences (Milestone 2.1) ----------------------------------------

  recordAbsence = catchAsync(async (req, res) => {
    const org = this._requireOrg(req, res);
    if (!org) return;
    try {
      const absence = await silOccupancyService.recordAbsence(org, req.params.id, req.body, this._actor(req));
      res.status(201).json({ success: true, message: 'Absence recorded.', data: absence });
    } catch (error) {
      this._handleError(res, error);
    }
  });

  endOccupancyAbsence = catchAsync(async (req, res) => {
    const org = this._requireOrg(req, res);
    if (!org) return;
    try {
      const absence = await silOccupancyService.endAbsence(
        org,
        req.params.id,
        req.params.absenceId,
        req.body,
        this._actor(req),
      );
      res.json({ success: true, message: 'Absence ended.', data: absence });
    } catch (error) {
      this._handleError(res, error);
    }
  });

  listAbsences = catchAsync(async (req, res) => {
    const org = this._requireOrg(req, res);
    if (!org) return;
    const absences = await silOccupancyService.listAbsences(org, {
      occupancyId: req.query.occupancyId,
      clientId: req.query.clientId,
      propertyId: req.query.propertyId,
    });
    res.json({ success: true, data: { absences } });
  });

  // Explicit "email the client" action on a quote (Email Settings account).
  emailQuoteToClient = catchAsync(async (req, res) => {
    const org = this._requireOrg(req, res);
    if (!org) return;
    try {
      const result = await silQuoteService.emailQuoteToClient(
        org,
        req.params.id,
        this._actor(req),
      );
      res.json({
        success: true,
        message: 'Quote emailed to the client.',
        data: result,
      });
    } catch (error) {
      if (error.code === 'EMAIL_SETTINGS_MISSING') {
        return res.status(409).json({
          success: false,
          code: error.code,
          message: error.message,
        });
      }
      if (error.code === 'NOT_FOUND' || error.code === 'CLIENT_EMAIL_MISSING') {
        return res.status(404).json({
          success: false,
          code: error.code,
          message: error.message,
        });
      }
      throw error;
    }
  });

  // ---- Ratio rules -----------------------------------------------------

  listRatioRules = catchAsync(async (req, res) => {
    const org = this._requireOrg(req, res);
    if (!org) return;
    const rules = await silRatioService.listRules(org, {
      shiftType: req.query.shiftType,
      isActive: req.query.isActive !== undefined ? req.query.isActive === 'true' : undefined,
    });
    res.json({ success: true, data: { rules } });
  });

  createRatioRule = catchAsync(async (req, res) => {
    const org = this._requireOrg(req, res);
    if (!org) return;
    const rule = await silRatioService.createRule(org, req.body);
    res.status(201).json({ success: true, message: 'Ratio rule created.', data: rule });
  });

  updateRatioRule = catchAsync(async (req, res) => {
    const org = this._requireOrg(req, res);
    if (!org) return;
    const rule = await silRatioService.updateRule(org, req.params.id, req.body);
    if (!rule) {
      return res.status(404).json({ success: false, code: 'NOT_FOUND', message: 'Ratio rule not found.' });
    }
    res.json({ success: true, message: 'Ratio rule updated.', data: rule });
  });

  deleteRatioRule = catchAsync(async (req, res) => {
    const org = this._requireOrg(req, res);
    if (!org) return;
    const rule = await silRatioService.deleteRule(org, req.params.id);
    if (!rule) {
      return res.status(404).json({ success: false, code: 'NOT_FOUND', message: 'Ratio rule not found.' });
    }
    res.json({ success: true, message: 'Ratio rule deactivated.' });
  });

  // ---- Rosters ---------------------------------------------------------

  getRoster = catchAsync(async (req, res) => {
    const org = this._requireOrg(req, res);
    if (!org) return;
    const roster = await silRosterService.getRoster(org, req.query.propertyId, req.query.weekStarting);
    res.json({ success: true, data: roster });
  });

  buildRoster = catchAsync(async (req, res) => {
    const org = this._requireOrg(req, res);
    if (!org) return;
    try {
      const roster = await silRosterService.buildRoster(
        org,
        { propertyId: req.body.propertyId, weekStarting: req.body.weekStarting },
        this._actor(req),
      );
      res.status(201).json({ success: true, message: 'Roster built.', data: roster });
    } catch (error) {
      this._handleError(res, error);
    }
  });

  updateRoster = catchAsync(async (req, res) => {
    const org = this._requireOrg(req, res);
    if (!org) return;
    const roster = await silRosterService.updateRoster(org, req.params.id, req.body, this._actor(req));
    if (!roster) {
      return res.status(404).json({ success: false, code: 'NOT_FOUND', message: 'Roster not found.' });
    }
    res.json({ success: true, message: 'Roster updated.', data: roster });
  });

  publishRoster = catchAsync(async (req, res) => {
    const org = this._requireOrg(req, res);
    if (!org) return;
    // Milestone 6.2: Preserve undefined when blockOnRatioBreach is omitted in request body,
    // so Organization.settings.sil.blockOnRatioBreach can take precedence as intended.
    const blockOverride =
      req.body?.blockOnRatioBreach !== undefined
        ? req.body.blockOnRatioBreach === true
        : undefined;
    const result = await silRosterService.publishRoster(
      org,
      req.params.id,
      { blockOnRatioBreach: blockOverride },
      this._actor(req),
    );
    if (result.notFound) {
      return res.status(404).json({ success: false, code: 'NOT_FOUND', message: 'Roster not found.' });
    }
    if (result.blocked) {
      return res.status(409).json({
        success: false,
        code: 'RATIO_BREACH',
        message: 'Roster has understaffed shifts and blocking is enabled.',
        data: { roster: result.roster, understaffed: result.understaffed },
      });
    }
    res.json({ success: true, message: 'Roster published.', data: result.roster });
  });

  getRosterCompliance = catchAsync(async (req, res) => {
    const org = this._requireOrg(req, res);
    if (!org) return;
    const report = await silRosterService.getCompliance(org, req.params.id);
    if (!report) {
      return res.status(404).json({ success: false, code: 'NOT_FOUND', message: 'Roster not found.' });
    }
    res.json({ success: true, data: report });
  });

  // Staff one roster entry through the SIL-owned seam (Shift.employeeId).
  // Registered-org gate parity with the rest of the SIL module, fail-closed.
  staffRosterEntry = catchAsync(async (req, res) => {
    const org = await this._requireRegisteredOrg(req, res);
    if (!org) return;
    const result = await silRosterService.staffRosterEntry(
      org,
      req.params.id,
      req.body || {},
    );
    if (result.notFound) {
      return res
        .status(404)
        .json({ success: false, code: 'NOT_FOUND', message: 'Roster not found.' });
    }
    if (result.shiftNotFound) {
      return res.status(404).json({
        success: false,
        code: 'SHIFT_NOT_FOUND',
        message: 'Shift not found in this organisation.',
      });
    }
    if (result.employeeNotFound || result.employeeNotInOrg) {
      return res.status(422).json({
        success: false,
        code: 'EMPLOYEE_NOT_IN_ORG',
        message: 'Employee is not an active member of this organisation.',
      });
    }
    res.json({ success: true, data: { roster: result.roster } });
  });

  // ---- Quotes ----------------------------------------------------------

  listQuotes = catchAsync(async (req, res) => {
    const org = this._requireOrg(req, res);
    if (!org) return;
    const quotes = await silQuoteService.listQuotes(org, {
      clientId: req.query.clientId,
      status: req.query.status,
    });
    res.json({ success: true, data: { quotes } });
  });

  getQuote = catchAsync(async (req, res) => {
    const org = this._requireOrg(req, res);
    if (!org) return;
    const quote = await silQuoteService.getQuote(org, req.params.id);
    if (!quote) {
      return res.status(404).json({ success: false, code: 'NOT_FOUND', message: 'Quote not found.' });
    }
    res.json({ success: true, data: quote });
  });

  createQuote = catchAsync(async (req, res) => {
    const org = this._requireOrg(req, res);
    if (!org) return;
    const quote = await silQuoteService.buildQuote(org, req.body, this._actor(req));
    res.status(201).json({ success: true, message: 'Quote created.', data: quote });
  });

  updateQuote = catchAsync(async (req, res) => {
    const org = this._requireOrg(req, res);
    if (!org) return;
    const quote = await silQuoteService.updateQuote(org, req.params.id, req.body, this._actor(req));
    if (!quote) {
      return res.status(404).json({ success: false, code: 'NOT_FOUND', message: 'Quote not found.' });
    }
    res.json({ success: true, message: 'Quote updated.', data: quote });
  });

  sendQuote = catchAsync(async (req, res) => {
    const org = this._requireOrg(req, res);
    if (!org) return;
    const quote = await silQuoteService.sendQuote(org, req.params.id, this._actor(req));
    if (!quote) {
      return res.status(409).json({ success: false, code: 'INVALID_STATE', message: 'Quote cannot be sent.' });
    }
    res.json({ success: true, message: 'Quote sent.', data: quote });
  });

  acceptQuote = catchAsync(async (req, res) => {
    const org = this._requireOrg(req, res);
    if (!org) return;
    // Milestone 6.1: Pass signature payload from req.body to acceptQuote
    const result = await silQuoteService.acceptQuote(
      org,
      req.params.id,
      req.body || {},
      this._actor(req),
    );
    if (result.notFound) {
      return res.status(404).json({ success: false, code: 'NOT_FOUND', message: 'Quote not found.' });
    }
    if (result.blocked) {
      return res.status(409).json({
        success: false,
        code: 'PRICE_VALIDATION_FAILED',
        message: 'Quote has lines that fail price validation.',
        data: { failing: result.failing },
      });
    }
    res.json({
      success: true,
      message: 'Quote accepted.',
      data: result.quote,
      agreement: result.agreement || null,
    });
  });

  declineQuote = catchAsync(async (req, res) => {
    const org = this._requireOrg(req, res);
    if (!org) return;
    const quote = await silQuoteService.declineQuote(org, req.params.id, this._actor(req));
    if (!quote) {
      return res.status(404).json({ success: false, code: 'NOT_FOUND', message: 'Quote not found.' });
    }
    res.json({ success: true, message: 'Quote declined.', data: quote });
  });

  convertQuote = catchAsync(async (req, res) => {
    const org = this._requireOrg(req, res);
    if (!org) return;
    const result = await silQuoteService.convertToRosterOfCare(org, req.params.id, req.body, this._actor(req));
    if (result.notFound) {
      return res.status(404).json({ success: false, code: 'NOT_FOUND', message: 'Quote not found.' });
    }
    if (result.invalidState) {
      return res.status(409).json({
        success: false,
        code: 'INVALID_STATE',
        message: `Only accepted quotes can be converted (current: ${result.status}).`,
      });
    }
    if (result.conflict) {
      return res.status(409).json({
        success: false,
        code: 'ROC_CONFLICT',
        message: 'This client already has an active roster of care.',
        data: { rosterOfCareId: result.existing?._id?.toString?.() ?? null },
      });
    }
    res.status(201).json({
      success: true,
      message: 'Quote converted to roster of care.',
      data: { quote: result.quote, rosterOfCare: result.rosterOfCare },
    });
  });

  // ---- Rosters of care -------------------------------------------------

  listRostersOfCare = catchAsync(async (req, res) => {
    const org = this._requireOrg(req, res);
    if (!org) return;
    const rosters = await silRosterOfCareService.list(org, {
      clientId: req.query.clientId,
      status: req.query.status,
    });
    res.json({ success: true, data: { rostersOfCare: rosters } });
  });

  getRosterOfCare = catchAsync(async (req, res) => {
    const org = this._requireOrg(req, res);
    if (!org) return;
    const roc = await silRosterOfCareService.get(org, req.params.id);
    if (!roc) {
      return res.status(404).json({ success: false, code: 'NOT_FOUND', message: 'Roster of care not found.' });
    }
    res.json({ success: true, data: roc });
  });

  updateRosterOfCare = catchAsync(async (req, res) => {
    const org = this._requireOrg(req, res);
    if (!org) return;
    const roc = await silRosterOfCareService.update(org, req.params.id, req.body, this._actor(req));
    if (!roc) {
      return res.status(404).json({ success: false, code: 'NOT_FOUND', message: 'Roster of care not found.' });
    }
    // Milestone 4.2 Consent Gate:
    // If activation is blocked due to missing signed service agreement, return 409 Conflict.
    if (roc.consentRequired) {
      return res.status(409).json({
        success: false,
        code: 'SERVICE_AGREEMENT_REQUIRED',
        message: roc.message,
        data: roc,
      });
    }
    res.json({ success: true, message: 'Roster of care updated.', data: roc });
  });

  reviewRosterOfCare = catchAsync(async (req, res) => {
    const org = this._requireOrg(req, res);
    if (!org) return;
    const roc = await silRosterOfCareService.review(org, req.params.id, req.body, this._actor(req));
    if (!roc) {
      return res.status(404).json({ success: false, code: 'NOT_FOUND', message: 'Roster of care not found.' });
    }
    res.json({ success: true, message: 'Roster of care reviewed.', data: roc });
  });

  /**
   * Materialise an active RoC's agreed weekly pattern into that week's shifts
   * (unassigned) so staff can be assigned in one place.
   */
  materializeRosterOfCareShifts = catchAsync(async (req, res) => {
    const org = this._requireOrg(req, res);
    if (!org) return;
    const result = await silRosterService.materializeRocShifts(
      org,
      req.params.id,
      { weekStarting: req.body.weekStarting, timezone: req.body.timezone },
      this._actor(req),
    );
    if (result.notFound) {
      return res.status(404).json({ success: false, code: 'NOT_FOUND', message: 'Roster of care not found.' });
    }
    if (result.invalidState) {
      return res.status(409).json({
        success: false,
        code: 'INVALID_STATE',
        message: `Only an active roster of care can be planned (current: ${result.status}).`,
      });
    }
    if (result.clientNotFound) {
      return res.status(404).json({ success: false, code: 'CLIENT_NOT_FOUND', message: 'Client not found.' });
    }
    if (result.noPattern) {
      return res.status(409).json({
        success: false,
        code: 'NO_PATTERN',
        message: 'This roster of care has no agreed days/times. Add a weekly pattern to its supports first.',
      });
    }
    res.status(201).json({
      success: true,
      message: `Planned ${result.created.length} shift(s)${result.skipped.length ? ` (${result.skipped.length} already existed)` : ''}.`,
      data: {
        rosterOfCareId: String(result.roc._id),
        weekStarting: result.week,
        created: result.created.length,
        skipped: result.skipped.length,
        shiftIds: result.created.map((s) => s._id?.toString?.()),
      },
    });
  });

  /**
   * Bill one period of an active roster of care. Produces a client invoice
   * whose funding route (claim CSV vs PDF) is stamped from the participant's
   * funding type. See docs/SIL_MANAGEMENT_SPEC.md section 7.
   */
  /**
   * SIL invoicing is a registered-provider product: gate on the explicit
   * registration status (registered only) so unregistered or still-applying
   * organisations cannot generate or dispatch SIL invoices.
   */
  _requireRegisteredOrg = async (req, res) => {
    // _org() yields the organisation ID (context/header), not a document.
    const orgId = this._requireOrg(req, res);
    if (!orgId) return null;
    const reg = await ndisRegistrationPricingService.getRegistrationStatus(
      orgId,
    );
    // Fail-closed here (unlike the pricing path, which degrades to
    // "registered"): an unresolvable organisation must NOT open SIL.
    if (!reg.found || reg.status !== 'registered') {
      res.status(403).json({
        success: false,
        code: 'SIL_REQUIRES_REGISTERED_ORG',
        message: reg.found
          ? `SIL invoicing requires an NDIS-registered organisation (current status: ${reg.status}).`
          : 'SIL invoicing requires an NDIS-registered organisation (organisation not found).',
      });
      return null;
    }
    return orgId;
  };

  generateRosterOfCareInvoice = catchAsync(async (req, res) => {
    const org = await this._requireRegisteredOrg(req, res);
    if (!org) return;
    // Milestone 7.1: Support client-supplied idempotency key via header or body
    const idempotencyKey = req.headers['x-idempotency-key'] || req.body.idempotencyKey || null;

    const result = await silBillingService.generateInvoiceFromRosterOfCare(
      org,
      req.params.id,
      {
        from: req.body.from,
        to: req.body.to,
        dueDate: req.body.dueDate,
        mode: req.body.mode,
        idempotencyKey,
      },
      this._actor(req),
    );
    if (result.notFound) {
      return res.status(404).json({ success: false, code: 'NOT_FOUND', message: 'Roster of care not found.' });
    }
    if (result.clientNotFound) {
      return res.status(404).json({ success: false, code: 'CLIENT_NOT_FOUND', message: 'Participant not found.' });
    }
    if (result.invalidPeriod) {
      return res.status(400).json({ success: false, code: 'INVALID_PERIOD', message: result.message });
    }
    if (result.invalidState) {
      return res.status(409).json({
        success: false,
        code: 'INVALID_STATE',
        message: result.message || `Only an active roster of care can be invoiced (current: ${result.status}).`,
      });
    }
    if (result.conflict) {
      return res.status(409).json({
        success: false,
        code: 'DUPLICATE_PERIOD',
        message: 'This roster of care has already been invoiced for that period.',
        data: { invoiceId: result.existingInvoiceId },
      });
    }
    // Milestone 7.1: Return 200 on idempotent replay with isIdempotentReplay flag
    if (result.isIdempotentReplay) {
      return res.status(200).json({
        success: true,
        isIdempotentReplay: true,
        message: 'Roster of care invoice retrieved (idempotent replay).',
        data: {
          invoiceId: result.invoice?._id,
          invoiceNumber: result.invoice?.invoiceNumber,
          billing: result.billing,
          budgetWarning: result.invoice?.metadata?.planBudgetValidation?.budgetWarning || null,
          budgetDrawdown: result.invoice?.metadata?.planBudgetValidation?.budgetDrawdown || null,
        },
      });
    }

    res.status(201).json({
      success: true,
      message: 'Roster of care invoiced.',
      data: {
        invoiceId: result.invoice?._id,
        invoiceNumber: result.invoice?.invoiceNumber,
        billing: result.billing,
        // Milestone 6.3: Surface budget warnings & drawdown metrics if present
        budgetWarning: result.invoice?.metadata?.planBudgetValidation?.budgetWarning || null,
        budgetDrawdown: result.invoice?.metadata?.planBudgetValidation?.budgetDrawdown || null,
      },
    });
  });

  /**
   * Milestone 7.3: Dispatch a SIL invoice PDF to the plan manager or participant.
   * Updates workflow status to 'sent' and logs dispatch metadata.
   */
  dispatchInvoice = catchAsync(async (req, res) => {
    const org = await this._requireRegisteredOrg(req, res);
    if (!org) return;
    const invoiceId = req.params.id;
    const result = await silBillingService.dispatchInvoice(org, invoiceId, {
      actor: this._actor(req),
      dispatchMethod: req.body.dispatchMethod || 'email',
      recipientEmail: req.body.recipientEmail,
    });
    if (result.notFound) {
      return res.status(404).json({ success: false, code: 'NOT_FOUND', message: 'Invoice not found.' });
    }
    res.json({
      success: true,
      message: result.message || 'Invoice dispatched successfully.',
      data: result.data,
    });
  });

  // ---- Service Agreements (Milestone 4.2) -----------------------------

  listServiceAgreements = catchAsync(async (req, res) => {
    const org = this._requireOrg(req, res);
    if (!org) return;
    const agreements = await serviceAgreementService.list(org, {
      clientId: req.query.clientId,
      status: req.query.status,
      agreementType: req.query.agreementType,
    });
    res.json({ success: true, data: { serviceAgreements: agreements } });
  });

  getServiceAgreement = catchAsync(async (req, res) => {
    const org = this._requireOrg(req, res);
    if (!org) return;
    const agreement = await serviceAgreementService.get(org, req.params.id);
    if (!agreement) {
      return res.status(404).json({ success: false, code: 'NOT_FOUND', message: 'Service agreement not found.' });
    }
    res.json({ success: true, data: agreement });
  });

  createServiceAgreement = catchAsync(async (req, res) => {
    const org = this._requireOrg(req, res);
    if (!org) return;
    try {
      const agreement = await serviceAgreementService.create(org, req.body, this._actor(req));
      res.status(201).json({ success: true, message: 'Service agreement created.', data: agreement });
    } catch (error) {
      this._handleError(res, error);
    }
  });

  updateServiceAgreement = catchAsync(async (req, res) => {
    const org = this._requireOrg(req, res);
    if (!org) return;
    try {
      const agreement = await serviceAgreementService.update(
        org,
        req.params.id,
        req.body,
        this._actor(req),
      );
      if (!agreement) {
        return res.status(404).json({ success: false, code: 'NOT_FOUND', message: 'Service agreement not found.' });
      }
      res.json({ success: true, message: 'Service agreement updated.', data: agreement });
    } catch (error) {
      this._handleError(res, error);
    }
  });

  signServiceAgreement = catchAsync(async (req, res) => {
    const org = this._requireOrg(req, res);
    if (!org) return;
    try {
      const agreement = await serviceAgreementService.sign(org, req.params.id, req.body, this._actor(req));
      if (!agreement) {
        return res.status(404).json({ success: false, code: 'NOT_FOUND', message: 'Service agreement not found.' });
      }
      res.json({ success: true, message: 'Service agreement signed.', data: agreement });
    } catch (error) {
      this._handleError(res, error);
    }
  });

  sendServiceAgreementForSignature = catchAsync(async (req, res) => {
    const org = this._requireOrg(req, res);
    if (!org) return;
    try {
      const result = await serviceAgreementService.sendForSignature(
        org,
        req.params.id,
        this._actor(req),
      );
      if (!result) {
        return res.status(404).json({ success: false, code: 'NOT_FOUND', message: 'Service agreement not found.' });
      }
      res.json({
        success: true,
        message: 'Agreement sent for signature.',
        data: {
          agreement: result.agreement,
          emailedTo: result.emailedTo,
        },
      });
    } catch (error) {
      this._handleError(res, error);
    }
  });

  markServiceAgreementExternallySigned = catchAsync(async (req, res) => {
    const org = this._requireOrg(req, res);
    if (!org) return;
    try {
      const agreement = await serviceAgreementService.markExternallySigned(
        org,
        req.params.id,
        req.body,
        this._actor(req),
      );
      if (!agreement) {
        return res.status(404).json({ success: false, code: 'NOT_FOUND', message: 'Service agreement not found.' });
      }
      res.json({
        success: true,
        message: 'Agreement marked as externally signed.',
        data: agreement,
      });
    } catch (error) {
      this._handleError(res, error);
    }
  });

  // ---- Organisation clause library -------------------------------------
  // Reusable clauses owned by the organisation. Inserting one into an
  // agreement copies its text into the agreement's sections, so library edits
  // never change an agreement that is already drafted/signed.

  listServiceAgreementClauses = catchAsync(async (req, res) => {
    const org = this._requireOrg(req, res);
    if (!org) return;
    const clauses = await serviceAgreementClauseService.list(org, {
      includeInactive: req.query.includeInactive === 'true',
      state: req.query.state || null,
    });
    res.json({ success: true, data: { clauses } });
  });

  createServiceAgreementClause = catchAsync(async (req, res) => {
    const org = this._requireOrg(req, res);
    if (!org) return;
    try {
      const clause = await serviceAgreementClauseService.create(
        org,
        req.body,
        this._actor(req),
      );
      res.status(201).json({
        success: true,
        message: 'Clause created.',
        data: clause,
      });
    } catch (error) {
      this._handleError(res, error);
    }
  });

  updateServiceAgreementClause = catchAsync(async (req, res) => {
    const org = this._requireOrg(req, res);
    if (!org) return;
    try {
      const clause = await serviceAgreementClauseService.update(
        org,
        req.params.clauseId,
        req.body,
        this._actor(req),
      );
      if (!clause) {
        return res.status(404).json({
          success: false,
          code: 'NOT_FOUND',
          message: 'Clause not found.',
        });
      }
      res.json({ success: true, message: 'Clause updated.', data: clause });
    } catch (error) {
      this._handleError(res, error);
    }
  });

  deleteServiceAgreementClause = catchAsync(async (req, res) => {
    const org = this._requireOrg(req, res);
    if (!org) return;
    const clause = await serviceAgreementClauseService.deactivate(
      org,
      req.params.clauseId,
      this._actor(req),
    );
    if (!clause) {
      return res.status(404).json({
        success: false,
        code: 'NOT_FOUND',
        message: 'Clause not found.',
      });
    }
    res.json({ success: true, message: 'Clause deactivated.' });
  });

  importServiceAgreementClauseStarter = catchAsync(async (req, res) => {
    const org = this._requireOrg(req, res);
    if (!org) return;
    try {
      const result = await serviceAgreementClauseService.importStarter(
        org,
        { state: req.body?.state || null, actor: this._actor(req) },
      );
      res.status(201).json({
        success: true,
        message: 'Starter clauses imported.',
        data: result,
      });
    } catch (error) {
      this._handleError(res, error);
    }
  });

  getAgreementClauseStarter = catchAsync(async (req, res) => {
    const org = this._requireOrg(req, res);
    if (!org) return;
    const data = await serviceAgreementService.getClauseStarter(org, req.query.state || null, {
      clientId: req.query.clientId || null,
      nomineeName: req.query.nomineeName || '',
      effectiveFrom: req.query.effectiveFrom || '',
      effectiveTo: req.query.effectiveTo || '',
      paymentFrequency: req.query.paymentFrequency || '',
    });
    res.json({ success: true, data });
  });

  previewAgreementCalculation = catchAsync(async (req, res) => {
    const org = this._requireOrg(req, res);
    if (!org) return;
    try {
      const data = await serviceAgreementService.previewCalculation(org, req.body || {});
      res.json({ success: true, data });
    } catch (error) {
      this._handleError(res, error);
    }
  });

  uploadServiceAgreementPdf = catchAsync(async (req, res) => {
    if (!req.file) {
      return res.status(400).json({
        success: false,
        code: 'NO_FILE',
        message: 'No file uploaded.',
      });
    }
    const originalName = String(req.file.originalname || '');
    const isPdf =
      req.file.mimetype === 'application/pdf' || /\.pdf$/i.test(originalName);
    if (!isPdf) {
      return res.status(400).json({
        success: false,
        code: 'INVALID_FILE_TYPE',
        message: 'Only PDF files can be attached to a service agreement.',
      });
    }
    const { buildFileProxyUrl } = require('./fileController');
    let fileUrl;
    if (req.file.location || req.file.key) {
      const key = String(req.file.key || '').replace(/^\/+/, '');
      const sourceUrl =
        req.file.location ||
        `https://${process.env.R2_BUCKET_NAME}.${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com/${key}`;
      fileUrl = buildFileProxyUrl(req, sourceUrl);
    } else if (req.file.filename) {
      const protocol = req.protocol || 'https';
      const host = req.get('host');
      fileUrl = `${protocol}://${host}/uploads/${req.file.filename}`;
    } else {
      return res.status(500).json({
        success: false,
        code: 'UPLOAD_FAILED',
        message: 'Upload did not produce a stored file.',
      });
    }
    res.status(201).json({
      success: true,
      message: 'Signed agreement PDF uploaded.',
      data: { fileUrl, filename: originalName, mimetype: 'application/pdf' },
    });
  });

  checkServiceAgreement = catchAsync(async (req, res) => {
    const org = this._requireOrg(req, res);
    if (!org) return;
    const result = await serviceAgreementService.checkActiveAgreement(org, req.params.clientId, req.query.atDate);
    res.json({ success: true, data: result });
  });
}

module.exports = new SILController();
