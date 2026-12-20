import express, { Request, Response, NextFunction } from "express";
import fs from "fs";
import type { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { logger } from "../lib/logger";
import { authenticate } from "../middleware/auth.middleware";
import { validate, validateQuery } from "../middleware/validate";
import {
  upload,
  hasValidFileSignature,
  safeUnlink,
  resolveUploadPath,
} from "../middleware/upload";
import {
  createTaskSchema,
  updateTaskSchema,
  createSubtaskSchema,
  listTasksQuerySchema,
  bulkTaskIdsSchema,
  recurrenceRuleSchema,
  type ListTasksQuery,
} from "../schemas/task.schema";

const router = express.Router();
router.use(authenticate);

const taskInclude = {
  tags: true,
  project: { select: { id: true, name: true, color: true } },
} satisfies Prisma.TaskInclude;

/**
 * Helper: verifica che un utente sia proprietario oppure collaboratore (con eventuale ruolo minimo EDITOR).
 */
async function findAccessibleTask(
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
 * @swagger
 * components:
 *   schemas:
 *     Task:
 *       type: object
 *       properties:
 *         id:
 *           type: string
 *         title:
 *           type: string
 *         description:
 *           type: string
 *           nullable: true
 *         completed:
 *           type: boolean
 *         priority:
 *           type: string
 *           enum: [LOW, MEDIUM, HIGH]
 *         dueDate:
 *           type: string
 *           format: date-time
 *           nullable: true
 *         userId:
 *           type: string
 *         projectId:
 *           type: string
 *           nullable: true
 *         attachmentPath:
 *           type: string
 *           nullable: true
 *         isRecurring:
 *           type: boolean
 *         parentTaskId:
 *           type: string
 *           nullable: true
 *         tags:
 *           type: array
 *           items:
 *             $ref: '#/components/schemas/Tag'
 *         createdAt:
 *           type: string
 *           format: date-time
 *         updatedAt:
 *           type: string
 *           format: date-time
 *     Tag:
 *       type: object
 *       properties:
 *         id:
 *           type: string
 *         name:
 *           type: string
 *         color:
 *           type: string
 *           nullable: true
 */

/**
 * @swagger
 * /api/tasks:
 *   get:
 *     summary: Lista task con filtri, ricerca, ordinamento e paginazione
 *     tags: [Tasks]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: page
 *         schema: { type: integer, default: 1, minimum: 1 }
 *       - in: query
 *         name: limit
 *         schema: { type: integer, default: 10, minimum: 1, maximum: 100 }
 *       - in: query
 *         name: search
 *         schema: { type: string }
 *       - in: query
 *         name: projectId
 *         schema: { type: string }
 *       - in: query
 *         name: tagId
 *         schema: { type: string }
 *       - in: query
 *         name: priority
 *         schema: { type: string, enum: [LOW, MEDIUM, HIGH] }
 *       - in: query
 *         name: completed
 *         schema: { type: boolean }
 *       - in: query
 *         name: dueBefore
 *         schema: { type: string, format: date-time }
 *       - in: query
 *         name: dueAfter
 *         schema: { type: string, format: date-time }
 *       - in: query
 *         name: includeShared
 *         schema: { type: boolean, default: false }
 *       - in: query
 *         name: sortBy
 *         schema: { type: string, enum: [createdAt, updatedAt, dueDate, priority, title], default: createdAt }
 *       - in: query
 *         name: order
 *         schema: { type: string, enum: [asc, desc], default: desc }
 *     responses:
 *       200:
 *         description: Lista paginata di task
 */
router.get(
  "/",
  validateQuery(listTasksQuerySchema),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const {
        page,
        limit,
        search,
        projectId,
        tagId,
        priority,
        completed,
        dueBefore,
        dueAfter,
        includeShared,
        sortBy,
        order,
      } = res.locals.query as ListTasksQuery;

      const userId = req.user!.userId;
      const skip = (page - 1) * limit;

      const andConditions: Prisma.TaskWhereInput[] = [
        includeShared
          ? {
              OR: [{ userId }, { sharedWith: { some: { userId } } }],
            }
          : { userId },
      ];

      if (projectId) andConditions.push({ projectId });
      if (tagId) andConditions.push({ tags: { some: { id: tagId } } });
      if (priority) andConditions.push({ priority });
      if (completed !== undefined) andConditions.push({ completed });

      if (dueBefore || dueAfter) {
        andConditions.push({
          dueDate: {
            ...(dueAfter && { gte: new Date(dueAfter) }),
            ...(dueBefore && { lte: new Date(dueBefore) }),
          },
        });
      }

      // SQLite `LIKE` (usato da `contains`) è già case-insensitive per caratteri ASCII
      // e NON supporta `mode: "insensitive"` in Prisma.
      if (search) {
        andConditions.push({
          OR: [
            { title: { contains: search } },
            { description: { contains: search } },
          ],
        });
      }

      const where: Prisma.TaskWhereInput = { AND: andConditions };
      const orderBy: Prisma.TaskOrderByWithRelationInput = { [sortBy]: order };

      const [tasks, total] = await Promise.all([
        prisma.task.findMany({
          where,
          skip,
          take: limit,
          include: taskInclude,
          orderBy,
        }),
        prisma.task.count({ where }),
      ]);

      res.json({
        data: tasks,
        pagination: {
          total,
          page,
          limit,
          totalPages: Math.ceil(total / limit),
        },
      });
    } catch (err) {
      next(err);
    }
  }
);

