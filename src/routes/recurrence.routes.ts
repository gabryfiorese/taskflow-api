import express, { Request, Response, NextFunction } from "express";
import { prisma } from "../lib/prisma";
import { validate } from "../middleware/validate";
import { recurrenceRuleSchema } from "../schemas/task.schema";

const router = express.Router();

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
      const userId = req.user!.userId;

      const deleted = await prisma.$transaction(async (tx) => {
        const result = await tx.recurrenceRule.deleteMany({
          where: { taskId, task: { userId } },
        });
        if (result.count > 0) {
          await tx.task.update({
            where: { id: taskId },
            data: { isRecurring: false },
          });
        }
        return result.count;
      });

      if (deleted === 0) {
        return res
          .status(404)
          .json({ error: "Regola di ricorrenza non trovata" });
      }

      res.status(204).end();
    } catch (err) {
      next(err);
    }
  }
);

export default router;
