import express, { Request, Response, NextFunction } from "express";
import { prisma } from "../lib/prisma";
import { onNotification } from "../lib/events";
import { authenticate } from "../middleware/auth.middleware";

const router = express.Router();
router.use(authenticate);

/**
 * @swagger
 * /api/notifications:
 *   get:
 *     summary: Lista tutte le notifiche dell'utente
 *     tags: [Notifications]
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Array di notifiche
 */
router.get("/", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const notifications = await prisma.notification.findMany({
      where: { userId: req.user!.userId },
      orderBy: { createdAt: "desc" },
    });

    res.json(notifications);
  } catch (err) {
    next(err);
  }
});

/**
 * @swagger
 * /api/notifications/stream:
 *   get:
 *     summary: Stream real-time delle notifiche via Server-Sent Events (SSE)
 *     tags: [Notifications]
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Flusso SSE text/event-stream
 */
router.get("/stream", (req: Request, res: Response) => {
  const userId = req.user!.userId;

  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders?.();

  res.write(`event: connected\ndata: ${JSON.stringify({ ok: true })}\n\n`);

  const keepAlive = setInterval(() => {
    res.write(": ping\n\n");
  }, 25_000);

  const unsubscribe = onNotification(userId, (notification) => {
    res.write(`event: notification\ndata: ${JSON.stringify(notification)}\n\n`);
  });

  req.on("close", () => {
    clearInterval(keepAlive);
    unsubscribe();
  });
});

/**
 * @swagger
 * /api/notifications/read-all:
 *   patch:
 *     summary: Segna tutte le notifiche come lette
 *     tags: [Notifications]
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Tutte le notifiche segnate come lette
 */
router.patch(
  "/read-all",
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      await prisma.notification.updateMany({
        where: { userId: req.user!.userId, read: false },
        data: { read: true },
      });

      res.json({ message: "Tutte le notifiche segnate come lette" });
    } catch (err) {
      next(err);
    }
  }
);

/**
 * @swagger
 * /api/notifications/{id}/read:
 *   patch:
 *     summary: Segna una notifica come letta
 *     tags: [Notifications]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Notifica aggiornata
 *       404:
 *         description: Notifica non trovata
 */
router.patch(
  "/:id/read",
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const id = req.params.id as string;

      const notification = await prisma.notification.update({
        where: { id, userId: req.user!.userId },
        data: { read: true },
      });

      res.json(notification);
    } catch (err) {
      next(err);
    }
  }
);

export default router;
