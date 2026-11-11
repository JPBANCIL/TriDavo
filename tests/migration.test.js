const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const { migrate } = require('../database/import-legacy-sqlite');

function createLegacyFixture(directory) {
  const sourcePath = path.join(directory, 'legacy.db');
  const source = new Database(sourcePath);
  source.exec(`
    CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT, email TEXT, password_hash TEXT, role TEXT, created_at TEXT);
    CREATE TABLE coach_requests (id INTEGER PRIMARY KEY, athlete_id INTEGER, coach_id INTEGER, message TEXT, status TEXT, created_at TEXT);
    CREATE TABLE programs (id INTEGER PRIMARY KEY, name TEXT, sport TEXT, level TEXT, goal TEXT, start_date TEXT, end_date TEXT, training_days INTEGER, recovery_days INTEGER, athlete_id INTEGER, coach_id INTEGER, created_at TEXT);
    CREATE TABLE workouts (id INTEGER PRIMARY KEY, program_id INTEGER, athlete_id INTEGER, sport TEXT, workout_type TEXT, duration_minutes INTEGER, distance_km REAL, intensity TEXT, description TEXT, day_of_week TEXT, completed INTEGER, created_at TEXT, scheduled_date TEXT, notes TEXT, assignment_id INTEGER, template_workout_id INTEGER);
    CREATE TABLE program_assignments (id INTEGER PRIMARY KEY);
    CREATE TABLE program_templates (id INTEGER PRIMARY KEY);
    CREATE TABLE program_template_workouts (id INTEGER PRIMARY KEY);
  `);
  source.prepare('INSERT INTO users VALUES (?, ?, ?, ?, ?, ?)').run(1, 'Test Athlete', 'athlete@example.test', '$2a$10$synthetic-test-hash', 'athlete', '2026-01-01');
  source.prepare('INSERT INTO users VALUES (?, ?, ?, ?, ?, ?)').run(2, 'Test Coach', 'coach@example.test', '$2a$10$synthetic-test-hash', 'coach', '2026-01-01');
  source.prepare('INSERT INTO coach_requests VALUES (?, ?, ?, ?, ?, ?)').run(1, 1, 2, '', 'accepted', '2026-01-02');
  source.prepare('INSERT INTO programs VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(5, 'Synthetic Plan', 'Triathlon', 'Beginner', 'Build base', '2026-01-05', '2026-01-18', 5, 2, 1, 2, '2026-01-02');
  source.prepare('INSERT INTO workouts VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(9, 5, 1, 'Running', 'Easy run', 30, 0, 'Easy', '', 'Monday', 1, '2026-01-06', '2026-01-05', '', null, null);
  source.close();
  return sourcePath;
}

test('imports legacy records with backup and preserves workout completion', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tridavsur-import-test-'));
  try {
    const sourcePath = createLegacyFixture(directory);
    const destinationPath = path.join(directory, 'target.db');
    const backupPath = path.join(directory, 'target-backup.db');
    new Database(destinationPath).close();

    const result = await migrate({ sourcePath, destinationPath, backupPath });
    assert.equal(result.users, 2);
    assert.equal(result.programs, 1);
    assert.equal(result.assignments, 1);
    assert.equal(result.sessions, 1);
    assert.equal(result.completedWorkouts, 1);
    assert.ok(fs.existsSync(backupPath));

    const destination = new Database(destinationPath, { readonly: true });
    try {
      assert.equal(destination.prepare('SELECT COUNT(*) AS count FROM users').get().count, 2);
      assert.equal(destination.prepare('SELECT completed FROM assignment_sessions').get().completed, 1);
      assert.equal(destination.prepare('SELECT session_period FROM program_sessions').get().session_period, 'AM');
    } finally {
      destination.close();
    }

    await assert.rejects(() => migrate({ sourcePath, destinationPath }), /not empty/);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('refuses legacy records it cannot safely map', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tridavsur-import-unsupported-'));
  try {
    const sourcePath = createLegacyFixture(directory);
    const source = new Database(sourcePath);
    source.prepare('INSERT INTO program_assignments VALUES (1)').run();
    source.close();
    const destinationPath = path.join(directory, 'target.db');

    await assert.rejects(() => migrate({ sourcePath, destinationPath }), /cannot safely map/);
    assert.equal(fs.existsSync(destinationPath), false);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
