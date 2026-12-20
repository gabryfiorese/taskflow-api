import express, { Request, Response, NextFunction } from "express";
import { prisma } from "../lib/prisma";
import { logger } from "../lib/logger";
import { emitNotification } from "../lib/events";
import { authenticate } from "../middleware/auth.middleware";
import { validate } from "../middleware/validate";
import {
  shareTaskSchema,
  updateShareRoleSchema,
  addCommentSchema,
} from "../schemas/collaboration.schema";

const router = express.Router();
router.use(authenticate);

// ==========================================
// CONDIVISIONE TASK
// ==========================================

/**
 * @swagger
 * /api/tasks/{taskId}/share:
 *   post:
 *     summary: Condividi un task con un altro utente
 *     tags: [Collaboration]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: taskId
 *         required: true
 *         schema:
 *           type: string
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [userId]
 *             properties:
 *               userId:
 *                 type: string
 *               role:
 *                 type: string
 *                 enum: [VIEWER, EDITOR]
 *     responses:
 *       201:
 *         description: Task condiviso con successo
 *       404:
 *         description: Task o utente non trovato
 *       409:
 *         description: Task già condiviso con questo utente
 */
router.post(
  "/:taskId/share",
  validate(shareTaskSchema),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const taskId = req.params.taskId as string;
      const { userId, role } = req.body;
      const currentUserId = req.user!.userId;

      const task = await prisma.task.findUnique({
        where: { id: taskId, userId: currentUserId },
      });

      if (!task) {
        return res
          .status(404)
          .json({ error: "Task non trovato o non hai i permessi" });
      }

      const targetUser = await prisma.user.findUnique({
        where: { id: userId },
        select: { id: true },
      });

      if (!targetUser) {
        return res.status(404).json({ error: "Utente non trovato" });
      }

      if (userId === currentUserId) {
        return res
          .status(400)
          .json({ error: "Non puoi condividere un task con te stesso" });
      }

      const sharedTask = await prisma.sharedTask.create({
        data: { taskId, userId, role },
        include: {
          user: { select: { id: true, name: true, email: true } },
        },
      });

      const senderLabel = req.user?.name || req.user?.email || "Qualcuno";
      const notification = await prisma.notification.create({
        data: {
          userId,
          type: "TASK_SHARED",
          message: `${senderLabel} ha condiviso il task "${task.title}" con te`,
          taskId,
        },
      });
      emitNotification(userId, notification);

      logger.info(
        { taskId, sharedWith: userId, role, by: currentUserId },
        "Task condiviso"
      );

      res.status(201).json(sharedTask);
    } catch (err) {
      next(err);
    }
  }
);

/**
 * @swagger
 * /api/tasks/{taskId}/share:
 *   get:
 *     summary: Lista utenti con cui il task è condiviso
 *     tags: [Collaboration]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: taskId
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Lista di condivisioni
 */
router.get(
  "/:taskId/share",
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const taskId = req.params.taskId as string;
      const userId = req.user!.userId;

      const task = await prisma.task.findFirst({
        where: {
          id: taskId,
          OR: [{ userId }, { sharedWith: { some: { userId } } }],
        },
        select: { id: true },
      });

      if (!task) {
        return res
          .status(404)
          .json({ error: "Task non trovato o non hai accesso" });
      }

      const shares = await prisma.sharedTask.findMany({
        where: { taskId },
        include: {
          user: { select: { id: true, name: true, email: true } },
        },
      });

      res.json(shares);
    } catch (err) {
      next(err);
    }
  }
);

/**
 * @swagger
 * /api/tasks/{taskId}/share/{userId}:
 *   patch:
 *     summary: Aggiorna il ruolo di un collaboratore (VIEWER / EDITOR)
 *     tags: [Collaboration]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: taskId
 *         required: true
 *         schema:
 *           type: string
 *       - in: path
 *         name: userId
 *         required: true
 *         schema:
 *           type: string
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [role]
 *             properties:
 *               role:
 *                 type: string
 *                 enum: [VIEWER, EDITOR]
 *     responses:
 *       200:
 *         description: Ruolo aggiornato
 *       404:
 *         description: Task o condivisione non trovati
 */
router.patch(
  "/:taskId/share/:userId",
  validate(updateShareRoleSchema),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const taskId = req.params.taskId as string;
      const userId = req.params.userId as string;
      const { role } = req.body;
      const currentUserId = req.user!.userId;

      const task = await prisma.task.findUnique({
        where: { id: taskId, userId: currentUserId },
        select: { id: true },
      });

      if (!task) {
        return res
          .status(404)
          .json({ error: "Task non trovato o non hai i permessi" });
      }

      const updated = await prisma.sharedTask.update({
        where: { taskId_userId: { taskId, userId } },
        data: { role },
        include: {
          user: { select: { id: true, name: true, email: true } },
        },
      });

      logger.info(
        { taskId, sharedWith: userId, role, by: currentUserId },
        "Ruolo condivisione aggiornato"
      );

      res.json(updated);
    } catch (err) {
      next(err);
    }
  }
);

