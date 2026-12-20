import crypto from "crypto";
import bcrypt from "bcryptjs";
import jwt, { type SignOptions } from "jsonwebtoken";
import { prisma } from "../lib/prisma";
import { logger } from "../lib/logger";
import { env } from "../config/env";
import { AppError } from "../middleware/errorHandler";
import { safeUnlink } from "../middleware/upload";

const SALT_ROUNDS = 10;

interface PublicUser {
  id: string;
  email: string;
  name: string | null;
}

function hashToken(rawToken: string): string {
  return crypto.createHash("sha256").update(rawToken).digest("hex");
}

function signAccessToken(user: PublicUser): string {
  return jwt.sign(
    { userId: user.id, email: user.email, name: user.name },
    env.JWT_SECRET,
    { expiresIn: env.JWT_ACCESS_EXPIRES_IN as SignOptions["expiresIn"] }
  );
}

async function issueRefreshToken(userId: string): Promise<string> {
  const rawToken = crypto.randomBytes(48).toString("hex");
  const tokenHash = hashToken(rawToken);
  const expiresAt = new Date();
  expiresAt.setDate(expiresAt.getDate() + env.REFRESH_TOKEN_TTL_DAYS);

  await prisma.refreshToken.create({
    data: {
      tokenHash,
      userId,
      expiresAt,
    },
  });

  return rawToken;
}

async function buildAuthResponse(user: PublicUser) {
  const accessToken = signAccessToken(user);
  const refreshToken = await issueRefreshToken(user.id);
  return {
    user: { id: user.id, email: user.email, name: user.name },
    // `token` mantenuto come alias per retrocompatibilità
    token: accessToken,
    accessToken,
    refreshToken,
  };
}

export async function register(email: string, password: string, name?: string) {
  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) {
    logger.warn({ email }, "Tentativo di registrazione con email già esistente");
    throw new AppError(409, "Email already registered");
  }

  const hashedPassword = await bcrypt.hash(password, SALT_ROUNDS);

  const user = await prisma.user.create({
    data: { email, password: hashedPassword, name: name ?? null },
    select: { id: true, email: true, name: true },
  });

  logger.info(
    { userId: user.id, email: user.email },
    "Utente registrato con successo"
  );

  return buildAuthResponse(user);
}

export async function login(email: string, password: string) {
  const user = await prisma.user.findUnique({ where: { email } });
  if (!user) {
    logger.warn({ email }, "Tentativo di login fallito: utente non trovato");
    throw new AppError(401, "Invalid credentials");
  }

  const isValid = await bcrypt.compare(password, user.password);
  if (!isValid) {
    logger.warn(
      { userId: user.id, email },
      "Tentativo di login fallito: password errata"
    );
    throw new AppError(401, "Invalid credentials");
  }

  logger.info(
    { userId: user.id, email: user.email },
    "Login effettuato con successo"
  );

  return buildAuthResponse(user);
}

export async function refreshSession(rawRefreshToken: string) {
  const tokenHash = hashToken(rawRefreshToken);
  const stored = await prisma.refreshToken.findUnique({
    where: { tokenHash },
    include: {
      user: { select: { id: true, email: true, name: true } },
    },
  });

  if (!stored) {
    throw new AppError(401, "Invalid or expired refresh token");
  }

  // Token reuse detection: se un refresh token già revocato viene riusato,
  // revoca tutte le sessioni attive dell'utente per sicurezza.
  if (stored.revokedAt) {
    await prisma.refreshToken.updateMany({
      where: { userId: stored.userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    logger.warn(
      { userId: stored.userId },
      "Rilevato riuso di refresh token revocato: tutte le sessioni sono state revocate"
    );
    throw new AppError(401, "Invalid or expired refresh token");
  }

  if (stored.expiresAt <= new Date()) {
    throw new AppError(401, "Invalid or expired refresh token");
  }

  // Rotazione del refresh token: revoca il vecchio ed emetti una nuova coppia
  await prisma.refreshToken.update({
    where: { id: stored.id },
    data: { revokedAt: new Date() },
  });

  return buildAuthResponse(stored.user);
}

export async function logout(rawRefreshToken: string) {
  const tokenHash = hashToken(rawRefreshToken);
  await prisma.refreshToken.updateMany({
    where: { tokenHash, revokedAt: null },
    data: { revokedAt: new Date() },
  });
}

export async function getProfile(userId: string) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      email: true,
      name: true,
      createdAt: true,
      updatedAt: true,
    },
  });
  if (!user) {
    throw new AppError(404, "User not found");
  }
  return user;
}

export async function updateProfile(userId: string, name?: string | null) {
  const user = await prisma.user.update({
    where: { id: userId },
    data: { ...(name !== undefined && { name }) },
    select: {
      id: true,
      email: true,
      name: true,
      createdAt: true,
      updatedAt: true,
    },
  });
  return user;
}

export async function changePassword(
  userId: string,
  currentPassword: string,
  newPassword: string
) {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) {
    throw new AppError(404, "User not found");
  }

  const isValid = await bcrypt.compare(currentPassword, user.password);
  if (!isValid) {
    throw new AppError(401, "Current password is incorrect");
  }

  const hashedPassword = await bcrypt.hash(newPassword, SALT_ROUNDS);
  await prisma.$transaction([
    prisma.user.update({
      where: { id: userId },
      data: { password: hashedPassword },
    }),
    // Revoca tutte le sessioni attive dopo il cambio password
    prisma.refreshToken.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date() },
    }),
  ]);
}

export async function deleteAccount(userId: string) {
  const tasksWithFiles = await prisma.task.findMany({
    where: { userId, attachmentPath: { not: null } },
    select: { attachmentPath: true },
  });

  await prisma.user.delete({ where: { id: userId } });

  for (const task of tasksWithFiles) {
    safeUnlink(task.attachmentPath);
  }
}
