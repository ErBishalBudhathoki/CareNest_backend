const SILQuote = require('../models/SILQuote');
const SILRosterOfCare = require('../models/SILRosterOfCare');
const Client = require('../models/Client');
const clientPortalService = require('./clientPortalService');
// Milestone 6.1: ServiceAgreement model for auto-linking upon quote digital signature
const ServiceAgreement = require('../models/ServiceAgreement');
const { priceValidationService } = require('./priceValidationService');
const logger = require('../config/logger');

/**
 * SIL quoting and roster-of-care conversion (Phase 4).
 * See docs/SIL_MANAGEMENT_SPEC.md sections 3.5, 3.6, 4 and 8.
 */
class SILQuoteService {
  async listQuotes(organizationId, { clientId, status } = {}) {
    const filter = { organizationId };
    if (clientId) filter.clientId = clientId;
    if (status) filter.status = status;
    return SILQuote.find(filter).sort({ createdAt: -1 });
  }

  async getQuote(organizationId, id) {
    return SILQuote.findOne({ _id: id, organizationId });
  }

  /**
   * Create a quote, validating every line against NDIS price caps.
   * @param {Object} data - { clientId, propertyId?, fundingType?, validUntil?, lines:[...] }
   */
  async buildQuote(organizationId, data, actor = '') {
    // A quote may only reference a participant (and property) in this
    // organisation; otherwise it creates a cross-tenant reference that later
    // fails billing and confuses the roster-of-care screen.
    const Client = require('../models/Client');
    const SILProperty = require('../models/SILProperty');

    const client = await Client.findOne({
      _id: data.clientId,
      organizationId,
    })
      .select('_id')
      .lean();
    if (!client) {
      const err = new Error('Client not found in this organization.');
      err.statusCode = 403;
      err.code = 'CROSS_ORG_CLIENT';
      throw err;
    }

    if (data.propertyId) {
      const property = await SILProperty.findOne({
        _id: data.propertyId,
        organizationId,
      })
        .select('_id')
        .lean();
      if (!property) {
        const err = new Error('Property not found in this organization.');
        err.statusCode = 403;
        err.code = 'CROSS_ORG_PROPERTY';
        throw err;
      }
    }

    const lines = await this._priceLines(data.lines || [], organizationId);
    this._assertNdiaManagedCaps(data.fundingType || 'plan_managed', lines);
    const totals = this._totals(lines);

    const quote = await SILQuote.create({
      organizationId,
      clientId: data.clientId,
      propertyId: data.propertyId || null,
      fundingType: data.fundingType || 'plan_managed',
      validUntil: data.validUntil || null,
      lines,
      totals,
      status: 'draft',
      createdBy: actor,
      updatedBy: actor,
    });

    logger.business('SIL Quote Created', {
      event: 'sil_quote_created',
      organizationId,
      quoteId: quote._id.toString(),
      weeklyAmount: totals.weeklyAmount,
    });

    return quote;
  }

  async updateQuote(organizationId, id, data, actor = '') {
    const quote = await SILQuote.findOne({ _id: id, organizationId });
    if (!quote) return null;

    if (Array.isArray(data.lines)) {
      quote.lines = await this._priceLines(data.lines, organizationId);
      this._assertNdiaManagedCaps(
        data.fundingType || quote.fundingType,
        quote.lines,
      );
      quote.totals = this._totals(quote.lines);
    }
    if (data.fundingType !== undefined) quote.fundingType = data.fundingType;
    if (data.validUntil !== undefined) quote.validUntil = data.validUntil;
    if (data.propertyId !== undefined) quote.propertyId = data.propertyId;
    quote.updatedBy = actor;
    await quote.save();
    return quote;
  }

  async sendQuote(organizationId, id, actor = '') {
    const quote = await SILQuote.findOneAndUpdate(
      { _id: id, organizationId, status: 'draft' },
      { status: 'sent', updatedBy: actor },
      { new: true },
    );
    return quote;
  }

