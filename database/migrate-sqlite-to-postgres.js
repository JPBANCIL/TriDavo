const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const database = require('./database');

const DEFAULT_SOURCE = path.join(__dirname, 'tridavsur.db');
const TABLES = [
  'users',
  'coach_applications',
  'programs',
  'program_weeks',
  'program_sessions',
  'program_assignments',
  'assignment_sessions',
  'audit_logs',
];
const EXPECTED_COLUMNS = {
  users: ['id', 'full_name', 'email', 'password_hash', 'role', 'created_at', 'updated_at'],
  coach_applications: ['id', 'coach_id', 'athlete_id', 'message', 'status', 'created_at', 'updated_at'],
  programs: ['id', 'owner_user_id', 'coach_id', 'athlete_id', 'name', 'sport', 'goal', 'description', 'duration_weeks', 'start_date', 'created_at', 'updated_at'],
  program_weeks: ['id', 'program_id', 'week_number', 'created_at'],
  program_sessions: ['id', 'program_id', 'week_id', 'day_of_week', 'session_period', 'title', 'sport', 'description', 'duration_minutes', 'distance_km', 'intensity', 'notes', 'created_at', 'updated_at'],
  program_assignments: ['id', 'program_id', 'coach_id', 'athlete_id', 'status', 'assigned_at', 'created_at', 'updated_at'],
  assignment_sessions: ['id', 'assignment_id', 'source_session_id', 'week_number', 'day_of_week', 'session_period', 'title', 'sport', 'description', 'duration_minutes', 'distance_km', 'intensity', 'notes', 'completed', 'completed_at', 'athlete_completion_notes', 'created_at', 'updated_at'],
  audit_logs: ['id', 'actor_user_id', 'action', 'resource_type', 'resource_id', 'outcome', 'metadata', 'created_at'],
};

function quoteIdentifier(identifier) {
  if (!/^[a-z_]+$/.test(identifier)) throw new Error('Unsupported database identifier.');
  return `"${identifier}"`;
}

function readTableColumns(source, table) {
  return source.prepare(`PRAGMA table_info(${quoteIdentifier(table)})`).all().map((column) => column.name);
}

function toPostgresValue(table, column, value) {
  if (table === 'assignment_sessions' && column === 'completed') return Boolean(value);
  return value;
}

async function migrate({ sourcePath = DEFAULT_SOURCE } = {}) {
  const resolvedSource = path.resolve(sourcePath);
  if (!fs.existsSync(resolvedSource)) throw new Error('SQLite source database does not exist.');

  const source = new DatabaseSync(resolvedSource, { readOnly: true });
  try {
    const tableSet = new Set(source.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => row.name));
    const missingTables = TABLES.filter((table) => !tableSet.has(table));
    if (missingTables.length) throw new Error(`SQLite source is missing required tables: ${missingTables.join(', ')}.`);

    const sourceCounts = Object.fromEntries(TABLES.map((table) => [
      table,
      Number(source.prepare(`SELECT COUNT(*) AS count FROM ${quoteIdentifier(table)}`).get().count),
    ]));
    const sourceColumns = Object.fromEntries(TABLES.map((table) => [table, readTableColumns(source, table)]));
    for (const table of TABLES) {
      const actual = new Set(sourceColumns[table]);
      const expected = new Set(EXPECTED_COLUMNS[table]);
      if (actual.size !== expected.size || [...expected].some((column) => !actual.has(column))) {
        throw new Error(`SQLite source table ${table} does not match the supported schema. No data was imported.`);
      }
    }

    await database.initialize();
    return await database.transaction(async () => {
      for (const table of TABLES) {
        const existing = await database.get(`SELECT COUNT(*) AS count FROM ${quoteIdentifier(table)}`);
        if (Number(existing.count) !== 0) {
          throw new Error(`PostgreSQL table ${table} is not empty. Import stopped without changing application data.`);
        }
      }

      for (const table of TABLES) {
        const columns = sourceColumns[table];
        const columnSql = columns.map(quoteIdentifier).join(', ');
        const placeholders = columns.map((_, index) => `$${index + 1}`).join(', ');
        const insertSql = `INSERT INTO ${quoteIdentifier(table)} (${columnSql}) VALUES (${placeholders})`;
        for (const row of source.prepare(`SELECT * FROM ${quoteIdentifier(table)} ORDER BY id`).iterate()) {
          const values = columns.map((column) => toPostgresValue(table, column, row[column]));
          await database.run(insertSql, values);
        }
      }

      for (const table of TABLES) {
        await database.run(`
          SELECT setval(
            pg_get_serial_sequence($1, 'id'),
            COALESCE(MAX(id), 1),
            COUNT(*) > 0
          ) FROM ${quoteIdentifier(table)}
        `, [table]);
      }

      const targetCounts = {};
      for (const table of TABLES) {
        const target = await database.get(`SELECT COUNT(*) AS count FROM ${quoteIdentifier(table)}`);
        targetCounts[table] = Number(target.count);
        if (targetCounts[table] !== sourceCounts[table]) {
          throw new Error(`Row count verification failed for ${table}. Import rolled back.`);
        }
      }

      return { counts: sourceCounts };
    });
  } finally {
    source.close();
  }
}

if (require.main === module) {
  migrate({ sourcePath: process.argv[2] || DEFAULT_SOURCE })
    .then(({ counts }) => {
      console.log(`SQLite import complete and verified: ${TABLES.map((table) => `${table}=${counts[table]}`).join(', ')}.`);
    })
    .catch(() => {
      console.error('SQLite import stopped safely. Check source schema, target emptiness, and PostgreSQL connectivity; no row values were logged.');
      process.exitCode = 1;
    });
}

module.exports = { migrate, TABLES, EXPECTED_COLUMNS, toPostgresValue };