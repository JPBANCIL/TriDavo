const express = require('express');
const session = require('express-session');
const bcrypt = require('bcryptjs');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const Database = require('better-sqlite3');
const database = require('./database/database');

class SqliteSessionStore extends session.Store {
  constructor(options = {}) {
    super();
    this.tableName = options.table || 'sessions';
    this.dbPath = options.db || database.resolveConfiguredPath(
      process.env.SESSION_DATABASE_PATH,
      path.join(__dirname, 'database', 'sessions.db')
    );
    fs.mkdirSync(path.dirname(this.dbPath), { recursive: true });
    this.db = new Database(this.dbPath);
    fs.chmodSync(this.dbPath, 0o600);
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('busy_timeout = 5000');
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

  close() {
    if (this.db && this.db.open) this.db.close();
  }
}

const app = express();
const publicDir = path.join(__dirname, 'public');
if (typeof process.loadEnvFile === 'function' && fs.existsSync(path.join(__dirname, '.env'))) {
  process.loadEnvFile(path.join(__dirname, '.env'));
}
const isProduction = process.env.NODE_ENV === 'production';
function configuredDatabasePath(variable, defaultPath) {
  const configured = process.env[variable];
  if (isProduction && !configured) throw new Error(`${variable} must be configured in production.`);
  if (isProduction && !path.isAbsolute(configured)) throw new Error(`${variable} must be an absolute path in production.`);
  return database.resolveConfiguredPath(configured, defaultPath);
}

const appDatabasePath = configuredDatabasePath('DATABASE_PATH', path.join(__dirname, 'database', 'tridavsur.db'));
const sessionDatabasePath = configuredDatabasePath('SESSION_DATABASE_PATH', path.join(__dirname, 'database', 'sessions.db'));
const sessionSecret = process.env.SESSION_SECRET || (isProduction ? '' : 'tridavsur-local-secret');

function isWithinDirectory(filePath, directoryPath) {
  const relativePath = path.relative(directoryPath, filePath);
  return relativePath === '' || (relativePath !== '..' && !relativePath.startsWith(`..${path.sep}`) && !path.isAbsolute(relativePath));
}

for (const [variable, filePath] of [['DATABASE_PATH', appDatabasePath], ['SESSION_DATABASE_PATH', sessionDatabasePath]]) {
  if (isWithinDirectory(filePath, publicDir)) {
    throw new Error(`${variable} must be outside the publicly served directory.`);
  }
}

if (isProduction && sessionSecret.length < 32) {
  throw new Error('SESSION_SECRET must contain at least 32 characters in production.');
}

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
const VALID_PROGRAM_SPORTS = ['Swimming', 'Cycling', 'Running', 'Triathlon', 'Duathlon', 'Aquathlon'];
const VALID_SESSION_SPORTS = [...VALID_PROGRAM_SPORTS, 'Strength', 'Recovery', 'Rest'];

app.disable('x-powered-by');
if (isProduction) app.set('trust proxy', 1);
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
      fontSrc: ["'self'", 'https://fonts.gstatic.com'],
      imgSrc: ["'self'", 'data:', 'blob:'],
      connectSrc: ["'self'"],
      objectSrc: ["'none'"],
      frameAncestors: ["'none'"],
    },
  },
}));
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: false }));
const sessionStore = new SqliteSessionStore({ db: sessionDatabasePath, table: 'sessions' });
app.use(session({
  store: sessionStore,
  secret: sessionSecret,
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    sameSite: 'lax',
    secure: isProduction,
    maxAge: 1000 * 60 * 60 * 24 * 7
  }
}));