  /**
   * Accept a quote. Refuses when any line failed cap validation.
   * Milestone 6.1: Captures digital e-signature and auto-generates/links an active ServiceAgreement.
   * Auto-generating the ServiceAgreement automatically satisfies the Milestone 4.2 Consent Gate
   * when the quote is converted to an active SIL Roster of Care.
   *
   * @param {string} organizationId
   * @param {string} id
   * @param {Object|string} [signaturePayloadOrActor={}] - Signature payload or actor email if legacy call
   * @param {string} [actor=''] - Actor email
   * @returns {Promise<Object>}
   */
  /**
   * Explicit "email the client" action (guide Step 6/8): sends the quote
   * summary through the organisation's own Gmail account (Email Settings).
   * Throws NOT_FOUND / CLIENT_EMAIL_MISSING / EMAIL_SETTINGS_MISSING; the
   * controller maps those to honest HTTP statuses.
   */
  async emailQuoteToClient(organizationId, quoteId, actorEmail) {
    const quote = await SILQuote.findOne({
      _id: quoteId,
      organizationId: String(organizationId),
    });
    if (!quote) {
      const err = new Error('Quote not found.');
      err.code = 'NOT_FOUND';
      throw err;
    }
    const client = await Client.findById(quote.clientId);
    const to = client?.clientEmail;
    if (!to) {
      const err = new Error('Client has no email address on file.');
      err.code = 'CLIENT_EMAIL_MISSING';
      throw err;
    }

    const Organization = require('../models/Organization');
    const org = await Organization.findById(organizationId);
    const lines = (quote.lines || [])
      .map(
        (l) =>
          `<li>${l.supportNumber}${l.supportName ? ' — ' + l.supportName : ''} (${l.hoursPerWeek} h/week @ $${l.unitPrice})</li>`,
      )
      .join('');
    const totals = quote.totals || {};
    const html =
      `<p>Hello,</p>` +
      `<p>${org?.name || 'Your provider'} has sent you a SIL quote for your review.</p>` +
      `<p>Agreed supports:</p><ul>${lines}</ul>` +
      `<p>Weekly total: <strong>$${totals.weeklyAmount ?? 0}</strong></p>` +
      `<p>You can review and sign it any time from your Carenest client portal: open the portal, find <strong>Your SIL quotes</strong>, and sign with your own account.</p>`;

    const orgMailService = require('./orgMailService');
    await orgMailService.sendOrgMail({
      organizationId,
      userEmail: actorEmail,
      to,
      subject: `Your SIL quote from ${org?.name || 'your provider'}`,
      html,
    });
    return { to };
  }

