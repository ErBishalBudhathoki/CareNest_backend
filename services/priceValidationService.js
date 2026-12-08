/**
 * Price Validation Service
 * Validates pricing against NDIS caps and business rules
 * Provides comprehensive price validation for custom pricing and invoice generation
 */

const path = require('path');
const logger = require('../config/logger');
require('dotenv').config({ path: path.join(__dirname, '.env') });
const { mmmService } = require('./mmmService');
const SupportItem = require('../models/SupportItem');
const ndisCatalogSyncService = require('./ndisCatalogSyncService');
const ndisRegistrationPricingService = require('./ndisRegistrationPricingService');

/**
 * Validation result structure
 * @typedef {Object} ValidationResult
 * @property {boolean} isValid - Whether the price is valid
 * @property {string} status - 'valid', 'exceeds_cap', 'no_cap_found', 'quotable_support', 'invalid_item'
 * @property {number|null} priceCap - The applicable price cap
 * @property {number|null} proposedPrice - The price being validated
 * @property {string} message - Human-readable validation message
 * @property {Object} supportItem - The NDIS support item details
 * @property {Object} validationDetails - Additional validation context
 */

/**
 * Price Validation Service Class
 */
class PriceValidationService {
  /**
   * Validate a single price against NDIS caps
   * @param {string} supportItemNumber - NDIS support item number
   * @param {number} proposedPrice - Price to validate
   * @param {string} state - Australian state/territory (ACT, NSW, NT, QLD, SA, TAS, VIC, WA)
   * @param {string} providerType - Provider type ('standard' or 'highIntensity')
   * @param {Date} serviceDate - Date of service (for validity period check)
   * @returns {Promise<ValidationResult>} Validation result
   */
  async validatePrice(
    supportItemNumber,
    proposedPrice,
    state = 'NSW',
    providerType = 'standard',
    serviceDate = new Date(),
    options = {}
  ) {
    try {
      await ndisCatalogSyncService.ensureFreshOnAccess({
        reason: 'price_validation_single',
      });

      // Input validation
      if (!supportItemNumber || !Number.isFinite(proposedPrice) || proposedPrice < 0) {
        return {
          isValid: false,
          status: 'invalid_input',
          priceCap: null,
          proposedPrice,
          message: 'Invalid input parameters',
          supportItem: null,
          validationDetails: {
            error: 'Invalid support item number or proposed price'
          }
        };
      }

      const region = options?.region;
      const explicitRegion = region !== undefined && region !== null;
      if (explicitRegion && !['national', 'remote', 'veryRemote'].includes(region)) {
        return {
          isValid: false,
          status: 'invalid_region',
          priceCap: null,
          proposedPrice,
          message: 'Region must be national, remote or veryRemote',
          supportItem: null,
          validationDetails: { region }
        };
      }

      // Normalize state code
      const normalizedState = state.toUpperCase();
      const validStates = ['ACT', 'NSW', 'NT', 'QLD', 'SA', 'TAS', 'VIC', 'WA'];
      if (!validStates.includes(normalizedState)) {
        return {
          isValid: false,
          status: 'invalid_state',
          priceCap: null,
          proposedPrice,
          message: `Invalid state code: ${state}. Must be one of: ${validStates.join(', ')}`,
          supportItem: null,
          validationDetails: {
            validStates
          }
        };
      }

      // Milestone 7.2: Effective-dated SupportItem lookup
      // Query the catalogue version active on serviceDate (startDate <= serviceDate <= endDate).
      // If outside exact range or serviceDate is unparseable, gracefully fallback to the latest version by startDate descending.
      const svcDate = serviceDate instanceof Date ? serviceDate : (serviceDate ? new Date(serviceDate) : new Date());
      let supportItem = null;
      if (!Number.isNaN(svcDate.getTime())) {
        const query = SupportItem.findOne({
          supportItemNumber: supportItemNumber,
          startDate: { $lte: svcDate },
          $or: [{ endDate: null }, { endDate: { $gte: svcDate } }],
        });
        supportItem = query && typeof query.sort === 'function' ? await query.sort({ startDate: -1 }) : await query;
      }
      if (!supportItem) {
        const fallbackQuery = SupportItem.findOne({
          supportItemNumber: supportItemNumber
        });
        supportItem = fallbackQuery && typeof fallbackQuery.sort === 'function' ? await fallbackQuery.sort({ startDate: -1 }) : await fallbackQuery;
      }

      if (!supportItem) {
        return {
          isValid: false,
          status: 'invalid_item',
          priceCap: null,
          proposedPrice,
          message: `Support item not found: ${supportItemNumber}`,
          supportItem: null,
          validationDetails: {
            searchedItemNumber: supportItemNumber
          }
        };
      }

      // Check service date validity
      const dateValidation = this.validateServiceDate(supportItem, serviceDate);
      if (!dateValidation.isValid) {
        return {
          isValid: false,
          status: 'invalid_date',
          priceCap: null,
          proposedPrice,
          message: dateValidation.message,
          supportItem,
          validationDetails: {
            serviceDate,
            validPeriod: {
              start: supportItem.startDate,
              end: supportItem.endDate
            }
          }
        };
      }

      // Check if item requires quotes (no price caps)
      if (!explicitRegion && (supportItem.quoteRequired || supportItem.supportType === 'Quotable Supports')) {
        return {
          isValid: true,
          status: 'quotable_support',
          priceCap: null,
          proposedPrice,
          message: 'This support item requires a quote - no price cap validation needed',
          supportItem,
          validationDetails: {
            requiresQuote: true,
            supportType: supportItem.supportType
          }
        };
      }

      // Infer provider type from support item metadata if missing
      let providerTypeUsed = providerType;
      if (!providerTypeUsed || providerTypeUsed === '') {
        const name = (supportItem.supportItemName || '').toLowerCase();
        providerTypeUsed = name.includes('high intensity') ? 'highIntensity' : 'standard';
      }

      // Get base price cap for provider type and state
      const basePriceCap = this.getPriceCap(supportItem, normalizedState, providerTypeUsed, region);

      if (basePriceCap === null) {
        return {
          isValid: false,
          status: 'no_cap_found',
          priceCap: null,
          proposedPrice,
          message: `No price cap found for ${supportItemNumber} in ${normalizedState} for ${providerTypeUsed} providers`,
          supportItem,
          validationDetails: {
            state: normalizedState,
            providerType: providerTypeUsed,
            region: region ?? null,
            availableCaps: supportItem.priceCaps
          }
        };
      }

      // MMM-aware adjustment: derive MMM from service location postcode, apply multiplier
      let mmmRating = null;
      let mmmMultiplier = 1.0;
      const servicePostcode = options?.servicePostcode;

      if (!explicitRegion && servicePostcode) {
        try {
          const mmmInfo = await mmmService.getMmmByPostcode(servicePostcode);
          if (mmmInfo && typeof mmmInfo.mmm === 'number') {
            mmmRating = mmmInfo.mmm;
            mmmMultiplier = mmmService.getMultiplierForMmm(mmmRating);
          }
        } catch (e) {
          logger.warn('MMM derivation failed during price validation', {
            error: e.message,
            supportItemNumber,
            servicePostcode
          });
        }
      }

      const { adjustedCap } = explicitRegion
        ? { adjustedCap: basePriceCap }
        : mmmService.applyMultiplierToCap(basePriceCap, mmmRating);
      const priceCap = adjustedCap ?? basePriceCap;

      // Registration-aware check (unregistered providers, from 2027-01-01):
      // modifier categories may not charge above cap × factor; blocked
      // categories may not be charged at all (the include-anyway override
      // lives at invoice generation, not here). Opt-in via
      // options.organizationId so callers without org context keep today's
      // behaviour; fail-safe — a resolution error never breaks validation.
      if (options?.organizationId) {
        try {
          const reg = await ndisRegistrationPricingService.getRegistrationStatus(
            options.organizationId
          );
          if (!reg.isRegistered) {
            const rule = ndisRegistrationPricingService.resolveItemRule({
              isRegistered: false,
              supportItem,
              serviceDate,
            });
            if (rule.applies && rule.kind === 'blocked') {
              return {
                isValid: false,
                status: 'blocked_for_unregistered',
                priceCap,
                proposedPrice,
                message: `Category ${rule.category} (${rule.key}) cannot be charged by an unregistered provider`,
                supportItem,
                validationDetails: {
                  registration: { key: rule.key, category: rule.category },
                },
              };
            }
            if (rule.applies && rule.kind === 'modifier') {
              const threshold = ndisRegistrationPricingService.thresholdFor({
                rule,
                cap: priceCap,
              });
              if (threshold != null && proposedPrice > threshold) {
                return {
                  isValid: false,
                  status: 'exceeds_unregistered_threshold',
                  priceCap,
                  threshold,
                  proposedPrice,
                  message: `Unregistered providers may charge at most $${threshold.toFixed(2)} for this item (${rule.pct}% below the cap of $${priceCap.toFixed(2)})`,
                  supportItem,
                  validationDetails: {
                    registration: { key: rule.key, threshold },
                  },
                };
              }
            }
          }
        } catch (e) {
          logger.warn('Registration price validation skipped', {
            supportItemNumber,
            error: e.message,
          });
        }
      }

      // Validate price against cap
      const isValid = proposedPrice <= priceCap;
      const status = isValid ? 'valid' : 'exceeds_cap';
      const message = isValid 
        ? `Price $${proposedPrice.toFixed(2)} is within the NDIS cap of $${priceCap.toFixed(2)}`
        : `Price $${proposedPrice.toFixed(2)} exceeds the NDIS cap of $${priceCap.toFixed(2)} by $${(proposedPrice - priceCap).toFixed(2)}`;

      return {
        isValid,
        status,
        priceCap,
        proposedPrice,
        message,
        supportItem,
        validationDetails: {
          state: normalizedState,
          providerType: providerTypeUsed,
          region: region ?? null,
          priceCapBase: basePriceCap,
          mmmRating,
          mmmMultiplier,
          exceedsBy: isValid ? 0 : proposedPrice - priceCap,
          compliancePercentage: (priceCap / proposedPrice * 100).toFixed(2)
        }
      };

    } catch (error) {
      return {
        isValid: false,
        status: 'validation_error',
        priceCap: null,
        proposedPrice,
        message: `Validation error: ${error.message}`,
        supportItem: null,
        validationDetails: {
          error: error.message,
          stack: error.stack
        }
      };
    }
  }

