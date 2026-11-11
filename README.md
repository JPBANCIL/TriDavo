# TRIDAVSUR

TRIDAVSUR is a mobile-first training platform for coaches and athletes. Coaches manage athlete applications and program templates, assign independent schedule copies, and review progress. Athletes browse coaches, manage private plans, follow assigned schedules, record workout completion, and export a complete week as PNG.

## Features

- Coach and athlete registration, login, logout, and role-specific workspaces
- Persistent SQLite-backed sessions, rate-limited authentication, Helmet headers, same-origin JSON write checks, and server-side authorization
- Coach applications with accept, reject, status, and duplicate-pending protection
- Private athlete programs and coach-owned editable, duplicable templates
- Multi-week Monday-Sunday schedules with independent AM/PM sessions and per-session disciplines
- Transactional bulk assignment to accepted athletes, idempotent retries, independent workout snapshots, and completion tracking
- Coach dashboard summaries, athlete roster progress, and authorized athlete details
- Athlete dashboard, available coach directory, personal program library, and completion summaries
- Full-width, locally generated PNG export for one selected week
- SQLite audit history and validation tests
- Responsive navigation and day-by-day phone schedules, with a seven-day schedule layout on wider screens

## Technology

- Node.js 22.x and Express 4
- SQLite through `better-sqlite3`
- `express-session` with a persistent SQLite session store
- `bcryptjs`, Helmet, and `express-rate-limit`
- Vanilla HTML, CSS, and JavaScript
- Locally installed `html2canvas`
- Node.js built-in test runner

## Requirements

- Node.js 22.x and npm
- Fedora Linux or another system able to build/install `better-sqlite3`
- A persistent writable filesystem for the app database and session database

## Installation

```bash
npm install
cp .env.example .env
```

Set a unique secret in `.env` before deployment. Generate one with `openssl rand -base64 32`. In production, `SESSION_SECRET` is required and must be at least 32 characters. Keep `.env`, databases, backups, logs, and SQLite sidecars out of Git.

## Database setup and migration

On first start, the app creates the TRIDAVSUR tables in `DATABASE_PATH`. It does not erase existing tables or automatically import another database.

To import the inspected legacy TRIDAVO database into an empty TRIDAVSUR database:

```bash
node database/import-legacy-sqlite.js database/tridavo.db database/tridavsur.db
```

The importer opens the source read-only, checks the supported legacy schema, writes a backup of an existing destination before import, imports in one transaction, preserves bcrypt password hashes, coach relationships, programs, workout details, and completion flags, and refuses a non-empty target or unsupported records. Do not rerun it against the populated destination. The source database remains unchanged.

The completed local import in this workspace preserved 4 users, 4 coach applications, 3 programs, 3 independent assignments, and 2 completed workout records. The destination backup is ignored by Git.

## Run the app

```bash
npm start
```

The app runs at:

```text
http://localhost:3000
```

The application database defaults to `database/tridavsur.db`; the session database defaults to `database/sessions.db`. `DATABASE_PATH` and `SESSION_DATABASE_PATH` may be absolute paths or paths relative to the project root. Keep both files on persistent storage. The server closes both SQLite connections on SIGINT/SIGTERM.

For Render, mount a Persistent Disk at `/var/data` and set `DATABASE_PATH=/var/data/tridavsur.db`, `SESSION_DATABASE_PATH=/var/data/sessions.db`, `NODE_ENV=production`, and a strong `SESSION_SECRET`. See [DEPLOYMENT.md](DEPLOYMENT.md) for the service and backup checklist.

## Testing

```bash
npm test
npm run check
npm run build
npm audit --omit=dev
```

The API tests use unique temporary SQLite files and never reset project databases. The current suite covers authentication, application decisions, bulk assignment, snapshot behavior, per-athlete progress isolation, program management, data import safety, and private-program access.

## Project structure

- `server.js` – Express routes, auth, session storage, and static serving
- `database/database.js` – SQLite connection wrapper
- `database/schema.sql` – schema and data integrity indexes
- `database/import-legacy-sqlite.js` – guarded, backed-up legacy data importer
- `public/` – vanilla frontend, responsive styles, and app shell
- `tests/` – API workflow and migration tests
- `DEPLOYMENT.md` – persistent-storage and production deployment checklist

## Permissions

### Coach

- Manage only their own templates and application requests
- View only accepted athletes and their progress
- Assign only their own programs to accepted athletes
- Cannot change workout details already copied into athlete assignments

### Athlete

- Apply to coaches and see application status
- View their own assignments and personal programs
- Complete only their own assigned workout records
- Edit, duplicate, delete, and export their own personal plans
- Cannot see other athletes' private data or modify coach templates

## Schedule and assignment behavior

Templates have numbered weeks and up to one AM and one PM session per day. Empty slots are omitted from storage and shown as “No session”; rest periods are explicit sessions with discipline `Rest`. Coaches assign from a saved template through the selection and confirmation flow. Each assignment gets separate workout rows; later template edits do not rewrite those rows.

PNG export uses the saved schedule for the selected week and renders a separate 1400px-wide export layout, independent of the visible phone layout.

## Logging and audit

Important account, application, program, assignment, and workout-completion actions are written to `audit_logs`. Operational errors are written to the server console without request bodies or credentials. File-based structured logging and automatic log rotation are not implemented yet.

## Security and deployment limits

- Cookie writes require JSON and reject cross-origin `Origin`/Fetch Metadata values; production must use HTTPS and a strong secret.
- Deploy only to a host with a persistent, backed-up writable filesystem. Vercel's ephemeral function filesystem is not a supported SQLite deployment target. A managed database deployment would require a separately implemented and tested database adapter.
- Configure HTTPS, least-privilege filesystem access, automated encrypted database backups, monitoring, restore drills, and log retention before public launch.
- Rate limiting is process-local; use shared rate-limit storage if running multiple server instances.
- The app has not had an external penetration test or physical-device test. Browser viewport checks were simulated at the sizes listed in the delivery report.

## GitHub safety

`*.db`, `*.db-*`, `.env`, logs, and backup files are ignored. Review `git status --short` before pushing. If a secret was ever committed, rotate it; deleting it from the latest revision does not remove it from Git history.
