const express = require('express');
const session = require('express-session');
const bcrypt = require('bcryptjs');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const path = require('path');
const fs = require('fs');
const Database = require('better-sqlite3');
const database = require('./database/database');

class SqliteSessionStore extends session.Store {
  constructor(options = {}) {
    super();
    this.tableName = options.table || 'sessions';
    this.dbPath = options.db || path.join(process.cwd(), 'database', 'sessions.db');
    fs.mkdirSync(path.dirname(this.dbPath), { recursive: true });
    this.db = new Database(this.dbPath);
    this.db.pragma('journal_mode = WAL');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS ${this.tableName} (
        sid TEXT PRIMARY KEY,
        sess TEXT NOT NULL,
        expires INTEGER
      )
    `);
  }

  get(sid, callback) {
    try {
      const row = this.db.prepare(`SELECT sess, expires FROM ${this.tableName} WHERE sid = ?`).get(sid);
      if (!row) return callback(null, null);

      const expires = Number(row.expires || 0);
      if (expires && expires <= Date.now()) {
        this.destroy(sid, () => callback(null, null));
        return;
      }

      try {
        callback(null, JSON.parse(row.sess));
      } catch (error) {
        callback(error);
      }
    } catch (error) {
      callback(error);
    }
  }

  set(sid, sess, callback) {
    try {
      const sessionJson = JSON.stringify(sess || {});
      const expires = sess && sess.cookie && sess.cookie.expires
        ? new Date(sess.cookie.expires).getTime()
        : 0;

      this.db.prepare(`
        INSERT INTO ${this.tableName} (sid, sess, expires)
        VALUES (?, ?, ?)
        ON CONFLICT(sid) DO UPDATE SET sess = excluded.sess, expires = excluded.expires
      `).run(sid, sessionJson, expires);

      callback && callback();
    } catch (error) {
      callback ? callback(error) : null;
    }
  }

  destroy(sid, callback) {
    try {
      this.db.prepare(`DELETE FROM ${this.tableName} WHERE sid = ?`).run(sid);
      callback && callback();
    } catch (error) {
      callback ? callback(error) : null;
    }
  }

  touch(sid, sess, callback) {
    this.set(sid, sess, callback);
  }
}

const app = express();
const publicDir = path.join(__dirname, 'public');
const appDatabasePath = process.env.DATABASE_PATH ?
  (path.isAbsolute(process.env.DATABASE_PATH) ? process.env.DATABASE_PATH : path.resolve(process.cwd(), process.env.DATABASE_PATH)) :
  path.join(__dirname, 'database', 'tridavsur.db');
const sessionDatabasePath = path.join(__dirname, 'database', 'sessions.db');
const isProduction = process.env.NODE_ENV === 'production';

fs.mkdirSync(path.dirname(appDatabasePath), { recursive: true });
fs.mkdirSync(path.dirname(sessionDatabasePath), { recursive: true });

process.env.DATABASE_PATH = appDatabasePath;
database.initialize();

const DAY_ORDER = {
  Monday: 1,
  Tuesday: 2,
  Wednesday: 3,
  Thursday: 4,
  Friday: 5,
  Saturday: 6,
  Sunday: 7,
};
const VALID_SESSION_PERIODS = ['AM', 'PM'];
const VALID_DAYS = Object.keys(DAY_ORDER);

app.disable('x-powered-by');
app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: false }));
app.use(session({
  store: new SqliteSessionStore({
    db: sessionDatabasePath,
    table: 'sessions'
  }),
  secret: process.env.SESSION_SECRET || 'tridavsur-local-secret',
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    sameSite: 'lax',
    secure: isProduction,
    maxAge: 1000 * 60 * 60 * 24 * 7
  }
}));

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: 'Too many authentication attempts. Please try again later.' }
});

app.use('/api', async (request, response, next) => {
  if (request.session.userId) {
    request.user = database.get('SELECT id, full_name, email, role FROM users WHERE id = ?', [request.session.userId]);
  }
  next();
});

function publicUser(user) {
  if (!user) return null;
  return { id: user.id, full_name: user.full_name, email: user.email, role: user.role };
}

function requireLogin(request, response, next) {
  if (!request.session.userId) {
    return response.status(401).json({ message: 'Please log in to continue.' });
  }
  next();
}

function requireRole(role) {
  return (request, response, next) => {
    if (!request.user) {
      return response.status(401).json({ message: 'Please log in to continue.' });
    }
    if (request.user.role !== role) {
      return response.status(403).json({ message: 'You do not have permission to perform this action.' });
    }
    next();
  };
}

function normalizeEmail(value) {
  return String(value || '').trim().toLowerCase();
}

function validText(value, minLength = 1) {
  return typeof value === 'string' && value.trim().length >= minLength;
}

function isValidUserRole(value) {
  return value === 'coach' || value === 'athlete';
}

function ensureSessionId(req) {
  if (!req.sessionID) {
    throw new Error('Missing session identifier.');
  }
}

function addAuditLog(actorUserId, action, resourceType, resourceId, outcome, metadata = {}) {
  try {
    database.run(
      'INSERT INTO audit_logs (actor_user_id, action, resource_type, resource_id, outcome, metadata) VALUES (?, ?, ?, ?, ?, ?)',
      [actorUserId || null, action, resourceType || null, resourceId || null, outcome || 'ok', JSON.stringify(metadata || {})]
    );
  } catch (error) {
    console.warn('Audit log failed:', error.message);
  }
}

function parseArrayInput(value) {
  if (Array.isArray(value)) return value;
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

function getProgramById(id) {
  return database.get('SELECT * FROM programs WHERE id = ?', [id]);
}

function getCoachRelationship(coachId, athleteId) {
  return database.get(
    "SELECT id FROM coach_applications WHERE coach_id = ? AND athlete_id = ? AND status = 'accepted'",
    [coachId, athleteId]
  );
}

function serializeProgram(program) {
  if (!program) return null;
  return {
    id: program.id,
    owner_user_id: program.owner_user_id,
    coach_id: program.coach_id,
    athlete_id: program.athlete_id,
    name: program.name,
    sport: program.sport,
    goal: program.goal,
    description: program.description,
    duration_weeks: Number(program.duration_weeks || 1),
    start_date: program.start_date,
    created_at: program.created_at,
    updated_at: program.updated_at
  };
}

function listProgramSessions(programId) {
  return database.all(`
    SELECT ps.*, pw.week_number
    FROM program_sessions ps
    INNER JOIN program_weeks pw ON pw.id = ps.week_id
    WHERE ps.program_id = ?
    ORDER BY pw.week_number, CASE ps.day_of_week
      WHEN 'Monday' THEN 1 WHEN 'Tuesday' THEN 2 WHEN 'Wednesday' THEN 3 WHEN 'Thursday' THEN 4 WHEN 'Friday' THEN 5 WHEN 'Saturday' THEN 6 ELSE 7 END, ps.session_period
  `, [programId]);
}

function listAssignmentSessions(assignmentId) {
  return database.all(`
    SELECT *
    FROM assignment_sessions
    WHERE assignment_id = ?
    ORDER BY week_number,
      CASE day_of_week
        WHEN 'Monday' THEN 1 WHEN 'Tuesday' THEN 2 WHEN 'Wednesday' THEN 3 WHEN 'Thursday' THEN 4 WHEN 'Friday' THEN 5 WHEN 'Saturday' THEN 6 ELSE 7 END,
      CASE session_period WHEN 'AM' THEN 1 ELSE 2 END
  `, [assignmentId]);
}

function sanitizeProgramSession(session) {
  return {
    id: session.id,
    program_id: session.program_id,
    week_number: session.week_number || session.week_number,
    day_of_week: session.day_of_week,
    session_period: session.session_period,
    title: session.title,
    sport: session.sport,
    description: session.description,
    duration_minutes: Number(session.duration_minutes || 0),
    distance_km: Number(session.distance_km || 0),
    intensity: session.intensity || '',
    notes: session.notes || '',
    completed: !!session.completed,
    completed_at: session.completed_at || null,
    athlete_completion_notes: session.athlete_completion_notes || ''
  };
}

function cloneAssignmentSessions(programId, assignmentId) {
  const sourceSessions = listProgramSessions(programId);
  const insertSql = `
    INSERT INTO assignment_sessions (
      assignment_id, source_session_id, week_number, day_of_week, session_period,
      title, sport, description, duration_minutes, distance_km, intensity, notes,
      completed, completed_at, athlete_completion_notes
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, '')
  `;

  sourceSessions.forEach((session) => {
    database.run(insertSql, [
      assignmentId,
      session.id,
      session.week_number,
      session.day_of_week,
      session.session_period,
      session.title,
      session.sport,
      session.description,
      session.duration_minutes,
      session.distance_km,
      session.intensity,
      session.notes
    ]);
  });
}

async function createProgramForUser(request, response) {
  const user = request.user;
  const body = request.body || {};
  const fullName = validText(body.name) ? String(body.name).trim() : '';
  const sport = validText(body.sport) ? String(body.sport).trim() : '';
  const goal = validText(body.goal) ? String(body.goal).trim() : '';
  const description = String(body.description || '').trim();
  const durationWeeks = Number(body.duration_weeks || (Array.isArray(body.weeks) ? body.weeks.length : 1)) || 1;
  const startDate = body.start_date ? String(body.start_date).slice(0, 10) : null;
  const rawWeeks = Array.isArray(body.weeks) ? body.weeks : [];

  if (!fullName || !sport || !goal || (!rawWeeks.length && !body.week_count)) {
    return response.status(400).json({ message: 'Please complete the program name, sport, goal, and at least one week.' });
  }

  const programRecord = database.transaction(() => {
    const result = database.run(
      'INSERT INTO programs (owner_user_id, coach_id, athlete_id, name, sport, goal, description, duration_weeks, start_date) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [user.id, user.role === 'coach' ? user.id : null, user.role === 'athlete' ? user.id : null, fullName, sport, goal, description, durationWeeks, startDate]
    );

    const programId = result.lastInsertRowid;
    const weeks = rawWeeks.length ? rawWeeks : [{ week_number: 1, sessions: [] }];

    weeks.forEach((week, index) => {
      const weekNumber = Number(week.week_number || index + 1);
      const weekResult = database.run('INSERT INTO program_weeks (program_id, week_number) VALUES (?, ?)', [programId, weekNumber]);
      const weekId = weekResult.lastInsertRowid;
      const sessions = Array.isArray(week.sessions) ? week.sessions : [];

      sessions.forEach((session) => {
        const day = String(session.day_of_week || '').trim();
        const period = String(session.session_period || session.period || 'AM').trim().toUpperCase();
        const title = String(session.title || session.name || '').trim();
        const sessionSport = String(session.sport || body.sport || '').trim();

        if (!VALID_DAYS.includes(day)) return;
        if (!VALID_SESSION_PERIODS.includes(period)) return;
        if (!title) return;

        database.run(
          'INSERT INTO program_sessions (program_id, week_id, day_of_week, session_period, title, sport, description, duration_minutes, distance_km, intensity, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          [programId, weekId, day, period, title, sessionSport, String(session.description || ''), Number(session.duration_minutes || 0), Number(session.distance_km || 0), String(session.intensity || ''), String(session.notes || '')]
        );
      });
    });

    return { programId, weeks };
  });

  const programResult = programRecord;
  const selectedAthletes = parseArrayInput(body.athlete_ids);
  const athleteIds = selectedAthletes.map((value) => Number(value)).filter((value) => Number.isInteger(value) && value > 0);

  if (user.role === 'coach' && athleteIds.length) {
    const acceptedAthletes = [];
    athleteIds.forEach((athleteId) => {
      const relationship = getCoachRelationship(user.id, athleteId);
      if (!relationship) return;
      const existingAssignment = database.get('SELECT id FROM program_assignments WHERE program_id = ? AND athlete_id = ?', [programResult.programId, athleteId]);
      if (existingAssignment) return;
      const assignmentResult = database.run(
        'INSERT INTO program_assignments (program_id, coach_id, athlete_id, status) VALUES (?, ?, ?, ?)',
        [programResult.programId, user.id, athleteId, 'active']
      );
      cloneAssignmentSessions(programResult.programId, assignmentResult.lastInsertRowid);
      acceptedAthletes.push(athleteId);
    });

    if (!acceptedAthletes.length) {
      return response.status(400).json({ message: 'No valid accepted athletes were selected for assignment.' });
    }
  }

  const storedProgram = getProgramById(programResult.programId);
  addAuditLog(user.id, 'program_created', 'program', storedProgram.id, 'success', { sport: storedProgram.sport });
  return response.status(201).json({ message: 'Program saved.', program: serializeProgram(storedProgram) });
}

app.post('/api/auth/register', authLimiter, async (request, response) => {
  try {
    const fullName = String(request.body.full_name || '').trim();
    const email = normalizeEmail(request.body.email);
    const password = String(request.body.password || '');
    const role = String(request.body.role || '').trim();

    if (!validText(fullName, 2) || !email || !validText(password, 8) || !isValidUserRole(role)) {
      return response.status(400).json({ message: 'Please provide a valid full name, email, password of at least 8 characters, and a role.' });
    }

    const existingUser = database.get('SELECT id FROM users WHERE LOWER(email) = ?', [email]);
    if (existingUser) {
      return response.status(409).json({ message: 'An account with that email already exists.' });
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const result = database.run(
      'INSERT INTO users (full_name, email, password_hash, role) VALUES (?, ?, ?, ?)',
      [fullName, email, passwordHash, role]
    );

    const user = database.get('SELECT id, full_name, email, role FROM users WHERE id = ?', [result.lastInsertRowid]);
    request.session.regenerate((error) => {
      if (error) {
        return response.status(500).json({ message: 'Could not create your session.' });
      }
      request.session.userId = user.id;
      request.session.save(() => {
        addAuditLog(user.id, 'user_registered', 'user', user.id, 'success', { role: user.role });
        response.status(201).json({ message: 'Account created.', user: publicUser(user) });
      });
    });
  } catch (error) {
    console.error('Register failed:', error);
    response.status(500).json({ message: 'Could not create your account.' });
  }
});

app.post('/api/auth/login', authLimiter, async (request, response) => {
  try {
    const email = normalizeEmail(request.body.email);
    const password = String(request.body.password || '');

    const user = database.get('SELECT * FROM users WHERE LOWER(email) = ?', [email]);
    if (!user) {
      return response.status(401).json({ message: 'Email or password is incorrect.' });
    }

    const validPassword = await bcrypt.compare(password, user.password_hash);
    if (!validPassword) {
      addAuditLog(user.id, 'login_failed', 'user', user.id, 'denied', { email: email });
      return response.status(401).json({ message: 'Email or password is incorrect.' });
    }

    request.session.regenerate((error) => {
      if (error) {
        return response.status(500).json({ message: 'Unable to start your session.' });
      }
      request.session.userId = user.id;
      request.session.save(() => {
        const safeUser = publicUser(user);
        addAuditLog(user.id, 'login_success', 'user', user.id, 'success', { role: user.role });
        response.json({ message: 'Welcome back.', user: safeUser });
      });
    });
  } catch (error) {
    console.error('Login failed:', error);
    response.status(500).json({ message: 'Could not log you in.' });
  }
});

app.post('/api/auth/logout', requireLogin, (request, response) => {
  const userId = request.user.id;
  request.session.destroy((error) => {
    if (error) {
      return response.status(500).json({ message: 'Could not log you out securely.' });
    }
    addAuditLog(userId, 'logout', 'session', userId, 'success');
    response.json({ message: 'Logged out.' });
  });
});

app.get('/api/auth/me', (request, response) => {
  if (!request.session.userId) {
    return response.json({ user: null });
  }
  const user = database.get('SELECT id, full_name, email, role FROM users WHERE id = ?', [request.session.userId]);
  response.json({ user: publicUser(user) });
});

app.get('/api/coaches', requireLogin, (request, response) => {
  const coaches = database.all('SELECT id, full_name, email, role FROM users WHERE role = ?', ['coach']);
  response.json({ coaches: coaches.map((coach) => ({ id: coach.id, full_name: coach.full_name, email: coach.email, role: coach.role })) });
});

app.get('/api/coach-applications', requireLogin, (request, response) => {
  if (request.user.role === 'coach') {
    const applications = database.all(`
      SELECT ca.*, u.full_name AS athlete_name, u.email AS athlete_email
      FROM coach_applications ca
      JOIN users u ON u.id = ca.athlete_id
      WHERE ca.coach_id = ?
      ORDER BY ca.created_at DESC
    `, [request.user.id]);
    return response.json({ applications });
  }

  if (request.user.role === 'athlete') {
    const applications = database.all(`
      SELECT ca.*, u.full_name AS coach_name, u.email AS coach_email
      FROM coach_applications ca
      JOIN users u ON u.id = ca.coach_id
      WHERE ca.athlete_id = ?
      ORDER BY ca.created_at DESC
    `, [request.user.id]);
    return response.json({ applications });
  }

  return response.status(403).json({ message: 'Unsupported role.' });
});

app.post('/api/coach-applications', requireLogin, (request, response) => {
  if (request.user.role !== 'athlete') {
    return response.status(403).json({ message: 'Only athletes can submit coach applications.' });
  }

  const coachId = Number(request.body.coach_id);
  const message = String(request.body.message || '').trim();

  if (!Number.isInteger(coachId) || coachId <= 0) {
    return response.status(400).json({ message: 'Select a valid coach.' });
  }

  const coach = database.get('SELECT id, full_name, role FROM users WHERE id = ? AND role = ?', [coachId, 'coach']);
  if (!coach) {
    return response.status(404).json({ message: 'Coach not found.' });
  }

  const duplicate = database.get(
    "SELECT id FROM coach_applications WHERE coach_id = ? AND athlete_id = ? AND status = 'pending'",
    [coachId, request.user.id]
  );

  if (duplicate) {
    return response.status(409).json({ message: 'A pending application already exists for this coach.' });
  }

  const result = database.run(
    'INSERT INTO coach_applications (coach_id, athlete_id, message, status) VALUES (?, ?, ?, ?)',
    [coachId, request.user.id, message, 'pending']
  );

  addAuditLog(request.user.id, 'coach_application_submitted', 'coach_application', result.lastInsertRowid, 'success', { coach_id: coachId });
  response.status(201).json({ message: 'Application submitted.', application: { id: result.lastInsertRowid, coach_id: coachId, athlete_id: request.user.id, status: 'pending' } });
});

app.put('/api/coach-applications/:id', requireLogin, (request, response) => {
  if (request.user.role !== 'coach') {
    return response.status(403).json({ message: 'Only coaches can manage applications.' });
  }

  const status = String(request.body.status || '').trim().toLowerCase();
  if (!['accepted', 'rejected'].includes(status)) {
    return response.status(400).json({ message: 'Use accepted or rejected status.' });
  }

  const application = database.get('SELECT * FROM coach_applications WHERE id = ?', [request.params.id]);
  if (!application) {
    return response.status(404).json({ message: 'Application not found.' });
  }
  if (application.coach_id !== request.user.id) {
    return response.status(403).json({ message: 'You can only manage applications addressed to you.' });
  }

  database.run('UPDATE coach_applications SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?', [status, request.params.id]);
  addAuditLog(request.user.id, `application_${status}`, 'coach_application', application.id, 'success', { athlete_id: application.athlete_id });
  response.json({ message: `Application ${status}.` });
});

app.get('/api/athletes', requireLogin, requireRole('coach'), (request, response) => {
  const athletes = database.all(`
    SELECT u.id, u.full_name, u.email, ca.status, MAX(ca.updated_at) AS last_updated
    FROM coach_applications ca
    JOIN users u ON u.id = ca.athlete_id
    WHERE ca.coach_id = ? AND ca.status = 'accepted'
    GROUP BY u.id, u.full_name, u.email, ca.status
    ORDER BY u.full_name ASC
  `, [request.user.id]);
  response.json({ athletes });
});

app.get('/api/programs', requireLogin, (request, response) => {
  if (request.user.role === 'coach') {
    const ownPrograms = database.all('SELECT * FROM programs WHERE owner_user_id = ? ORDER BY created_at DESC', [request.user.id]);
    return response.json({ programs: ownPrograms.map(serializeProgram) });
  }

  const personalPrograms = database.all('SELECT * FROM programs WHERE owner_user_id = ? AND athlete_id = ? ORDER BY created_at DESC', [request.user.id, request.user.id]);
  const assignedPrograms = database.all(`
    SELECT p.*, pa.id AS assignment_id
    FROM program_assignments pa
    JOIN programs p ON p.id = pa.program_id
    WHERE pa.athlete_id = ?
    ORDER BY pa.assigned_at DESC
  `, [request.user.id]);

  const combined = [...personalPrograms.map(serializeProgram), ...assignedPrograms.map((program) => ({
    ...serializeProgram(program),
    assignment_id: program.assignment_id
  }))];
  response.json({ programs: combined });
});

app.post('/api/programs', requireLogin, async (request, response) => {
  await createProgramForUser(request, response);
});

app.get('/api/programs/:id', requireLogin, (request, response) => {
  const program = getProgramById(request.params.id);
  if (!program) {
    return response.status(404).json({ message: 'Program not found.' });
  }

  const allowedForCoach = request.user.role === 'coach' && program.owner_user_id === request.user.id;
  const allowedForAthlete = request.user.role === 'athlete' && (program.owner_user_id === request.user.id || program.athlete_id === request.user.id || !!database.get('SELECT id FROM program_assignments WHERE program_id = ? AND athlete_id = ? AND status = ?', [program.id, request.user.id, 'active']));

  if (!allowedForCoach && !allowedForAthlete) {
    return response.status(403).json({ message: 'This program is not available to your account.' });
  }

  const sessions = listProgramSessions(program.id);
  response.json({ program: serializeProgram(program), sessions: sessions.map(sanitizeProgramSession) });
});

app.get('/api/programs/:id/sessions', requireLogin, (request, response) => {
  const program = getProgramById(request.params.id);
  if (!program) {
    return response.status(404).json({ message: 'Program not found.' });
  }

  const assignment = request.user.role === 'athlete'
    ? database.get('SELECT * FROM program_assignments WHERE program_id = ? AND athlete_id = ? AND status = ?', [program.id, request.user.id, 'active'])
    : null;

  if (request.user.role === 'athlete' && !assignment && program.owner_user_id !== request.user.id && program.athlete_id !== request.user.id) {
    return response.status(403).json({ message: 'This program is not assigned to you.' });
  }

  if (request.user.role === 'athlete' && assignment) {
    const sessions = listAssignmentSessions(assignment.id).map(sanitizeProgramSession);
    return response.json({ assignment_id: assignment.id, sessions });
  }

  const sessions = listProgramSessions(program.id).map(sanitizeProgramSession);
  response.json({ assignment_id: null, sessions });
});

app.get('/api/programs/:id/progress', requireLogin, (request, response) => {
  const program = getProgramById(request.params.id);
  if (!program) {
    return response.status(404).json({ message: 'Program not found.' });
  }

  const assignment = request.user.role === 'athlete'
    ? database.get('SELECT * FROM program_assignments WHERE program_id = ? AND athlete_id = ? AND status = ?', [program.id, request.user.id, 'active'])
    : null;

  if (request.user.role !== 'coach' && !assignment && program.owner_user_id !== request.user.id && program.athlete_id !== request.user.id) {
    return response.status(403).json({ message: 'This progress record is not available.' });
  }

  let total = 0;
  let completed = 0;

  if (assignment) {
    const rows = listAssignmentSessions(assignment.id);
    total = rows.length;
    completed = rows.filter((row) => Number(row.completed) === 1).length;
  } else {
    const rows = listProgramSessions(program.id);
    total = rows.length;
    completed = 0;
  }

  const completionRate = total ? Math.round((completed / total) * 100) : 0;
  response.json({ summary: { total, completed, completion_rate: completionRate } });
});

app.put('/api/assignment-sessions/:id/complete', requireLogin, (request, response) => {
  const session = database.get('SELECT * FROM assignment_sessions WHERE id = ?', [request.params.id]);
  if (!session) {
    return response.status(404).json({ message: 'Workout session not found.' });
  }

  const assignment = database.get('SELECT * FROM program_assignments WHERE id = ? AND athlete_id = ?', [session.assignment_id, request.user.id]);
  if (!assignment) {
    return response.status(403).json({ message: 'You can only update your own assigned workout completion.' });
  }

  const completed = request.body.completed === true || request.body.completed === 1 || request.body.completed === 'true' || request.body.completed === '1';
  const note = String(request.body.athlete_completion_notes || session.athlete_completion_notes || '').trim();

  database.run(
    'UPDATE assignment_sessions SET completed = ?, completed_at = ?, athlete_completion_notes = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
    [completed ? 1 : 0, completed ? new Date().toISOString() : null, note, session.id]
  );

  const saved = database.get('SELECT * FROM assignment_sessions WHERE id = ?', [session.id]);
  addAuditLog(request.user.id, 'workout_completed', 'assignment_session', saved.id, 'success', { completed: completed ? 1 : 0 });
  response.json({ message: completed ? 'Workout marked complete.' : 'Workout marked incomplete.', session: sanitizeProgramSession(saved) });
});

app.use(express.static(publicDir));
app.get('*', (request, response) => {
  response.sendFile(path.join(publicDir, 'index.html'));
});

app.use((error, request, response, next) => {
  console.error('Unhandled server error:', error);
  response.status(500).json({ message: 'Something went wrong while processing your request.' });
});

function startServer(port = Number(process.env.PORT || 3000)) {
  return new Promise((resolve) => {
    const server = app.listen(port, () => resolve(server));
  });
}

function stopServer(server) {
  return new Promise((resolve, reject) => {
    if (!server) return resolve();
    server.close((error) => {
      if (error) reject(error);
      else resolve();
    });
  });
}

if (require.main === module) {
  const port = Number(process.env.PORT || 3000);
  startServer(port).then((server) => {
    console.log(`TRIDAVSUR is running on http://localhost:${server.address().port}`);
  }).catch((error) => {
    console.error('Unable to start server:', error);
    process.exit(1);
  });
}

module.exports = { app, startServer, stopServer };