  /**
   * Validate multiple prices in batch
   * @param {Array} priceValidations - Array of validation requests
   * @returns {Promise<Array<ValidationResult>>} Array of validation results
   */
  async validatePricesBatch(priceValidations) {
    const results = [];
    
    for (const validation of priceValidations) {
      const result = await this.validatePrice(
        validation.supportItemNumber,
        validation.proposedPrice,
        validation.state,
        validation.providerType,
        validation.serviceDate,
        {
          servicePostcode: validation.servicePostcode,
          region: validation.region,
          organizationId: validation.organizationId,
        }
      );
      results.push({
        ...result,
        requestId: validation.requestId || null
      });
    }
    
    return results;
  }

  /**
   * Get price cap for a support item
   * @param {Object} supportItem - Support item document
   * @param {string} state - State code
   * @param {string} providerType - Provider type
   * @returns {number|null} Price cap or null if not found
   */
  getPriceCap(supportItem, state, providerType, region) {
    if (region !== undefined && region !== null) {
      if (!['national', 'remote', 'veryRemote'].includes(region)) return null;
      const cap = supportItem?.priceCaps?.[region];
      return Number.isFinite(cap) && cap > 0 ? cap : null;
    }
    // New NDIS format (2026-27) publishes National / Remote / Very Remote
    // caps instead of state-by-state caps. Prefer the direct national cap;
    // fall back to the legacy per-state lookup for old catalogue documents.
    const national = supportItem?.priceCaps?.national;
    if (typeof national === 'number' && Number.isFinite(national)) {
      return national;
    }
    if (!supportItem.priceCaps || !supportItem.priceCaps[providerType]) {
      return null;
    }

    return supportItem.priceCaps[providerType][state] || null;
  }

