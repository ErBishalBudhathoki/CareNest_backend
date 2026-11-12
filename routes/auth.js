const express = require('express');
const SecureAuthController = require('../controllers/secureAuthController');
const AdminAuthController = require('../controllers/adminAuthController');
const { authenticateUser, rateLimitMiddleware, requireRoles } = require('../middleware/auth');
const { requireAppCheck } = require('../middleware/appCheck');
const SecureErrorHandler = require('../utils/errorHandler');
const { createLogger } = require('../utils/logger');
const { securityMonitor } = require('../utils/securityMonitor');
const {
  registerValidators,
  loginValidators,
  verifyEmailValidators,
  resetPasswordValidators,
  emailValidators
} = require('../utils/authValidators');

const router = express.Router();
const logger = createLogger('AuthRoutes');

/**
 * Authentication Routes
 * All routes include comprehensive security measures
 */

/**
 * @route POST /api/auth/register
 * @desc Register a new user
 * @access Public
 */
router.post('/register',
  requireAppCheck,
  rateLimitMiddleware('register'),
  registerValidators,
  async (req, res) => {
    try {
      const result = await SecureAuthController.register(req, res);
      return result;
    } catch (error) {
      logger.error('Registration route error', {
        error: error.message,
        email: req.body?.email
      });
      return SecureErrorHandler.handleError(error, res);
    }
  }
);

/**
 * @route GET /api/auth/verify-organization/:code
 * @desc Verify organization code (public - for signup flow)
 * @access Public
 */
router.get('/verify-organization/:code',
  rateLimitMiddleware('login'),
  async (req, res) => {
    try {
      const { param } = require('express-validator');
      const organizationService = require('../services/organizationService');
      
      const { code } = req.params;
      
      if (!code || !/^[A-Z0-9]{6,8}$/i.test(code)) {
        return res.status(400).json({
          success: false,
          message: 'Invalid organization code format'
        });
      }
      
      const organization = await organizationService.verifyOrganizationCode(code.toUpperCase());
      
      if (!organization) {
        return res.status(404).json({
          success: false,
          message: 'Organization not found'
        });
      }
      
      res.json({
        success: true,
        organizationId: organization._id?.toString() || organization.organizationId,
        organizationName: organization.name || organization.organizationName,
        organizationCode: organization.organizationCode || code.toUpperCase()
      });
    } catch (error) {
      logger.error('Verify organization code error', {
        error: error.message,
        code: req.params.code
      });
      return res.status(500).json({
        success: false,
        message: 'Failed to verify organization code'
      });
    }
  }
);

/**
 * @route POST /api/auth/login
 * @desc Authenticate user and return token
 * @access Public
 */
router.post('/login',
  requireAppCheck,
  rateLimitMiddleware('login'),
  loginValidators,
  async (req, res) => {
    try {
      const result = await SecureAuthController.login(req, res);
      return result;
    } catch (error) {
      logger.error('Login route error', {
        error: error.message,
        email: req.body?.email
      });
      return SecureErrorHandler.handleError(error, res);
    }
  }
);

/**
 * @route POST /api/auth/register-fcm-token
 * @desc Register FCM token for push notifications
 * @access Authenticated
 * @security App Check + Firebase bearer token. The token is bound to the
 *   verified caller only — never to an email supplied in the body.
 */
router.post('/register-fcm-token',
  requireAppCheck,
  rateLimitMiddleware('register-fcm-token'),
  authenticateUser,
  async (req, res) => {
    try {
      const result = await SecureAuthController.registerFcmToken(req, res);
      return result;
    } catch (error) {
      logger.error('Register FCM token route error', {
        error: error.message,
        email: req.body?.email
      });
      return SecureErrorHandler.handleError(error, res);
    }
  }
);

/**
 * @route POST /api/auth/secure-login
 * @desc Secure authenticate user and return token (enhanced security)
 * @access Public
 */
router.post('/secure-login',
  requireAppCheck,
  rateLimitMiddleware('login'),
  loginValidators,
  async (req, res) => {
    try {
      // Re-use login controller but with same validation
      const result = await SecureAuthController.login(req, res);
      return result;
    } catch (error) {
      logger.error('Secure login route error', {
        error: error.message,
        email: req.body?.email
      });
      return SecureErrorHandler.handleError(error, res);
    }
  }
);

/**
 * @route POST /api/auth/verify-email
 * @desc Deprecated: email verification OTP flow removed
 * @access Public
 */
