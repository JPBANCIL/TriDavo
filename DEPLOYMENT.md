# Render Deployment

TRIDAVSUR stores application data and express-session sessions in PostgreSQL. It does not use a local SQLite database or require a Render Persistent Disk.

## Render Service

Create a Web Service from this repository with:

- Runtime: Node
- Build command: `npm install && npm run build`
- Start command: `npm start`
- Health check path: `/health`
- Node version: `22.x`

Render supplies `PORT`; do not hardcode it. The server binds to `0.0.0.0`. Attach or provision an external PostgreSQL database and keep its credentials in Render's environment settings.

## Required Environment Variables

```text
NODE_ENV=production
DATABASE_URL=<PostgreSQL connection URL from your provider>
SESSION_SECRET=<at-least-32-random-characters>

# Optional, remove after initial administrator setup
# Identity is fixed to TRIDAVSUR Administrator / admin@tridavo.com
ADMIN_PASSWORD=<strong-random-password>
```

Generate a secret with `openssl rand -base64 32` and enter it directly in Render. Do not commit credentials. Production requires `DATABASE_URL` and a `SESSION_SECRET` of at least 32 characters. PostgreSQL TLS is enabled with provider-compatible settings by default. Use `PGSSLMODE=verify-full` where the provider certificate chain supports full verification.

## Database Initialization

At startup the app runs the additive schema in `database/schema.sql`. It creates missing tables and indexes but does not drop, truncate, or automatically import application data. Database provisioning and the one-time SQLite import are separate tasks; follow [MIGRATION_GUIDE.md](MIGRATION_GUIDE.md) before deploying against existing user data.

## Local Install and Run

```sh
npm install
cp .env.example .env
npm run build
npm start
```

Provide local PostgreSQL connection values through `DATABASE_URL` or the `PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER`, and `PGPASSWORD` variables. Do not place production credentials in the repository.

## Operations

- Take and test encrypted PostgreSQL backups; retain the original SQLite file until migration verification is complete.
- Confirm `/health`, sign in with existing accounts, and exercise both coach and athlete workflows after deployment.
- Use one shared PostgreSQL database for all service instances. Process-local rate limiting may need shared storage if horizontally scaling.
- Monitor database connection usage; `PGPOOL_MAX` controls the per-process pool size and defaults to 10.
- Rotate `SESSION_SECRET` if it is exposed; rotating it invalidates existing browser sessions.