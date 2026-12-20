import multer from "multer";
import path from "path";
import fs from "fs";
import crypto from "crypto";
import { AppError } from "./errorHandler";

export const uploadDir = path.resolve(__dirname, "../../uploads");
if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir, { recursive: true });
}

const ALLOWED_MIME_TO_EXT: Record<string, string> = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
  "application/pdf": ".pdf",
};

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, uploadDir);
  },
  filename: (_req, file, cb) => {
    // Deriva sempre l'estensione dalla allowlist MIME (mai dal nome inviato dal client)
    const ext = ALLOWED_MIME_TO_EXT[file.mimetype];
    if (!ext) {
      return cb(
        new AppError(
          400,
          "Tipo file non consentito. Solo JPG, PNG, WebP o PDF."
        ),
        ""
      );
    }
    const uniqueName = `${Date.now()}-${crypto.randomBytes(8).toString("hex")}${ext}`;
    cb(null, uniqueName);
  },
});

const fileFilter: multer.Options["fileFilter"] = (_req, file, cb) => {
  if (!(file.mimetype in ALLOWED_MIME_TO_EXT)) {
    return cb(
      new AppError(400, "Tipo file non consentito. Solo JPG, PNG, WebP o PDF.")
    );
  }
  cb(null, true);
};

export const upload = multer({
  storage,
  fileFilter,
  limits: { fileSize: 5 * 1024 * 1024 },
});

/**
 * Verifica i magic bytes del file su disco per evitare spoofing dell'header Content-Type.
 */
export function hasValidFileSignature(
  filePath: string,
  mimeType: string
): boolean {
  let fd: number | undefined;
  try {
    fd = fs.openSync(filePath, "r");
    const buffer = Buffer.alloc(12);
    const bytesRead = fs.readSync(fd, buffer, 0, 12, 0);
    if (bytesRead < 4) return false;

    switch (mimeType) {
      case "image/jpeg":
        return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
      case "image/png":
        return (
          bytesRead >= 8 &&
          buffer[0] === 0x89 &&
          buffer[1] === 0x50 &&
          buffer[2] === 0x4e &&
          buffer[3] === 0x47 &&
          buffer[4] === 0x0d &&
          buffer[5] === 0x0a &&
          buffer[6] === 0x1a &&
          buffer[7] === 0x0a
        );
      case "image/webp":
        return (
          bytesRead >= 12 &&
          buffer.subarray(0, 4).toString("ascii") === "RIFF" &&
          buffer.subarray(8, 12).toString("ascii") === "WEBP"
        );
      case "application/pdf":
        return buffer.subarray(0, 4).toString("ascii") === "%PDF";
      default:
        return false;
    }
  } catch {
    return false;
  } finally {
    if (fd !== undefined) {
      fs.closeSync(fd);
    }
  }
}

/**
 * Rimuove in sicurezza un file nella cartella uploads (previene path traversal).
 */
export function safeUnlink(filePath: string | null | undefined): void {
  if (!filePath) return;
  try {
    const resolved = path.resolve(filePath);
    if (!resolved.startsWith(uploadDir + path.sep)) return;
    if (fs.existsSync(resolved)) {
      fs.unlinkSync(resolved);
    }
  } catch {
    // Non bloccare il flusso principale se il file non è più presente
  }
}

export function resolveUploadPath(
  filePath: string | null | undefined
): string | null {
  if (!filePath) return null;
  const resolved = path.resolve(filePath);
  if (!resolved.startsWith(uploadDir + path.sep)) return null;
  return resolved;
}