/**
 * @swagger
 * /api/tasks/bulk/complete:
 *   patch:
 *     summary: Completa multipli task contemporaneamente
 *     tags: [Tasks]
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [taskIds]
 *             properties:
 *               taskIds:
 *                 type: array
 *                 items:
 *                   type: string
 *     responses:
 *       200:
 *         description: Numero di task aggiornati
 */
router.patch(
  "/bulk/complete",
  validate(bulkTaskIdsSchema),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { taskIds } = req.body;

      const result = await prisma.task.updateMany({
        where: {
          id: { in: taskIds },
          userId: req.user!.userId,
        },
        data: { completed: true },
      });

      res.json({ message: `${result.count} task completati` });
    } catch (err) {
      next(err);
    }
  }
);

/**
 * @swagger
 * /api/tasks/bulk/delete:
 *   delete:
 *     summary: Elimina multipli task contemporaneamente
 *     tags: [Tasks]
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [taskIds]
 *             properties:
 *               taskIds:
 *                 type: array
 *                 items:
 *                   type: string
 *     responses:
 *       200:
 *         description: Numero di task eliminati
 */
router.delete(
  "/bulk/delete",
  validate(bulkTaskIdsSchema),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { taskIds } = req.body;
      const userId = req.user!.userId;

      const tasksToDelete = await prisma.task.findMany({
        where: { id: { in: taskIds }, userId },
        select: { id: true, attachmentPath: true },
      });

      const result = await prisma.task.deleteMany({
        where: {
          id: { in: taskIds },
          userId,
        },
      });

      for (const task of tasksToDelete) {
        safeUnlink(task.attachmentPath);
      }

      res.json({ message: `${result.count} task eliminati` });
    } catch (err) {
      next(err);
    }
  }
);

/**
 * @swagger
 * /api/tasks:
 *   post:
 *     summary: Crea un nuovo task
 *     tags: [Tasks]
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [title]
 *             properties:
 *               title: { type: string }
 *               description: { type: string }
 *               priority: { type: string, enum: [LOW, MEDIUM, HIGH] }
 *               dueDate: { type: string, format: date-time }
 *               projectId: { type: string }
 *               tagIds:
 *                 type: array
 *                 items: { type: string }
 *     responses:
 *       201:
 *         description: Task creato con successo
 *       400:
 *         description: Dati invalidi
 *       404:
 *         description: Progetto o tag non trovato
 */
