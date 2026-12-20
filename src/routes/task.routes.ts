import express, { Request, Response, NextFunction } from "express";
import type { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { logger } from "../lib/logger";
import { authenticate } from "../middleware/auth.middleware";
import { validate, validateQuery } from "../middleware/validate";
import { safeUnlink } from "../middleware/upload";
import {
  createTaskSchema,
  updateTaskSchema,
  listTasksQuerySchema,
  bulkTaskIdsSchema,
  type ListTasksQuery,
} from "../schemas/task.schema";
import {
  PRIORITY_RANK,
  collectSubtreeAttachmentPaths,
  findAccessibleTask,
  serializeTask,
  taskInclude,
} from "../services/task.service";
import attachmentRoutes from "./attachment.routes";
import subtaskRoutes from "./subtask.routes";
import recurrenceRoutes from "./recurrence.routes";

const router = express.Router();
router.use(authenticate);

/**
 * @swagger
 * components:
 *   schemas:
 *     Task:
 *       type: object
 *       properties:
 *         id: { type: string }
 *         title: { type: string }
 *         description: { type: string, nullable: true }
 *         completed: { type: boolean }
 *         priority: { type: string, enum: [LOW, MEDIUM, HIGH] }
 *         dueDate: { type: string, format: date-time, nullable: true }
 *         userId: { type: string }
 *         projectId: { type: string, nullable: true }
 *         hasAttachment: { type: boolean }
 *         attachmentUrl: { type: string, nullable: true }
 *         isRecurring: { type: boolean }
 *         parentTaskId: { type: string, nullable: true }
 *         tags:
 *           type: array
 *           items:
 *             $ref: '#/components/schemas/Tag'
 *         createdAt: { type: string, format: date-time }
 *         updatedAt: { type: string, format: date-time }
 *     Tag:
 *       type: object
 *       properties:
 *         id: { type: string }
 *         name: { type: string }
 *         color: { type: string, nullable: true }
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
          ? { OR: [{ userId }, { sharedWith: { some: { userId } } }] }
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

      // SQLite `LIKE` (usato da `contains`) è già case-insensitive per ASCII
      // e non supporta `mode: "insensitive"` in Prisma.
      if (search) {
        andConditions.push({
          OR: [
            { title: { contains: search } },
            { description: { contains: search } },
          ],
        });
      }

      const where: Prisma.TaskWhereInput = { AND: andConditions };

      let tasks;
      let total: number;

      if (sortBy === "priority") {
        // Su SQLite gli enum sono stringhe: ordiniamo per gravità reale (HIGH > MEDIUM > LOW)
        const candidates = await prisma.task.findMany({
          where,
          select: { id: true, priority: true, createdAt: true },
        });
        total = candidates.length;

        const direction = order === "asc" ? 1 : -1;
        candidates.sort((a, b) => {
          const rankDiff =
            (PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority]) * direction;
          if (rankDiff !== 0) return rankDiff;
          return b.createdAt.getTime() - a.createdAt.getTime();
        });

        const pageIds = candidates.slice(skip, skip + limit).map((c) => c.id);
        const pageRows = pageIds.length
          ? await prisma.task.findMany({
              where: { id: { in: pageIds } },
              include: taskInclude,
            })
          : [];
        const byId = new Map(pageRows.map((t) => [t.id, t]));
        tasks = pageIds
          .map((id) => byId.get(id))
          .filter((t): t is NonNullable<typeof t> => t !== undefined);
      } else {
        const orderBy: Prisma.TaskOrderByWithRelationInput = {
          [sortBy]: order,
        };
        [tasks, total] = await Promise.all([
          prisma.task.findMany({
            where,
            skip,
            take: limit,
            include: taskInclude,
            orderBy,
          }),
          prisma.task.count({ where }),
        ]);
      }

      res.json({
        data: tasks.map(serializeTask),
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
 *                 items: { type: string }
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
        where: { id: { in: taskIds }, userId: req.user!.userId },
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
 *     summary: Elimina multipli task contemporaneamente (inclusi file allegati dei subtask)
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
 *                 items: { type: string }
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

      const ownedTasks = await prisma.task.findMany({
        where: { id: { in: taskIds }, userId },
        select: { id: true },
      });
      const ownedIds = ownedTasks.map((t) => t.id);

      const attachmentPaths = await collectSubtreeAttachmentPaths(ownedIds);

      const result = await prisma.task.deleteMany({
        where: { id: { in: ownedIds }, userId },
      });

      for (const filePath of attachmentPaths) {
        safeUnlink(filePath);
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
      res.status(201).json(serializeTask(task));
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

    res.json(serializeTask(task));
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
      res.json(serializeTask(updated));
    } catch (err) {
      next(err);
    }
  }
);

/**
 * @swagger
 * /api/tasks/{id}:
 *   delete:
 *     summary: Elimina un task (inclusi file allegati dei subtask)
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
        select: { id: true },
      });

      if (!existing) {
        return res.status(404).json({ error: "Task not found" });
      }

      const attachmentPaths = await collectSubtreeAttachmentPaths([id]);

      await prisma.task.delete({ where: { id } });

      for (const filePath of attachmentPaths) {
        safeUnlink(filePath);
      }

      res.status(204).end();
    } catch (err) {
      next(err);
    }
  }
);

// Sub-router dedicati per mantenere il modulo snello e leggibile
router.use("/", attachmentRoutes);
router.use("/", subtaskRoutes);
router.use("/", recurrenceRoutes);

export default router;
