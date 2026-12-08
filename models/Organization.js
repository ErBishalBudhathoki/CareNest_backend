const mongoose = require('mongoose');

const organizationSchema = new mongoose.Schema({
  name: {
    type: String,
    required: true,
    trim: true
  },
  tradingName: String,
  organizationName: String,  // Alias for 'name'
  code: { type: String, trim: true, uppercase: true }, // Legacy alias
  organizationCode: {
    type: String,
    required: true,
    trim: true,
    uppercase: true,
  },
  abn: String,
  logoUrl: String,
  ownerEmail: { type: String, required: true, lowercase: true, trim: true },
  ownerFirstName: String,
  ownerLastName: String,
  address: {
    street: String,
    city: String,
    state: String,
    postcode: String,
    country: String
  },
  contactDetails: {
    phone: String,
    email: String,
    website: String,
    emailVerified: { type: Boolean, default: false },
    emailVerificationTokenHash: String,
    emailVerificationExpiresAt: Date,
    emailVerificationSentAt: Date,
    emailVerifiedAt: Date
  },
  bankDetails: {
    bankName: String,
    accountName: String,
    bsb: String,
    accountNumber: String,
    isVerified: { type: Boolean, default: false }
  },
  ndisRegistration: {
    isRegistered: Boolean,
    // Explicit registration state. 'applying' means the organisation is in
    // the registration process but not yet registered, so unregistered
    // pricing rules apply until it flips to 'registered'. Legacy documents
    // without `status` fall back to isRegistered (undefined = registered).
    status: {
      type: String,
      enum: ['registered', 'unregistered', 'applying'],
    },
    registrationNumber: String,
    renewalDate: String,
    expiryDate: String,
    // Window in which `status` is authoritative, and the audit trail for
    // why the status was set.
    effectiveFrom: String,
    effectiveTo: String,
    evidenceNote: String,
  },
  integrations: {
    xero: {
      isConnected: { type: Boolean, default: false },
      apiKey: String,
      accessToken: String,
      refreshToken: String,
      connectedAt: Date,
      disconnectedAt: Date,
      lastSync: Date,
      metadata: mongoose.Schema.Types.Mixed,
      // Custom OAuth credentials (optional, overrides global .env credentials)
      customClientId: String,
      customClientSecret: String,
      useCustomCredentials: { type: Boolean, default: false },
    },
    myob: {
      isConnected: { type: Boolean, default: false },
      apiKey: String,
      accessToken: String,
      refreshToken: String,
      connectedAt: Date,
      disconnectedAt: Date,
      lastSync: Date,
      metadata: mongoose.Schema.Types.Mixed,
      customClientId: String,
      customClientSecret: String,
      useCustomCredentials: { type: Boolean, default: false },
    },
    quickbooks: {
      isConnected: { type: Boolean, default: false },
      apiKey: String,
      accessToken: String,
      refreshToken: String,
      connectedAt: Date,
      disconnectedAt: Date,
      lastSync: Date,
      metadata: mongoose.Schema.Types.Mixed,
      customClientId: String,
      customClientSecret: String,
      useCustomCredentials: { type: Boolean, default: false },
    },
    googleCalendar: {
      isConnected: { type: Boolean, default: false },
      apiKey: String,
      accessToken: String,
      refreshToken: String,
      connectedAt: Date,
      disconnectedAt: Date,
      lastSync: Date,
      metadata: mongoose.Schema.Types.Mixed,
      customClientId: String,
      customClientSecret: String,
      useCustomCredentials: { type: Boolean, default: false },
    },
    outlookCalendar: {
      isConnected: { type: Boolean, default: false },
      apiKey: String,
      accessToken: String,
      refreshToken: String,
      connectedAt: Date,
      disconnectedAt: Date,
      lastSync: Date,
      metadata: mongoose.Schema.Types.Mixed,
      customClientId: String,
      customClientSecret: String,
      useCustomCredentials: { type: Boolean, default: false },
    },
    appleCalendar: {
      isConnected: { type: Boolean, default: false },
      apiKey: String,
      accessToken: String,
      refreshToken: String,
      connectedAt: Date,
      disconnectedAt: Date,
      lastSync: Date,
      metadata: mongoose.Schema.Types.Mixed,
      customClientId: String,
      customClientSecret: String,
      useCustomCredentials: { type: Boolean, default: false },
    },
    slack: {
      isConnected: { type: Boolean, default: false },
      apiKey: String,
      accessToken: String,
      refreshToken: String,
      connectedAt: Date,
      disconnectedAt: Date,
      lastSync: Date,
      metadata: mongoose.Schema.Types.Mixed,
      customClientId: String,
      customClientSecret: String,
      useCustomCredentials: { type: Boolean, default: false },
    },
    teams: {
      isConnected: { type: Boolean, default: false },
      apiKey: String,
      accessToken: String,
      refreshToken: String,
      connectedAt: Date,
      disconnectedAt: Date,
      lastSync: Date,
      metadata: mongoose.Schema.Types.Mixed,
      customClientId: String,
      customClientSecret: String,
      useCustomCredentials: { type: Boolean, default: false },
    },
    discord: {
      isConnected: { type: Boolean, default: false },
      apiKey: String,
      accessToken: String,
      refreshToken: String,
      connectedAt: Date,
      disconnectedAt: Date,
      lastSync: Date,
      metadata: mongoose.Schema.Types.Mixed,
      customClientId: String,
      customClientSecret: String,
      useCustomCredentials: { type: Boolean, default: false },
    },
    stripe: {
      isConnected: { type: Boolean, default: false },
      apiKey: String,
      accessToken: String,
      refreshToken: String,
      connectedAt: Date,
      disconnectedAt: Date,
      lastSync: Date,
      metadata: mongoose.Schema.Types.Mixed,
      customClientId: String,
      customClientSecret: String,
      useCustomCredentials: { type: Boolean, default: false },
    },
    paypal: {
      isConnected: { type: Boolean, default: false },
      apiKey: String,
      accessToken: String,
      refreshToken: String,
      connectedAt: Date,
      disconnectedAt: Date,
      lastSync: Date,
      metadata: mongoose.Schema.Types.Mixed,
      customClientId: String,
      customClientSecret: String,
      useCustomCredentials: { type: Boolean, default: false },
    },
    square: {
      isConnected: { type: Boolean, default: false },
      apiKey: String,
      accessToken: String,
      refreshToken: String,
      connectedAt: Date,
      disconnectedAt: Date,
      lastSync: Date,
      metadata: mongoose.Schema.Types.Mixed,
      customClientId: String,
      customClientSecret: String,
      useCustomCredentials: { type: Boolean, default: false },
    },
    salesforce: {
      isConnected: { type: Boolean, default: false },
      apiKey: String,
      accessToken: String,
      refreshToken: String,
      connectedAt: Date,
      disconnectedAt: Date,
      lastSync: Date,
      metadata: mongoose.Schema.Types.Mixed,
      customClientId: String,
      customClientSecret: String,
      useCustomCredentials: { type: Boolean, default: false },
    },
    hubspot: {
      isConnected: { type: Boolean, default: false },
      apiKey: String,
      accessToken: String,
      refreshToken: String,
      connectedAt: Date,
      disconnectedAt: Date,
      lastSync: Date,
      metadata: mongoose.Schema.Types.Mixed,
      customClientId: String,
      customClientSecret: String,
      useCustomCredentials: { type: Boolean, default: false },
    },
    zapier: {
      isConnected: { type: Boolean, default: false },
      apiKey: String,
      accessToken: String,
      refreshToken: String,
      connectedAt: Date,
      disconnectedAt: Date,
      lastSync: Date,
      metadata: mongoose.Schema.Types.Mixed,
      customClientId: String,
      customClientSecret: String,
      useCustomCredentials: { type: Boolean, default: false },
    },
    webhooks: {
      isConnected: { type: Boolean, default: false },
      apiKey: String,
      accessToken: String,
      refreshToken: String,
      connectedAt: Date,
      disconnectedAt: Date,
      lastSync: Date,
      metadata: mongoose.Schema.Types.Mixed,
      customClientId: String,
      customClientSecret: String,
      useCustomCredentials: { type: Boolean, default: false },
    }
  },
  businessName: String,
  settings: {
    mileage: {
      defaultBillingRate: {
        type: Number,
        default: 0
      }
    },
    aiInvoiceGeneration: {
      frequency: {
        type: String,
        enum: ['manual', 'weekly', 'monthly'],
        default: 'manual'
      },
      lastRunDate: {
        type: Date
      }
    },
    sil: {
      // When true, publishing a SIL roster with understaffed shifts is blocked
      // (Phase 4 §8.5). Default false = warn only.
      blockOnRatioBreach: {
        type: Boolean,
        default: false
      }
    }
  },
  timesheetReminders: {
    enabled: { type: Boolean, default: true },
    reminderDay: { type: Number, default: 0 },
    reminderHour: { type: Number, default: 18 },
    reminderMinute: { type: Number, default: 0 },
    timezone: { type: String, default: 'Australia/Sydney' },
    updatedAt: Date
  },
  isActive: {
    type: Boolean,
    default: true
  },
  parentOrganizationId: { type: mongoose.Schema.Types.ObjectId, ref: 'Organization' },
  isMultiOrgEnabled: { type: Boolean, default: false },
  allowedDomains: [String],
  stripeAccountId: { type: String },
  // Reusable Stripe Product on the connected account used to create a Price
  // per invoice for Payment Links.
  stripeInvoiceProductId: { type: String },
  subscription: {
    plan: { type: String, enum: ['basic', 'professional', 'enterprise'], default: 'basic' },
    maxUsers: { type: Number, default: 10 },
    maxSharedEmployees: { type: Number, default: 5 },
    features: [String],
    // Entitlement fields written ONLY by backend receipt verification.
    status: { type: String, enum: ['none', 'pending_verification', 'active', 'grace', 'billing_retry', 'expired', 'revoked', 'refunded'], default: 'none' },
    entitlementId: { type: mongoose.Schema.Types.ObjectId, ref: 'Entitlement' },
    source: { type: String, enum: ['apple_app_store', 'google_play_store', 'manual', 'none'], default: 'none' },
    expiresAt: { type: Date },
    graceEndsAt: { type: Date },
    lastVerifiedAt: { type: Date },
    // Stripe Connect status snapshot, refreshed by account.updated webhook.
    chargesEnabled: { type: Boolean, default: false },
    detailsSubmitted: { type: Boolean, default: false },
    payoutsEnabled: { type: Boolean, default: false },
    connectedAt: { type: Date },
    connectedAccountSource: { type: String, enum: ['account_link', 'oauth', 'none'], default: 'none' },
  }
}, {
  timestamps: true,
  collection: 'organizations',
  toJSON: {
    transform: function (doc, ret) {
      ret.id = ret._id.toString();
      delete ret._id;
      delete ret.__v;
      
      if (ret.createdAt) ret.createdAt = ret.createdAt.toISOString();
      if (ret.updatedAt) ret.updatedAt = ret.updatedAt.toISOString();
      if (ret.parentOrganizationId) ret.parentOrganizationId = ret.parentOrganizationId.toString();
      
      return ret;
    }
  }
});

organizationSchema.pre('validate', function syncOrganizationCode() {
  const canonicalCode = String(this.organizationCode || this.code || '')
    .trim()
    .toUpperCase();

  if (canonicalCode) {
    this.organizationCode = canonicalCode;

    // Keep the legacy alias in sync until all consumers move to organizationCode.
    if (!this.code) {
      this.code = canonicalCode;
    }
  }
});

// Indexes
organizationSchema.index({ code: 1 }, { unique: true });
organizationSchema.index({ organizationCode: 1 }, { unique: true });
organizationSchema.index({ ownerEmail: 1 });

module.exports = mongoose.model('Organization', organizationSchema);
