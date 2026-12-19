const crypto = require('crypto');
const InvoicingEmailDetail = require('../models/InvoicingEmailDetail');
const InvoicingEmailKey = require('../models/InvoicingEmailKey');
const TemporalManager = require('../core/TemporalManager');
const orgMailService = require('../services/orgMailService');

// At-rest wrapping for the invoicing business key lives in
// utils/invoicingKeyWrap.js so orgMailService can unwrap the same blob.
const { wrap: _wrap, isWrapped: _isWrapped } = require('../utils/invoicingKeyWrap');


class InvoicingEmailController {
  constructor() {
    this.addUpdateInvoicingEmailDetail =
      this.addUpdateInvoicingEmailDetail.bind(this);
    this.setInvoicingEmailDetailKey = this.setInvoicingEmailDetailKey.bind(this);
    this.getInvoicingEmailDetails = this.getInvoicingEmailDetails.bind(this);
    this.checkInvoicingEmailKey = this.checkInvoicingEmailKey.bind(this);
    this.getEmailDetailToSendEmail = this.getEmailDetailToSendEmail.bind(this);
    this.sendInvoiceEmail = this.sendInvoiceEmail.bind(this);
  }

  _normalizeEmail(value) {
    return String(value || '').trim().toLowerCase();
  }

  _resolveOrganizationId(req) {
    return (
      req.organizationContext?.organizationId ||
      req.body?.organizationId ||
      req.query?.organizationId ||
      req.user?.lastActiveOrganizationId ||
      req.user?.organizationId ||
      null
    );
  }

  async addUpdateInvoicingEmailDetail(req, res) {
    try {
      const userEmail = this._normalizeEmail(req.body?.userEmail);
      const invoicingBusinessName = String(
        req.body?.invoicingBusinessName || ''
      ).trim();
      const email = this._normalizeEmail(req.body?.email);
      const encryptedPassword = String(req.body?.encryptedPassword || '').trim();
      const organizationId = this._resolveOrganizationId(req);

      if (!organizationId) {
        return res.status(400).json({
          success: false,
          message: 'Organization ID is required',
        });
      }

      if (!userEmail || !email || !encryptedPassword) {
        return res.status(400).json({
          success: false,
          message: 'userEmail, email, and encryptedPassword are required',
        });
      }

      // One mailbox per (user, organisation). Re-submitting updates the
      // existing record so a partial setup (detail saved, key missing) or a
      // changed mailbox can be repaired without a dead-end 'already added'.
      const existing = await InvoicingEmailDetail.findOne({
        userEmail,
        organizationId: String(organizationId),
      }).lean();

      if (existing) {
        await InvoicingEmailDetail.updateOne(
          { _id: existing._id },
          {
            $set: {
              invoicingBusinessName,
              email,
              encryptedPassword,
              isActive: true,
            },
          }
        );
        return res.status(200).json({
          success: true,
          message: 'Invoicing email details updated successfully',
        });
      }

      await InvoicingEmailDetail.create({
        userEmail,
        organizationId: String(organizationId),
        invoicingBusinessName,
        email,
        encryptedPassword,
        isActive: true,
      });

      return res.status(200).json({
        success: true,
        message: 'Invoicing email details added successfully',
      });
    } catch (error) {
      return res.status(500).json({
        success: false,
        message: 'Failed to add invoicing email details',
        error: error.message,
      });
    }
  }

  async setInvoicingEmailDetailKey(req, res) {
    try {
      const userEmail = this._normalizeEmail(req.body?.userEmail);
      const invoicingBusinessKey = String(
        req.body?.invoicingBusinessKey || ''
      ).trim();
      const organizationId = this._resolveOrganizationId(req);

      if (!organizationId) {
        return res.status(400).json({
          success: false,
          message: 'Organization ID is required',
        });
      }

      if (!userEmail || !invoicingBusinessKey) {
        return res.status(400).json({
          success: false,
          message: 'userEmail and invoicingBusinessKey are required',
        });
      }

      // The gate treats key + detail as one configuration; a key without
      // details would report 'configured' and then fail at send time.
      const detail = await InvoicingEmailDetail.findOne({
        userEmail,
        organizationId: String(organizationId),
        isActive: true,
      }).lean();
      if (!detail) {
        return res.status(409).json({
          success: false,
          message: 'Add invoicing email details before saving the key',
        });
      }

      await InvoicingEmailKey.findOneAndUpdate(
        { userEmail, organizationId: String(organizationId) },
        {
          $set: {
            userEmail,
            organizationId: String(organizationId),
            invoicingBusinessKey: _wrap(invoicingBusinessKey),
          },
        },
        { upsert: true, new: true, setDefaultsOnInsert: true }
      );

      return res.status(200).json({
        success: true,
        message: 'Invoicing email key saved successfully',
      });
    } catch (error) {
      return res.status(500).json({
        success: false,
        message: 'Failed to save invoicing email key',
        error: error.message,
      });
    }
  }

