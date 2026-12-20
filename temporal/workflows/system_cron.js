const { proxyActivities } = require('@temporalio/workflow');

const { 
  processDunningActivity,
  processExpenseRemindersActivity,
  processTimesheetRemindersActivity,
  processShiftRemindersActivity,
  processEmailVerificationRemindersActivity,
  cleanupArtifactRegistryActivity,
  processInvoiceAIActivity,
  processTrainingExpiryRemindersActivity,
  processHolidayBalanceAccrualActivity,
  expireStaleTrackingSessionsActivity
} = proxyActivities({
  startToCloseTimeout: '10 minutes',
  retry: {
    initialInterval: '1 minute',
    backoffCoefficient: 2,
    maximumAttempts: 3,
  },
});

/**
 * Periodic cleanup of stale live-tracking sessions.
 */
async function StaleTrackingCleanupCronWorkflow() {
  const result = await expireStaleTrackingSessionsActivity();
  return result;
}

/**
 * Daily sweep of certification expiry state and 30-day reminders.
 */
async function TrainingExpiryCronWorkflow() {
  const result = await processTrainingExpiryRemindersActivity();
  return result;
}

/**
 * Monthly holiday balance accrual posting.
 */
async function HolidayBalanceAccrualCronWorkflow() {
  const result = await processHolidayBalanceAccrualActivity();
  return result;
}

/**
 * Workflow that runs the daily dunning process.
 */
async function DunningCronWorkflow() {
  const result = await processDunningActivity();
  return result;
}

/**
 * Workflow that runs expense reminders.
 */
async function ExpenseRemindersCronWorkflow() {
  const result = await processExpenseRemindersActivity();
  return result;
}

/**
 * Workflow that runs timesheet reminders.
 */
async function TimesheetRemindersCronWorkflow() {
  const result = await processTimesheetRemindersActivity();
  return result;
}

/**
 * Workflow that runs shift reminders.
 */
async function ShiftRemindersCronWorkflow() {
  const result = await processShiftRemindersActivity();
  return result;
}

/**
 * Workflow that runs email verification reminders.
 */
async function EmailVerificationCronWorkflow() {
  const result = await processEmailVerificationRemindersActivity();
  return result;
}

/**
 * Workflow that cleans up old Artifact Registry images.
 */
async function CleanupArtifactRegistryWorkflow() {
  try {
    const result = await cleanupArtifactRegistryActivity();
    return { success: true, result };
  } catch (error) {
    // We log the error but don't fail the whole workflow to allow the schedule to continue
    return { success: false, error: error.message };
  }
}

/**
 * Workflow that runs weekly AI invoice generation
 */
async function InvoiceAICronWorkflow() {
  const result = await processInvoiceAIActivity();
  return result;
}

module.exports = {
  DunningCronWorkflow,
  ExpenseRemindersCronWorkflow,
  TimesheetRemindersCronWorkflow,
  ShiftRemindersCronWorkflow,
  EmailVerificationCronWorkflow,
  CleanupArtifactRegistryWorkflow,
  InvoiceAICronWorkflow,
  TrainingExpiryCronWorkflow,
  HolidayBalanceAccrualCronWorkflow
};
