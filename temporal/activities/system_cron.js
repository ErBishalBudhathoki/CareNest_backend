const logger = require('../../config/logger');

// Services
const dunningService = require('../../services/dunningService');
const { processAllExpenseReminders } = require('../../services/expenseReminderService');
const { processAllTimesheetReminders } = require('../../services/timesheetReminderService');
const NotificationService = require('../../services/notificationService');

// Models
const NotificationHistory = require('../../models/NotificationHistory');
const Shift = require('../../models/Shift');
const Certification = require('../../models/Certification');
const LeaveBalance = require('../../models/LeaveBalance');
const Expense = require('../../models/Expense');
const User = require('../../models/User');
const FcmToken = require('../../models/FcmToken');
const { admin, messaging } = require('../../firebase-admin-config');
const { ArtifactRegistryClient } = require('@google-cloud/artifact-registry');

/**
 * Trigger Temporal Workflow (replaces the one in notificationScheduler)
 */
async function triggerNotificationWorkflow(userId, notification) {
  // We can't easily require TemporalManager from inside an activity due to complex deps,
  // but we can just use the Temporal Client directly or emit the logic.
  // Actually, wait, triggering a workflow from an activity is an anti-pattern.
  // But for now, we will just use TemporalManager to start it to keep the code equivalent.
  try {
    const temporalClient = await require('../../core/TemporalManager').getClient();
    const history = await NotificationHistory.create({
      userId,
      type: notification.type,
      title: notification.title,
      body: notification.body,
      data: notification.data,
      status: 'scheduled',
      scheduledAt: new Date(),
      sentAt: null
    });

    await temporalClient.workflow.start('NotificationWorkflow', {
      taskQueue: 'default',
      workflowId: `notification-${history._id}`,
      args: [{
        userId,
        notification,
        historyId: history._id.toString()
      }]
    });
    logger.info(`Notification workflow started for user ${userId}: ${notification.title}`);
  } catch (error) {
    logger.error(`Failed to trigger notification workflow for user ${userId}`, error);
  }
}

/**
 * Activity: Training/Certification expiry.
 *
 * - Flags certifications whose expiryDate has passed but are still 'active' as
 *   'expired' so compliance checks see the truth.
 * - Sends the owner a one-time reminder per cert when it is within 30 days of
 *   expiring (deduplicated via NotificationHistory so re-runs don't spam).
 */
async function processTrainingExpiryRemindersActivity() {
  logger.info('[Temporal Activity] Starting training expiry sweep...');
  try {
    const now = new Date();
    const in30d = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);

    const expired = await Certification.updateMany(
      { expiryDate: { $lt: now }, status: 'active' },
      { $set: { status: 'expired' } }
    );

    const soon = await Certification.find({
      expiryDate: { $gte: now, $lte: in30d },
      status: 'active',
    }).lean();

    let notified = 0;
    for (const cert of soon) {
      const user = cert.userId
        ? await User.findById(cert.userId).lean()
        : await User.findOne({ email: cert.userEmail }).lean();
      if (!user) continue;

      const alreadySent = await NotificationHistory.findOne({
        userId: user._id,
        type: 'certification_expiry',
        'data.certificationId': String(cert._id),
      }).lean();
      if (alreadySent) continue;

      await triggerNotificationWorkflow(user._id, {
        type: 'certification_expiry',
        title: 'Certification expiring soon',
        body: `Your certification${cert.name ? ' ' + cert.name : ''} expires on ${new Date(cert.expiryDate).toDateString()}.`,
        data: { certificationId: String(cert._id), expiryDate: cert.expiryDate },
      });
      notified++;
    }

    const result = { expiredMarked: expired.modifiedCount ?? expired.nModified ?? 0, remindersSent: notified };
    logger.info('[Temporal Activity] Training expiry sweep completed', result);
    return result;
  } catch (error) {
    logger.error('[Temporal Activity] Training expiry sweep failed', error);
    throw error;
  }
}

