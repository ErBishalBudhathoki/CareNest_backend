const LeaveBalance = require('../models/LeaveBalance');
const User = require('../models/User');

/**
 * Normalize a leave type as stored ("annual", "sick", "personal",
 * "longService") or as sent by the app (display labels such as
 * "Annual Leave", "Personal / Carer's Leave", "Long Service Leave") to the
 * stored enum value. Returns null for leave without an accrued balance
 * (unpaid, compassionate).
 */
function normalizeLeaveType(leaveType) {
  const t = String(leaveType || '').toLowerCase().trim();
  if (!t) return null;
  if (t.includes('annual')) return 'annual';
  if (t.includes('long service') || t.includes('longservice') || t === 'long') return 'longService';
  if (t.includes('sick')) return 'sick';
  if (t.includes('personal') || t.includes('carer')) return 'personal';
  return null;
}

class LeaveBalanceService {
  /**
   * Get leave balances for a user. Initializes if not exists.
   * @param {string} userEmail 
   * @returns {Promise<Object>} Map of leave types to balances
   */
  async getBalances(userEmail) {
    const user = await User.findOne({ email: userEmail });
    if (!user) {
      throw new Error('User not found');
    }

    const leaveTypes = ['annual', 'sick', 'personal', 'longService'];
    let balances = await LeaveBalance.find({ userId: user._id });

    // Initialize if missing
    if (balances.length < leaveTypes.length) {
      const existingTypes = balances.map(b => b.leaveType);
      const missingTypes = leaveTypes.filter(t => !existingTypes.includes(t));

      const newBalances = missingTypes.map(type => ({
        userId: user._id,
        userEmail: userEmail,
        leaveType: type,
        currentBalance: 0, // Default start balance
        accruedHours: 0,
        usedHours: 0
      }));

      if (newBalances.length > 0) {
        await LeaveBalance.insertMany(newBalances);
        balances = await LeaveBalance.find({ userId: user._id });
      }
    }

    // Transform to friendly format
    const balanceMap = {};
    balances.forEach(b => {
      balanceMap[b.leaveType] = b.currentBalance;
    });

    // Ensure all keys exist
    leaveTypes.forEach(type => {
      if (balanceMap[type] === undefined) balanceMap[type] = 0;
    });

    // Handle mapping 'personal' to 'personalLeave' for frontend if needed, 
    // but better to keep consistency. 
    // The PRD mentions 'annual', 'sick', 'personal', 'longService'.
    // The frontend view expects keys like 'annualLeave', 'personalLeave'.
    // I will map them here to match frontend expectation or update frontend.
    // Let's return standardized keys.
    return {
      annualLeave: balanceMap['annual'] || 0,
      sickLeave: balanceMap['sick'] || 0,
      personalLeave: balanceMap['personal'] || 0,
      longServiceLeave: balanceMap['longService'] || 0
    };
  }

  /**
   * Update leave balance (add or subtract)
   * @param {string} userEmail 
   * @param {string} leaveType 
   * @param {number} hours (positive to add, negative to subtract)
   * @param {string} reason 
   */
  async updateBalance(userEmail, leaveType, hours, _reason) {
    // Log the reason for update (audit trail would be better, but logging is a start)
    // console.log(`Updating balance for ${userEmail} (${leaveType}): ${hours} hours. Reason: ${reason}`);
    
    const user = await User.findOne({ email: userEmail });
    if (!user) {
      throw new Error('User not found');
    }

    // Normalize leave type: the app sends display labels ("Annual Leave",
    // "Personal / Carer's Leave") while balances are stored by enum value.
    const normalizedType = normalizeLeaveType(leaveType);
    if (!normalizedType) {
      throw new Error(`Unsupported leave type: ${leaveType}`);
    }

    // Personal / carer's leave draws from the combined personal + sick pool
    // (Australian personal/carer's leave includes sick leave).
    if (hours < 0 && normalizedType === 'personal') {
      const rows = await LeaveBalance.find({
        userId: user._id,
        leaveType: { $in: ['personal', 'sick'] },
      });
      const combined = rows.reduce(
        (sum, row) => sum + (Number(row.currentBalance) || 0),
        0,
      );
      if (combined + hours < 0) {
        throw new Error(`Insufficient ${leaveType} balance.`);
      }
      let remaining = Math.abs(hours);
      // Use the dedicated personal balance first, then fall back to sick.
      const ordered = [...rows].sort((a, b) => {
        const pa = a.leaveType === 'personal' ? 0 : 1;
        const pb = b.leaveType === 'personal' ? 0 : 1;
        if (pa !== pb) return pa - pb;
        return (Number(b.currentBalance) || 0) - (Number(a.currentBalance) || 0);
      });
      let lastSaved = null;
      for (const row of ordered) {
        if (remaining <= 0) break;
        const available = Math.max(Number(row.currentBalance) || 0, 0);
        const take = Math.min(available, remaining);
        if (take <= 0) continue;
        row.currentBalance = (Number(row.currentBalance) || 0) - take;
        row.usedHours = (Number(row.usedHours) || 0) + take;
        await row.save();
        remaining -= take;
        lastSaved = row;
      }
      return lastSaved || rows[0] || null;
    }

    let balance = await LeaveBalance.findOne({ userId: user._id, leaveType: normalizedType });
    if (!balance) {
      // Create if not exists
      balance = new LeaveBalance({
        userId: user._id,
        userEmail: userEmail,
        leaveType: normalizedType,
        currentBalance: 0
      });
    }

    // Check for sufficient balance if deducting
    if (hours < 0 && (balance.currentBalance + hours < 0)) {
      // Allow negative balance? Usually no, unless configured.
      // For now, throw error.
      throw new Error(`Insufficient ${leaveType} balance.`);
    }

    balance.currentBalance += hours;
    if (hours > 0) {
      balance.accruedHours += hours;
    } else {
      balance.usedHours += Math.abs(hours);
    }

    await balance.save();

    return balance;
  }

  /**
   * Check if user has enough balance
   * @param {string} userEmail 
   * @param {string} leaveType 
   * @param {number} hours 
   */
  /**
   * Map a leave type as sent by the app (display labels such as "Annual Leave",
   * "Personal / Carer's Leave") or as stored ("annual", "longService") to the
   * key returned by getBalances(). Returns null for types that are not backed
   * by an accrued balance (unpaid, compassionate).
   */
  balanceKeyFor(leaveType) {
    switch (normalizeLeaveType(leaveType)) {
      case 'annual':
        return 'annualLeave';
      case 'longService':
        return 'longServiceLeave';
      case 'sick':
        return 'sickLeave';
      case 'personal':
        return 'personalLeave';
      default:
        return null;
    }
  }

  async checkBalance(userEmail, leaveType, hours) {
    // B58: the old mapping turned "Annual Leave" into the key "Annual Leave",
    // which never exists, so every request read a 0h balance.
    const key = this.balanceKeyFor(leaveType);
    if (!key) return true; // unpaid / compassionate leave has no balance to check

    const balances = await this.getBalances(userEmail);
    // Personal/carer's leave is one combined pool with sick leave.
    const current =
      key === 'personalLeave' || key === 'sickLeave'
        ? (balances.personalLeave || 0) + (balances.sickLeave || 0)
        : balances[key] || 0;
    return current >= hours;
  }
}

const instance = new LeaveBalanceService();
instance.normalizeLeaveType = normalizeLeaveType;
module.exports = instance;
