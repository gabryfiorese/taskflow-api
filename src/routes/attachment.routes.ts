import express, { Request, Response, NextFunction } from "express";
import fs from "fs";
import path from "path";
import { prisma } from "../lib/prisma";
import { logger } from "../lib/logger";
import {
  upload,
  hasValidFileSignature,
  safeUnlink,
  resolveUploadPath,
} from "../middleware/upload";
import {
  findAccessibleTask,
  serializeTask,
  taskInclude,
} from "../services/task.service";

const router = express.Router();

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
        return res.status(400).json({
          error: "Il contenuto del file non corrisponde al tipo dichiarato",
        });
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

      res.json({ message: "Allegato caricato", task: serializeTask(updated) });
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
        return res
          .status(404)
          .json({ error: "File allegato non disponibile" });
      }

      const safeFilename = path.basename(resolvedPath);
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="${safeFilename}"`
      );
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

export default router;