/**
 * Activity: Leave balance accrual (monthly, hours-worked).
 *
 * Replaces the old fixed monthly credit (7.6 annual / 3.8 sick hours for
 * everyone). For the previous calendar month, accrues leave from ordinary
 * hours worked + paid leave taken, per NES/SCHADS rules:
 *   - casual employees accrue no paid leave (casual loading is in lieu);
 *   - permanent employees: annual 4/52 (5/52 for SCHADS 7-day shift workers
 *     meeting the 10-weekend test) and personal/carer's 2/52 (10 days/yr);
 *   - overtime and sleepover hours are excluded (payroll engine breakdown);
 *   - paid annual/personal leave taken counts as ordinary hours.
 * Idempotent: a balance row already credited this calendar month is skipped.
 */
async function processHolidayBalanceAccrualActivity() {
  logger.info('[Temporal Activity] Starting hours-worked leave accrual...');
  const round2 = (v) => Math.round((Number(v) || 0) * 100) / 100;
  try {
    const {
      normalizeLeaveCategory,
      prorateLeaveHours,
      isSevenDayShiftWorker,
    } = require('../../services/payrollExportService')._internal;
    const advancedPayrollService = require('../../services/advancedPayrollService');
    const holidayService = require('../../services/holidayService');
    const WorkedTime = require('../../models/WorkedTime');
    const Request = require('../../models/Request');
    const LeaveRequest = require('../../models/LeaveRequest');

    const now = new Date();
    const currentMonthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    // Accrue for the previous (complete) calendar month.
    const periodStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
    const periodEndExclusive = currentMonthStart;
    const periodStartKey = periodStart.toISOString().slice(0, 10);
    const periodEndKey = new Date(periodEndExclusive.getTime() - 24 * 60 * 60 * 1000)
      .toISOString()
      .slice(0, 10);

    const breakMinutes = (shift) => {
      const direct = Number(shift?.breakDuration);
      if (Number.isFinite(direct) && direct > 0) return direct;
      const raw = shift?.shiftBreak;
      if (typeof raw === 'number') return raw > 0 ? raw : 0;
      if (raw && typeof raw === 'object') {
        const c = Number(raw.durationMinutes ?? raw.minutes ?? raw.totalMinutes);
        if (Number.isFinite(c) && c > 0) return c;
      }
      if (typeof raw === 'string') {
        const hm = raw.match(/^(\d{1,2}):(\d{2})$/);
        if (hm) return Number(hm[1]) * 60 + Number(hm[2]);
        if (/^\d+$/.test(raw)) return Number(raw);
      }
      return 0;
    };

    const balances = await LeaveBalance.find({ isActive: true });
    const byUser = new Map();
    for (const balance of balances) {
      const key = String(balance.userId);
      if (!byUser.has(key)) byUser.set(key, []);
      byUser.get(key).push(balance);
    }

    let credited = 0;
    let skippedCasual = 0;
    for (const [userId, rows] of byUser.entries()) {
      const dueRows = rows.filter(
        (row) => !(row.lastAccrualDate && new Date(row.lastAccrualDate) >= currentMonthStart),
      );
      if (dueRows.length === 0) continue;

      let user = null;
      try {
        user = await User.findById(userId).lean();
      } catch (_) {
        user = null;
      }
      const markDone = async () => {
        for (const row of dueRows) {
          row.lastAccrualDate = now;
          await row.save();
        }
      };
      if (!user) {
        await markDone();
        continue;
      }
      if (String(user.employmentType || '').toLowerCase().includes('casual')) {
        skippedCasual += 1;
        await markDone();
        continue;
      }

      const userEmail = String(user.email || '').toLowerCase();
      const orgId = String(user.organizationId || '');
      let shifts = [];
      try {
        shifts = await WorkedTime.find({
          userEmail,
          isActive: { $ne: false },
          $or: [
            { startTime: { $gte: periodStart, $lt: periodEndExclusive } },
            { workDate: { $gte: periodStart, $lt: periodEndExclusive } },
            { shiftDate: { $gte: periodStartKey, $lte: periodEndKey } },
          ],
        }).lean();
      } catch (_) {
        shifts = [];
      }

      let ordinaryHours = 0;
      try {
        const holidaySet = orgId
          ? await holidayService.getHolidayDateKeys(orgId, {
              startDate: periodStartKey,
              endDate: periodEndKey,
            })
          : new Set();
        const calc = await advancedPayrollService.calculatePayroll({
          userId,
          period: `${periodStartKey} to ${periodEndKey}`,
          employee: user,
          shifts: (shifts || []).map((shift) => ({
            startTime: shift.startTime || shift.workDate || shift.shiftDate,
            endTime: shift.endTime,
            breakDuration: breakMinutes(shift),
            shiftType: shift.shiftType,
          })),
          holidaySet,
        });
        if (calc && calc.success && calc.data && calc.data.hoursBreakdown) {
          const h = calc.data.hoursBreakdown;
          ordinaryHours =
            (h.baseHours || 0) +
            (h.afternoonShiftHours || 0) +
            (h.nightShiftHours || 0) +
            (h.saturdayHours || 0) +
            (h.sundayHours || 0) +
            (h.publicHolidayHours || 0);
        }
      } catch (_) {
        ordinaryHours = 0;
      }
      if (ordinaryHours <= 0 && Array.isArray(shifts) && shifts.length > 0) {
        // Fallback when the award engine cannot classify the shifts.
        for (const shift of shifts) {
          if (String(shift.shiftType || '').toLowerCase() === 'sleepover') continue;
          const start = shift.startTime ? new Date(shift.startTime) : null;
          const end = shift.endTime ? new Date(shift.endTime) : null;
          if (start && end && !Number.isNaN(start.getTime()) && !Number.isNaN(end.getTime()) && end > start) {
            ordinaryHours += Math.max(0, (end.getTime() - start.getTime()) / 3600000 - breakMinutes(shift) / 60);
          } else {
            ordinaryHours += Number(shift.totalHours) || 0;
          }
        }
      }

      // Paid leave taken in the month counts as ordinary hours for accrual.
      let paidLeaveHours = 0;
      try {
        const [timeOffRequests, legacyLeave] = await Promise.all([
          Request.find({
            organizationId: orgId,
            type: 'TimeOff',
            status: 'Approved',
            userId: { $in: [userId, String(user._id)] },
          }).lean(),
          LeaveRequest.find({ userId: user._id, status: 'Approved' }).lean(),
        ]);
        const entries = [
          ...(timeOffRequests || []).map((r) => ({
            leaveType: r.details?.leaveType,
            startDate: r.details?.startDate,
            endDate: r.details?.endDate,
            totalHours: r.details?.totalHours,
          })),
          ...(legacyLeave || []).map((r) => ({
            leaveType: r.leaveType,
            startDate: r.startDate,
            endDate: r.endDate,
            totalHours: r.totalHours,
          })),
        ];
        for (const entry of entries) {
          if (!normalizeLeaveCategory(entry.leaveType)) continue;
          paidLeaveHours += prorateLeaveHours(entry, periodStartKey, periodEndKey);
        }
      } catch (_) {
        paidLeaveHours = 0;
      }

      // SCHADS 5th week: trailing-12-month weekend-hours test (or explicit flag).
      let isShiftWorker = Boolean(user.sevenDayShiftWorker || user.shiftWorker);
      if (!isShiftWorker && userEmail) {
        try {
          const trailingStart = new Date(Date.UTC(now.getUTCFullYear() - 1, now.getUTCMonth(), 1));
          const trailingShifts = await WorkedTime.find({
            userEmail,
            isActive: { $ne: false },
            workDate: { $gte: trailingStart, $lt: periodEndExclusive },
          }).lean();
          isShiftWorker = isSevenDayShiftWorker(trailingShifts || []);
        } catch (_) {
          isShiftWorker = false;
        }
      }

      const accrual = advancedPayrollService.calculateLeaveAccrual(
        round2(ordinaryHours + paidLeaveHours),
        Number(user.payRate) || 0,
        { isCasual: false, isShiftWorker },
      );

      const annualRow = rows.find((row) => row.leaveType === 'annual');
      const personalRow =
        rows.find((row) => row.leaveType === 'personal') ||
        rows.find((row) => row.leaveType === 'sick');

      let applied = false;
      if (annualRow && accrual.annualLeave.hours > 0) {
        annualRow.currentBalance += accrual.annualLeave.hours;
        annualRow.accruedHours += accrual.annualLeave.hours;
        applied = true;
      }
      if (personalRow && accrual.sickLeave.hours > 0) {
        personalRow.currentBalance += accrual.sickLeave.hours;
        personalRow.accruedHours += accrual.sickLeave.hours;
        applied = true;
      }
      await markDone();
      if (applied) credited += 1;
    }

    const result = {
      balancesScanned: balances.length,
      balancesCredited: credited,
      casualsSkipped: skippedCasual,
      periodStart: periodStartKey,
      periodEnd: periodEndKey,
      monthStart: currentMonthStart.toISOString(),
    };
    logger.info('[Temporal Activity] Hours-worked leave accrual completed', result);
    return result;
  } catch (error) {
    logger.error('[Temporal Activity] Hours-worked leave accrual failed', error);
    throw error;
  }
}

