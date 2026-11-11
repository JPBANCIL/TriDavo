const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

const ROOT = path.join(__dirname, '..');
const DEFAULT_SOURCE = path.join(__dirname, 'tridavo.db');
const DEFAULT_DESTINATION = path.join(__dirname, 'tridavsur.db');
const PROGRAM_SPORTS = new Set(['Swimming', 'Cycling', 'Running', 'Triathlon', 'Duathlon', 'Aquathlon']);
const SESSION_SPORTS = new Set([...PROGRAM_SPORTS, 'Strength', 'Recovery', 'Rest']);
const DAY_NAMES = new Set(['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']);
const REQUIRED_TABLES = [
  'users', 'coach_requests', 'programs', 'workouts', 'program_assignments',
  'program_templates', 'program_template_workouts',
];

function dateOnly(value, label) {
  const date = new Date(value);
  if (!value || Number.isNaN(date.getTime())) throw new Error(`Invalid ${label} in legacy data.`);
  return date.toISOString().slice(0, 10);
}

function durationInWeeks(startDate, endDate) {
  const days = Math.floor((Date.parse(`${endDate}T00:00:00Z`) - Date.parse(`${startDate}T00:00:00Z`)) / 86400000) + 1;
  const weeks = Math.ceil(days / 7);
  if (!Number.isInteger(weeks) || weeks < 1 || weeks > 52) throw new Error('Legacy program duration is outside the supported 1-52 week range.');
  return weeks;
}

function legacyWeeks(program, workouts) {
  const start = Date.parse(`${program.start_date}T00:00:00Z`);
  const durationWeeks = durationInWeeks(program.start_date, program.end_date);
  const grouped = new Map();
  const normalized = workouts.map((workout) => {
    if (!DAY_NAMES.has(workout.day_of_week)) throw new Error(`Unsupported weekday in legacy workout ${workout.id}.`);
    if (!SESSION_SPORTS.has(workout.sport)) throw new Error(`Unsupported discipline in legacy workout ${workout.id}.`);
    const scheduledDate = workout.scheduled_date ? dateOnly(workout.scheduled_date, 'workout date') : null;
    const weekNumber = scheduledDate
      ? Math.min(durationWeeks, Math.max(1, Math.floor((Date.parse(`${scheduledDate}T00:00:00Z`) - start) / 604800000) + 1))
      : 1;
    const normalizedWorkout = { ...workout, week_number: weekNumber };
    const key = `${weekNumber}:${workout.day_of_week}`;
    const dayWorkouts = grouped.get(key) || [];
    dayWorkouts.push(normalizedWorkout);
    grouped.set(key, dayWorkouts);
    return normalizedWorkout;
  });

  for (const [key, entries] of grouped) {
    if (entries.length > 2) throw new Error(`More than two legacy workouts share schedule slot ${key}.`);
    entries.sort((left, right) => String(left.created_at).localeCompare(String(right.created_at)) || left.id - right.id);
    entries.forEach((entry, index) => { entry.session_period = index === 0 ? 'AM' : 'PM'; });
  }
  return { durationWeeks, workouts: normalized };
}

function requiredTableNames(db) {
  return new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => row.name));
}