  async getInvoicingEmailDetails(req, res) {
    try {
      const userEmail = this._normalizeEmail(req.query?.email);
      const organizationId = this._resolveOrganizationId(req);

      if (!organizationId) {
        return res.status(400).json({
          success: false,
          message: 'Organization ID is required',
        });
      }

      if (!userEmail) {
        return res.status(400).json({
          success: false,
          message: 'email query param is required',
        });
      }

      let detail = await InvoicingEmailDetail.findOne({
        userEmail,
        organizationId: String(organizationId),
        isActive: true,
      }).lean();

      // Backward compatibility for legacy records that might not have org scoped data.
      if (!detail) {
        detail = await InvoicingEmailDetail.findOne({
          userEmail,
          isActive: true,
        }).lean();
      }

      if (!detail) {
        return res.status(200).json({
          success: true,
          message: 'No invoicing email details found',
        });
      }

      return res.status(200).json({
        success: true,
        message: 'Invoicing email details found',
        data: {
          userEmail: detail.userEmail,
          invoicingBusinessName: detail.invoicingBusinessName,
          email: detail.email,
          encryptedPassword: detail.encryptedPassword,
        },
      });
    } catch (error) {
      return res.status(500).json({
        success: false,
        message: 'Error retrieving invoicing email details',
        error: error.message,
      });
    }
  }

  async checkInvoicingEmailKey(req, res) {
    try {
      const userEmail = this._normalizeEmail(req.query?.email);
      const organizationId = this._resolveOrganizationId(req);

      if (!organizationId) {
        return res.status(400).json({
          success: false,
          message: 'Organization ID is required',
        });
      }

      if (!userEmail) {
        return res.status(400).json({
          success: false,
          message: 'email query param is required',
        });
      }

      // Tenant-scoped only. The previous unscoped fallback ({ userEmail })
      // leaked key existence across organizations.
      const keyDoc = await InvoicingEmailKey.findOne({
        userEmail,
        organizationId: String(organizationId),
      }).lean();
      const detail = keyDoc && keyDoc.invoicingBusinessKey
        ? await InvoicingEmailDetail.findOne({
            userEmail,
            organizationId: String(organizationId),
            isActive: true,
          }).lean()
        : null;

      if (!keyDoc || !keyDoc.invoicingBusinessKey || !detail) {
        return res.status(200).json({
          success: true,
          message: 'No invoicing email key found',
        });
      }

      // Never return the raw key. The client only needs to know one exists;
      // handing the encryption key to any authenticated org member defeats
      // the encryption at rest it is protecting.
      return res.status(200).json({
        success: true,
        message: 'Invoicing email key found',
        hasKey: true,
      });
    } catch (error) {
      return res.status(500).json({
        success: false,
        message: 'Error retrieving invoicing email key details',
        error: error.message,
      });
    }
  }