  async acceptQuote(organizationId, id, signaturePayloadOrActor = {}, actor = '') {
    const quote = await SILQuote.findOne({ _id: id, organizationId });
    if (!quote) return { notFound: true };

    const failing = quote.lines.filter((l) => l.priceValidation && l.priceValidation.passed === false);
    if (failing.length > 0) {
      return { blocked: true, failing };
    }

    // Support legacy signature (organizationId, id, actor) where 3rd arg is string
    let payload = signaturePayloadOrActor;
    let actorEmail = actor;
    if (typeof signaturePayloadOrActor === 'string') {
      actorEmail = signaturePayloadOrActor;
      payload = {};
    } else if (!actorEmail && payload.actor) {
      actorEmail = payload.actor;
    }

    const signedBy = payload.signedBy || payload.name || actorEmail || 'Authorized Signatory';
    const signatoryRole = payload.signatoryRole || payload.role || 'participant';
    const signatureData = payload.signatureData || '';
    const ipAddress = payload.ipAddress || '';

    // Record digital e-signature on the quote
    quote.signature = {
      signedBy,
      signatoryRole,
      signatureData,
      signedAt: new Date(),
      ipAddress,
    };

    quote.status = 'accepted';
    quote.approvedBy = actorEmail;
    quote.approvedAt = new Date();
    quote.updatedBy = actorEmail;
    await quote.save();

    // Milestone 6.1: Auto-generate an active ServiceAgreement linking this quote
    // This provides NDIS compliance and seamlessly unlocks the M4.2 Consent Gate for the RoC.
    let agreement = null;
    try {
      const agreementNumber = `SA-SIL-${Date.now().toString(36).toUpperCase()}-${Math.floor(1000 + Math.random() * 9000)}`;
      agreement = await ServiceAgreement.create({
        organizationId,
        clientId: quote.clientId,
        propertyId: quote.propertyId || null,
        quoteId: quote._id,
        agreementNumber,
        agreementType: 'sil',
        status: 'active',
        effectiveFrom: new Date(),
        signedAt: new Date(),
        signedBy: {
          name: signedBy,
          role: signatoryRole,
          signatureData,
          ipAddress,
        },
        participantContribution: {
          boardAndLodgingWeekly: Number(payload.boardAndLodgingWeekly) || 0,
          paymentFrequency: payload.paymentFrequency || 'fortnightly',
        },
        notes: `Auto-generated upon digital e-signature acceptance of SIL Quote ${quote._id}`,
        createdBy: actorEmail,
        updatedBy: actorEmail,
      });

      logger.business('Service Agreement Auto-Linked for Accepted SIL Quote', {
        event: 'service_agreement_auto_linked',
        organizationId,
        quoteId: quote._id.toString(),
        agreementId: agreement._id.toString(),
        agreementNumber: agreement.agreementNumber,
        signedBy,
        signatoryRole,
      });
    } catch (saErr) {
      logger.warn('Could not auto-create ServiceAgreement for accepted SIL quote', {
        error: saErr.message,
        quoteId: String(quote._id),
        organizationId,
      });
    }

    // Email the signed agreement to the participant: clients do not use the
    // app, so email is their only copy of the agreement. Best-effort — a mail
    // failure must never roll back an acceptance.
    if (agreement) {
      try {
        const Organization = require('../models/Organization');
        const client = await Client.findById(quote.clientId);
        const to = client?.clientEmail;
        if (to) {
          const org = await Organization.findById(organizationId);
          const lines = (quote.lines || [])
            .map(
              (l) =>
                `<li>${l.supportNumber}${l.supportName ? ' — ' + l.supportName : ''} (${l.hoursPerWeek} h/week @ $${l.unitPrice})</li>`,
            )
            .join('');
          const html =
            `<p>Dear ${signedBy},</p>` +
            `<p>Your SIL Service Agreement <strong>${agreement.agreementNumber}</strong> with ${org?.name || 'your provider'} has been signed and is active.</p>` +
            `<p>Agreed supports:</p><ul>${lines}</ul>` +
            `<p>Please keep this email for your records; your provider holds the authoritative copy.</p>`;
          const subject = `Your SIL Service Agreement ${agreement.agreementNumber}`;
          // Prefer the organisation's own Gmail account (Email Settings);
          // fall back to the shared transport when none is configured.
          const actorEmail =
            typeof signaturePayloadOrActor === 'object' &&
            signaturePayloadOrActor !== null
              ? signaturePayloadOrActor.actorEmail || signaturePayloadOrActor.email
              : undefined;
          try {
            const orgMailService = require('./orgMailService');
            await orgMailService.sendOrgMail({
              organizationId,
              userEmail: actorEmail,
              to,
              subject,
              html,
            });
          } catch (orgMailErr) {
            if (orgMailErr && orgMailErr.code === 'EMAIL_SETTINGS_MISSING') {
              const emailService = require('./emailService');
              if (emailService && typeof emailService.sendEmail === 'function') {
                await emailService.sendEmail(to, subject, html);
              }
            } else {
              throw orgMailErr;
            }
          }
        }
      } catch (mailErr) {
        logger.warn('Service agreement email dispatch failed', {
          error: mailErr.message,
          quoteId: String(quote._id),
          organizationId,
        });
      }
    }

    return { quote, agreement };
  }

  async declineQuote(organizationId, id, actor = '') {
    return SILQuote.findOneAndUpdate(
      { _id: id, organizationId },
      { status: 'declined', updatedBy: actor },
      { new: true },
    );
  }

  /**
   * Client-portal: quotes belonging to the authenticated client's own
   * profile. Identity is resolved server-side from the auth account, so a
   * client can only ever see their own quotes.
   */
  async listQuotesForClient(authUser) {
    const ctx = await clientPortalService.resolveClientContext({ authUser });
    const quotes = await SILQuote.find({ clientId: ctx.client._id })
      .sort({ createdAt: -1 })
      .lean();
    return quotes.map((q) => ({
      id: String(q._id),
      status: q.status,
      fundingType: q.fundingType,
      totals: q.totals || {},
      lines: (q.lines || []).map((l) => ({
        supportNumber: l.supportNumber,
        supportName: l.supportName,
        hoursPerWeek: l.hoursPerWeek,
        unitPrice: l.unitPrice,
        days: l.days || [],
        startTime: l.startTime || '',
        endTime: l.endTime || '',
      })),
      signedBy: q.signature?.signedBy || '',
      signedAt: q.signature?.signedAt || null,
    }));
  }