app.use('/api', (request, response, next) => {
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method)) return next();
  if (!request.is('application/json')) {
    return response.status(415).json({ message: 'Send changes as an application/json request.' });
  }

  const fetchSite = request.get('sec-fetch-site');
  if (fetchSite && fetchSite !== 'same-origin') {
    return response.status(403).json({ message: 'Cross-origin requests are not allowed.' });
  }

  const origin = request.get('origin');
  const requestOrigin = `${request.protocol}://${request.get('host')}`;
  if (origin && origin !== requestOrigin) {
    return response.status(403).json({ message: 'Cross-origin requests are not allowed.' });
  }
  next();
});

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
  if (!request.session.userId || !request.user) {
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
  const durationWeeks = Number(body.duration_weeks || (Array.isArray(body.weeks) ? body.weeks.length : 1));
  const startDate = body.start_date ? String(body.start_date).slice(0, 10) : null;
  const rawWeeks = Array.isArray(body.weeks) ? body.weeks : [];

  if (!fullName || fullName.length > 120 || !VALID_PROGRAM_SPORTS.includes(sport) || !goal || goal.length > 200 || description.length > 4000) {
    return response.status(400).json({ message: 'Provide a valid program name, supported sport, goal, and description.' });
  }
  if (!Number.isInteger(durationWeeks) || durationWeeks < 1 || durationWeeks > 52 || rawWeeks.length > 52) {
    return response.status(400).json({ message: 'Programs must contain between 1 and 52 weeks.' });
  }
  if (!rawWeeks.length) {
    return response.status(400).json({ message: 'Add at least one program week.' });
  }
  if (rawWeeks.length !== durationWeeks) {
    return response.status(400).json({ message: 'The program duration must match the number of submitted weeks.' });
  }
  if (startDate && (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || Number.isNaN(Date.parse(`${startDate}T00:00:00Z`)))) {
    return response.status(400).json({ message: 'Enter a valid program start date.' });
  }

  const normalizedWeeks = [];
  const weekNumbers = new Set();
  const weeksToValidate = rawWeeks;
  for (const [index, week] of weeksToValidate.entries()) {
    if (!week || typeof week !== 'object' || Array.isArray(week)) {
      return response.status(400).json({ message: 'Each program week must be a valid object.' });
    }
    const weekNumber = Number(week.week_number || index + 1);
    if (!Number.isInteger(weekNumber) || weekNumber < 1 || weekNumber > durationWeeks || weekNumbers.has(weekNumber)) {
      return response.status(400).json({ message: 'Week numbers must be unique and fit within the program duration.' });
    }
    weekNumbers.add(weekNumber);
    if (week.sessions !== undefined && !Array.isArray(week.sessions)) {
      return response.status(400).json({ message: 'Week sessions must be an array.' });
    }
    const sessions = Array.isArray(week.sessions) ? week.sessions : [];
    if (sessions.length > 14) return response.status(400).json({ message: 'Each week can contain at most 14 sessions.' });
    const normalizedSessions = [];
    const occupiedSlots = new Set();
    for (const session of sessions) {
      if (!session || typeof session !== 'object' || Array.isArray(session)) {
        return response.status(400).json({ message: 'Each workout session must be a valid object.' });
      }
      const day = String(session.day_of_week || '').trim();
      const period = String(session.session_period || session.period || 'AM').trim().toUpperCase();
      const title = String(session.title || session.name || '').trim();
      const sessionSport = String(session.sport || sport).trim();
      const duration = Number(session.duration_minutes || 0);
      const distance = Number(session.distance_km || 0);
      const slot = `${day}:${period}`;
      if (!VALID_DAYS.includes(day) || !VALID_SESSION_PERIODS.includes(period) || !title || title.length > 120 || !VALID_SESSION_SPORTS.includes(sessionSport)) {
        return response.status(400).json({ message: 'Each session needs a valid day, AM/PM period, workout name, and discipline.' });
      }
      if (!Number.isInteger(duration) || duration < 0 || duration > 1440 || !Number.isFinite(distance) || distance < 0 || distance > 1000) {
        return response.status(400).json({ message: 'Session duration must be 0-1440 minutes and distance 0-1000 km.' });
      }
      if (occupiedSlots.has(slot)) return response.status(400).json({ message: 'Each day can have only one AM and one PM session.' });
      occupiedSlots.add(slot);
      normalizedSessions.push({
        day_of_week: day,
        session_period: period,
        title,
        sport: sessionSport,
        description: String(session.description || '').trim().slice(0, 2000),
        duration_minutes: duration,
        distance_km: distance,
        intensity: String(session.intensity || '').trim().slice(0, 60),
        notes: String(session.notes || '').trim().slice(0, 1000),
      });
    }
    normalizedWeeks.push({ week_number: weekNumber, sessions: normalizedSessions });
  }
  if (weekNumbers.size !== durationWeeks || Array.from({ length: durationWeeks }, (_, index) => weekNumbers.has(index + 1)).some((exists) => !exists)) {
    return response.status(400).json({ message: 'Program weeks must be numbered consecutively from week 1.' });
  }

  const programRecord = database.transaction(() => {
    const result = database.run(
      'INSERT INTO programs (owner_user_id, coach_id, athlete_id, name, sport, goal, description, duration_weeks, start_date) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [user.id, user.role === 'coach' ? user.id : null, user.role === 'athlete' ? user.id : null, fullName, sport, goal, description, durationWeeks, startDate]
    );

    const programId = result.lastInsertRowid;
    normalizedWeeks.forEach((week) => {
      const weekResult = database.run('INSERT INTO program_weeks (program_id, week_number) VALUES (?, ?)', [programId, week.week_number]);
      const weekId = weekResult.lastInsertRowid;
      week.sessions.forEach((session) => {
        database.run(
          'INSERT INTO program_sessions (program_id, week_id, day_of_week, session_period, title, sport, description, duration_minutes, distance_km, intensity, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          [programId, weekId, session.day_of_week, session.session_period, session.title, session.sport, session.description, session.duration_minutes, session.distance_km, session.intensity, session.notes]
        );
      });
    });

    return { programId, weeks: normalizedWeeks };
  });

  const programResult = programRecord;
  const storedProgram = getProgramById(programResult.programId);
  addAuditLog(user.id, 'program_created', 'program', storedProgram.id, 'success', { sport: storedProgram.sport });
  return response.status(201).json({ message: 'Program saved.', program: serializeProgram(storedProgram) });
}

