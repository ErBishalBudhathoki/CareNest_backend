const express = require('express');
const router = express.Router();
const smartExpenseController = require('../controllers/smartExpenseController');
const ocrService = require('../services/ocrService');
const { authenticateUser } = require('../middleware/auth');

// On-device OCR text parsing (used by the receipt capture flow).
router.post('/parse-receipt', authenticateUser, (req, res) => {
  const { rawText, source } = req.body || {};
  if (!rawText) {
    return res.status(400).json({ success: false, message: 'rawText is required' });
  }
  const parsedData = ocrService.parseReceiptText(String(rawText));
  return res.status(200).json({
    success: true,
    code: 'OCR_PARSE_SUCCESS',
    data: { ...parsedData, source: source || 'unknown' },
  });
});

// Scan receipt
router.post('/scan-receipt', smartExpenseController.scanReceipt);

// Categorize expense
router.post('/categorize', smartExpenseController.categorizeExpense);

// Validate expense policy
router.post('/validate-policy', smartExpenseController.validateExpensePolicy);

// Detect duplicate receipt
router.post('/detect-duplicate', smartExpenseController.detectDuplicateReceipt);

// Calculate mileage
router.post('/calculate-mileage', smartExpenseController.calculateMileage);

module.exports = router;
