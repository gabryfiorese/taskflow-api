import { Request, Response, NextFunction } from "express";
import jwt from "jsonwebtoken";
import { env } from "../config/env";

export interface AuthPayload {
  userId: string;
  email: string;
  name?: string | null;
}

export interface AuthRequest extends Request {
  user?: AuthPayload;
}

export function verifyAccessToken(token: string): AuthPayload {
  const payload = jwt.verify(token, env.JWT_SECRET) as AuthPayload;
  return {
    userId: payload.userId,
    email: payload.email,
    name: payload.name ?? null,
  };
}

export function authenticate(req: Request, res: Response, next: NextFunction) {
  const authHeader = req.headers.authorization;
  if (!authHeader?.startsWith("Bearer ")) {
    return res.status(401).json({ error: "No token provided" });
  }

  const token = authHeader.split(" ")[1];
  try {
    req.user = verifyAccessToken(token);
    next();
  } catch {
    return res.status(401).json({ error: "Invalid or expired token" });
  }
}
