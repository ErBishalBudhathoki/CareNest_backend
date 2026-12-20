// Dynamically determine environment
const projectId = process.env.FIREBASE_PROJECT_ID || 'invoice-660f3';
const isProd = projectId === 'carenest-prods' || process.env.NODE_ENV === 'production';
const envSuffix = isProd ? '-prod' : '-dev';
const taskQueue = `default${envSuffix}`;

const TemporalManager = require('../core/TemporalManager');
const logger = require('../config/logger');

const schedules = [
  {
    scheduleId: 'recurring-invoices-schedule',
    cron: '0 0 * * *',
    workflow: 'RecurringInvoiceCronWorkflow'
  },
  {
    scheduleId: 'recurring-expenses-schedule',
    cron: '0 6 * * *',
    workflow: 'RecurringExpenseCronWorkflow'
  },
  {
    scheduleId: 'overdue-reminders-schedule',
    cron: '0 0 * * *',
    workflow: 'OverdueRemindersCronWorkflow'
  },
  {
    scheduleId: 'dunning-schedule',
    cron: '0 9 * * *',
    workflow: 'DunningCronWorkflow'
  },
  {
    scheduleId: 'expense-reminders-schedule',
    cron: '0 */6 * * *',
    workflow: 'ExpenseRemindersCronWorkflow'
  },
  {
    scheduleId: 'timesheet-reminders-schedule',
    cron: '0 * * * *',
    workflow: 'TimesheetRemindersCronWorkflow'
  },
  {
    scheduleId: 'shift-reminders-schedule',
    cron: '*/15 * * * *',
    workflow: 'ShiftRemindersCronWorkflow'
  },
  {
    scheduleId: 'email-verification-schedule',
    cron: '0 10 * * *',
    workflow: 'EmailVerificationCronWorkflow'
  },
  {
    scheduleId: 'artifact-registry-cleanup-schedule',
    cron: '0 2 * * 0',
    workflow: 'CleanupArtifactRegistryWorkflow'
  },
  {
    scheduleId: 'holiday-balance-accrual-schedule',
    cron: '0 0 1 * *',
    workflow: 'HolidayBalanceAccrualCronWorkflow'
  },
  {
    scheduleId: 'training-expiry-schedule',
    cron: '0 7 * * *',
    workflow: 'TrainingExpiryCronWorkflow'
  },
  {
    scheduleId: 'invoice-ai-weekly-schedule',
    cron: '0 0 * * 0', // Weekly on Sundays
    workflow: 'InvoiceAICronWorkflow'
  },
  {
    scheduleId: 'jwt-rotation-check-schedule',
    cron: '0 3 * * 1', // Weekly on Mondays
    workflow: 'JwtRotationCheckWorkflow'
  },
  {
    scheduleId: 'ndis-catalog-sync-schedule',
    cron: '0 4 * * *', // Daily (no-op when unchanged)
    workflow: 'NdisCatalogSyncWorkflow'
  },
  {
    scheduleId: 'stale-tracking-cleanup-schedule',
    cron: '*/10 * * * *', // Every 10 minutes
    workflow: 'StaleTrackingCleanupCronWorkflow'
  }
];

async function registerSchedules() {
  logger.info(`Initializing Temporal schedules for ${isProd ? 'Production' : 'Development'} (Queue: ${taskQueue})...`);
  const client = await TemporalManager.getClient();

  for (const s of schedules) {
    const uniqueScheduleId = `${s.scheduleId}${envSuffix}`;
    try {
      logger.info(`Creating/Updating schedule ${uniqueScheduleId} (${s.cron}) -> ${s.workflow}`);
      await client.schedule.create({
        scheduleId: uniqueScheduleId,
        spec: {
          cronExpressions: [s.cron],
          ...(s.scheduleId === 'email-verification-schedule' ? { timezone: 'Australia/Sydney' } : {})
        },
        action: {
          type: 'startWorkflow',
          workflowType: s.workflow,
          taskQueue: taskQueue,
        },
      });
      logger.info(`✅ Successfully created schedule ${uniqueScheduleId}`);
    } catch (err) {
      if (err.name === 'ScheduleAlreadyRunning' || (err.message && err.message.includes('already exists'))) {
        try {
          const handle = client.schedule.getHandle(uniqueScheduleId);
          await handle.update((prev) => ({
            ...prev,
            spec: {
              cronExpressions: [s.cron],
              ...(s.scheduleId === 'email-verification-schedule' ? { timezone: 'Australia/Sydney' } : {})
            },
            action: {
              type: 'startWorkflow',
              workflowType: s.workflow,
              taskQueue: taskQueue,
            }
          }));
          logger.info(`✅ Successfully updated schedule ${uniqueScheduleId}`);
        } catch (updateErr) {
          logger.error(`❌ Failed to update schedule ${uniqueScheduleId}`, updateErr);
        }
      } else {
        logger.error(`❌ Failed to create schedule ${uniqueScheduleId}`, err);
      }
    }
  }

  logger.info('Finished setting up Temporal schedules.');
}

if (require.main === module) {
  registerSchedules()
    .then(() => process.exit(0))
    .catch(err => {
      console.error(err);
      process.exit(1);
    });
}

module.exports = { registerSchedules };
