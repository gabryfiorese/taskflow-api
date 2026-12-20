import type { RecurrenceFrequency, RecurrenceRule, Task } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { logger } from "../lib/logger";

type RuleWithTask = RecurrenceRule & { task: Task };

/**
 * Genera nuove istanze di task ricorrenti basate sulle regole
 * Da chiamare periodicamente (es. ogni giorno via cron job)
 */
export async function processRecurringTasks() {
  const now = new Date();

  const rules = await prisma.recurrenceRule.findMany({
    include: { task: true },
    where: {
      OR: [{ endDate: null }, { endDate: { gte: now } }],
    },
  });

  for (const rule of rules) {
    if (shouldGenerateNewInstance(rule, now)) {
      await generateRecurringTask(rule);
    }
  }

  logger.info(
    { processedRules: rules.length },
    "Processamento task ricorrenti completato"
  );
}

/**
 * Determina se bisogna generare una nuova istanza
 */
function shouldGenerateNewInstance(rule: RuleWithTask, now: Date): boolean {
  if (!rule.lastRun) return true;

  const lastRun = new Date(rule.lastRun);
  const diffMs = now.getTime() - lastRun.getTime();
  const diffDays = diffMs / (1000 * 60 * 60 * 24);

  switch (rule.frequency) {
    case "DAILY":
      return diffDays >= rule.interval;
    case "WEEKLY":
      return diffDays >= rule.interval * 7;
    case "MONTHLY":
      return diffDays >= rule.interval * 30;
    case "YEARLY":
      return diffDays >= rule.interval * 365;
  }
}

/**
 * Genera una nuova istanza del task ricorrente
 */
async function generateRecurringTask(rule: RuleWithTask) {
  const originalTask = rule.task;

  let newDueDate: Date | null = null;
  if (originalTask.dueDate) {
    newDueDate = calculateNextDate(
      new Date(originalTask.dueDate),
      rule.frequency,
      rule.interval
    );
  }

  const newTask = await prisma.task.create({
    data: {
      title: originalTask.title,
      description: originalTask.description,
      priority: originalTask.priority,
      dueDate: newDueDate,
      userId: originalTask.userId,
      projectId: originalTask.projectId,
    },
  });

  await prisma.recurrenceRule.update({
    where: { id: rule.id },
    data: { lastRun: new Date() },
  });

  logger.info(
    {
      originalTaskId: originalTask.id,
      newTaskId: newTask.id,
      frequency: rule.frequency,
    },
    "Nuova istanza task ricorrente generata"
  );

  return newTask;
}

/**
 * Calcola la prossima data in base alla frequenza
 */
function calculateNextDate(
  baseDate: Date,
  frequency: RecurrenceFrequency,
  interval: number
): Date {
  const next = new Date(baseDate);

  switch (frequency) {
    case "DAILY":
      next.setDate(next.getDate() + interval);
      break;
    case "WEEKLY":
      next.setDate(next.getDate() + interval * 7);
      break;
    case "MONTHLY":
      next.setMonth(next.getMonth() + interval);
      break;
    case "YEARLY":
      next.setFullYear(next.getFullYear() + interval);
      break;
  }

  return next;
}

/**
 * Crea una regola di ricorrenza per un task
 */
export async function createRecurrenceRule(
  taskId: string,
  frequency: RecurrenceFrequency,
  interval: number = 1,
  endDate?: string
) {
  return prisma.recurrenceRule.create({
    data: {
      taskId,
      frequency,
      interval,
      endDate: endDate ? new Date(endDate) : null,
    },
  });
}

/**
 * Rimuove una regola di ricorrenza
 */
export async function deleteRecurrenceRule(taskId: string) {
  return prisma.recurrenceRule.deleteMany({
    where: { taskId },
  });
}
