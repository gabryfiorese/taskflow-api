import type { Request, Response, NextFunction } from "express";
import { Prisma } from "@prisma/client";
import multer from "multer";
import { treeifyError, ZodError } from "zod";
import { logger } from "../lib/logger";
import { env } from "../config/env";

export class AppError extends Error {
  constructor(
    public statusCode: number,
    message: string
  ) {
    super(message);
    this.name = "AppError";
  }
}

export function notFoundHandler(_req: Request, res: Response) {
  res.status(404).json({ error: "Route not found" });
}

export function errorHandler(
  err: unknown,
  req: Request,
  res: Response,
  _next: NextFunction
) {
  // 1. Errori applicativi custom
  if (err instanceof AppError) {
    return res.status(err.statusCode).json({ error: err.message });
  }

  // 2. JSON malformato nel body
  if (
    err instanceof SyntaxError &&
    "status" in err &&
    (err as { status?: number }).status === 400
  ) {
    return res.status(400).json({ error: "Invalid JSON payload" });
  }

  // 3. Errori Multer (dimensione file, campo errato, ecc.)
  if (err instanceof multer.MulterError) {
    if (err.code === "LIMIT_FILE_SIZE") {
      return res
        .status(413)
        .json({ error: "File troppo grande. Dimensione massima: 5MB." });
    }
    return res.status(400).json({ error: err.message });
  }

  // 4. Errori di validazione Zod (Zod 4)
  if (err instanceof ZodError) {
    return res.status(400).json({
      error: "Validation failed",
      details: treeifyError(err),
    });
  }

  // 5. Errori noti di Prisma
  if (err instanceof Prisma.PrismaClientKnownRequestError) {
    if (err.code === "P2002") {
      return res.status(409).json({ error: "Resource already exists" });
    }
    if (err.code === "P2025") {
      return res.status(404).json({ error: "Resource not found" });
    }
    if (err.code === "P2003") {
      return res.status(400).json({ error: "Invalid reference" });
    }
  }

  if (err instanceof Prisma.PrismaClientValidationError) {
    return res.status(400).json({ error: "Invalid request data" });
  }

  // 6. Fallback per errori imprevisti
  logger.error({ err, path: req.path, method: req.method }, "Unhandled error");

  return res.status(500).json({
    error: "Internal server error",
    // Mostra i dettagli solo in sviluppo/test, mai in produzione
    ...(env.NODE_ENV !== "production" && {
      detail: err instanceof Error ? err.message : String(err),
    }),
  });
}
