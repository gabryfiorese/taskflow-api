import rateLimit from "express-rate-limit";

export const generalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minuti
  limit: 300, // Aumentato a 300 per essere più realistico in dev/prod
  standardHeaders: "draft-7", // Header moderni per il rate limiting
  legacyHeaders: false,
  message: { error: "Troppe richieste, riprova più tardi" },
  // Escludiamo health check e docs dal conteggio
  skip: (req) => req.path === "/health" || req.path.startsWith("/docs"),
});

export const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10, // 10 tentativi falliti ogni 15 minuti
  standardHeaders: "draft-7",
  legacyHeaders: false,
  skipSuccessfulRequests: true, // Conta solo i login/register falliti
  message: {
    error: "Troppi tentativi di autenticazione, riprova tra 15 minuti",
  },
});