/**
 * Activity: Dunning Process
 */
async function processDunningActivity() {
  logger.info('[Temporal Activity] Starting daily dunning process...');
  try {
    const result = await dunningService.processOverdueInvoices();
    logger.info('[Temporal Activity] Daily dunning process completed', result);
    return result;
  } catch (error) {
    logger.error('[Temporal Activity] Daily dunning process failed', error);
    throw error;
  }
}

/**
 * Activity: Expense Reminders
 */
async function processExpenseRemindersActivity() {
  logger.info('[Temporal Activity] Starting expense reminders process...');
  try {
    const result = await processAllExpenseReminders();
    logger.info('[Temporal Activity] Expense reminders process completed', result);
    return result;
  } catch (error) {
    logger.error('[Temporal Activity] Expense reminders process failed', error);
    throw error;
  }
}

/**
 * Activity: Timesheet Reminders
 */
async function processTimesheetRemindersActivity() {
  logger.info('[Temporal Activity] Starting timesheet reminders process...');
  try {
    // processAllTimesheetReminders handles the hourly check of organization settings internally
    const result = await processAllTimesheetReminders();
    logger.info('[Temporal Activity] Timesheet reminders process completed', result);
    return result;
  } catch (error) {
    logger.error('[Temporal Activity] Timesheet reminders process failed', error);
    throw error;
  }
}