router.post('/verify-email',
  requireAppCheck,
  rateLimitMiddleware('verify'),
  verifyEmailValidators,
  async (req, res) => {
    try {
      const result = await SecureAuthController.verifyEmail(req, res);
      return result;
    } catch (error) {
      logger.error('Email verification route error', {
        error: error.message,
        email: req.body?.email
      });
      return SecureErrorHandler.handleError(error, res);
    }
  }
);

/**
 * @route POST /api/auth/forgot-password
 * @desc Send password reset OTP
 * @access Public
 */
router.post('/forgot-password',
  requireAppCheck,
  rateLimitMiddleware('forgot'),
  emailValidators,
  async (req, res) => {
    try {
      const result = await SecureAuthController.requestPasswordReset(req, res);
      return result;
    } catch (error) {
      logger.error('Forgot password route error', {
        error: error.message,
        email: req.body?.email
      });
      return SecureErrorHandler.handleError(error, res);
    }
  }
);

/**
 * @route POST /api/auth/reset-password
 * @desc Reset password with OTP
 * @access Public
 */
router.post('/reset-password',
  requireAppCheck,
  rateLimitMiddleware('reset'),
  resetPasswordValidators,
  async (req, res) => {
    try {
      const result = await SecureAuthController.resetPassword(req, res);
      return result;
    } catch (error) {
      logger.error('Reset password route error', {
        error: error.message,
        email: req.body?.email
      });
      return SecureErrorHandler.handleError(error, res);
    }
  }
);

/**
 * @route GET /api/auth/profile
 * @desc Get user profile
 * @access Private
 */
router.get('/profile',
  authenticateUser,
  async (req, res) => {
    try {
      const result = await SecureAuthController.getProfile(req, res);
      return result;
    } catch (error) {
      logger.error('Get profile route error', {
        error: error.message,
        userId: req.user?.userId
      });
      return SecureErrorHandler.handleError(error, res);
    }
  }
);

/**
 * @route PUT /api/auth/profile
 * @desc Update user profile
 * @access Private
 */
router.put('/profile',
  authenticateUser,
  rateLimitMiddleware('update'),
  async (req, res) => {
    try {
      const result = await SecureAuthController.updateProfile(req, res);
      return result;
    } catch (error) {
      logger.error('Update profile route error', {
        error: error.message,
        userId: req.user?.userId
      });
      return SecureErrorHandler.handleError(error, res);
    }
  }
);

/**
 * @route POST /api/auth/change-password
 * @desc Change user password
 * @access Private
 */
router.post('/change-password',
  authenticateUser,
  rateLimitMiddleware('change-password'),
  async (req, res) => {
    try {
      const result = await SecureAuthController.changePassword(req, res);
      return result;
    } catch (error) {
      logger.error('Change password route error', {
        error: error.message,
        userId: req.user?.userId
      });
      return SecureErrorHandler.handleError(error, res);
    }
  }
);

/**
 * @route POST /api/auth/logout
 * @desc Logout user
 * @access Private
 */
router.post('/logout',
  authenticateUser,
  async (req, res) => {
    try {
      const result = await SecureAuthController.logout(req, res);
      return result;
    } catch (error) {
      logger.error('Logout route error', {
        error: error.message,
        userId: req.user?.userId
      });
      return SecureErrorHandler.handleError(error, res);
    }
  }
);

/**
 * @route POST /api/auth/refresh-token
 * @desc Refresh JWT token
 * @access Private
 */
router.post('/refresh-token',
  authenticateUser,
  rateLimitMiddleware('refresh'),
  async (req, res) => {
    try {
      const result = await SecureAuthController.refreshToken(req, res);
      return result;
    } catch (error) {
      logger.error('Refresh token route error', {
        error: error.message,
        userId: req.user?.userId
      });
      return SecureErrorHandler.handleError(error, res);
    }
  }
);

/**
 * @route GET /api/auth/verify-token
 * @desc Verify JWT token validity
 * @access Private
 */
router.get('/verify-token',
  authenticateUser,
  async (req, res) => {
    try {
      // verifyToken missed?
      return res.status(200).json({ success: true, valid: true, user: req.user });
      // const result = await SecureAuthController.verifyToken(req, res);
      // return result;
    } catch (error) {
      logger.error('Verify token route error', {
        error: error.message,
        userId: req.user?.userId
      });
      return SecureErrorHandler.handleError(error, res);
    }
  }
);

/**
 * @route DELETE /api/auth/account
 * @desc Deactivate user account
 * @access Private
 */
