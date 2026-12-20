import "./config/env"; // ← SEMPRE primo import
import express from "express";
import helmet from "helmet";
import cors from "cors";
import { pinoHttp } from "pino-http";
import swaggerJsdoc from "swagger-jsdoc";
import swaggerUi from "swagger-ui-express";
import { env } from "./config/env";
import { logger } from "./lib/logger";
import { generalLimiter } from "./middleware/rateLimiter";
import { errorHandler, notFoundHandler } from "./middleware/errorHandler";
import authRoutes from "./routes/auth.routes";
import taskRoutes from "./routes/task.routes";
import projectRoutes from "./routes/project.routes";
import tagRoutes from "./routes/tag.routes";
import collaborationRoutes from "./routes/collaboration.routes";
import notificationRoutes from "./routes/notification.routes";
import analyticsRoutes from "./routes/analytics.routes";

const app = express();

// Render sta dietro UN reverse proxy. 'true' sarebbe bypassabile via header.
app.set("trust proxy", 1);

const corsOrigins = env.CORS_ORIGIN
  ? env.CORS_ORIGIN.split(",")
      .map((o) => o.trim())
      .filter(Boolean)
  : null;

app.use(express.json({ limit: "1mb" }));
app.use(
  cors({
    origin: corsOrigins ?? (env.NODE_ENV === "production" ? false : true),
    credentials: true,
  })
);

if (env.NODE_ENV !== "test") {
  app.use(
    pinoHttp({
      logger,
      customSuccessMessage: (req) => `${req.method} ${req.url}`,
      customErrorMessage: (req, _res, err) =>
        `${req.method} ${req.url} - ${err.message}`,
    })
  );
}

// Health check PRIMA del rate limiter e di helmet
app.get("/health", (_req, res) => {
  res.json({ status: "ok" });
});

// Swagger PRIMA di helmet: la CSP di default rompe gli inline script della UI
const specs = swaggerJsdoc({
  definition: {
    openapi: "3.0.0",
    info: {
      title: "TaskFlow API",
      version: "1.0.0",
      description:
        "Backend sicuro e type-safe per la gestione task con auth JWT",
    },
    servers: [
      { url: `http://localhost:${env.PORT}`, description: "Sviluppo locale" },
    ],
    components: {
      securitySchemes: {
        bearerAuth: { type: "http", scheme: "bearer", bearerFormat: "JWT" },
      },
    },
    security: [{ bearerAuth: [] }],
  },
  apis: ["./src/routes/*.ts"],
});
app.get("/docs.json", (_req, res) => {
  res.json(specs);
});
app.use("/docs", swaggerUi.serve, swaggerUi.setup(specs));

// Helmet DOPO /docs per non rompere la UI di Swagger
app.use(helmet());

// Rate limiter globale (esclude già /health e /docs)
app.use(generalLimiter);

// Route registration
app.use("/api/auth", authRoutes);
app.use("/api/tasks", taskRoutes);
app.use("/api/projects", projectRoutes);
app.use("/api/tags", tagRoutes);
app.use("/api/tasks", collaborationRoutes);
app.use("/api/notifications", notificationRoutes);
app.use("/api/analytics", analyticsRoutes);

// Fallback 404 e Error Handler (SEMPRE ultimi)
app.use(notFoundHandler);
app.use(errorHandler);

export default app;
