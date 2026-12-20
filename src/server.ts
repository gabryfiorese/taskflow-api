import { env } from "./config/env";
import app from "./app";
import { logger } from "./lib/logger";
import { prisma } from "./lib/prisma";
import { startScheduler, stopScheduler } from "./lib/scheduler";

const PORT = env.PORT;

const server = app.listen(PORT, () => {
  logger.info(`Server running on port ${PORT}`);
  logger.info(`API Docs available at http://localhost:${PORT}/docs`);

  startScheduler();
});

let isShuttingDown = false;

async function shutdown(signal: string) {
  if (isShuttingDown) return;
  isShuttingDown = true;

  logger.info({ signal }, "Arresto controllato del server in corso...");
  stopScheduler();

  server.close(async (err) => {
    if (err) {
      logger.error({ err }, "Errore chiusura HTTP server");
    }
    try {
      await prisma.$disconnect();
      logger.info("Connessione database chiusa. Arresto completato.");
      process.exit(err ? 1 : 0);
    } catch (dbErr) {
      logger.error({ err: dbErr }, "Errore disconnessione database");
      process.exit(1);
    }
  });

  // Timeout di sicurezza per evitare che il processo resti appeso
  setTimeout(() => {
    logger.warn("Shutdown forzato dopo timeout");
    process.exit(1);
  }, 10_000).unref();
}

process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
