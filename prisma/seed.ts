import bcrypt from "bcryptjs";
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

async function main() {
  const password = await bcrypt.hash("DemoPassword123!", 10);

  const alice = await prisma.user.upsert({
    where: { email: "alice@taskflow.dev" },
    update: {},
    create: {
      email: "alice@taskflow.dev",
      password,
      name: "Alice Rossi",
    },
  });

  const bob = await prisma.user.upsert({
    where: { email: "bob@taskflow.dev" },
    update: {},
    create: {
      email: "bob@taskflow.dev",
      password,
      name: "Bob Bianchi",
    },
  });

  const project =
    (await prisma.project.findFirst({
      where: { userId: alice.id, name: "Lancio TaskFlow" },
    })) ??
    (await prisma.project.create({
      data: {
        name: "Lancio TaskFlow",
        description: "Checklist operativa per il rilascio v1.0",
        color: "#3498DB",
        userId: alice.id,
      },
    }));

  const urgentTag = await prisma.tag.upsert({
    where: { userId_name: { userId: alice.id, name: "urgente" } },
    update: {},
    create: {
      name: "urgente",
      color: "#E74C3C",
      userId: alice.id,
    },
  });

  const backendTag = await prisma.tag.upsert({
    where: { userId_name: { userId: alice.id, name: "backend" } },
    update: {},
    create: {
      name: "backend",
      color: "#2ECC71",
      userId: alice.id,
    },
  });

  const existingTask = await prisma.task.findFirst({
    where: { userId: alice.id, title: "Configurare deploy in produzione" },
  });

  if (!existingTask) {
    const dueTomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000);

    const task = await prisma.task.create({
      data: {
        title: "Configurare deploy in produzione",
        description: "Verificare variabili ambiente, migrazioni e backup DB",
        priority: "HIGH",
        dueDate: dueTomorrow,
        userId: alice.id,
        projectId: project.id,
        isRecurring: true,
        tags: { connect: [{ id: urgentTag.id }, { id: backendTag.id }] },
        recurrenceRule: {
          create: { frequency: "WEEKLY", interval: 1 },
        },
        sharedWith: {
          create: { userId: bob.id, role: "EDITOR" },
        },
        comments: {
          create: {
            content: "Variabili d'ambiente verificate su staging!",
            userId: bob.id,
          },
        },
        subtasks: {
          create: [
            {
              title: "Controllare CORS_ORIGIN e JWT_SECRET",
              priority: "HIGH",
              userId: alice.id,
            },
            {
              title: "Eseguire prisma migrate deploy",
              priority: "MEDIUM",
              userId: alice.id,
            },
          ],
        },
      },
    });

    await prisma.notification.create({
      data: {
        userId: bob.id,
        type: "TASK_SHARED",
        message: `Alice Rossi ha condiviso il task "${task.title}" con te`,
        taskId: task.id,
      },
    });
  }

  console.log("Seed completato:");
  console.log("  Alice: alice@taskflow.dev / DemoPassword123!");
  console.log("  Bob:   bob@taskflow.dev   / DemoPassword123!");
}

main()
  .catch((err) => {
    console.error("Errore durante il seed:", err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
