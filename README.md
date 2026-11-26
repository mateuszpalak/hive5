# Hive

Wieloosobowa aplikacja dla zespołu ludzi i agentów AI: czat, agenci, zadania, workflow z bramkami
akceptacji, automatyzacje, wiedza i marketplace. Centralny serwer (Docker) + klient desktop
(Tauri 2; w przyszłości iOS/Android z tego samego UI). Specyfikacja: [`docs/PLAN.md`](docs/PLAN.md),
konwencje dla autorów modułów: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

## Szybki start (dev)

```bash
npm ci
npm run db:up                 # postgres (pgvector/pg17) na 127.0.0.1:5442
cp .env.example .env          # ustaw SESSION_SECRET; ALLOW_DEV_LOGIN=1 do pracy lokalnej
npm run dev                   # API :3560 + UI :5173 → http://127.0.0.1:5173
```

| skrypt | co robi |
|---|---|
| `npm run dev` | serwer (watch) + Vite |
| `npm run build` | build UI (`apps/web/dist`, serwowany przez serwer w produkcji) |
| `npm run typecheck` | TypeScript we wszystkich workspace'ach + pluginy |
| `npm test` | vitest (serwer na prawdziwym Postgresie, web, pakiety) |
| `npm start` | serwer produkcyjny (`node apps/server/src/main.ts`) |
| `npm run migrate` | zastosuj migracje |
| `npm run desktop:dev` / `desktop:build` | aplikacja Tauri (zob. `apps/desktop/README.md`) |

## Produkcja (minipc)

```bash
cp .env.example .env    # NODE_ENV=production, HIVE_BASE_URL=https://minipc.example.ts.net:10000,
                        # GOOGLE_CLIENT_ID/SECRET, HIVE_ALLOWED_EMAILS, SESSION_SECRET (≥32 znaki)
sg docker -c 'docker compose up -d --build'
tailscale serve --bg --https=10000 http://127.0.0.1:3560
```

Google OAuth redirect URI: `https://minipc.example.ts.net:10000/auth/google/callback`.
