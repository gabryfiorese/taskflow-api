import cron, { type ScheduledTask } from "node-cron";
import { logger } from "./logger";
import { processRecurringTasks } from "../services/recurrence.service";
import { checkDueDateReminders } from "../services/reminder.service";

let scheduledJobs: ScheduledTask[] = [];

/**
 * Inizializza i cron job schedulati in background
 */
export function startScheduler() {
  if (scheduledJobs.length > 0) return;

  // Ogni giorno a mezzanotte (00:00) elabora i task ricorrenti
  const recurringJob = cron.schedule("0 0 * * *", async () => {
    try {
      logger.info("Avvio elaborazione programmata task ricorrenti");
      await processRecurringTasks();
    } catch (err) {
      logger.error(
        { error: err instanceof Error ? err.message : String(err) },
        "Errore durante processRecurringTasks"
      );
    }
  });

  // Ogni ora al minuto 0 controlla le scadenze e invia promemoria
  const reminderJob = cron.schedule("0 * * * *", async () => {
    try {
      logger.info("Avvio controllo programmato promemoria scadenze");
      await checkDueDateReminders();
    } catch (err) {
      logger.error(
        { error: err instanceof Error ? err.message : String(err) },
        "Errore durante checkDueDateReminders"
      );
    }
  });

  scheduledJobs = [recurringJob, reminderJob];
  logger.info("Job scheduler inizializzato");
}

/**
 * Ferma tutti i cron job attivi (utile per graceful shutdown)
 */
export function stopScheduler() {
  for (const job of scheduledJobs) {
    job.stop();
  }
  scheduledJobs = [];
}
