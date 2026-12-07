# SQLite to PostgreSQL Migration

This application uses PostgreSQL for application data and express-session storage. The migration utility is separate from application startup and is never run automatically. It reads `database/tridavsur.db` in read-only mode and does not alter or delete that file.

## Prerequisites

- Node.js 22.x and npm
- A PostgreSQL database with permission to create tables, indexes, and identity sequences
- A current, restorable backup of the SQLite database
- A PostgreSQL connection available through `DATABASE_URL`, or local `PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER`, and `PGPASSWORD` variables

Install dependencies and run the test suite before migration:

```sh
npm install
npm run check
npm test
npm run build
```

Set `DATABASE_URL` in the environment or configure the local `PG*` variables. Do not put database credentials in source files or commit `.env`.

## Schema Setup

Starting the application initializes the PostgreSQL schema using `database/schema.sql`. The migration utility also initializes this schema before importing. It preserves the eight application tables, their IDs, foreign keys, defaults, checks, unique constraints, indexes, and case-insensitive email uniqueness. Sessions are stored in the additional PostgreSQL `sessions` table.

The target must be empty in all eight application tables. The importer refuses a populated target so it cannot merge or overwrite records.

For existing PostgreSQL databases, apply the additive administrator migration separately after a restorable backup:

```sh
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f database/migrations/002_admin_module.sql
```

The migration adds the `admin` role, account status, sports catalog, session ownership, and audit indexes. It does not delete application records.

## Run the Data Import

Stop application writes while importing, then run the utility explicitly:

```sh
node database/migrate-sqlite-to-postgres.js
```

To read a different SQLite file, pass its path:

```sh
node database/migrate-sqlite-to-postgres.js /absolute/path/to/tridavsur.db
```

The default source is `database/tridavsur.db`. The importer opens it read-only, imports in dependency order inside one PostgreSQL transaction, retains original IDs and password hashes, converts completion flags to booleans, resets identity sequences, and verifies all eight row counts. Any failure rolls back the transaction. Logs include table counts only, never user records or password hashes. Do not run this against a non-empty PostgreSQL target.

The existing SQLite application database is not modified. SQLite sessions are not part of the eight-table data import; users should sign in again after cutover. New sessions persist in PostgreSQL across service restarts.

## Verify Preserved Data

Compare the successful import's per-table counts with read-only SQLite counts from the source. The importer checks those counts against PostgreSQL before committing and prints only counts. Also verify in PostgreSQL that:

- Users can sign in with their existing passwords, confirming hashes were retained.
- Coach applications, program weeks/sessions, assignments, assignment sessions, and audit-log counts match the import output.
- Existing completed workouts remain completed and athlete completion notes are present.
- New IDs are generated above imported IDs when creating test records.
- Registration, application decisions, athlete roster, program editing/assignment, dashboards, completion updates, and logout work through the API.

Run the application against PostgreSQL after importing and verify `/health`. Keep the original SQLite file and its backup until the new deployment and data checks are accepted; do not delete or overwrite them as part of this migration.

## Render Deployment

Create a Render Web Service from the repository:

- Build command: `npm install && npm run build`
- Start command: `npm start`
- Health check path: `/health`
- Node version: `22.x`
- No Persistent Disk is required for application or session data.

Attach or provision an external PostgreSQL database and set these Render environment variables:

```text
NODE_ENV=production
DATABASE_URL=<Render PostgreSQL connection URL>
SESSION_SECRET=<at-least-32-random-characters>
```

Generate the session secret with `openssl rand -base64 32` and enter it directly in Render. Do not commit credentials. Production enables provider-compatible TLS by default. `PGSSLMODE=verify-full` enables certificate verification; `PGSSLMODE=disable` is intended only for local development.

After setting variables, deploy and check `/health`, log in with an existing account, verify representative athlete and coach workflows, and confirm the PostgreSQL row counts. Re-login after cutover because legacy SQLite session rows are intentionally not migrated.