app.post('/api/auth/register', authLimiter, async (request, response) => {
  try {
    const body = request.body || {};
    const fullName = String(body.full_name || '').trim();
    const email = normalizeEmail(body.email);
    const password = String(body.password || '');
    const role = String(body.role || '').trim();

    if (!validText(fullName, 2) || fullName.length > 100 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || password.length < 8 || password.length > 72 || !/[A-Za-z]/.test(password) || !/[0-9]/.test(password) || !isValidUserRole(role)) {
      return response.status(400).json({ message: 'Provide a name, valid email, password with at least 8 characters including a letter and number, and an account role.' });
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
      request.session.save((saveError) => {
        if (saveError) {
          return response.status(500).json({ message: 'Could not save your session.' });
        }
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
    const body = request.body || {};
    const email = normalizeEmail(body.email);
    const password = String(body.password || '');

    const user = database.get('SELECT * FROM users WHERE LOWER(email) = ?', [email]);
    if (!user) {
      addAuditLog(null, 'login_failed', 'user', null, 'denied', { reason: 'unknown_account' });
      return response.status(401).json({ message: 'Email or password is incorrect.' });
    }

    const validPassword = await bcrypt.compare(password, user.password_hash);
    if (!validPassword) {
      addAuditLog(user.id, 'login_failed', 'user', user.id, 'denied', { reason: 'invalid_password' });
      return response.status(401).json({ message: 'Email or password is incorrect.' });
    }

    request.session.regenerate((error) => {
      if (error) {
        return response.status(500).json({ message: 'Unable to start your session.' });
      }
      request.session.userId = user.id;
      request.session.save((saveError) => {
        if (saveError) {
          return response.status(500).json({ message: 'Unable to save your session.' });
        }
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
    response.clearCookie('connect.sid', {
      httpOnly: true,
      sameSite: 'lax',
      secure: isProduction,
      path: '/',
    });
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
  const coaches = database.all('SELECT id, full_name, role FROM users WHERE role = ?', ['coach']);
  response.json({ coaches });
});

app.get('/api/coach-applications', requireLogin, (request, response) => {
  if (request.user.role === 'coach') {
    const applications = database.all(`
      SELECT ca.*, u.full_name AS athlete_name, u.email AS athlete_email
      FROM coach_applications ca
      JOIN users u ON u.id = ca.athlete_id
      WHERE ca.coach_id = ?
      ORDER BY ca.created_at DESC, ca.id DESC
    `, [request.user.id]);
    return response.json({ applications });
  }

  if (request.user.role === 'athlete') {
    const applications = database.all(`
      SELECT ca.*, u.full_name AS coach_name, u.email AS coach_email
      FROM coach_applications ca
      JOIN users u ON u.id = ca.coach_id
      WHERE ca.athlete_id = ?
      ORDER BY ca.created_at DESC, ca.id DESC
    `, [request.user.id]);
    return response.json({ applications });
  }

  return response.status(403).json({ message: 'Unsupported role.' });
});

app.post('/api/coach-applications', requireLogin, (request, response) => {
  if (request.user.role !== 'athlete') {
    return response.status(403).json({ message: 'Only athletes can submit coach applications.' });
  }

  const body = request.body || {};
  const coachId = Number(body.coach_id);
  const message = String(body.message || '').trim();

  if (!Number.isInteger(coachId) || coachId <= 0) {
    return response.status(400).json({ message: 'Select a valid coach.' });
  }
  if (message.length > 1000) {
    return response.status(400).json({ message: 'Application messages must be 1000 characters or fewer.' });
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
  if (getCoachRelationship(coachId, request.user.id)) {
    return response.status(409).json({ message: 'You are already connected with this coach.' });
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

  const status = String((request.body || {}).status || '').trim().toLowerCase();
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
  if (application.status !== 'pending') {
    return response.status(409).json({ message: 'Only pending applications can be changed.' });
  }

  database.run('UPDATE coach_applications SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?', [status, request.params.id]);
  addAuditLog(request.user.id, `application_${status}`, 'coach_application', application.id, 'success', { athlete_id: application.athlete_id });
  response.json({ message: `Application ${status}.` });
});

app.get('/api/coach/summary', requireLogin, requireRole('coach'), (request, response) => {
  const acceptedAthletes = database.get(
    "SELECT COUNT(DISTINCT athlete_id) AS count FROM coach_applications WHERE coach_id = ? AND status = 'accepted'",
    [request.user.id]
  ).count;
  const pendingApplications = database.get(
    "SELECT COUNT(*) AS count FROM coach_applications WHERE coach_id = ? AND status = 'pending'",
    [request.user.id]
  ).count;
  const programs = database.get('SELECT COUNT(*) AS count FROM programs WHERE owner_user_id = ? AND coach_id = ?', [request.user.id, request.user.id]).count;
  const assignments = database.get(
    "SELECT COUNT(*) AS count FROM program_assignments WHERE coach_id = ? AND status = 'active'",
    [request.user.id]
  ).count;
  const progress = database.get(`
    SELECT COUNT(ass.id) AS total_workouts,
      COALESCE(SUM(CASE WHEN ass.completed = 1 AND LOWER(ass.title) <> 'rest' AND LOWER(ass.sport) <> 'rest' THEN 1 ELSE 0 END), 0) AS completed
    FROM program_assignments pa
    JOIN assignment_sessions ass ON ass.assignment_id = pa.id
    WHERE pa.coach_id = ? AND pa.status = 'active'
      AND LOWER(ass.title) <> 'rest' AND LOWER(ass.sport) <> 'rest'
  `, [request.user.id]);
  const recentActivity = database.all(`
    SELECT action, resource_type, resource_id, outcome, created_at
    FROM (
      SELECT action, resource_type, resource_id, outcome, created_at
      FROM audit_logs
      WHERE actor_user_id = ?
      UNION ALL
      SELECT 'workout_completed' AS action, 'assignment_session' AS resource_type,
        ass.id AS resource_id, 'success' AS outcome, ass.completed_at AS created_at
      FROM assignment_sessions ass
      JOIN program_assignments pa ON pa.id = ass.assignment_id
      WHERE pa.coach_id = ? AND pa.status = 'active' AND ass.completed = 1
    )
    ORDER BY created_at DESC, resource_id DESC
    LIMIT 8
  `, [request.user.id, request.user.id]);

  response.json({
    accepted_athletes: acceptedAthletes,
    pending_applications: pendingApplications,
    programs,
    active_assignments: assignments,
    total_workouts: progress.total_workouts,
    completed: progress.completed,
    recent_activity: recentActivity,
  });
});

app.get('/api/athlete/summary', requireLogin, requireRole('athlete'), (request, response) => {
  const progress = database.get(`
    SELECT COUNT(ass.id) AS total_workouts,
      COALESCE(SUM(CASE WHEN ass.completed = 1 AND LOWER(ass.title) <> 'rest' AND LOWER(ass.sport) <> 'rest' THEN 1 ELSE 0 END), 0) AS completed
    FROM program_assignments pa
    JOIN assignment_sessions ass ON ass.assignment_id = pa.id
    WHERE pa.athlete_id = ? AND pa.status = 'active'
      AND LOWER(ass.title) <> 'rest' AND LOWER(ass.sport) <> 'rest'
  `, [request.user.id]);
  const weekly = database.get(`
    SELECT COUNT(*) AS completed
    FROM assignment_sessions ass
    JOIN program_assignments pa ON pa.id = ass.assignment_id
    WHERE pa.athlete_id = ? AND pa.status = 'active' AND ass.completed = 1
      AND LOWER(ass.title) <> 'rest' AND LOWER(ass.sport) <> 'rest'
      AND ass.completed_at >= datetime('now', '-7 days')
  `, [request.user.id]);
  response.json({
    total_workouts: progress.total_workouts,
    completed: progress.completed,
    completed_this_week: weekly.completed,
    completion_rate: progress.total_workouts ? Math.round(progress.completed / progress.total_workouts * 100) : 0,
  });
});

app.get('/api/athletes', requireLogin, requireRole('coach'), (request, response) => {
  const athletes = database.all(`
    SELECT u.id, u.full_name, u.email, ca.status, MAX(ca.updated_at) AS last_updated,
      (SELECT p.name FROM program_assignments pa JOIN programs p ON p.id = pa.program_id
        WHERE pa.athlete_id = u.id AND pa.coach_id = ? AND pa.status = 'active'
        ORDER BY pa.assigned_at DESC LIMIT 1) AS current_program,
      (SELECT COUNT(ass.id) FROM program_assignments pa JOIN assignment_sessions ass ON ass.assignment_id = pa.id
        WHERE pa.athlete_id = u.id AND pa.coach_id = ? AND pa.status = 'active'
          AND LOWER(ass.title) <> 'rest' AND LOWER(ass.sport) <> 'rest') AS total_workouts,
      (SELECT COUNT(ass.id) FROM program_assignments pa JOIN assignment_sessions ass ON ass.assignment_id = pa.id
        WHERE pa.athlete_id = u.id AND pa.coach_id = ? AND pa.status = 'active' AND ass.completed = 1
          AND LOWER(ass.title) <> 'rest' AND LOWER(ass.sport) <> 'rest') AS completed_workouts,
      (SELECT MAX(ass.completed_at) FROM program_assignments pa JOIN assignment_sessions ass ON ass.assignment_id = pa.id
        WHERE pa.athlete_id = u.id AND pa.coach_id = ? AND pa.status = 'active' AND ass.completed = 1) AS last_training_activity
    FROM coach_applications ca
    JOIN users u ON u.id = ca.athlete_id
    WHERE ca.coach_id = ? AND ca.status = 'accepted'
    GROUP BY u.id, u.full_name, u.email, ca.status
    ORDER BY u.full_name ASC
  `, [request.user.id, request.user.id, request.user.id, request.user.id, request.user.id]);
  response.json({ athletes });
});

app.get('/api/athletes/:id', requireLogin, requireRole('coach'), (request, response) => {
  const athleteId = Number(request.params.id);
  if (!Number.isSafeInteger(athleteId) || athleteId < 1) return response.status(400).json({ message: 'Select a valid athlete.' });
  const relationship = getCoachRelationship(request.user.id, athleteId);
  if (!relationship) return response.status(404).json({ message: 'Athlete not found in your roster.' });

  const athlete = database.get('SELECT id, full_name, email, created_at FROM users WHERE id = ? AND role = ?', [athleteId, 'athlete']);
  if (!athlete) return response.status(404).json({ message: 'Athlete not found in your roster.' });

  const assignments = database.all(`
    SELECT pa.id AS assignment_id, pa.status, pa.assigned_at, p.id AS program_id, p.name, p.sport, p.goal,
      COUNT(CASE WHEN LOWER(ass.title) <> 'rest' AND LOWER(ass.sport) <> 'rest' THEN ass.id END) AS total_workouts,
      COALESCE(SUM(CASE WHEN ass.completed = 1 AND LOWER(ass.title) <> 'rest' AND LOWER(ass.sport) <> 'rest' THEN 1 ELSE 0 END), 0) AS completed_workouts,
      MAX(ass.completed_at) AS last_training_activity
    FROM program_assignments pa
    JOIN programs p ON p.id = pa.program_id
    LEFT JOIN assignment_sessions ass ON ass.assignment_id = pa.id
    WHERE pa.coach_id = ? AND pa.athlete_id = ?
    GROUP BY pa.id, p.id
    ORDER BY pa.assigned_at DESC
  `, [request.user.id, athleteId]);
  const summaries = assignments.map((assignment) => ({
    ...assignment,
    completion_rate: assignment.total_workouts ? Math.round(assignment.completed_workouts / assignment.total_workouts * 100) : 0,
    sessions: listAssignmentSessions(assignment.assignment_id).map(sanitizeProgramSession),
  }));

  response.json({ athlete: publicUser(athlete), assignments: summaries });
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
    WHERE pa.athlete_id = ? AND pa.status = 'active'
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

app.post('/api/programs/:id/assignments', requireLogin, requireRole('coach'), (request, response) => {
  const programId = Number(request.params.id);
  const athleteIds = request.body && request.body.athlete_ids;

  if (!Number.isSafeInteger(programId) || programId < 1) {
    return response.status(400).json({ message: 'Select a valid program.' });
  }
  if (!Array.isArray(athleteIds) || athleteIds.length === 0 || athleteIds.length > 100) {
    return response.status(400).json({ message: 'Select between 1 and 100 athletes.' });
  }

  const program = getProgramById(programId);
  if (!program) {
    return response.status(404).json({ message: 'Program not found.' });
  }
  if (program.owner_user_id !== request.user.id || program.coach_id !== request.user.id) {
    return response.status(403).json({ message: 'You can only assign programs you own.' });
  }

  const results = [];
  const eligibleAthleteIds = [];
  const seenAthleteIds = new Set();

  athleteIds.forEach((value) => {
    const athleteId = Number(value);
    if (!Number.isSafeInteger(athleteId) || athleteId < 1) {
      results.push({ athlete_id: value, status: 'failed', reason: 'invalid_id' });
      return;
    }
    if (seenAthleteIds.has(athleteId)) {
      results.push({ athlete_id: athleteId, status: 'skipped', reason: 'duplicate_selection' });
      return;
    }
    seenAthleteIds.add(athleteId);

    if (!getCoachRelationship(request.user.id, athleteId)) {
      results.push({ athlete_id: athleteId, status: 'failed', reason: 'not_eligible' });
      return;
    }

    const existing = database.get(
      "SELECT id FROM program_assignments WHERE program_id = ? AND athlete_id = ? AND status = 'active'",
      [programId, athleteId]
    );
    if (existing) {
      results.push({ athlete_id: athleteId, status: 'skipped', reason: 'already_assigned' });
      return;
    }

    eligibleAthleteIds.push(athleteId);
  });

  database.transaction(() => {
    eligibleAthleteIds.forEach((athleteId) => {
      const assignmentResult = database.run(
        'INSERT INTO program_assignments (program_id, coach_id, athlete_id, status) VALUES (?, ?, ?, ?)',
        [programId, request.user.id, athleteId, 'active']
      );
      cloneAssignmentSessions(programId, assignmentResult.lastInsertRowid);
      results.push({ athlete_id: athleteId, assignment_id: assignmentResult.lastInsertRowid, status: 'assigned' });
    });
  });
  eligibleAthleteIds.forEach((athleteId) => {
    const assignment = database.get(
      "SELECT id FROM program_assignments WHERE program_id = ? AND athlete_id = ? AND status = 'active'",
      [programId, athleteId]
    );
    addAuditLog(request.user.id, 'program_assigned', 'program_assignment', assignment.id, 'success', { athlete_id: athleteId, program_id: programId });
  });

  const successful = results.filter((result) => result.status === 'assigned').length;
  const skipped = results.filter((result) => result.status === 'skipped').length;
  const failed = results.filter((result) => result.status === 'failed').length;
  response.status(successful || skipped ? 200 : 400).json({
    message: `Assigned to ${successful} athlete${successful === 1 ? '' : 's'}; ${skipped} skipped; ${failed} failed.`,
    successful,
    skipped,
    failed,
    results
  });
});

app.put('/api/programs/:id', requireLogin, (request, response) => {
  const programId = Number(request.params.id);
  const program = getProgramById(programId);
  if (!program) return response.status(404).json({ message: 'Program not found.' });
  if (program.owner_user_id !== request.user.id) {
    return response.status(403).json({ message: 'You can only edit programs you own.' });
  }

  const body = request.body || {};
  const name = String(body.name || '').trim();
  const sport = String(body.sport || '').trim();
  const goal = String(body.goal || '').trim();
  const description = String(body.description || '').trim();
  const weeks = body.weeks;
  const durationWeeks = Number(body.duration_weeks || (Array.isArray(weeks) ? weeks.length : 0));
  const validSports = ['Swimming', 'Cycling', 'Running', 'Triathlon', 'Duathlon', 'Aquathlon'];

  if (!name || name.length > 120 || !validSports.includes(sport) || !goal || goal.length > 200 || description.length > 4000) {
    return response.status(400).json({ message: 'Provide a valid name, supported sport, goal, and description.' });
  }
  if (!Array.isArray(weeks) || weeks.length < 1 || weeks.length > 52 || weeks.length !== durationWeeks || !Number.isInteger(durationWeeks) || durationWeeks < 1 || durationWeeks > 52) {
    return response.status(400).json({ message: 'Programs must include between 1 and 52 weeks.' });
  }

  const weekNumbers = new Set();
  const normalizedWeeks = [];
  for (const [index, week] of weeks.entries()) {
    if (!week || typeof week !== 'object' || Array.isArray(week)) {
      return response.status(400).json({ message: 'Each program week must be a valid object.' });
    }
    const weekNumber = Number(week.week_number || index + 1);
    if (!Number.isInteger(weekNumber) || weekNumber < 1 || weekNumber > 52 || weekNumbers.has(weekNumber)) {
      return response.status(400).json({ message: 'Week numbers must be unique values from 1 to 52.' });
    }
    weekNumbers.add(weekNumber);

    if (week.sessions !== undefined && !Array.isArray(week.sessions)) {
      return response.status(400).json({ message: 'Week sessions must be an array.' });
    }
    const sessions = Array.isArray(week.sessions) ? week.sessions : [];
    if (sessions.length > 14) return response.status(400).json({ message: 'Each week can contain at most 14 sessions.' });
    const normalizedSessions = [];
    for (const session of sessions) {
      if (!session || typeof session !== 'object' || Array.isArray(session)) {
        return response.status(400).json({ message: 'Each workout session must be a valid object.' });
      }
      const day = String(session.day_of_week || '').trim();
      const period = String(session.session_period || '').trim().toUpperCase();
      const title = String(session.title || '').trim();
      const sessionSport = String(session.sport || '').trim();
      const duration = Number(session.duration_minutes || 0);
      const distance = Number(session.distance_km || 0);
      if (!VALID_DAYS.includes(day) || !VALID_SESSION_PERIODS.includes(period) || !title || title.length > 120) {
        return response.status(400).json({ message: 'Each session needs a valid day, AM/PM period, and workout name.' });
      }
      if (!sessionSport || sessionSport.length > 40 || !Number.isInteger(duration) || duration < 0 || duration > 1440 || !Number.isFinite(distance) || distance < 0 || distance > 1000) {
        return response.status(400).json({ message: 'Check the session discipline, duration, and distance values.' });
      }
      const duplicateSlot = normalizedSessions.some((entry) => entry.day_of_week === day && entry.session_period === period);
      if (duplicateSlot) return response.status(400).json({ message: 'A day can have only one AM and one PM session.' });
      normalizedSessions.push({
        day_of_week: day,
        session_period: period,
        title,
        sport: sessionSport,
        description: String(session.description || '').trim().slice(0, 2000),
        duration_minutes: duration,
        distance_km: distance,
        intensity: String(session.intensity || '').trim().slice(0, 60),
        notes: String(session.notes || '').trim().slice(0, 1000)
      });
    }
    normalizedWeeks.push({ week_number: weekNumber, sessions: normalizedSessions });
  }
  if (weekNumbers.size !== durationWeeks || Array.from({ length: durationWeeks }, (_, index) => weekNumbers.has(index + 1)).some((exists) => !exists)) {
    return response.status(400).json({ message: 'Program weeks must be numbered consecutively from week 1.' });
  }

  const startDate = body.start_date ? String(body.start_date).slice(0, 10) : null;
  database.transaction(() => {
    database.run(
      'UPDATE programs SET name = ?, sport = ?, goal = ?, description = ?, duration_weeks = ?, start_date = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
      [name, sport, goal, description, durationWeeks, startDate, programId]
    );
    const existingWeeks = new Map(database.all('SELECT id, week_number FROM program_weeks WHERE program_id = ?', [programId]).map((week) => [week.week_number, week.id]));
    const retainedWeekIds = new Set();

    normalizedWeeks.forEach((week) => {
      let weekId = existingWeeks.get(week.week_number);
      if (!weekId) {
        weekId = database.run('INSERT INTO program_weeks (program_id, week_number) VALUES (?, ?)', [programId, week.week_number]).lastInsertRowid;
      }
      retainedWeekIds.add(weekId);

      const desiredSlots = new Set();
      week.sessions.forEach((session) => {
        const slot = `${session.day_of_week}:${session.session_period}`;
        desiredSlots.add(slot);
        const existingSession = database.get(
          'SELECT id FROM program_sessions WHERE week_id = ? AND day_of_week = ? AND session_period = ?',
          [weekId, session.day_of_week, session.session_period]
        );
        if (existingSession) {
          database.run(
            'UPDATE program_sessions SET title = ?, sport = ?, description = ?, duration_minutes = ?, distance_km = ?, intensity = ?, notes = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
            [session.title, session.sport, session.description, session.duration_minutes, session.distance_km, session.intensity, session.notes, existingSession.id]
          );
        } else {
          database.run(
            'INSERT INTO program_sessions (program_id, week_id, day_of_week, session_period, title, sport, description, duration_minutes, distance_km, intensity, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
            [programId, weekId, session.day_of_week, session.session_period, session.title, session.sport, session.description, session.duration_minutes, session.distance_km, session.intensity, session.notes]
          );
        }
      });

      database.all('SELECT id, day_of_week, session_period FROM program_sessions WHERE week_id = ?', [weekId])
        .filter((session) => !desiredSlots.has(`${session.day_of_week}:${session.session_period}`))
        .forEach((session) => database.run('DELETE FROM program_sessions WHERE id = ?', [session.id]));
    });

    existingWeeks.forEach((weekId) => {
      if (!retainedWeekIds.has(weekId)) database.run('DELETE FROM program_weeks WHERE id = ?', [weekId]);
    });
  });

  addAuditLog(request.user.id, 'program_updated', 'program', programId, 'success', { duration_weeks: durationWeeks });
  response.json({ message: 'Program updated. Existing athlete assignments were not changed.', program: serializeProgram(getProgramById(programId)) });
});

app.post('/api/programs/:id/duplicate', requireLogin, (request, response) => {
  const programId = Number(request.params.id);
  const source = getProgramById(programId);
  if (!source) return response.status(404).json({ message: 'Program not found.' });
  if (source.owner_user_id !== request.user.id) {
    return response.status(403).json({ message: 'You can only duplicate programs you own.' });
  }

  const copy = database.transaction(() => {
    const inserted = database.run(
      'INSERT INTO programs (owner_user_id, coach_id, athlete_id, name, sport, goal, description, duration_weeks, start_date) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [request.user.id, request.user.role === 'coach' ? request.user.id : null, request.user.role === 'athlete' ? request.user.id : null, `${source.name} copy`, source.sport, source.goal, source.description, source.duration_weeks, source.start_date]
    );
    const copyId = inserted.lastInsertRowid;
    const sourceWeeks = database.all('SELECT * FROM program_weeks WHERE program_id = ? ORDER BY week_number', [programId]);

    sourceWeeks.forEach((week) => {
      const copiedWeek = database.run('INSERT INTO program_weeks (program_id, week_number) VALUES (?, ?)', [copyId, week.week_number]);
      const sessions = database.all('SELECT * FROM program_sessions WHERE week_id = ?', [week.id]);
      sessions.forEach((session) => {
        database.run(
          'INSERT INTO program_sessions (program_id, week_id, day_of_week, session_period, title, sport, description, duration_minutes, distance_km, intensity, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          [copyId, copiedWeek.lastInsertRowid, session.day_of_week, session.session_period, session.title, session.sport, session.description, session.duration_minutes, session.distance_km, session.intensity, session.notes]
        );
      });
    });
    return copyId;
  });

  addAuditLog(request.user.id, 'program_duplicated', 'program', copy, 'success', { source_program_id: programId });
  response.status(201).json({ message: 'Program duplicated.', program: serializeProgram(getProgramById(copy)) });
});

app.delete('/api/programs/:id', requireLogin, (request, response) => {
  const programId = Number(request.params.id);
  const program = getProgramById(programId);
  if (!program) return response.status(404).json({ message: 'Program not found.' });
  if (program.owner_user_id !== request.user.id) {
    return response.status(403).json({ message: 'You can only delete programs you own.' });
  }

  const assignmentHistory = database.get('SELECT COUNT(*) AS count FROM program_assignments WHERE program_id = ?', [programId]);
  if (assignmentHistory.count) {
    return response.status(409).json({ message: 'This program has assignment history and cannot be deleted.' });
  }

  database.run('DELETE FROM programs WHERE id = ?', [programId]);
  addAuditLog(request.user.id, 'program_deleted', 'program', programId, 'success');
  response.json({ message: 'Program deleted.' });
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

  if (request.user.role === 'coach' && program.owner_user_id !== request.user.id) {
    return response.status(403).json({ message: 'This program is not available to your account.' });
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

  if (request.user.role === 'coach' && program.owner_user_id !== request.user.id) {
    return response.status(403).json({ message: 'This progress record is not available.' });
  }

  const assignment = request.user.role === 'athlete'
    ? database.get('SELECT * FROM program_assignments WHERE program_id = ? AND athlete_id = ? AND status = ?', [program.id, request.user.id, 'active'])
    : null;

  if (request.user.role !== 'coach' && !assignment && program.owner_user_id !== request.user.id && program.athlete_id !== request.user.id) {
    return response.status(403).json({ message: 'This progress record is not available.' });
  }

  let total = 0;
  let completed = 0;

  if (request.user.role === 'coach') {
    const aggregate = database.get(`
        SELECT COUNT(ass.id) AS total,
          COALESCE(SUM(CASE WHEN ass.completed = 1 AND LOWER(ass.title) <> 'rest' AND LOWER(ass.sport) <> 'rest' THEN 1 ELSE 0 END), 0) AS completed
      FROM program_assignments pa
      JOIN assignment_sessions ass ON ass.assignment_id = pa.id
      WHERE pa.program_id = ? AND pa.coach_id = ? AND pa.status = 'active'
        AND LOWER(ass.title) <> 'rest' AND LOWER(ass.sport) <> 'rest'
    `, [program.id, request.user.id]);
    total = aggregate.total;
    completed = aggregate.completed;
  } else if (assignment) {
    const rows = listAssignmentSessions(assignment.id);
    const trainingRows = rows.filter((row) => row.title.toLowerCase() !== 'rest' && row.sport.toLowerCase() !== 'rest');
    total = trainingRows.length;
    completed = trainingRows.filter((row) => Number(row.completed) === 1).length;
  } else {
    const rows = listProgramSessions(program.id).filter((row) => row.title.toLowerCase() !== 'rest' && row.sport.toLowerCase() !== 'rest');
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
  if (session.title.toLowerCase() === 'rest' || session.sport.toLowerCase() === 'rest') {
    return response.status(400).json({ message: 'Rest sessions cannot be marked as completed workouts.' });
  }

  const assignment = database.get("SELECT * FROM program_assignments WHERE id = ? AND athlete_id = ? AND status = 'active'", [session.assignment_id, request.user.id]);
  if (!assignment) {
    return response.status(403).json({ message: 'You can only update your own assigned workout completion.' });
  }

  const body = request.body || {};
  const hasCompletionUpdate = Object.prototype.hasOwnProperty.call(body, 'completed');
  if (hasCompletionUpdate && ![true, false, 0, 1, 'true', 'false', '0', '1'].includes(body.completed)) {
    return response.status(400).json({ message: 'Completion must be true or false.' });
  }
  const completed = hasCompletionUpdate
    ? body.completed === true || body.completed === 1 || body.completed === 'true' || body.completed === '1'
    : Number(session.completed) === 1;
  const note = String(body.athlete_completion_notes || session.athlete_completion_notes || '').trim();
  if (note.length > 2000) {
    return response.status(400).json({ message: 'Workout notes must be 2000 characters or fewer.' });
  }

  database.run(
    'UPDATE assignment_sessions SET completed = ?, completed_at = ?, athlete_completion_notes = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
    [completed ? 1 : 0, completed ? new Date().toISOString() : null, note, session.id]
  );

  const saved = database.get('SELECT * FROM assignment_sessions WHERE id = ?', [session.id]);
  addAuditLog(request.user.id, 'workout_completed', 'assignment_session', saved.id, 'success', { completed: completed ? 1 : 0 });
  response.json({ message: completed ? 'Workout marked complete.' : 'Workout marked incomplete.', session: sanitizeProgramSession(saved) });
});

app.get('/health', (request, response) => {
  response.status(200).json({ status: 'ok' });
});

const privateStaticPath = /(^|\/)(?:\.env(?:\..*)?|.*\.(?:db|sqlite|sqlite3|wal|shm|log|bak|backup)(?:[-.].*)?)$/i;
app.use((request, response, next) => {
  if (privateStaticPath.test(request.path)) {
    return response.status(404).end();
  }
  next();
});

app.use(express.static(publicDir));
app.get('/vendor/html2canvas.min.js', (request, response) => {
  response.sendFile(path.join(__dirname, 'node_modules', 'html2canvas', 'dist', 'html2canvas.min.js'));
});
app.get('*', (request, response) => {
  response.sendFile(path.join(publicDir, 'index.html'));
});

app.use((error, request, response, next) => {
  console.error('Unhandled server error:', error);
  response.status(500).json({ message: 'Something went wrong while processing your request.' });
});

function startServer(port = Number(process.env.PORT || 3000), host = '0.0.0.0') {
  return new Promise((resolve) => {
    const server = app.listen(port, host, () => resolve(server));
  });
}

function stopServer(server) {
  return new Promise((resolve, reject) => {
    if (!server) return resolve();
    server.close((error) => {
      if (error) reject(error);
      else {
        sessionStore.close();
        database.close();
        resolve();
      }
    });
  });
}

if (require.main === module) {
  const port = Number(process.env.PORT || 3000);
  startServer(port).then((server) => {
    console.log(`TRIDAVSUR is running on http://localhost:${server.address().port}`);
    const shutdown = () => stopServer(server).then(() => process.exit(0)).catch((error) => {
      console.error('Unable to close server resources:', error.message);
      process.exit(1);
    });
    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);
  }).catch((error) => {
    console.error('Unable to start server:', error);
    process.exit(1);
  });
}

module.exports = { app, startServer, stopServer };
