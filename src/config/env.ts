import dotenv from "dotenv";
import { z } from "zod";

// Deve essere il PRIMO import eseguito dell'app.
dotenv.config({ quiet: true });

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().positive().default(3000),
  DATABASE_URL: z.string().min(1, "DATABASE_URL è obbligatoria"),
  JWT_SECRET: z
    .string()
    .min(32, "JWT_SECRET deve avere almeno 32 caratteri")
    .refine(
      (v) => !v.includes("change-me") && !v.includes("fallback"),
      "JWT_SECRET non può essere un valore di esempio"
    ),
  JWT_ACCESS_EXPIRES_IN: z.string().min(1).default("15m"),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().positive().max(90).default(7),
  CORS_ORIGIN: z.string().optional(),
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  console.error("❌ Configurazione ambiente non valida:");
  console.error(z.treeifyError(parsed.error));
  process.exit(1); // fail-fast: meglio non partire che partire insicuro
}

export const env = parsed.data;