/**
 * Activity: Shift Reminders
 */
async function processShiftRemindersActivity() {
  logger.info('[Temporal Activity] Processing shift reminders...');
  try {
    const now = new Date();
    const next24Hours = new Date(now.getTime() + 24 * 60 * 60 * 1000);

    const shifts = await Shift.find({
      startTime: { $gte: now, $lte: next24Hours },
      status: 'published'
    }).lean();

    let processedCount = 0;
    for (const shift of shifts) {
      const userId = shift.employeeId || shift.userId;
      if (!userId) continue;

      const settings = await NotificationService.getSettings(userId);
      if (!settings || !settings.shiftReminders.enabled) continue;

      const timeUntilShift = (new Date(shift.startTime) - now) / (1000 * 60 * 60);

      for (const timing of settings.shiftReminders.timings) {
        if (Math.abs(timeUntilShift - timing) < 0.25) {
          const alreadySent = await NotificationHistory.findOne({
            userId: userId,
            type: 'shift',
            'data.shiftId': shift._id,
            'data.timing': timing
          });

          if (!alreadySent) {
            await triggerNotificationWorkflow(userId, {
              type: 'shift',
              title: 'Upcoming Shift Reminder',
              body: `You have a shift starting in ${timing} hour(s).`,
              data: { shiftId: shift._id, timing }
            });
            processedCount++;
          }
        }
      }
    }
    return { processed: processedCount, scanned: shifts.length };
  } catch (error) {
    logger.error('[Temporal Activity] Error processing shift reminders', { error: error.message });
    throw error;
  }
}