  /**
   * Client-portal: the participant signs their own quote. The quote must
   * belong to the authenticated client; signing reuses the acceptance flow
   * (cap validation + e-signature record + auto-linked active
   * ServiceAgreement), so the RoC consent gate is satisfied afterwards.
   */
  async signQuoteForClient(authUser, quoteId, payload = {}, ip = '') {
    const ctx = await clientPortalService.resolveClientContext({ authUser });
    const quote = await SILQuote.findOne({ _id: quoteId });
    if (!quote) {
      const err = new Error('Quote not found');
      err.statusCode = 404;
      throw err;
    }
    if (String(quote.clientId) !== String(ctx.client._id)) {
      const err = new Error('You can only sign quotes addressed to you');
      err.statusCode = 403;
      throw err;
    }
    if (!['sent', 'pending_signature'].includes(quote.status)) {
      const err = new Error(
        `Quote cannot be signed from status ${quote.status}`,
      );
      err.statusCode = 409;
      throw err;
    }
    const name = String(payload.signedBy || '').trim();
    if (!name) {
      const err = new Error('A signatory name is required');
      err.statusCode = 422;
      throw err;
    }
    return this.acceptQuote(
      quote.organizationId,
      quoteId,
      {
        signedBy: name,
        signatoryRole: payload.signatoryRole || 'participant',
        signatureData: payload.signatureData || '',
        ipAddress: ip,
        actor: ctx.authEmail,
      },
      ctx.authEmail,
    );
  }

  /**
   * Convert an accepted quote into an active roster-of-care.
   */
  async convertToRosterOfCare(organizationId, id, { effectiveFrom, cadence = 'quarterly' } = {}, actor = '') {
    const quote = await SILQuote.findOne({ _id: id, organizationId });
    if (!quote) return { notFound: true };
    if (quote.status !== 'accepted') {
      return { invalidState: true, status: quote.status };
    }

    const from = effectiveFrom ? new Date(effectiveFrom) : new Date();
    const nextReview = this._nextReview(from, cadence);

    // §8.6: reject a new active RoC when the client already has an active /
    // under-review RoC (its period is open-ended unless it has an effectiveTo).
    const existingActive = await SILRosterOfCare.findOne({
      organizationId,
      clientId: quote.clientId,
      status: { $in: ['active', 'under_review'] },
      $or: [{ effectiveTo: null }, { effectiveTo: { $gte: from } }],
    });
    if (existingActive) {
      return { conflict: true, existing: existingActive };
    }

    const roc = await SILRosterOfCare.create({
      organizationId,
      clientId: quote.clientId,
      propertyId: quote.propertyId,
      quoteId: quote._id,
      effectiveFrom: from,
      supports: quote.lines.map((l) => ({
        supportNumber: l.supportNumber,
        supportName: l.supportName,
        shiftType: l.shiftType,
        hoursPerWeek: l.hoursPerWeek,
        unitPrice: l.unitPrice,
        gstCode: l.gstCode,
        amount: l.amount,
        days: l.days || [],
        startTime: l.startTime || '',
        endTime: l.endTime || '',
      })),
      reviewSchedule: { cadence, nextReviewDate: nextReview },
      status: 'active',
      history: [{ changedAt: new Date(), changedBy: actor, change: 'Created from quote' }],
      createdBy: actor,
      updatedBy: actor,
    });

    quote.status = 'converted';
    quote.rosterOfCareId = roc._id;
    quote.updatedBy = actor;
    await quote.save();

    try {
      const patternService = require('./clientServicePatternService');
      await patternService.syncFromRosterOfCareById(organizationId, roc._id, actor);
    } catch (error) {
      logger.error('Failed to mirror SIL roster of care into service patterns', {
        organizationId,
        rosterOfCareId: String(roc._id),
        error: error.message,
      });
    }

    // §7: the participant's funding type follows the accepted quote, so the
    // Phase 6 route (claim CSV vs plan/self-managed PDF) is correct for every
    // invoice generated from this roster of care. Past invoices keep their own
    // stamped `billing` block and are unaffected.
    if (quote.fundingType) {
      await Client.updateOne(
        { _id: quote.clientId, organizationId },
        { $set: { fundingType: quote.fundingType } },
      );
    }

    logger.business('SIL Quote Converted', {
      event: 'sil_quote_converted',
      organizationId,
      quoteId: quote._id.toString(),
      rosterOfCareId: roc._id.toString(),
    });

    return { quote, rosterOfCare: roc };
  }