  async getEmailDetailToSendEmail(req, res) {
    try {
      const userEmail = this._normalizeEmail(req.body?.userEmail);
      const organizationId = this._resolveOrganizationId(req);

      if (!organizationId) {
        return res.status(400).json({
          success: false,
          message: 'Organization ID is required',
        });
      }

      if (!userEmail) {
        return res.status(400).json({
          success: false,
          message: 'userEmail is required',
        });
      }

      let detail = await InvoicingEmailDetail.findOne({
        userEmail,
        organizationId: String(organizationId),
        isActive: true,
      }).lean();

      let keyDoc = await InvoicingEmailKey.findOne({
        userEmail,
        organizationId: String(organizationId),
      }).lean();

      if (!detail) {
        detail = await InvoicingEmailDetail.findOne({
          userEmail,
          isActive: true,
        }).lean();
      }
      if (!keyDoc) {
        keyDoc = await InvoicingEmailKey.findOne({ userEmail }).lean();
      }

      if (!detail) {
        return res.status(404).json({
          success: false,
          message: 'No user found',
        });
      }

      return res.status(200).json({
        success: true,
        message: 'Email details found',
        accessToken: keyDoc?.invoicingBusinessKey || '',
        emailAddress: detail.email,
        recipientEmail: userEmail,
      });
    } catch (error) {
      return res.status(500).json({
        success: false,
        message: 'Internal server error',
        error: error.message,
      });
    }
  }
  /**
   * Send an invoice PDF to a recipient through the organisation's Gmail
   * mailbox (Email Settings: Gmail address + app password), falling back to
   * the server SMTP account when no org mailbox is configured. Credentials
   * live only on the backend — never in the mobile app.
   */
  async sendInvoiceEmail(req, res) {
    try {
      const recipientEmail = this._normalizeEmail(req.body?.recipientEmail);
      const userEmail = this._normalizeEmail(req.body?.userEmail || req.user?.email);
      const organizationId = this._resolveOrganizationId(req);
      const subject = String(req.body?.subject || 'Invoice');
      const pdfBase64 = String(req.body?.pdfBase64 || '').trim();
      const fileName = String(req.body?.fileName || 'invoice.pdf').trim();
      const invoiceText = String(req.body?.invoiceText || '').trim();

      if (!recipientEmail) {
        return res.status(400).json({
          success: false,
          message: 'recipientEmail is required',
        });
      }
      if (!pdfBase64) {
        return res.status(400).json({
          success: false,
          message: 'pdfBase64 is required',
        });
      }

      // Prefer the organisation's Gmail mailbox from Email Settings; the
      // activity resolves the decrypted app password itself so no secret is
      // written into Temporal workflow history.
      let hasOrgMailbox = false;
      try {
        const orgCredentials = await orgMailService.resolveOrgMailCredentials({
          organizationId,
          userEmail,
        });
        hasOrgMailbox = Boolean(orgCredentials);
      } catch (_) {
        hasOrgMailbox = false;
      }
      const serverSmtpConfigured = Boolean(
        process.env.SMTP_ADMIN_EMAIL && process.env.SMTP_PASSWORD,
      );
      if (!hasOrgMailbox && !serverSmtpConfigured) {
        return res.status(409).json({
          success: false,
          code: 'EMAIL_SETTINGS_MISSING',
          message:
            'Email Settings are not configured for this organisation. Add the Gmail address and app password in Email Settings.',
        });
      }

      const pdfBuffer = Buffer.from(pdfBase64, 'base64');
      if (pdfBuffer.length === 0) {
        return res.status(400).json({
          success: false,
          message: 'pdfBase64 did not decode to a valid PDF',
        });
      }

      // Deliver asynchronously via Temporal (retried). SMTP latency or
      // outages must not fail the request. Hash the PDF bytes, not just the
      // length: two different invoices of equal size must not collapse into
      // one delivery. The same key is passed to the activity as its durable
      // claim id, so a Temporal retry cannot double-send either.
      const idempotencyKey = crypto
        .createHash('sha256')
        .update(`${recipientEmail}|${subject}|${fileName}|`)
        .update(pdfBuffer)
        .digest('hex')
        .slice(0, 40);
      const workflowId = `invoice-email-${idempotencyKey}`;
      try {
        await TemporalManager.startWorkflow('SendInvoiceEmailWorkflow', {
          workflowId,
          args: [
            {
              to: recipientEmail,
              subject,
              text: invoiceText,
              pdfBase64,
              fileName,
              deliveryKey: idempotencyKey,
              ...(hasOrgMailbox ? { organizationId: String(organizationId), userEmail } : {}),
            },
          ],
          workflowIdReusePolicy: 'WORKFLOW_ID_REUSE_POLICY_REJECT_DUPLICATE',
        });
      } catch (error) {
        if (!String(error && error.message).includes('AlreadyStarted')) {
          throw error;
        }
      }

      return res.status(200).json({
        success: true,
        message: 'Invoice email sent',
        messageId: null,
      });
    } catch (error) {
      return res.status(500).json({
        success: false,
        message: 'Failed to send invoice email',
        error: error.message,
      });
    }
  }
}

module.exports = new InvoicingEmailController();