router.post(
  "/",
  validate(createTaskSchema),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const userId = req.user!.userId;
      const { tagIds, projectId, dueDate, ...taskData } = req.body;

      if (projectId) {
        const project = await prisma.project.findFirst({
          where: { id: projectId, userId },
          select: { id: true },
        });
        if (!project) {
          return res.status(404).json({ error: "Progetto non trovato" });
        }
      }

      const uniqueTagIds: string[] = tagIds ? Array.from(new Set(tagIds)) : [];
      if (uniqueTagIds.length) {
        const count = await prisma.tag.count({
          where: { id: { in: uniqueTagIds }, userId },
        });
        if (count !== uniqueTagIds.length) {
          return res.status(404).json({ error: "Uno o più tag non trovati" });
        }
      }

      const task = await prisma.task.create({
        data: {
          ...taskData,
          dueDate: dueDate ? new Date(dueDate) : undefined,
          projectId,
          userId,
          tags: uniqueTagIds.length
            ? { connect: uniqueTagIds.map((id) => ({ id })) }
            : undefined,
        },
        include: taskInclude,
      });

      logger.info({ taskId: task.id, userId }, "Task creato con successo");
      res.status(201).json(task);
    } catch (err) {
      next(err);
    }
  }
);

/**
 * @swagger
 * /api/tasks/{id}:
 *   get:
 *     summary: Ottieni i dettagli di un singolo task
 *     tags: [Tasks]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200:
 *         description: Dettagli del task
 *       404:
 *         description: Task non trovato
 */
router.get("/:id", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = req.params.id as string;
    const userId = req.user!.userId;

    const task = await prisma.task.findFirst({
      where: {
        id,
        OR: [{ userId }, { sharedWith: { some: { userId } } }],
      },
      include: {
        ...taskInclude,
        recurrenceRule: true,
        _count: { select: { subtasks: true, comments: true } },
      },
    });

    if (!task) {
      return res.status(404).json({ error: "Task not found" });
    }

    res.json(task);
  } catch (err) {
    next(err);
  }
});

/**
 * @swagger
 * /api/tasks/{id}:
 *   patch:
 *     summary: Aggiorna un task esistente (proprietario o collaboratore EDITOR)
 *     tags: [Tasks]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               title: { type: string }
 *               description: { type: string, nullable: true }
 *               completed: { type: boolean }
 *               priority: { type: string, enum: [LOW, MEDIUM, HIGH] }
 *               dueDate: { type: string, format: date-time, nullable: true }
 *               projectId: { type: string, nullable: true }
 *               tagIds:
 *                 type: array
 *                 items: { type: string }
 *     responses:
 *       200:
 *         description: Task aggiornato
 *       403:
 *         description: Permessi insufficienti
 *       404:
 *         description: Task non trovato
 */
router.patch(
  "/:id",
  validate(updateTaskSchema),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const id = req.params.id as string;
      const userId = req.user!.userId;
      const { tagIds, projectId, dueDate, ...updateData } = req.body;

      if (Object.keys(req.body).length === 0) {
        return res.status(400).json({ error: "No valid fields to update" });
      }

      const existingTask = await findAccessibleTask(id, userId, true);
      if (!existingTask) {
        return res
          .status(404)
          .json({ error: "Task not found or insufficient permissions" });
      }

      const isOwner = existingTask.userId === userId;
      if (!isOwner && (projectId !== undefined || tagIds !== undefined)) {
        return res.status(403).json({
          error: "Solo il proprietario può modificare progetto o tag",
        });
      }

      if (projectId) {
        const project = await prisma.project.findFirst({
          where: { id: projectId, userId },
          select: { id: true },
        });
        if (!project) {
          return res.status(404).json({ error: "Progetto non trovato" });
        }
      }

      const uniqueTagIds: string[] | undefined = tagIds
        ? Array.from(new Set(tagIds))
        : undefined;
      if (uniqueTagIds?.length) {
        const count = await prisma.tag.count({
          where: { id: { in: uniqueTagIds }, userId },
        });
        if (count !== uniqueTagIds.length) {
          return res.status(404).json({ error: "Uno o più tag non trovati" });
        }
      }

      const updated = await prisma.task.update({
        where: { id },
        data: {
          ...updateData,
          ...(dueDate !== undefined && {
            dueDate: dueDate === null ? null : new Date(dueDate),
          }),
          ...(projectId !== undefined && { projectId }),
          tags:
            uniqueTagIds !== undefined
              ? { set: uniqueTagIds.map((tagId) => ({ id: tagId })) }
              : undefined,
        },
        include: taskInclude,
      });

      logger.info({ taskId: id, userId }, "Task aggiornato con successo");
      res.json(updated);
    } catch (err) {
      next(err);
    }
  }
);