function preflightSource(source) {
  const tables = requiredTableNames(source);
  const missing = REQUIRED_TABLES.filter((table) => !tables.has(table));
  if (missing.length) throw new Error(`Legacy database is missing required tables: ${missing.join(', ')}.`);

  const unsupportedTables = ['program_assignments', 'program_templates', 'program_template_workouts'];
  for (const table of unsupportedTables) {
    if (source.prepare(`SELECT COUNT(*) AS count FROM "${table}"`).get().count) {
      throw new Error(`Legacy table ${table} contains records this importer cannot safely map. No data was changed.`);
    }
  }

  const users = source.prepare('SELECT id, name, email, password_hash, role, created_at FROM users ORDER BY id').all();
  const userById = new Map(users.map((user) => [user.id, user]));
  const emails = new Set();
  for (const user of users) {
    const email = String(user.email || '').trim().toLowerCase();
    if (!email || emails.has(email)) throw new Error('Legacy user emails are empty or duplicated after normalization.');
    if (!['coach', 'athlete'].includes(user.role)) throw new Error(`Unsupported legacy user role for account ${user.id}.`);
    if (!/^\$2[aby]\$\d\d\$/.test(user.password_hash || '')) throw new Error(`Unsupported password hash for account ${user.id}; no password was changed.`);
    emails.add(email);
  }

  const requests = source.prepare('SELECT id, athlete_id, coach_id, message, status, created_at FROM coach_requests ORDER BY id').all();
  const pendingPairs = new Set();
  for (const request of requests) {
    if (!userById.has(request.athlete_id) || userById.get(request.athlete_id).role !== 'athlete') throw new Error(`Invalid athlete on legacy coach request ${request.id}.`);
    if (!userById.has(request.coach_id) || userById.get(request.coach_id).role !== 'coach') throw new Error(`Invalid coach on legacy coach request ${request.id}.`);
    if (!['pending', 'accepted', 'rejected'].includes(request.status)) throw new Error(`Unsupported status on legacy coach request ${request.id}.`);
    const key = `${request.coach_id}:${request.athlete_id}`;
    if (request.status === 'pending' && pendingPairs.has(key)) throw new Error('Legacy data contains duplicate pending coach requests.');
    if (request.status === 'pending') pendingPairs.add(key);
  }

  const programs = source.prepare('SELECT id, name, sport, level, goal, start_date, end_date, training_days, recovery_days, athlete_id, coach_id, created_at FROM programs ORDER BY id').all();
  const workouts = source.prepare('SELECT id, program_id, athlete_id, sport, workout_type, duration_minutes, distance_km, intensity, description, day_of_week, completed, scheduled_date, notes, assignment_id, template_workout_id, created_at FROM workouts ORDER BY id').all();
  const workoutsByProgram = new Map();
  for (const workout of workouts) {
    if (workout.assignment_id || workout.template_workout_id) throw new Error(`Legacy workout ${workout.id} uses an unsupported assignment link.`);
    if (!workout.program_id || !workoutsByProgram.has(workout.program_id)) {
      if (workout.program_id) workoutsByProgram.set(workout.program_id, []);
      else throw new Error(`Legacy workout ${workout.id} is not attached to a program.`);
    }
    workoutsByProgram.get(workout.program_id).push(workout);
  }

  const acceptedPairs = new Set(requests.filter((request) => request.status === 'accepted').map((request) => `${request.coach_id}:${request.athlete_id}`));
  const programIds = new Set();
  for (const program of programs) {
    if (programIds.has(program.id)) throw new Error('Legacy program IDs are duplicated.');
    programIds.add(program.id);
    const athlete = userById.get(program.athlete_id);
    const coach = program.coach_id === null ? null : userById.get(program.coach_id);
    if (!athlete || athlete.role !== 'athlete') throw new Error(`Invalid athlete on legacy program ${program.id}.`);
    if (program.coach_id !== null && (!coach || coach.role !== 'coach')) throw new Error(`Invalid coach on legacy program ${program.id}.`);
    if (coach && !acceptedPairs.has(`${coach.id}:${athlete.id}`)) throw new Error(`Legacy program ${program.id} lacks an accepted coach relationship.`);
    if (!PROGRAM_SPORTS.has(program.sport)) throw new Error(`Unsupported primary sport on legacy program ${program.id}.`);
    const startDate = dateOnly(program.start_date, 'program start date');
    const endDate = dateOnly(program.end_date, 'program end date');
    const associated = workoutsByProgram.get(program.id) || [];
    if (associated.some((workout) => workout.athlete_id !== program.athlete_id)) throw new Error(`Legacy program ${program.id} has a workout for a different athlete.`);
    legacyWeeks({ ...program, start_date: startDate, end_date: endDate }, associated);
  }
  for (const workout of workouts) {
    if (!programIds.has(workout.program_id)) throw new Error(`Legacy workout ${workout.id} refers to a missing program.`);
  }

  return { users, requests, programs, workouts, workoutsByProgram };
}

