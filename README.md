# TRIDAVSUR

TRIDAVSUR is a mobile-first training platform for coaches and athletes. Coaches manage athlete applications and program templates, assign independent schedule copies, and review progress. Athletes browse coaches, manage private plans, follow assigned schedules, record workout completion, and export a complete week as PNG.

## Features

- Coach, athlete, and administrator registration/login model with role-specific workspaces
- Administrator dashboard, user and sport management, coach application decisions, and read-only audit logs
- Persistent PostgreSQL-backed sessions, rate-limited authentication, Helmet headers, same-origin JSON write checks, and server-side authorization
- Coach applications with accept, reject, status, and duplicate-pending protection
- Private athlete programs and coach-owned editable, duplicable templates
- Multi-week Monday-Sunday schedules with independent AM/PM sessions and per-session disciplines
- Transactional bulk assignment to accepted athletes, idempotent retries, independent workout snapshots, and completion tracking
- Coach dashboard summaries, athlete roster progress, and authorized athlete details
- Athlete dashboard, available coach directory, personal program library, and completion summaries
- Full-width, locally generated PNG export for one selected week
- PostgreSQL audit history and validation tests
- Responsive navigation and day-by-day phone schedules, with a seven-day schedule layout on wider screens

## Technology

- Node.js 22.x and Express 4
- PostgreSQL through `pg` connection pooling
- `express-session` with PostgreSQL-backed session storage
- `bcryptjs`, Helmet, and `express-rate-limit`
- Vanilla HTML, CSS, and JavaScript
- Locally installed `html2canvas`
- Node.js built-in test runner

## Requirements

- Node.js 22.x and npm
- A PostgreSQL database

## Installation

```bash
npm install
cp .env.example .env
```

Set `DATABASE_URL` for PostgreSQL and a unique `SESSION_SECRET` in `.env`. Generate the secret with `openssl rand -base64 32`; production requires at least 32 characters. For local PostgreSQL without a URL, configure the `PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER`, and `PGPASSWORD` variables. Keep `.env` and credentials out of Git.

## Administrator setup

The application supports a third `admin` role through the existing users table and session system. Public registration accepts only coach and athlete roles. Create the initial administrator once with environment variables:

```text
ADMIN_PASSWORD=<strong random password>
```

The bootstrap identity is fixed to `TRIDAVSUR Administrator` and `admin@tridavo.com`. Do not configure separate name or email variables.

Set all three variables, start the application, then remove or disable them. The startup process validates the values, hashes the password with bcrypt, refuses to reuse a different account email, and records account creation in the audit log. It never logs or stores the plaintext password. Existing administrators may sign in through the **Administrator login** option.

## Database setup and migration

On first start, the app creates the PostgreSQL tables defined in `database/schema.sql`. It does not import data automatically. To explicitly migrate the current eight-table SQLite database, follow [MIGRATION_GUIDE.md](MIGRATION_GUIDE.md); the tool reads `database/tridavsur.db` read-only and refuses a populated PostgreSQL target.

## Run the app

```bash
npm start
```

The app runs at:

```text
http://localhost:3000
```

The app uses `DATABASE_URL` when supplied. For local development without a URL, it uses PostgreSQL connection settings from `PG*` environment variables and defaults to `127.0.0.1:5432` and database `tridavsur`. The server closes the PostgreSQL pool on SIGINT/SIGTERM.

For Render, set `NODE_ENV=production`, `DATABASE_URL`, and a strong `SESSION_SECRET`. See [DEPLOYMENT.md](DEPLOYMENT.md) and [MIGRATION_GUIDE.md](MIGRATION_GUIDE.md).

## Testing

```bash
npm test
npm run check
npm run build
npm audit --omit=dev
```

The API tests use an in-memory PostgreSQL adapter and never connect to or reset project databases. The suite covers authentication, session persistence, application decisions, bulk assignment, snapshot behavior, per-athlete progress isolation, program management, import safety, and private-program access.

## Project structure

- `server.js` – Express routes, auth, session storage, and static serving
- `database/database.js` – pooled PostgreSQL connection and transaction wrapper
- `database/schema.sql` – schema and data integrity indexes
- `database/session-store.js` – PostgreSQL session store
- `database/migrate-sqlite-to-postgres.js` – explicit, guarded SQLite importer
- `public/` – vanilla frontend, responsive styles, and app shell
- `database/migrations/002_admin_module.sql` – idempotent administrator role/status/sports migration
- `tests/` – API workflow and migration tests
- `DEPLOYMENT.md` – Render and production deployment checklist
- `MIGRATION_GUIDE.md` – SQLite data migration and verification steps

## Permissions

### Coach

- Manage only their own templates and application requests
- View only accepted athletes and their progress
- Assign only their own programs to accepted athletes
- Cannot change workout details already copied into athlete assignments

### Administrator

- View platform and account statistics
- Search, edit, suspend, reactivate, and safely delete coach and athlete accounts
- Manage active/inactive sports without deleting historical references
- Approve or reject coach applications
- View read-only audit logs and update their own administrator profile
- Cannot suspend or delete their own account through normal administrator routes

### Athlete

- Apply to coaches and see application status
- View their own assignments and personal programs
- Complete only their own assigned workout records
- Edit, duplicate, delete, and export their own personal plans
- Cannot see other athletes' private data or modify coach templates

## Administrator API routes

All administrator routes require an authenticated session with the `admin` role:

- `GET /api/admin/dashboard`
- `GET /api/admin/users` and `GET|PUT|DELETE /api/admin/users/:id`
- `PATCH /api/admin/users/:id/status`
- `GET|POST /api/admin/sports`, `PUT|PATCH|DELETE /api/admin/sports/:id`
- `GET /api/admin/applications` and `PUT /api/admin/applications/:id`
- `GET /api/admin/audit`
- `GET|PUT /api/admin/profile`

Public coach and athlete APIs continue to use the existing `/api/auth/*`, `/api/programs/*`, and coach/athlete workflow routes.

## Schedule and assignment behavior

Templates have numbered weeks and up to one AM and one PM session per day. Empty slots are omitted from storage and shown as “No session”; rest periods are explicit sessions with discipline `Rest`. Coaches assign from a saved template through the selection and confirmation flow. Each assignment gets separate workout rows; later template edits do not rewrite those rows.

PNG export uses the saved schedule for the selected week and renders a separate 1400px-wide export layout, independent of the visible phone layout.

## Logging and audit

Important account, application, program, assignment, and workout-completion actions are written to `audit_logs`. Operational errors are written to the server console without request bodies or credentials. File-based structured logging and automatic log rotation are not implemented yet.

## Security and deployment limits

- Cookie writes require JSON and reject cross-origin `Origin`/Fetch Metadata values; production must use HTTPS and a strong secret.
- Use a managed PostgreSQL provider, enforce TLS, restrict database access, and maintain encrypted backups and restore drills.
- Configure HTTPS, least-privilege filesystem access, automated encrypted database backups, monitoring, restore drills, and log retention before public launch.
- Rate limiting is process-local; use shared rate-limit storage if running multiple server instances.
- The app has not had an external penetration test or physical-device test. Browser viewport checks were simulated at the sizes listed in the delivery report.

## GitHub safety

`*.db`, `*.db-*`, `.env`, logs, and backup files are ignored. Review `git status --short` before pushing. If a secret was ever committed, rotate it; deleting it from the latest revision does not remove it from Git history.
