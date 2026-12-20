import { prisma } from "../src/lib/prisma";

export async function resetDatabase() {
  await prisma.$transaction([
    prisma.notification.deleteMany(),
    prisma.comment.deleteMany(),
    prisma.sharedTask.deleteMany(),
    prisma.recurrenceRule.deleteMany(),
    prisma.task.deleteMany(),
    prisma.tag.deleteMany(),
    prisma.project.deleteMany(),
    prisma.refreshToken.deleteMany(),
    prisma.user.deleteMany(),
  ]);
}
