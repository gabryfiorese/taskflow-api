import express, { Request, Response, NextFunction } from "express";
import { prisma } from "../lib/prisma";
import { validate } from "../middleware/validate";
import { createSubtaskSchema } from "../schemas/task.schema";
import { findAccessibleTask, serializeTask } from "../services/task.service";

const router = express.Router();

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
      const parentTask = await findAccessibleTask(
        taskId,
        req.user!.userId,
        false
      );
      if (!parentTask) {
        return res
          .status(404)
          .json({ error: "Task padre non trovato o non hai accesso" });
      }

      const subtasks = await prisma.task.findMany({
        where: { parentTaskId: taskId },
        orderBy: { createdAt: "asc" },
      });

      res.json(subtasks.map(serializeTask));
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

      // Il subtask eredita sempre l'ownership del task padre (così il proprietario
      // mantiene il controllo anche se un collaboratore EDITOR viene rimosso).
      const subtask = await prisma.task.create({
        data: {
          title,
          description,
          priority,
          dueDate: dueDate ? new Date(dueDate) : null,
          userId: parentTask.userId,
          parentTaskId: parentId,
        },
      });

      res.status(201).json(serializeTask(subtask));
    } catch (err) {
      next(err);
    }
  }
);

export default router;