  /**
   * Validate service date against support item validity period
   * @param {Object} supportItem - Support item document
   * @param {Date} serviceDate - Service date to validate
   * @returns {Object} Validation result with isValid and message
   */
  validateServiceDate(supportItem, serviceDate) {
    const startDate = new Date(supportItem.startDate);
    const endDate = new Date(supportItem.endDate);
    const service = new Date(serviceDate);

    if (service < startDate) {
      return {
        isValid: false,
        message: `Service date ${service.toISOString().split('T')[0]} is before the support item start date ${startDate.toISOString().split('T')[0]}`
      };
    }

    if (service > endDate && endDate.getFullYear() !== 9999) {
      return {
        isValid: false,
        message: `Service date ${service.toISOString().split('T')[0]} is after the support item end date ${endDate.toISOString().split('T')[0]}`
      };
    }

    return {
      isValid: true,
      message: 'Service date is within valid period'
    };
  }

  /**
   * Get all available price caps for a support item
   * @param {string} supportItemNumber - NDIS support item number
   * @returns {Promise<Object|null>} Price caps object or null if not found
   */
  async getPriceCaps(supportItemNumber) {
    try {
      await ndisCatalogSyncService.ensureFreshOnAccess({
        reason: 'price_validation_caps',
      });

      // Milestone 7.2: Resolve the latest catalogue pricing caps version with defensive mock chaining
      const query = SupportItem.findOne({ supportItemNumber });
      const sorted = query && typeof query.sort === 'function' ? query.sort({ startDate: -1 }) : query;
      const supportItem = sorted && typeof sorted.select === 'function'
        ? await sorted.select('priceCaps supportItemName supportType quoteRequired')
        : await sorted;
      
      return supportItem;
    } catch (error) {
      logger.error('Price caps retrieval error', {
        error: error.message,
        stack: error.stack,
        supportItemNumber
      });
      return null;
    }
  }

