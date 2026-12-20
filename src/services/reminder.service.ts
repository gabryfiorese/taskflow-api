import { prisma } from "../lib/prisma";
import { logger } from "../lib/logger";
import { emitNotification } from "../lib/events";
import { sendEmail, createDueDateReminderEmail } from "./email.service";

/**
 * Controlla i task in scadenza e crea notifiche + invia email.
 * Da chiamare periodicamente (es. ogni ora).
 */
export async function checkDueDateReminders(): Promise<number> {
  const now = new Date();
  const startOfDay = new Date(now);
  startOfDay.setHours(0, 0, 0, 0);

  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);

  const dueTomorrow = await prisma.task.findMany({
    where: {
      completed: false,
      dueDate: {
        gte: now,
        lte: tomorrow,
      },
    },
    include: { user: true },
  });

  let createdCount = 0;

  for (const task of dueTomorrow) {
    const existingNotification = await prisma.notification.findFirst({
      where: {
        userId: task.userId,
        taskId: task.id,
        type: "DUE_DATE_REMINDER",
        createdAt: {
          gte: startOfDay,
        },
      },
    });

    if (!existingNotification) {
      const notification = await prisma.notification.create({
        data: {
          userId: task.userId,
          type: "DUE_DATE_REMINDER",
          message: `Il task "${task.title}" scade domani!`,
          taskId: task.id,
        },
      });
      createdCount++;
      emitNotification(task.userId, notification);

      logger.info(
        { taskId: task.id, userId: task.userId },
        "Reminder scadenza creato"
      );

      if (task.user.email && task.dueDate) {
        try {
          const emailContent = createDueDateReminderEmail(
            task.title,
            new Date(task.dueDate)
          );
          await sendEmail({
            to: task.user.email,
            ...emailContent,
          });
        } catch (err) {
          logger.error(
            { taskId: task.id, userId: task.userId, error: (err as Error).message },
            "Errore invio email reminder"
          );
        }
      }
    }
  }

  logger.info(
    { checkedTasks: dueTomorrow.length, createdCount },
    "Controllo reminder completato"
  );

  return createdCount;
}