/**
 * Activity: Email Verification Reminders
 */
async function processEmailVerificationRemindersActivity() {
  logger.info('[Temporal Activity] Processing email verification reminders...');
  try {
    const unverifiedUsers = await User.find({
      isActive: { $ne: false },
      email: { $exists: true, $ne: null },
      emailVerified: { $ne: true }
    }).select('_id email firstName firebaseUid').lean();

    if (!unverifiedUsers.length) {
      logger.info('[Temporal Activity] No unverified users found for email verification reminders');
      return { sentCount: 0 };
    }

    const now = new Date();
    const twentyFourHoursAgo = new Date(now.getTime() - 24 * 60 * 60 * 1000);

    let sentCount = 0;
    let skippedNoToken = 0;
    let alreadySentCount = 0;
    let failedCount = 0;
    const canCheckFirebaseStatus = Array.isArray(admin.apps) && admin.apps.length > 0;

    for (const user of unverifiedUsers) {
      const normalizedEmail = String(user.email || '').trim().toLowerCase();
      if (!normalizedEmail) continue;

      if (canCheckFirebaseStatus && user.firebaseUid) {
        try {
          const firebaseUser = await admin.auth().getUser(user.firebaseUid);
          if (firebaseUser.emailVerified) {
            await User.updateOne({ _id: user._id }, { $set: { emailVerified: true, updatedAt: new Date() } });
            continue;
          }
        } catch (firebaseLookupError) {
          logger.warn('Failed to re-check Firebase verification status', {
            userId: user._id?.toString(),
            error: firebaseLookupError.message
          });
        }
      }

      const alreadySent = await NotificationHistory.findOne({
        userId: user._id,
        type: 'email_verification',
        createdAt: { $gte: twentyFourHoursAgo }
      }).lean();

      if (alreadySent) {
        alreadySentCount++;
        continue;
      }

      const tokenDoc = await FcmToken.findOne({ userEmail: normalizedEmail }).lean();
      if (!tokenDoc?.fcmToken) {
        skippedNoToken++;
        continue;
      }

      const history = await NotificationHistory.create({
        userId: user._id,
        type: 'email_verification',
        title: 'Verify your email',
        body: 'Please verify your email address in Settings to keep your account secure.',
        data: { channel: 'verify_email', screen: 'settings', action: 'verify_email' },
        status: 'scheduled',
        scheduledAt: now
      });

      try {
        const response = await messaging.send({
          token: tokenDoc.fcmToken,
          notification: { title: 'Verify your email', body: 'Please verify your email address in Settings to keep your account secure.' },
          data: { type: 'email_verification', channel: 'verify_email', action: 'open_settings', screen: 'settings' },
          android: { priority: 'high' },
          apns: { headers: { 'apns-priority': '10' } }
        });

        const messageId = typeof response === 'string' ? response.split('/').pop() : null;
        await NotificationHistory.findByIdAndUpdate(history._id, {
          status: 'delivered',
          sentAt: new Date(),
          deliveredAt: new Date(),
          ...(messageId ? { fcmMessageId: messageId } : {})
        });
        sentCount++;
      } catch (error) {
        failedCount++;
        await NotificationHistory.findByIdAndUpdate(history._id, {
          status: 'failed',
          sentAt: new Date(),
          error: error.message
        });

        if (error.code === 'messaging/registration-token-not-registered' || error.code === 'messaging/invalid-argument') {
          await FcmToken.deleteOne({ userEmail: normalizedEmail });
        }
      }
    }

    return { totalUnverifiedUsers: unverifiedUsers.length, sentCount, alreadySentCount, skippedNoToken, failedCount };
  } catch (error) {
    logger.error('[Temporal Activity] Error processing email verification reminders', { error: error.message });
    throw error;
  }
}

