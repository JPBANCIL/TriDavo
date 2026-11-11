# Render Deployment

TRIDAVSUR keeps both application data and sessions in SQLite. This guide uses a Render Web Service with a Persistent Disk mounted at `/var/data`. Do not switch to PostgreSQL or use an ephemeral filesystem for these files.

## Render service

Create a Web Service from this repository with:

- Runtime: Node
- Build command: `npm install && npm run build`
- Start command: `npm start`
- Health check path: `/health`
- Node version: 22.x
- Persistent Disk mount path: `/var/data`

Attach the disk to the service before its first production start. Render supplies `PORT`; do not hardcode a port in the service environment. The server binds to `0.0.0.0` and uses that value.

## Required environment variables

Set these in the Render service environment:

```text
NODE_ENV=production
DATABASE_PATH=/var/data/tridavsur.db
SESSION_DATABASE_PATH=/var/data/sessions.db
SESSION_SECRET=<at-least-32-random-characters>
```

Generate the secret with `openssl rand -base64 32` and enter it directly in Render. Do not commit it. The app exits during production startup if the secret is missing/too short or either DB path is missing, relative, or points inside `public/`.

## Database behavior

Local defaults remain `database/tridavsur.db` and `database/sessions.db`, resolved from the project directory regardless of the launch working directory. Render paths above are both absolute and are passed to their respective SQLite connections.

The app creates parent directories before opening the files, sets owner-only permissions on newly opened database files, enables WAL and a busy timeout for both databases, and enables foreign keys for the application database. WAL/SHM files stay beside each configured database on `/var/data`.

Startup uses the existing additive schema (`CREATE TABLE/INDEX IF NOT EXISTS`). It does not drop tables, delete records, copy a bundled database over the disk, or run the legacy PostgreSQL migration. Existing populated SQLite files are opened in place.

Before a code/schema change, take an off-host backup using SQLite's online backup API or stop the service and copy/checkpoint the database safely. Never copy only one of a live database's WAL sidecars. Test restoring both the app DB and session DB.

## Install and run locally

```sh
npm install
npm run build
npm start
```

Locally, the app is available at `http://localhost:3000` by default. `.env.example` documents the local paths. For Render, use the configured persistent-disk paths above.

## Operational limits

- Run a single Render instance for a SQLite disk. Multi-instance scaling and shared rate-limit storage are not supported.
- Render Persistent Disks are tied to one service instance and may affect deploy/zero-downtime behavior. Verify current Render disk limits and recovery behavior in the Render dashboard before launch.
- Keep encrypted backups outside the attached disk, use HTTPS, restrict disk access, monitor the service, and rotate secrets if exposed.
- File-based log rotation, external metrics, and physical-device testing are not implemented.