  /**
   * NDIA-managed quotes must never contain a price above the published cap:
   * the NDIA will reject the claim, so fail at save time rather than after the
   * participant has received the service. Plan/self-managed quotes may still
   * be drafted with warnings and are blocked at acceptance.
   */
  _assertNdiaManagedCaps(fundingType, lines) {
    if (fundingType !== 'ndia_managed' && fundingType !== 'combination') return;
    const failing = lines.filter(
      (line) => line.priceValidation && line.priceValidation.passed === false,
    );
    if (failing.length === 0) return;

    const err = new Error(
      'One or more support prices exceed the NDIS price cap and cannot be saved on an NDIA-managed quote.',
    );
    err.statusCode = 409;
    err.code = 'PRICE_CAP_EXCEEDED';
    err.details = { failing };
    throw err;
  }

  async _priceLines(lines, organizationId = null) {
    const priced = [];
    for (const line of lines) {
      const hours = Number(line.hoursPerWeek) || 0;
      const unitPrice = Number(line.unitPrice) || 0;
      const shiftType = String(line.shiftType || 'day').toLowerCase();
      // Sleepovers are fixed-fee per shift; hours are not multiplied by rate.
      const billableUnits =
        shiftType === 'sleepover'
          ? Array.isArray(line.days) && line.days.length > 0
            ? line.days.length
            : Math.max(1, Math.round(hours / 8))
          : hours;
      const amount = Math.round(billableUnits * unitPrice * 100) / 100;

      let validation = { passed: true, capApplied: null, type: null, errors: [] };
      try {
        const result = await priceValidationService.validatePrice(
          line.supportNumber,
          unitPrice,
          line.state || 'NSW',
          line.providerType || 'standard',
          line.serviceDate || new Date(),
          { organizationId },
        );
        validation = {
          passed: result.isValid !== false,
          capApplied: result.priceCap ?? null,
          type: result.status ?? null,
          errors: result.isValid === false ? [result.message || 'Price validation failed'] : [],
        };
      } catch (error) {
        // Fail closed. A quote priced while the NDIS catalog is unavailable
        // could silently exceed the legal cap, so refuse to persist it with an
        // unvalidated price. Callers can retry once the catalog is reachable.
        const catalogError = new Error(
          'NDIS price guide is unavailable, so this quote cannot be price-validated. Please retry shortly.',
        );
        catalogError.statusCode = 503;
        catalogError.code = 'PRICE_CATALOG_UNAVAILABLE';
        throw catalogError;
      }

      priced.push({
        supportNumber: line.supportNumber,
        supportName: line.supportName || '',
        shiftType: line.shiftType || 'day',
        hoursPerWeek: hours,
        unitPrice,
        gstCode: line.gstCode || 'P2',
        amount,
        days: Array.isArray(line.days) ? line.days.filter(Boolean) : [],
        startTime: line.startTime || '',
        endTime: line.endTime || '',
        priceValidation: validation,
      });
    }
    return priced;
  }

  _totals(lines) {
    const weeklyHours = lines.reduce(
      (sum, l) =>
        sum + (String(l.shiftType || '').toLowerCase() === 'sleepover' ? 0 : l.hoursPerWeek || 0),
      0,
    );
    const weeklyAmount = lines.reduce((sum, l) => sum + (l.amount || 0), 0);
    return {
      weeklyHours: Math.round(weeklyHours * 100) / 100,
      weeklyAmount: Math.round(weeklyAmount * 100) / 100,
      annualAmount: Math.round(weeklyAmount * 52 * 100) / 100,
    };
  }

  _nextReview(from, cadence) {
    const d = new Date(from);
    if (cadence === 'monthly') d.setMonth(d.getMonth() + 1);
    else if (cadence === 'annual') d.setFullYear(d.getFullYear() + 1);
    else d.setMonth(d.getMonth() + 3);
    return d;
  }
}

module.exports = new SILQuoteService();
