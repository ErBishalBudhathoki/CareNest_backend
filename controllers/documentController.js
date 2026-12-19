const documentSendService = require('../services/documentSendService');
const logger = require('../config/logger');

class DocumentController {
  constructor() {
    this.sendDocument = this.sendDocument.bind(this);
  }

  _organizationId(req) {
    return (
      req.organizationContext?.organizationId ||
      req.body?.organizationId ||
      req.user?.lastActiveOrganizationId ||
      req.user?.organizationId ||
      null
    );
  }

  async sendDocument(req, res) {
    try {
      const organizationId = this._organizationId(req);
      if (!organizationId) {
        return res.status(400).json({
          success: false,
          errorCode: 'ORGANIZATION_REQUIRED',
          error: 'Organization context is required.',
        });
      }
      const body = req.body || {};
      const result = await documentSendService.sendDocument({
        organizationId: String(organizationId),
        userEmail: req.user?.email || body.userEmail || '',
        actor: req.user?.email || body.userEmail || 'system',
        type: body.type,
        documentId: body.documentId || null,
        recipientEmail: body.recipientEmail || null,
        recipientName: body.recipientName || null,
        subject: body.subject || null,
        message: body.message || null,
        fileName: body.fileName || null,
        pdfBase64: body.pdfBase64 || null,
        csvContent: body.csvContent || null,
        contentBase64: body.contentBase64 || null,
        meta: body.meta || null,
        intro: body.intro || null,
        rows: body.rows || null,
      });

      if (!result.success) {
        const status = Number(result.statusCode) || 500;
        const { statusCode, ...payload } = result;
        return res.status(status).json(payload);
      }
      return res.status(200).json(result);
    } catch (error) {
      logger.error('Document send controller error', { error: error.message });
      return res.status(500).json({
        success: false,
        errorCode: 'DOCUMENT_SEND_FAILED',
        error: 'Failed to send document',
      });
    }
  }
}

module.exports = new DocumentController();