/**
 * Activity: Cleanup Artifact Registry
 *
 * Fixes applied vs original:
 * 1. Tags are now deleted BEFORE we attempt to delete any version, and failures
 *    are treated as hard blockers (the version is skipped, not attempted).
 * 2. Versions that still carry protected tags are excluded up-front.
 * 3. Multi-pass deletion handles parent/child manifest ordering automatically:
 *    Pass 1 – delete everything we can (parent manifest-lists, which just had
 *              their tags stripped, go first).
 *    Pass 2+ – retry the ones that failed because a parent hadn't been removed
 *              yet.  Repeats until no more progress is made (max 5 passes).
 */
async function cleanupArtifactRegistryActivity() {
  const credentials =
    process.env.GCP_PRIVATE_KEY && process.env.GCP_CLIENT_EMAIL
      ? {
          client_email: process.env.GCP_CLIENT_EMAIL,
          private_key: process.env.GCP_PRIVATE_KEY.replace(/\\n/g, '\n'),
        }
      : process.env.FIREBASE_PRIVATE_KEY && process.env.FIREBASE_CLIENT_EMAIL
      ? {
          client_email: process.env.FIREBASE_CLIENT_EMAIL,
          private_key: process.env.FIREBASE_PRIVATE_KEY.replace(/\\n/g, '\n'),
        }
      : undefined;

  const projectId = process.env.FIREBASE_PROJECT_ID || 'invoice-660f3';
  const isProd =
    projectId === 'carenest-prods' || process.env.NODE_ENV === 'production';

  const env = {
    name: isProd ? 'Production' : 'Development',
    project: isProd ? 'carenest-prods' : 'invoice-660f3',
    package: isProd ? 'backend-prod' : 'backend-dev',
    keepCount: isProd ? 20 : 10,
  };

  const PROTECTED_TAGS = new Set([
    'latest', 'prod', 'production', 'dev', 'development', 'main', 'master',
  ]);

  logger.info(
    `[Temporal Activity] Starting Artifact Registry cleanup for ${env.name} (${env.project})…`
  );

  try {
    const client = new ArtifactRegistryClient({
      projectId: env.project,
      ...(credentials && { credentials }),
    });

    const region = 'australia-southeast1';
    const repo = 'backend-repo';
    const parent = `projects/${env.project}/locations/${region}/repositories/${repo}/packages/${env.package}`;

    const [versions] = await client.listVersions({ parent });

    if (!versions?.length) {
      logger.info('[Temporal Activity] No versions found – nothing to clean.');
      return { success: true, message: 'No versions found.' };
    }

    // ── Sort newest → oldest ──────────────────────────────────────────────────
    const sorted = [...versions].sort((a, b) => {
      const tA = (Number(a.createTime?.seconds) || 0) * 1e3 + (Number(a.createTime?.nanos) || 0) / 1e6;
      const tB = (Number(b.createTime?.seconds) || 0) * 1e3 + (Number(b.createTime?.nanos) || 0) / 1e6;
      return tB - tA; // newest first
    });

    const candidates = sorted.slice(env.keepCount);

    logger.info(
      `[Temporal Activity] ${sorted.length} total versions. Keeping ${env.keepCount}, ` +
      `evaluating ${candidates.length} for deletion.`
    );

    // ── Helper: resolve a tag object → its full resource name ─────────────────
    const fullTagName = (tag, versionName) => {
      if (typeof tag === 'string') {
        const packagePath = versionName.split('/versions/')[0];
        return `${packagePath}/tags/${tag}`;
      }
      return tag.name;
    };

    const tagShortName = (tag) =>
      typeof tag === 'string' ? tag : (tag.name || '').split('/').pop();

    // ── PHASE 1: filter out anything with a protected tag ────────────────────
    const toDelete = [];
    const skippedProtected = [];

    for (const version of candidates) {
      const tags = version.relatedTags || [];
      const hasProtected = tags.some((t) => PROTECTED_TAGS.has(tagShortName(t)));
      if (hasProtected) {
        skippedProtected.push(version.name.split('/').pop());
        logger.info(
          `[Temporal Activity] Skipping ${version.name.split('/').pop()} – has protected tag.`
        );
      } else {
        toDelete.push(version);
      }
    }

    // ── PHASE 2: explicitly list & delete ALL tags, then mark safe to delete ──────
    // listVersions does NOT populate relatedTags reliably. We must call listTags
    // directly, filtered to each version we intend to remove.

    const packagePath = parent; // same parent used for listVersions
    const [allTags] = await client.listTags({ parent: packagePath });

    // Build a map: versionName → [tag resource names]
    const tagsByVersion = new Map();
    for (const tag of allTags) {
      // tag.version is the full version resource name e.g. .../versions/sha256:abc
      const ver = tag.version || '';
      if (!tagsByVersion.has(ver)) tagsByVersion.set(ver, []);
      tagsByVersion.get(ver).push(tag.name); // tag.name is already the full resource path
    }

    logger.info(
      `[Temporal Activity] Found ${allTags.length} total tags across all versions.`
    );

    const safeToDelete = [];

    for (const version of toDelete) {
      const tags = tagsByVersion.get(version.name) || [];

      if (tags.length === 0) {
        // No tags at all — safe to attempt deletion directly
        safeToDelete.push(version);
        continue;
      }

      let tagError = false;
      for (const tagResourceName of tags) {
        const short = tagResourceName.split('/').pop();
        
        // Critical check: If it has a protected tag, we MUST skip the entire version
        if (PROTECTED_TAGS.has(short)) {
          logger.info(`[Temporal Activity] Skipping version ${version.name.split('/').pop()} as it has protected tag: ${short}`);
          tagError = true;
          break;
        }

        try {
          await client.deleteTag({ name: tagResourceName });
          logger.info(`[Temporal Activity] Deleted tag "${short}" from ${version.name.split('/').pop()}`);
        } catch (err) {
          logger.error(
            `[Temporal Activity] Could not delete tag "${short}" from ` +
            `${version.name.split('/').pop()} — skipping this version. Reason: ${err.message}`
          );
          tagError = true;
          break;
        }
      }

      if (!tagError) {
        safeToDelete.push(version);
      }
    }

    // ── PHASE 3: multi-pass version deletion (handles parent→child ordering) ──
    let remaining = [...safeToDelete];
    let deletedCount = 0;
    let failedCount = 0;
    let skippedProtectedCount = toDelete.length - safeToDelete.length;
    const MAX_PASSES = 5;

    for (let pass = 1; pass <= MAX_PASSES && remaining.length > 0; pass++) {
      logger.info(
        `[Temporal Activity] Deletion pass ${pass}/${MAX_PASSES} – ${remaining.length} version(s) remaining…`
      );

      const stillFailed = [];

      for (const version of remaining) {
        try {
          const { Context } = require('@temporalio/activity');
          Context.current().heartbeat(`Pass ${pass} – deleted ${deletedCount} so far`);
        } catch (_) { /* ignore outside worker context */ }

        try {
          const [operation] = await client.deleteVersion({ name: version.name, force: true });
          await operation.promise();
          deletedCount++;
          logger.info(`[Temporal Activity] Deleted ${version.name.split('/').pop()}`);
        } catch (err) {
          stillFailed.push({ version, err });
        }
      }

      const madeProgress = stillFailed.length < remaining.length;
      
      // Process stillFailed at the end of the pass
      const nextRemaining = [];
      for (const { version, err } of stillFailed) {
        if (pass === MAX_PASSES) {
          if (err.code === 9) {
            // FAILED_PRECONDITION: This is a child manifest whose parent is being KEPT in the top 20!
            skippedProtectedCount++;
            logger.info(
              `[Temporal Activity] Skipped ${version.name.split('/').pop()} - it is a child layer referenced by a kept parent.`
            );
          } else {
            failedCount++;
            logger.error(
              `[Temporal Activity] Permanently failed to delete ${version.name.split('/').pop()}: ${err.message}`
            );
          }
        } else {
          logger.warn(
            `[Temporal Activity] Pass ${pass} – will retry ${version.name.split('/').pop()}: ${err.message}`
          );
          nextRemaining.push(version);
        }
      }
      
      if (!madeProgress && nextRemaining.length === remaining.length) {
        // If we made absolutely no progress, forcing more passes won't help
        logger.warn(`[Temporal Activity] No progress made in pass ${pass}, stopping early.`);
        // Fast-forward remaining to be processed as final pass failures/skips
        if (pass < MAX_PASSES) {
          pass = MAX_PASSES - 1; // Next iteration will be the final pass
        }
      }
      
      remaining = nextRemaining;
    }

    if (remaining.length > 0) {
      logger.warn(
        `[Temporal Activity] Gave up on ${remaining.length} version(s) after ${MAX_PASSES} passes.`
      );
    }

    const result = {
      env: env.name,
      total: sorted.length,
      kept: env.keepCount,
      skippedProtected: skippedProtectedCount,
      deleted: deletedCount,
      failed: failedCount,
    };

    logger.info('[Temporal Activity] Artifact Registry cleanup complete', result);
    return result;

  } catch (error) {
    logger.error(
      `[Temporal Activity] Artifact Registry cleanup failed for ${env.name}`,
      error
    );
    return { env: env.name, status: 'failed', error: error.message };
  }
}