/**
 * @swagger
 * /api/tasks/{id}:
 *   delete:
 *     summary: Elimina un task
 *     tags: [Tasks]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       204:
 *         description: Task eliminato
 *       404:
 *         description: Task non trovato
 */
router.delete(
  "/:id",
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const id = req.params.id as string;
      const userId = req.user!.userId;

      const existing = await prisma.task.findFirst({
        where: { id, userId },
        select: { id: true, attachmentPath: true },
      });

      if (!existing) {
        return res.status(404).json({ error: "Task not found" });
      }

      await prisma.task.delete({ where: { id } });
      safeUnlink(existing.attachmentPath);

      res.status(204).end();
    } catch (err) {
      next(err);
    }
  }
);

/**
 * @swagger
 * /api/tasks/{id}/attachment:
 *   patch:
 *     summary: Allega un file a un task esistente
 *     tags: [Tasks]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         multipart/form-data:
 *           schema:
 *             type: object
 *             properties:
 *               file:
 *                 type: string
 *                 format: binary
 *     responses:
 *       200:
 *         description: Allegato caricato
 *       400:
 *         description: File non valido
 *       404:
 *         description: Task non trovato
 *       413:
 *         description: File troppo grande (max 5MB)
 */
router.patch(
  "/:id/attachment",
  upload.single("file"),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const id = req.params.id as string;
      const file = req.file;

      if (!file) {
        return res.status(400).json({ error: "Nessun file ricevuto" });
      }

      if (!hasValidFileSignature(file.path, file.mimetype)) {
        safeUnlink(file.path);
        return res
          .status(400)
          .json({ error: "Il contenuto del file non corrisponde al tipo dichiarato" });
      }

      const task = await findAccessibleTask(id, req.user!.userId, true);
      if (!task) {
        safeUnlink(file.path);
        return res
          .status(404)
          .json({ error: "Task non trovato o permessi insufficienti" });
      }

      const previousAttachment = task.attachmentPath;

      const updated = await prisma.task.update({
        where: { id },
        data: { attachmentPath: file.path },
        include: taskInclude,
      });

      if (previousAttachment && previousAttachment !== file.path) {
        safeUnlink(previousAttachment);
      }

      logger.info(
        {
          taskId: id,
          fileName: file.originalname,
          userId: req.user!.userId,
        },
        "Allegato caricato"
      );

      res.json({ message: "Allegato caricato", task: updated });
    } catch (err) {
      safeUnlink(req.file?.path);
      next(err);
    }
  }
);

/**
 * @swagger
 * /api/tasks/{id}/attachment:
 *   get:
 *     summary: Scarica l'allegato di un task (protetto da auth e ownership)
 *     tags: [Tasks]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200:
 *         description: File allegato
 *       404:
 *         description: Task o allegato non trovato
 */
router.get(
  "/:id/attachment",
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const id = req.params.id as string;
      const task = await findAccessibleTask(id, req.user!.userId, false);

      if (!task || !task.attachmentPath) {
        return res.status(404).json({ error: "Allegato non trovato" });
      }

      const resolvedPath = resolveUploadPath(task.attachmentPath);
      if (!resolvedPath || !fs.existsSync(resolvedPath)) {
        return res.status(404).json({ error: "File allegato non disponibile" });
      }

      res.sendFile(resolvedPath);
    } catch (err) {
      next(err);
    }
  }
);

/**
 * @swagger
 * /api/tasks/{id}/attachment:
 *   delete:
 *     summary: Rimuove l'allegato di un task
 *     tags: [Tasks]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       204:
 *         description: Allegato rimosso
 *       404:
 *         description: Task o allegato non trovato
 */
router.delete(
  "/:id/attachment",
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const id = req.params.id as string;
      const task = await findAccessibleTask(id, req.user!.userId, true);

      if (!task || !task.attachmentPath) {
        return res.status(404).json({ error: "Allegato non trovato" });
      }

      await prisma.task.update({
        where: { id },
        data: { attachmentPath: null },
      });

      safeUnlink(task.attachmentPath);
      res.status(204).end();
    } catch (err) {
      next(err);
    }
  }
);

// ==========================================
// SUB-TASKS
// ==========================================

/**
 * @swagger
 * /api/tasks/{taskId}/subtasks:
 *   get:
 *     summary: Lista tutti i subtask di un task
 *     tags: [Tasks]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: taskId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200:
 *         description: Array di subtask
 */
