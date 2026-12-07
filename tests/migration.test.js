const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { newDb, DataType } = require('pg-mem');
const database = require('../database/database');
const { migrate, TABLES, toPostgresValue } = require('../database/migrate-sqlite-to-postgres');

function createFixture(directory, { duplicateEmail = false } = {}) {
  const sourcePath = path.join(directory, 'tridavsur.db');
  const source = new DatabaseSync(sourcePath);
  source.exec(`
    CREATE TABLE users (id INTEGER PRIMARY KEY, full_name TEXT NOT NULL, email TEXT NOT NULL, password_hash TEXT NOT NULL, role TEXT NOT NULL, created_at TEXT, updated_at TEXT);
    CREATE TABLE coach_applications (id INTEGER PRIMARY KEY, coach_id INTEGER, athlete_id INTEGER, message TEXT, status TEXT, created_at TEXT, updated_at TEXT);
    CREATE TABLE programs (id INTEGER PRIMARY KEY, owner_user_id INTEGER, coach_id INTEGER, athlete_id INTEGER, name TEXT, sport TEXT, goal TEXT, description TEXT, duration_weeks INTEGER, start_date TEXT, created_at TEXT, updated_at TEXT);
    CREATE TABLE program_weeks (id INTEGER PRIMARY KEY, program_id INTEGER, week_number INTEGER, created_at TEXT);
    CREATE TABLE program_sessions (id INTEGER PRIMARY KEY, program_id INTEGER, week_id INTEGER, day_of_week TEXT, session_period TEXT, title TEXT, sport TEXT, description TEXT, duration_minutes INTEGER, distance_km REAL, intensity TEXT, notes TEXT, created_at TEXT, updated_at TEXT);
    CREATE TABLE program_assignments (id INTEGER PRIMARY KEY, program_id INTEGER, coach_id INTEGER, athlete_id INTEGER, status TEXT, assigned_at TEXT, created_at TEXT, updated_at TEXT);
    CREATE TABLE assignment_sessions (id INTEGER PRIMARY KEY, assignment_id INTEGER, source_session_id INTEGER, week_number INTEGER, day_of_week TEXT, session_period TEXT, title TEXT, sport TEXT, description TEXT, duration_minutes INTEGER, distance_km REAL, intensity TEXT, notes TEXT, completed INTEGER, completed_at TEXT, athlete_completion_notes TEXT, created_at TEXT, updated_at TEXT);
    CREATE TABLE audit_logs (id INTEGER PRIMARY KEY, actor_user_id INTEGER, action TEXT, resource_type TEXT, resource_id INTEGER, outcome TEXT, metadata TEXT, created_at TEXT);
  `);
  const timestamp = '2026-01-01 10:00:00';
  const insert = (table, sql, values) => source.prepare(sql).run(...values);
  insert('users', 'INSERT INTO users VALUES (?, ?, ?, ?, ?, ?, ?)', [1, 'Test Coach', 'coach@example.test', '$2a$10$preserve-this-hash', 'coach', timestamp, timestamp]);
  insert('users', 'INSERT INTO users VALUES (?, ?, ?, ?, ?, ?, ?)', [2, 'Test Athlete', duplicateEmail ? 'coach@example.test' : 'athlete@example.test', '$2a$10$athlete-hash', 'athlete', timestamp, timestamp]);
  insert('coach_applications', 'INSERT INTO coach_applications VALUES (?, ?, ?, ?, ?, ?, ?)', [4, 1, 2, 'Please coach me', 'accepted', timestamp, timestamp]);
  insert('programs', 'INSERT INTO programs VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [5, 1, 1, null, 'Synthetic Plan', 'Triathlon', 'Build base', '', 1, '2026-01-05', timestamp, timestamp]);
  insert('program_weeks', 'INSERT INTO program_weeks VALUES (?, ?, ?, ?)', [6, 5, 1, timestamp]);
  insert('program_sessions', 'INSERT INTO program_sessions VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [7, 5, 6, 'Monday', 'AM', 'Easy run', 'Running', '', 30, 0, 'Easy', '', timestamp, timestamp]);
  insert('program_assignments', 'INSERT INTO program_assignments VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [8, 5, 1, 2, 'active', timestamp, timestamp, timestamp]);
  insert('assignment_sessions', 'INSERT INTO assignment_sessions VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [9, 8, 7, 1, 'Monday', 'AM', 'Easy run', 'Running', '', 30, 0, 'Easy', '', 1, timestamp, 'Done; preserve note', timestamp, timestamp]);
  insert('audit_logs', 'INSERT INTO audit_logs VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [10, 2, 'workout_completed', 'assignment_session', 9, 'success', '{"note":"preserved"}', timestamp]);
  source.close();
  return sourcePath;
}

function configurePostgres(queryLog = []) {
  const memory = newDb();
  memory.public.registerFunction({ name: 'pg_get_serial_sequence', args: [DataType.text, DataType.text], returns: DataType.text, implementation: () => 'test_sequence' });
  memory.public.registerFunction({ name: 'setval', args: [DataType.text, DataType.integer, DataType.bool], returns: DataType.integer, implementation: (_sequence, value) => value });
  const { Pool } = memory.adapters.createPg();
  const pool = new Pool();
  database.replacePool({
    query: (...args) => {
      queryLog.push({ client: 'pool', sql: args[0] });
      return pool.query(...args);
    },
    connect: async () => {
      const client = await pool.connect();
      return {
        query: (...args) => {
          queryLog.push({ client: 'transaction', sql: args[0] });
          return client.query(...args);
        },
        release: () => client.release(),
      };
    },
    end: () => pool.end(),
  });
}

test('imports all eight tables, preserves IDs and private records, verifies counts, and refuses duplicate import', async () => {
  const queryLog = [];
  configurePostgres(queryLog);
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tridavsur-postgres-import-'));
  try {
    const sourcePath = createFixture(directory);
    const result = await migrate({ sourcePath });
    assert.deepEqual(Object.keys(result.counts), TABLES);
    assert.deepEqual(Object.values(result.counts), [2, 1, 1, 1, 1, 1, 1, 1]);
    assert.equal(toPostgresValue('assignment_sessions', 'completed', 1), true);
    const tableCountQueries = queryLog.filter(({ sql }) => /SELECT COUNT\(\*\) AS count FROM/i.test(sql));
    assert.equal(tableCountQueries.length, TABLES.length * 2);
    assert.ok(tableCountQueries.every(({ client }) => client === 'transaction'));

    const user = await database.get('SELECT id, password_hash FROM users WHERE id = ?', [1]);
    const workout = await database.get('SELECT id, completed, athlete_completion_notes FROM assignment_sessions WHERE id = ?', [9]);
    const audit = await database.get('SELECT id, metadata FROM audit_logs WHERE id = ?', [10]);
    assert.equal(user.password_hash, '$2a$10$preserve-this-hash');
    assert.equal(workout.completed, true);
    assert.equal(workout.athlete_completion_notes, 'Done; preserve note');
    assert.equal(audit.metadata, '{"note":"preserved"}');

    const source = new DatabaseSync(sourcePath, { readOnly: true });
    assert.equal(source.prepare('SELECT COUNT(*) AS count FROM users').get().count, 2);
    source.close();
    await assert.rejects(() => migrate({ sourcePath }), /not empty/);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
    await database.close();
  }
});

test('administrator migration is additive and legacy migration is not startup-applied', () => {
  const migrationSql = fs.readFileSync(path.join(__dirname, '..', 'database', 'migrations', '002_admin_module.sql'), 'utf8');
  const legacySql = fs.readFileSync(path.join(__dirname, '..', 'database', 'migrations', '001_add_shared_workout_links.sql'), 'utf8');
  const schemaSql = fs.readFileSync(path.join(__dirname, '..', 'database', 'schema.sql'), 'utf8');

  assert.match(migrationSql, /ADD COLUMN IF NOT EXISTS account_status/);
  assert.match(migrationSql, /CREATE TABLE IF NOT EXISTS sports/);
  assert.match(migrationSql, /ON CONFLICT DO NOTHING/);
  assert.match(migrationSql, /ADD COLUMN IF NOT EXISTS user_id/);
  assert.doesNotMatch(migrationSql, /DROP TABLE|TRUNCATE|DELETE FROM users|DROP COLUMN/);
  assert.doesNotMatch(schemaSql, /migrations\/001|migrations\/002/);
  assert.match(legacySql, /ALTER TABLE workouts/);
  assert.doesNotMatch(schemaSql, /ALTER TABLE workouts/);
});

test('get and all use the active transaction client by default', async () => {
  const requests = [];
  database.replacePool({
    query: async (sql) => {
      requests.push(`pool:${sql}`);
      return { rows: [{ source: 'pool' }] };
    },
    connect: async () => ({
      query: async (sql) => {
        requests.push(`transaction:${sql}`);
        return { rows: [{ source: 'transaction' }] };
      },
      release() {},
    }),
    end: async () => {},
  });

  await database.transaction(async () => {
    assert.equal((await database.get('SELECT one row')).source, 'transaction');
    assert.equal((await database.all('SELECT multiple rows'))[0].source, 'transaction');
  });

  assert.deepEqual(requests, [
    'transaction:BEGIN',
    'transaction:SELECT one row',
    'transaction:SELECT multiple rows',
    'transaction:COMMIT',
  ]);
  await database.close();
});

test('migration transactions issue rollback on the same client after an insert failure', async () => {
  const statements = [];
  database.replacePool({
    connect: async () => ({
      query: async (sql) => {
        statements.push(sql);
        if (sql === 'FAIL MIGRATION') throw new Error('simulated migration failure');
        return { rows: [] };
      },
      release() {},
    }),
    end: async () => {},
  });
  await assert.rejects(() => database.transaction(async () => database.run('FAIL MIGRATION')), /simulated migration failure/);
  assert.deepEqual(statements, ['BEGIN', 'FAIL MIGRATION', 'ROLLBACK']);
  await database.close();
});