/**
 * @swagger
 * /api/tasks/{taskId}/share/{userId}:
 *   delete:
 *     summary: Rimuovi condivisione di un task
 *     tags: [Collaboration]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: taskId
 *         required: true
 *         schema:
 *           type: string
 *       - in: path
 *         name: userId
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       204:
 *         description: Condivisione rimossa
 *       404:
 *         description: Condivisione non trovata
 */
router.delete(
  "/:taskId/share/:userId",
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const taskId = req.params.taskId as string;
      const userId = req.params.userId as string;
      const currentUserId = req.user!.userId;

      const task = await prisma.task.findUnique({
        where: { id: taskId, userId: currentUserId },
      });

      if (!task) {
        return res
          .status(404)
          .json({ error: "Task non trovato o non hai i permessi" });
      }

      await prisma.sharedTask.delete({
        where: {
          taskId_userId: { taskId, userId },
        },
      });

      res.status(204).end();
    } catch (err) {
      next(err);
    }
  }
);

// ==========================================
// COMMENTI
// ==========================================

/**
 * @swagger
 * /api/tasks/{taskId}/comments:
 *   get:
 *     summary: Lista tutti i commenti di un task
 *     tags: [Comments]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: taskId
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Array di commenti
 */
router.get(
  "/:taskId/comments",
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const taskId = req.params.taskId as string;
      const userId = req.user!.userId;

      const task = await prisma.task.findFirst({
        where: {
          id: taskId,
          OR: [{ userId }, { sharedWith: { some: { userId } } }],
        },
        select: { id: true },
      });

      if (!task) {
        return res
          .status(404)
          .json({ error: "Task non trovato o non hai accesso" });
      }

      const comments = await prisma.comment.findMany({
        where: { taskId },
        include: {
          user: { select: { id: true, name: true, email: true } },
        },
        orderBy: { createdAt: "asc" },
      });

      res.json(comments);
    } catch (err) {
      next(err);
    }
  }
);

/**
 * @swagger
 * /api/tasks/{taskId}/comments:
 *   post:
 *     summary: Aggiungi un commento a un task
 *     tags: [Comments]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: taskId
 *         required: true
 *         schema:
 *           type: string
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [content]
 *             properties:
 *               content:
 *                 type: string
 *     responses:
 *       201:
 *         description: Commento creato
 *       404:
 *         description: Task non trovato
 */
router.post(
  "/:taskId/comments",
  validate(addCommentSchema),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const taskId = req.params.taskId as string;
      const { content } = req.body;
      const currentUserId = req.user!.userId;

      const task = await prisma.task.findFirst({
        where: {
          id: taskId,
          OR: [
            { userId: currentUserId },
            { sharedWith: { some: { userId: currentUserId } } },
          ],
        },
      });

      if (!task) {
        return res
          .status(404)
          .json({ error: "Task non trovato o non hai accesso" });
      }

      const comment = await prisma.comment.create({
        data: { content, taskId, userId: currentUserId },
        include: {
          user: { select: { id: true, name: true, email: true } },
        },
      });

      // Notifica sia il proprietario sia gli altri collaboratori (escluso l'autore del commento)
      const involvedShares = await prisma.sharedTask.findMany({
        where: { taskId },
        select: { userId: true },
      });

      const recipientIds = new Set<string>([
        task.userId,
        ...involvedShares.map((s) => s.userId),
      ]);
      recipientIds.delete(currentUserId);

      const senderLabel = req.user?.name || req.user?.email || "Qualcuno";
      const notificationPromises = Array.from(recipientIds).map(async (uid) => {
        const notification = await prisma.notification.create({
          data: {
            userId: uid,
            type: "COMMENT_ADDED",
            message: `${senderLabel} ha commentato il task "${task.title}"`,
            taskId,
          },
        });
        emitNotification(uid, notification);
      });

      await Promise.all(notificationPromises);

      logger.info(
        { taskId, commentId: comment.id, userId: currentUserId },
        "Commento aggiunto"
      );

      res.status(201).json(comment);
    } catch (err) {
      next(err);
    }
  }
);

/**
 * @swagger
 * /api/tasks/{taskId}/comments/{commentId}:
 *   delete:
 *     summary: Elimina un commento
 *     tags: [Comments]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: taskId
 *         required: true
 *         schema:
 *           type: string
 *       - in: path
 *         name: commentId
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       204:
 *         description: Commento eliminato
 *       404:
 *         description: Commento non trovato
 */
router.delete(
  "/:taskId/comments/:commentId",
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const taskId = req.params.taskId as string;
      const commentId = req.params.commentId as string;
      const currentUserId = req.user!.userId;

      const comment = await prisma.comment.findFirst({
        where: { id: commentId, taskId },
      });

      if (!comment || comment.userId !== currentUserId) {
        return res
          .status(404)
          .json({ error: "Commento non trovato o non hai i permessi" });
      }

      await prisma.comment.delete({ where: { id: commentId } });
      res.status(204).end();
    } catch (err) {
      next(err);
    }
  }
);

export default router;