/**
 * Activity: Invoice AI Generation
 */
async function processInvoiceAIActivity() {
  logger.info('[Temporal Activity] Starting Invoice AI generation process...');
  try {
    const Organization = require('../../models/Organization');
    const Appointment = require('../../models/Appointment');
    const invoiceAIService = require('../../services/invoiceAIService');

    // Find all organizations with weekly AI generation enabled
    const organizations = await Organization.find({
      'settings.aiInvoiceGeneration.frequency': 'weekly'
    });

    let totalOrganizations = organizations.length;
    let totalGenerated = 0;

    for (const org of organizations) {
      // Prevent running if it has been run in the last 6 days to avoid over-billing
      const lastRun = org.settings.aiInvoiceGeneration.lastRunDate;
      if (lastRun) {
        const daysSince = (new Date() - new Date(lastRun)) / (1000 * 60 * 60 * 24);
        if (daysSince < 6) {
          logger.info(`[Temporal Activity] Skipping Invoice AI for org ${org._id} - already ran recently.`);
          continue;
        }
      }

      const appointments = await Appointment.find({
        organizationId: org._id,
        status: 'completed',
        invoiced: { $ne: true },
      });

      if (appointments.length > 0) {
        logger.info(`[Temporal Activity] Generating AI Invoices for org ${org._id}, found ${appointments.length} appointments.`);
        const result = await invoiceAIService.autoGenerateInvoices(appointments, { groupByClient: true });
        totalGenerated += result.successfulInvoices;
        
        org.settings.aiInvoiceGeneration.lastRunDate = new Date();
        await org.save();
      }
    }

    logger.info(`[Temporal Activity] Invoice AI generation completed. Processed ${totalOrganizations} orgs, generated ${totalGenerated} invoices.`);
    return { organizationsProcessed: totalOrganizations, invoicesGenerated: totalGenerated };
  } catch (error) {
    logger.error('[Temporal Activity] Invoice AI generation process failed', error);
    throw error;
  }
}

/**
 * Close realtime tracking sessions whose worker device stopped reporting.
 * Runs every 10 minutes so a frozen "live" marker never lingers for clients.
 */
async function expireStaleTrackingSessionsActivity() {
  const { expireStaleTrackingSessions } = require('../../services/realtimeTrackingService');
  const olderThanMinutes = Number(process.env.TRACKING_STALE_MINUTES || 30);
  const result = await expireStaleTrackingSessions({ olderThanMinutes });
  logger.info('[Temporal Activity] Stale tracking cleanup completed', result);
  return result;
}

module.exports = {
  processDunningActivity,
  processTrainingExpiryRemindersActivity,
  processHolidayBalanceAccrualActivity,
  processExpenseRemindersActivity,
  processTimesheetRemindersActivity,
  processShiftRemindersActivity,
  processEmailVerificationRemindersActivity,
  cleanupArtifactRegistryActivity,
  processInvoiceAIActivity,
  expireStaleTrackingSessionsActivity
};