router.get(
  "/:taskId/subtasks",
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const taskId = req.params.taskId as string;
      const parentTask = await findAccessibleTask(taskId, req.user!.userId, false);
      if (!parentTask) {
        return res
          .status(404)
          .json({ error: "Task padre non trovato o non hai accesso" });
      }

      const subtasks = await prisma.task.findMany({
        where: { parentTaskId: taskId },
        orderBy: { createdAt: "asc" },
      });

      res.json(subtasks);
    } catch (err) {
      next(err);
    }
  }
);

/**
 * @swagger
 * /api/tasks/{taskId}/subtasks:
 *   post:
 *     summary: Crea un subtask (proprietario o collaboratore EDITOR)
 *     tags: [Tasks]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: taskId
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [title]
 *             properties:
 *               title: { type: string }
 *               description: { type: string }
 *               priority: { type: string, enum: [LOW, MEDIUM, HIGH] }
 *               dueDate: { type: string, format: date-time }
 *     responses:
 *       201:
 *         description: Subtask creato
 *       404:
 *         description: Task padre non trovato
 */
router.post(
  "/:taskId/subtasks",
  validate(createSubtaskSchema),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parentId = req.params.taskId as string;
      const { title, description, priority, dueDate } = req.body;

      const parentTask = await findAccessibleTask(
        parentId,
        req.user!.userId,
        true
      );
      if (!parentTask) {
        return res
          .status(404)
          .json({ error: "Task padre non trovato o permessi insufficienti" });
      }

      const subtask = await prisma.task.create({
        data: {
          title,
          description,
          priority,
          dueDate: dueDate ? new Date(dueDate) : null,
          userId: req.user!.userId,
          parentTaskId: parentId,
        },
      });

      res.status(201).json(subtask);
    } catch (err) {
      next(err);
    }
  }
);

// ==========================================
// RICORRENZA
// ==========================================

/**
 * @swagger
 * /api/tasks/{taskId}/recurrence:
 *   post:
 *     summary: Imposta una regola di ricorrenza per un task
 *     tags: [Tasks]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: taskId
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [frequency]
 *             properties:
 *               frequency: { type: string, enum: [DAILY, WEEKLY, MONTHLY, YEARLY] }
 *               interval: { type: integer, minimum: 1, maximum: 365 }
 *               endDate: { type: string, format: date-time }
 *     responses:
 *       201:
 *         description: Regola di ricorrenza creata
 *       404:
 *         description: Task non trovato
 *       409:
 *         description: Regola di ricorrenza già esistente
 */
router.post(
  "/:taskId/recurrence",
  validate(recurrenceRuleSchema),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const taskId = req.params.taskId as string;
      const { frequency, interval, endDate } = req.body;

      const task = await prisma.task.findUnique({
        where: { id: taskId, userId: req.user!.userId },
      });

      if (!task) {
        return res.status(404).json({ error: "Task non trovato" });
      }

      const [rule] = await prisma.$transaction([
        prisma.recurrenceRule.create({
          data: {
            taskId,
            frequency,
            interval,
            endDate: endDate ? new Date(endDate) : null,
          },
        }),
        prisma.task.update({
          where: { id: taskId },
          data: { isRecurring: true },
        }),
      ]);

      res.status(201).json(rule);
    } catch (err) {
      next(err);
    }
  }
);

/**
 * @swagger
 * /api/tasks/{taskId}/recurrence:
 *   delete:
 *     summary: Rimuove la regola di ricorrenza
 *     tags: [Tasks]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: taskId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       204:
 *         description: Regola rimossa
 *       404:
 *         description: Regola non trovata
 */
router.delete(
  "/:taskId/recurrence",
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const taskId = req.params.taskId as string;

      const deleted = await prisma.recurrenceRule.deleteMany({
        where: { taskId, task: { userId: req.user!.userId } },
      });

      if (deleted.count === 0) {
        return res
          .status(404)
          .json({ error: "Regola di ricorrenza non trovata" });
      }

      await prisma.task.update({
        where: { id: taskId },
        data: { isRecurring: false },
      });

      res.status(204).end();
    } catch (err) {
      next(err);
    }
  }
);

export default router;