  /**
   * Check if a support item requires quotes
   * @param {string} supportItemNumber - NDIS support item number
   * @returns {Promise<boolean>} True if quotes are required
   */
  async requiresQuote(supportItemNumber) {
    try {
      await ndisCatalogSyncService.ensureFreshOnAccess({
        reason: 'price_validation_quote_required',
      });

      // Milestone 7.2: Resolve quote requirement using the latest catalogue version with defensive mock chaining
      const query = SupportItem.findOne({ supportItemNumber });
      const sorted = query && typeof query.sort === 'function' ? query.sort({ startDate: -1 }) : query;
      const supportItem = sorted && typeof sorted.select === 'function'
        ? await sorted.select('quoteRequired supportType')
        : await sorted;
      
      if (!supportItem) return false;
      
      return supportItem.quoteRequired || supportItem.supportType === 'Quotable Supports';
    } catch (error) {
      logger.error('Quote requirement check error', {
        error: error.message,
        stack: error.stack,
        supportItemNumber
      });
      return false;
    }
  }

  /**
   * Get validation summary for multiple items
   * @param {Array} validationResults - Array of validation results
   * @returns {Object} Summary statistics
   */
  getValidationSummary(validationResults) {
    const summary = {
      total: validationResults.length,
      valid: 0,
      exceedsCap: 0,
      quotableSupports: 0,
      invalidItems: 0,
      errors: 0,
      totalExcessAmount: 0,
      averageComplianceRate: 0
    };

    let complianceSum = 0;
    let complianceCount = 0;

    validationResults.forEach(result => {
      switch (result.status) {
        case 'valid':
          summary.valid++;
          break;
        case 'exceeds_cap':
          summary.exceedsCap++;
          summary.totalExcessAmount += result.validationDetails.exceedsBy || 0;
          break;
        case 'quotable_support':
          summary.quotableSupports++;
          break;
        case 'invalid_item':
          summary.invalidItems++;
          break;
        default:
          summary.errors++;
      }

      if (result.validationDetails && result.validationDetails.compliancePercentage) {
        complianceSum += parseFloat(result.validationDetails.compliancePercentage);
        complianceCount++;
      }
    });

    if (complianceCount > 0) {
      summary.averageComplianceRate = (complianceSum / complianceCount).toFixed(2);
    }

    return summary;
  }
}

// Export singleton instance
const priceValidationService = new PriceValidationService();

module.exports = {
  PriceValidationService,
  priceValidationService
};
