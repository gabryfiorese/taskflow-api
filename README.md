# TaskFlow API

[![CI](https://github.com/gabryfiorese/taskflow-api/actions/workflows/ci.yml/badge.svg)](https://github.com/gabryfiorese/taskflow-api/actions/workflows/ci.yml)

REST API sicura e type-safe per la gestione di task, progetti, tag, collaborazione e notifiche in tempo reale, costruita con **Express 5**, **TypeScript**, **Prisma 6**, **Zod 4** e **Pino**.

## Funzionalità principali

- **Autenticazione & Sessioni**: registrazione, login, access token JWT a breve durata (`15m`), **refresh token con rotazione e reuse detection**, logout, gestione profilo, cambio password ed eliminazione account (con pulizia allegati su disco).
- **Task Management**: CRUD completo, **filtri combinati** (`projectId`, `tagId`, `priority`, `completed`, `dueBefore`, `dueAfter`, `includeShared`), ricerca testuale, ordinamento, paginazione, azioni bulk (`complete`/`delete`), **subtask** e **task ricorrenti** (`node-cron`).
- **Progetti & Tag**: isolamento completo per utente (ownership su ogni risorsa e verifica dei riferimenti incrociati su creazione/modifica task).
- **Collaborazione**: condivisione task con ruoli `VIEWER` / `EDITOR` (aggiornabili live), commenti e notifiche automatiche.
- **Notifiche Real-Time**: stream **Server-Sent Events (SSE)** su `/api/notifications/stream`, oltre al polling REST e reminder email/DB per le scadenze.
- **Upload protetti**: caricamento allegati (JPG, PNG, WebP, PDF max 5MB) con validazione MIME + *magic bytes*, estensione da allowlist, download/rimozione protetti da auth/ownership e pulizia automatica file orfani.
- **Analytics & Export**: statistiche di produttività ed export CSV sicuro (escaping completo + protezione da *CSV formula injection*).
- **Sicurezza & Osservabilità**: configurazione ambiente validata fail-fast (`src/config/env.ts`), `helmet`, CORS configurabile via env, rate limiting (`express-rate-limit`), error handler centralizzato, log strutturati Pino con `redact` dei campi sensibili e graceful shutdown (`SIGTERM`/`SIGINT`).
- **Documentazione API**: Swagger UI su `/docs` e spec OpenAPI JSON su `/docs.json`.

## Requisiti

- Node.js `>= 22`
- npm

## Setup locale

```bash
# 1. Installa le dipendenze
npm install

# 2. Crea il file .env a partire dall'esempio
cp .env.example .env

# 3. Genera un JWT_SECRET sicuro (96 caratteri hex) e incollalo in .env
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"

# 4. Applica le migrazioni e genera Prisma Client
npx prisma migrate deploy
npx prisma generate

# 5. (Opzionale) Popola il database con dati demo
npm run seed

# 6. Avvia il server in sviluppo
npm run dev
```

Documentazione interattiva: `http://localhost:3000/docs`  
Health check: `http://localhost:3000/health`

## Variabili d'ambiente

| Variabile | Obbligatoria | Default | Descrizione |
| --- | --- | --- | --- |
| `NODE_ENV` | No | `development` | `development` \| `test` \| `production` |
| `PORT` | No | `3000` | Porta HTTP |
| `DATABASE_URL` | Sì | — | Stringa di connessione Prisma (es. `file:./dev.db`) |
| `JWT_SECRET` | Sì | — | Segreto JWT (minimo 32 caratteri, nessun valore di esempio) |
| `JWT_ACCESS_EXPIRES_IN` | No | `15m` | Durata access token JWT |
| `REFRESH_TOKEN_TTL_DAYS` | No | `7` | Durata refresh token (giorni, max 90) |
| `CORS_ORIGIN` | No | `*` (solo non-prod) | Origini consentite separate da virgola; in produzione se omesso il CORS wildcard è disabilitato |

## Script disponibili

```bash
npm run dev     # Avvio in modalità sviluppo con reload
npm run build   # Prisma generate + compilazione TypeScript in dist/
npm start       # Avvio build di produzione (node dist/server.js)
npm test        # Test suite Vitest su database isolato test.db
npm run lint    # ESLint (flat config v10)
npm run seed    # Popola utenti/progetti/tag/task demo
```

## Endpoint principali

| Metodo | Path | Descrizione |
| --- | --- | --- |
| `GET` | `/health` | Health check |
| `GET` | `/docs` / `/docs.json` | Swagger UI / OpenAPI JSON |
| `POST` | `/api/auth/register` | Registrazione utente |
| `POST` | `/api/auth/login` | Login (access + refresh token) |
| `POST` | `/api/auth/refresh` | Rotazione refresh token |
| `POST` | `/api/auth/logout` | Revoca refresh token |
| `GET/PATCH/DELETE` | `/api/auth/me` | Profilo / aggiornamento / eliminazione account |
| `POST` | `/api/auth/change-password` | Cambio password e revoca sessioni |
| `GET/POST` | `/api/tasks` | Lista (filtri, search, sort, paginazione) / creazione |
| `GET/PATCH/DELETE` | `/api/tasks/:id` | Dettaglio / aggiornamento / eliminazione |
| `PATCH/DELETE` | `/api/tasks/bulk/complete` \| `/bulk/delete` | Azioni massive |
| `PATCH/GET/DELETE` | `/api/tasks/:id/attachment` | Upload, download protetto e rimozione allegato |
| `GET/POST` | `/api/tasks/:taskId/subtasks` | Gestione subtask |
| `POST/DELETE` | `/api/tasks/:taskId/recurrence` | Gestione ricorrenza |
| `GET/POST/PATCH/DELETE` | `/api/tasks/:taskId/share` | Condivisione e cambio ruolo (`VIEWER`/`EDITOR`) |
| `GET/POST/DELETE` | `/api/tasks/:taskId/comments` | Commenti |
| `GET/POST` | `/api/projects` | Lista / creazione progetti |
| `GET/PATCH/DELETE` | `/api/projects/:id` | Dettaglio / aggiornamento / eliminazione progetto |
| `GET/POST/PATCH/DELETE` | `/api/tags` | Gestione tag privati per utente |
| `GET` | `/api/notifications` | Lista notifiche |
| `GET` | `/api/notifications/stream` | Stream SSE real-time |
| `PATCH` | `/api/notifications/read-all` \| `/:id/read` | Segna come lette |
| `GET` | `/api/analytics/stats` \| `/export` | Statistiche ed export CSV sicuro |

## Docker

```bash
export JWT_SECRET="$(node -e "console.log(require('crypto').randomBytes(48).toString('hex'))")"
docker compose up --build
```

> Nota produzione: `docker-compose.yml` include un servizio PostgreSQL 16. Per usare PostgreSQL al posto di SQLite, aggiorna `provider = "postgresql"` in `prisma/schema.prisma`, rigenera le migrazioni e valuta uno storage S3/R2 per gli allegati persistenti.
