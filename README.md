# TRIDAVSUR

TRIDAVSUR is a mobile-first training platform for coaches and athletes. It supports coach registration, athlete applications, training program creation, assignment to accepted athletes, and athlete workout completion tracking.

## Features

- Registration and login for coach and athlete accounts
- Secure sessions using express-session and SQLite-backed storage
- Coach applications with accept/reject flow
- Program creation with week and session data
- Program assignment to accepted athletes
- Independent assignment sessions for each athlete
- Workout completion tracking and progress summary
- Minimal responsive dashboard UI

## Requirements

- Node.js 22.x
- Fedora Linux (or any Linux/macOS environment with Node.js)

## Installation

```bash
npm install
cp .env.example .env
```

Update .env with a real `SESSION_SECRET` before starting the app.

## Run the app

```bash
npm start
```

The app runs at:

```text
http://localhost:3000
```

## Testing

```bash
npm test
```

## Project structure

- `server.js` – Express server and route definitions
- `database/database.js` – SQLite connection wrapper
- `database/schema.sql` – database schema
- `public/` – static frontend assets
- `tests/` – Node.js test suite

## Permissions

### Coach

- View athlete applications to their program
- Accept or reject athlete applications
- Create programs
- Assign programs to accepted athletes

### Athlete

- Register and log in
- Apply to coaches
- View assigned programs
- Mark assigned sessions complete
- View progress for their records

## Notes

This version focuses on the essential TRIDAVSUR workflows required for a functioning app on a mobile-first stack. It keeps the implementation simple, secure, and testable.
