import type { Priority, Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma";

export const taskInclude = {
  tags: true,
  project: { select: { id: true, name: true, color: true } },
} satisfies Prisma.TaskInclude;

export const PRIORITY_RANK: Record<Priority, number> = {
  HIGH: 3,
  MEDIUM: 2,
  LOW: 1,
};

/**
 * Rimuove il path assoluto del filesystem dalla risposta API e lo sostituisce
 * con `hasAttachment` e `attachmentUrl`.
 */
export function serializeTask<
  T extends { id: string; attachmentPath?: string | null },
>(
  task: T
): Omit<T, "attachmentPath"> & {
  hasAttachment: boolean;
  attachmentUrl: string | null;
} {
  const { attachmentPath, ...rest } = task;
  return {
    ...rest,
    hasAttachment: Boolean(attachmentPath),
    attachmentUrl: attachmentPath ? `/api/tasks/${task.id}/attachment` : null,
  };
}

/**
 * Helper: verifica che un utente sia proprietario oppure collaboratore
 * (con eventuale ruolo minimo EDITOR).
 */
export async function findAccessibleTask(
  taskId: string,
  userId: string,
  requireEditor = false
) {
  const accessConditions: Prisma.TaskWhereInput[] = [{ userId }];
  if (requireEditor) {
    accessConditions.push({
      sharedWith: { some: { userId, role: "EDITOR" } },
    });
  } else {
    accessConditions.push({
      sharedWith: { some: { userId } },
    });
  }

  return prisma.task.findFirst({
    where: {
      id: taskId,
      OR: accessConditions,
    },
    include: {
      sharedWith: {
        where: { userId },
        select: { role: true },
      },
    },
  });
}

/**
 * Raccoglie tutti gli `attachmentPath` dei task indicati e di tutti i loro
 * subtask discendenti (usato prima di `delete` / `deleteMany` con cascade).
 */
export async function collectSubtreeAttachmentPaths(
  rootTaskIds: string[]
): Promise<string[]> {
  if (rootTaskIds.length === 0) return [];

  const paths: string[] = [];
  const visited = new Set<string>(rootTaskIds);
  let frontier = [...rootTaskIds];

  const roots = await prisma.task.findMany({
    where: { id: { in: rootTaskIds } },
    select: { attachmentPath: true },
  });
  for (const r of roots) {
    if (r.attachmentPath) paths.push(r.attachmentPath);
  }

  while (frontier.length > 0) {
    const children = await prisma.task.findMany({
      where: { parentTaskId: { in: frontier } },
      select: { id: true, attachmentPath: true },
    });

    const nextFrontier: string[] = [];
    for (const child of children) {
      if (visited.has(child.id)) continue;
      visited.add(child.id);
      if (child.attachmentPath) paths.push(child.attachmentPath);
      nextFrontier.push(child.id);
    }
    frontier = nextFrontier;
  }

  return paths;
}