function preflightDestination(destination) {
  const tables = requiredTableNames(destination);
  const applicationTables = ['users', 'coach_applications', 'programs', 'program_weeks', 'program_sessions', 'program_assignments', 'assignment_sessions', 'audit_logs'];
  for (const table of applicationTables) {
    if (tables.has(table) && destination.prepare(`SELECT COUNT(*) AS count FROM "${table}"`).get().count) {
      throw new Error(`Destination table ${table} is not empty. Import stopped to avoid merging or overwriting data.`);
    }
  }
}

function importRows(destination, legacyData) {
  const { users, requests, programs, workoutsByProgram } = legacyData;
  const insertUser = destination.prepare('INSERT INTO users (id, full_name, email, password_hash, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
  const insertRequest = destination.prepare('INSERT INTO coach_applications (id, coach_id, athlete_id, message, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
  const insertProgram = destination.prepare('INSERT INTO programs (id, owner_user_id, coach_id, athlete_id, name, sport, goal, description, duration_weeks, start_date, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
  const insertWeek = destination.prepare('INSERT INTO program_weeks (program_id, week_number) VALUES (?, ?)');
  const insertTemplateSession = destination.prepare('INSERT INTO program_sessions (program_id, week_id, day_of_week, session_period, title, sport, description, duration_minutes, distance_km, intensity, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
  const insertAssignment = destination.prepare('INSERT INTO program_assignments (program_id, coach_id, athlete_id, status, assigned_at) VALUES (?, ?, ?, ?, ?)');
  const insertAssignedSession = destination.prepare('INSERT INTO assignment_sessions (assignment_id, source_session_id, week_number, day_of_week, session_period, title, sport, description, duration_minutes, distance_km, intensity, notes, completed, completed_at, athlete_completion_notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)');

  const programCount = { sessions: 0, assignments: 0, completedWorkouts: 0 };
  users.forEach((user) => {
    const created = user.created_at || new Date().toISOString();
    insertUser.run(user.id, user.name.trim(), user.email.trim().toLowerCase(), user.password_hash, user.role, created, created);
  });

  requests.forEach((request) => {
    const created = request.created_at || new Date().toISOString();
    insertRequest.run(request.id, request.coach_id, request.athlete_id, request.message || '', request.status, created, created);
  });

  for (const program of legacyData.programs) {
    const workouts = workoutsByProgram.get(program.id) || [];
    const startDate = dateOnly(program.start_date, 'program start date');
    const endDate = dateOnly(program.end_date, 'program end date');
    const { durationWeeks, workouts: scheduledWorkouts } = legacyWeeks({ ...program, start_date: startDate, end_date: endDate }, workouts);
    const ownerId = program.coach_id || program.athlete_id;
    const created = program.created_at || new Date().toISOString();
    const description = `Imported legacy plan. Level: ${String(program.level || 'unspecified').slice(0, 80)}. ${Number(program.training_days) || 0} training days and ${Number(program.recovery_days) || 0} recovery days.`;
    insertProgram.run(program.id, ownerId, program.coach_id, program.coach_id ? null : program.athlete_id, program.name, program.sport, program.goal || 'General training', description, durationWeeks, startDate, created, created);

    const weekIds = new Map();
    for (let weekNumber = 1; weekNumber <= durationWeeks; weekNumber += 1) {
      weekIds.set(weekNumber, insertWeek.run(program.id, weekNumber).lastInsertRowid);
    }

    const importedSessionIds = new Map();
    scheduledWorkouts.forEach((workout) => {
      const createdSession = insertTemplateSession.run(
        program.id,
        weekIds.get(workout.week_number),
        workout.day_of_week,
        workout.session_period,
        String(workout.workout_type || 'Workout').slice(0, 120),
        workout.sport,
        String(workout.description || '').slice(0, 2000),
        Math.max(0, Math.min(1440, Number(workout.duration_minutes) || 0)),
        Math.max(0, Math.min(1000, Number(workout.distance_km) || 0)),
        String(workout.intensity || '').slice(0, 60),
        String(workout.notes || '').slice(0, 1000),
      );
      importedSessionIds.set(workout.id, createdSession.lastInsertRowid);
      programCount.sessions += 1;
    });

    if (program.coach_id) {
      const assignment = insertAssignment.run(program.id, program.coach_id, program.athlete_id, 'active', created);
      programCount.assignments += 1;
      scheduledWorkouts.forEach((workout) => {
        const completed = workout.completed ? 1 : 0;
        insertAssignedSession.run(
          assignment.lastInsertRowid,
          importedSessionIds.get(workout.id),
          workout.week_number,
          workout.day_of_week,
          workout.session_period,
          String(workout.workout_type || 'Workout').slice(0, 120),
          workout.sport,
          String(workout.description || '').slice(0, 2000),
          Math.max(0, Math.min(1440, Number(workout.duration_minutes) || 0)),
          Math.max(0, Math.min(1000, Number(workout.distance_km) || 0)),
          String(workout.intensity || '').slice(0, 60),
          String(workout.notes || '').slice(0, 1000),
          completed,
          '',
        );
        programCount.completedWorkouts += completed;
      });
    }
  }

  destination.prepare('UPDATE sqlite_sequence SET seq = MAX(seq, ?) WHERE name = ?').run(users.reduce((max, user) => Math.max(max, user.id), 0), 'users');
  destination.prepare('INSERT INTO audit_logs (actor_user_id, action, resource_type, outcome, metadata) VALUES (NULL, ?, ?, ?, ?)')
    .run('legacy_import_completed', 'database', 'success', JSON.stringify({ users: users.length, programs: legacyData.programs.length, assignments: programCount.assignments }));
  return programCount;
}

async function migrate({ sourcePath = DEFAULT_SOURCE, destinationPath = DEFAULT_DESTINATION, backupPath } = {}) {
  const source = path.resolve(sourcePath);
  const destination = path.resolve(destinationPath);
  if (!fs.existsSync(source)) throw new Error(`Legacy source database not found: ${source}.`);
  if (source === destination) throw new Error('Source and destination paths must be different.');

  const sourceDb = new Database(source, { readonly: true, fileMustExist: true });
  let destinationDb;
  try {
    const legacyData = preflightSource(sourceDb);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    destinationDb = new Database(destination);
    destinationDb.pragma('foreign_keys = ON');
    preflightDestination(destinationDb);

    const backup = backupPath ? path.resolve(backupPath) : `${destination}.pre-migration-${new Date().toISOString().replace(/[:.]/g, '-')}.db`;
    if (fs.existsSync(destination)) {
      await destinationDb.backup(backup);
    }

    fs.chmodSync(destination, 0o600);
    destinationDb.exec(fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8'));
    const importTransaction = destinationDb.transaction(() => importRows(destinationDb, legacyData));
    const counts = importTransaction();
    return { backup: fs.existsSync(backup) ? backup : null, users: legacyData.users.length, programs: legacyData.programs.length, requests: legacyData.requests.length, ...counts };
  } finally {
    if (destinationDb && destinationDb.open) destinationDb.close();
    sourceDb.close();
  }
}

if (require.main === module) {
  const [sourcePath, destinationPath] = process.argv.slice(2);
  migrate({ sourcePath: sourcePath || DEFAULT_SOURCE, destinationPath: destinationPath || DEFAULT_DESTINATION }).then((result) => {
    console.log(`Legacy data import complete: ${result.users} users, ${result.programs} programs, ${result.assignments} assignments, ${result.sessions} template workouts, ${result.completedWorkouts} completed workouts.`);
    if (result.backup) console.log(`Destination backup: ${result.backup}`);
  }).catch((error) => {
    console.error(`Legacy data import stopped safely: ${error.message}`);
    process.exitCode = 1;
  });
}

module.exports = { migrate };
