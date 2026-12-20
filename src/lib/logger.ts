import pino from "pino";
import { env } from "../config/env";

export const logger = pino({
  // In produzione usa JSON strutturato, in dev usa pretty print
  transport:
    env.NODE_ENV === "development"
      ? { target: "pino-pretty", options: { colorize: true } }
      : undefined,
  level: env.NODE_ENV === "production" ? "info" : "debug",
  redact: {
    paths: [
      "req.headers.authorization",
      "req.headers.cookie",
      "password",
      "*.password",
      "*.currentPassword",
      "*.newPassword",
      "token",
      "*.token",
      "accessToken",
      "*.accessToken",
      "refreshToken",
      "*.refreshToken",
    ],
    censor: "[REDACTED]",
  },
});
