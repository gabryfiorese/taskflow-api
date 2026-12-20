import { prisma } from "../lib/prisma";

export interface RecentTaskActivity {
  id: string;
  title: string;
  completed: boolean;
  updatedAt: Date;
}

export interface UserStats {
  totalTasks: number;
  completedTasks: number;
  pendingTasks: number;
  completionRate: number;
  highPriorityPending: number;
  overdueTasks: number;
  tasksByProject: { name: string; count: number }[];
  tasksByPriority: { priority: string; count: number }[];
  recentActivity: RecentTaskActivity[];
}

/**
 * Esegue l'escaping sicuro di una cella CSV e previene la CSV Formula Injection
 * (prefissa con apostrofo i valori che iniziano con =, +, -, @, tab o CR).
 */
export function escapeCsvCell(value: unknown): string {
  let str = value == null ? "" : String(value);
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  return `"${str.replace(/"/g, '""')}"`;
}

/**
 * Calcola tutte le statistiche per un utente specifico
 */
export async function getUserStats(userId: string): Promise<UserStats> {
  const now = new Date();

  const [total, completed, pending, highPriority, overdue] = await Promise.all([
    prisma.task.count({ where: { userId } }),
    prisma.task.count({ where: { userId, completed: true } }),
    prisma.task.count({ where: { userId, completed: false } }),
    prisma.task.count({ where: { userId, completed: false, priority: "HIGH" } }),
    prisma.task.count({
      where: {
        userId,
        completed: false,
        dueDate: { lt: now },
      },
    }),
  ]);

  const completionRate = total > 0 ? Math.round((completed / total) * 100) : 0;

  const tasksByProject = await prisma.project.findMany({
    where: { userId },
    select: {
      name: true,
      _count: { select: { tasks: true } },
    },
    orderBy: { tasks: { _count: "desc" } },
    take: 5,
  });

  const tasksByPriority = await prisma.task.groupBy({
    by: ["priority"],
    where: { userId, completed: false },
    _count: { priority: true },
  });

  const recentActivity = await prisma.task.findMany({
    where: { userId },
    orderBy: { updatedAt: "desc" },
    take: 5,
    select: {
      id: true,
      title: true,
      completed: true,
      updatedAt: true,
    },
  });

  return {
    totalTasks: total,
    completedTasks: completed,
    pendingTasks: pending,
    completionRate,
    highPriorityPending: highPriority,
    overdueTasks: overdue,
    tasksByProject: tasksByProject.map((p) => ({
      name: p.name,
      count: p._count.tasks,
    })),
    tasksByPriority: tasksByPriority.map((p) => ({
      priority: p.priority,
      count: p._count.priority,
    })),
    recentActivity,
  };
}

/**
 * Esporta i task in formato CSV per il download (con escaping completo)
 */
export async function exportTasksToCSV(userId: string): Promise<string> {
  const tasks = await prisma.task.findMany({
    where: { userId },
    include: { project: true, tags: true },
    orderBy: { createdAt: "desc" },
  });

  const header =
    "ID,Titolo,Descrizione,Stato,Priorità,Scadenza,Progetto,Tag,Creato\n";

  const rows = tasks.map((task) => {
    const status = task.completed ? "Completato" : "In corso";
    const projectName = task.project?.name || "";
    const tagNames = task.tags.map((t) => t.name).join("; ");
    const dueDate = task.dueDate ? task.dueDate.toISOString() : "";
    const createdAt = task.createdAt.toISOString();

    return [
      escapeCsvCell(task.id),
      escapeCsvCell(task.title),
      escapeCsvCell(task.description ?? ""),
      escapeCsvCell(status),
      escapeCsvCell(task.priority),
      escapeCsvCell(dueDate),
      escapeCsvCell(projectName),
      escapeCsvCell(tagNames),
      escapeCsvCell(createdAt),
    ].join(",");
  });

  return header + rows.join("\n") + (rows.length > 0 ? "\n" : "");
}