router.delete('/account',
  authenticateUser,
  rateLimitMiddleware('delete'),
  async (req, res) => {
    try {
      const result = await SecureAuthController.deactivateAccount(req, res);
      return result;
    } catch (error) {
      return SecureErrorHandler.handleError(error, res);
    }
  }
);

/**
 * @route GET /api/auth/activity-logs
 * @desc Get user activity logs
 * @access Private
 */
router.get('/activity-logs',
  authenticateUser,
  async (req, res) => {
    try {
      // getActivityLogs missed?
      return res.status(501).json({ error: 'Not Implemented Yet' });
    } catch (error) {
      return SecureErrorHandler.handleError(error, res);
    }
  }
);

/**
 * @route POST /api/auth/resend-verification
 * @desc Send Firebase email verification link
 * @access Public
 */
router.post('/resend-verification',
  requireAppCheck,
  rateLimitMiddleware('resend'),
  emailValidators,
  async (req, res) => {
    try {
      const result = await SecureAuthController.resendVerification(req, res);
      return result;
    } catch (error) {
      logger.error('Resend verification route error', {
        error: error.message,
        email: req.body?.email
      });
      return SecureErrorHandler.handleError(error, res);
    }
  }
);

/**
 * @route POST /api/auth/unlock-account
 * @desc Unlock user account (admin only)
 * @access Private (Admin)
 */
router.post('/unlock-account',
  authenticateUser,
  rateLimitMiddleware('admin'),
  async (req, res) => {
    try {
      // unlockAccount missed?
      return res.status(501).json({ error: 'Not Implemented Yet' });
    } catch (error) {
      return SecureErrorHandler.handleError(error, res);
    }
  }
);

/**
 * @route POST /api/auth/admin/reset-rate-limit
 * @desc Reset rate limits for a specific user email
 * @access Private (Admin)
 */
router.post('/admin/reset-rate-limit',
  authenticateUser,
  requireRoles(['admin']),
  async (req, res) => {
    try {
      const result = await AdminAuthController.resetRateLimits(req, res);
      return result;
    } catch (error) {
      return SecureErrorHandler.handleError(error, res);
    }
  }
);

/**
 * @route POST /api/auth/security-log
 * @desc Ingest security event logs from mobile clients for monitoring
 * @access Public (rate-limited)
 */
router.post('/security-log',
  rateLimitMiddleware('security-log'),
  async (req, res) => {
    try {
      const { event, timestamp, data } = req.body || {};

      if (!event || typeof event !== 'string') {
        return SecureErrorHandler.sendError(res, 'Invalid security event payload: missing "event"', 400);
      }

      // Normalize event type for internal metrics while preserving original
      const normalizedEvent = String(event).replace(/[-\s]+/g, '_').toUpperCase();

      // Extract request context securely using Express req.ip (which respects trust proxy settings)
      const ip = (req.ip || '').trim();
      const userAgent = req.headers['user-agent'];

      const details = {
        ...((typeof data === 'object' && data) || {}),
        originalEvent: event,
        timestamp: timestamp || new Date().toISOString(),
        ip,
        userAgent,
      };

      // Record the security event
      securityMonitor.recordSecurityEvent(normalizedEvent, details);

      logger.security('Security log ingested', {
        event: normalizedEvent,
        ip,
        hasData: !!data,
      });

      return res.status(200).json({
        success: true,
        message: 'Security log recorded',
      });
    } catch (error) {
      logger.error('Security log ingestion error', {
        error: error.message,
        body: req.body,
      });
      return SecureErrorHandler.handleError(error, res);
    }
  }
);

/**
 * Health check endpoint
 */
router.get('/health', (req, res) => {
  res.status(200).json({
    status: 'OK',
    service: 'Authentication Service',
    timestamp: new Date().toISOString()
  });
});

// Error handling middleware for this router
router.use((error, req, res, _next) => {
  logger.error('Auth router error', {
    error: error.message,
    stack: error.stack,
    path: req.path,
    method: req.method
  });

  return SecureErrorHandler.handleError(error, res);
});

/**
 * @route POST /api/auth/assign-role
 * @desc Assign job role to user
 * @access Private (Admin only)
 */
router.post('/assign-role',
  authenticateUser,
  requireRoles(['admin', 'superadmin']),
  async (req, res) => {
    try {
      const result = await SecureAuthController.assignJobRole(req, res);
      return result;
    } catch (error) {
      logger.error('Assign role route error', {
        error: error.message,
        userId: req.user?.userId
      });
      return SecureErrorHandler.handleError(error, res);
    }
  }
);

module.exports = router;
