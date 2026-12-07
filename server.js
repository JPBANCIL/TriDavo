const express = require('express');
const session = require('express-session');
const bcrypt = require('bcryptjs');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
if (typeof process.loadEnvFile === 'function' && fs.existsSync(path.join(__dirname, '.env'))) {
  process.loadEnvFile(path.join(__dirname, '.env'));
}
const database = require('./database/database');
const PostgresSessionStore = require('./database/session-store');

const app = express();
const publicDir = path.join(__dirname, 'public');
const isProduction = process.env.NODE_ENV === 'production';
const asyncRoute = (handler) => (request, response, next) => Promise.resolve(handler(request, response, next)).catch(next);
if (isProduction && !process.env.DATABASE_URL) throw new Error('DATABASE_URL must be configured in production.');
const sessionSecret = process.env.SESSION_SECRET || (isProduction ? '' : 'tridavsur-local-secret');

if (isProduction && sessionSecret.length < 32) {
  throw new Error('SESSION_SECRET must contain at least 32 characters in production.');
}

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
const sessionStore = new PostgresSessionStore();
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
  if (request.method !== 'DELETE' && !request.is('application/json')) {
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
  max: process.env.NODE_ENV === 'test' ? 1000 : 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: 'Too many authentication attempts. Please try again later.' }
});

app.use('/api', async (request, response, next) => {
  try {
    if (request.session.userId) {
      request.user = await database.get('SELECT id, full_name, email, role, account_status FROM users WHERE id = ?', [request.session.userId]);
      if (!request.user || request.user.account_status === 'SUSPENDED') {
        await new Promise((resolve) => request.session.destroy(() => resolve()));
        request.user = null;
      }
    }
    next();
  } catch (error) {
    next(error);
  }
});

function publicUser(user) {
  if (!user) return null;
  return { id: user.id, full_name: user.full_name, email: user.email, role: user.role, account_status: user.account_status || 'ACTIVE' };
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

const requireAdmin = [requireLogin, requireRole('admin')];

function normalizeEmail(value) {
  return String(value || '').trim().toLowerCase();
}

function validText(value, minLength = 1) {
  return typeof value === 'string' && value.trim().length >= minLength;
}

function isValidUserRole(value) {
  return value === 'coach' || value === 'athlete';
}

const INITIAL_ADMIN_NAME = 'TRIDAVSUR Administrator';
const INITIAL_ADMIN_EMAIL = 'admin@tridavo.com';

async function ensureInitialAdministrator() {
  const name = INITIAL_ADMIN_NAME;
  const email = INITIAL_ADMIN_EMAIL;
  const password = String(process.env.ADMIN_PASSWORD || '');
  if (process.env.ADMIN_PASSWORD === undefined) return null;

  if (password.length < 8 || password.length > 72 || !/[A-Za-z]/.test(password) || !/[0-9]/.test(password)) {
    throw new Error('ADMIN_PASSWORD must contain at least 8 characters including a letter and number.');
  }

  const existing = await database.get('SELECT id, role FROM users WHERE LOWER(email) = ?', [email]);
  if (existing) {
    if (existing.role === 'admin') return existing;
    throw new Error('Administrator bootstrap email belongs to an existing non-administrator account.');
  }

  const passwordHash = await bcrypt.hash(password, 10);
  const result = await database.run(
    'INSERT INTO users (full_name, email, password_hash, role, account_status) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING RETURNING id',
    [name, email, passwordHash, 'admin', 'ACTIVE']
  );
  if (!result.rows[0]) throw new Error('Administrator bootstrap could not create the initial account safely.');
  await addAuditLog(result.rows[0].id, 'initial_administrator_created', 'user', result.rows[0].id, 'success', { role: 'admin' });
  return database.get('SELECT id, role FROM users WHERE id = ?', [result.rows[0].id]);
}

async function addAuditLog(actorUserId, action, resourceType, resourceId, outcome, metadata = {}) {
  try {
    await database.run(
      'INSERT INTO audit_logs (actor_user_id, action, resource_type, resource_id, outcome, metadata) VALUES (?, ?, ?, ?, ?, ?)',
      [actorUserId || null, action, resourceType || null, resourceId || null, outcome || 'ok', JSON.stringify(metadata || {})]
    );
  } catch (error) {
    console.warn('Audit log write failed.');
  }
}

async function getProgramById(id) {
  return database.get('SELECT * FROM programs WHERE id = ?', [id]);
}

async function getCoachRelationship(coachId, athleteId) {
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

async function listProgramSessions(programId) {
  return database.all(`
    SELECT ps.*, pw.week_number
    FROM program_sessions ps
    INNER JOIN program_weeks pw ON pw.id = ps.week_id
    WHERE ps.program_id = ?
    ORDER BY pw.week_number, CASE ps.day_of_week
      WHEN 'Monday' THEN 1 WHEN 'Tuesday' THEN 2 WHEN 'Wednesday' THEN 3 WHEN 'Thursday' THEN 4 WHEN 'Friday' THEN 5 WHEN 'Saturday' THEN 6 ELSE 7 END, ps.session_period
  `, [programId]);
}

async function listAssignmentSessions(assignmentId) {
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

async function cloneAssignmentSessions(programId, assignmentId) {
  const sourceSessions = await listProgramSessions(programId);
  const insertSql = `
    INSERT INTO assignment_sessions (
      assignment_id, source_session_id, week_number, day_of_week, session_period,
      title, sport, description, duration_minutes, distance_km, intensity, notes,
      completed, completed_at, athlete_completion_notes
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, FALSE, NULL, '')
  `;

  for (const session of sourceSessions) {
    await database.run(insertSql, [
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
  }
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
  const activeProgramSports = await database.all("SELECT name FROM sports WHERE status = 'ACTIVE'");
  const activeProgramNames = activeProgramSports.map((entry) => entry.name);

  if (!fullName || fullName.length > 120 || !activeProgramNames.includes(sport) || !goal || goal.length > 200 || description.length > 4000) {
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
      const activeSessionSports = await database.all("SELECT name FROM sports WHERE status = 'ACTIVE'");
      const activeSessionNames = activeSessionSports.map((entry) => entry.name);
      if (!VALID_DAYS.includes(day) || !VALID_SESSION_PERIODS.includes(period) || !title || title.length > 120 || !activeSessionNames.includes(sessionSport)) {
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

  const programRecord = await database.transaction(async () => {
    const result = await database.run(
      'INSERT INTO programs (owner_user_id, coach_id, athlete_id, name, sport, goal, description, duration_weeks, start_date) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id',
      [user.id, user.role === 'coach' ? user.id : null, user.role === 'athlete' ? user.id : null, fullName, sport, goal, description, durationWeeks, startDate]
    );

    const programId = result.rows[0].id;
    for (const week of normalizedWeeks) {
      const weekResult = await database.run('INSERT INTO program_weeks (program_id, week_number) VALUES (?, ?) RETURNING id', [programId, week.week_number]);
      const weekId = weekResult.rows[0].id;
      for (const session of week.sessions) {
        await database.run(
          'INSERT INTO program_sessions (program_id, week_id, day_of_week, session_period, title, sport, description, duration_minutes, distance_km, intensity, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          [programId, weekId, session.day_of_week, session.session_period, session.title, session.sport, session.description, session.duration_minutes, session.distance_km, session.intensity, session.notes]
        );
      }
    }

    return { programId, weeks: normalizedWeeks };
  });

  const programResult = programRecord;
  const storedProgram = await getProgramById(programResult.programId);
  await addAuditLog(user.id, 'program_created', 'program', storedProgram.id, 'success', { sport: storedProgram.sport });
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

    const passwordHash = await bcrypt.hash(password, 10);
    const result = await database.run(
      'INSERT INTO users (full_name, email, password_hash, role) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING RETURNING id',
      [fullName, email, passwordHash, role]
    );
    if (!result.rows[0]) {
      return response.status(409).json({ message: 'An account with that email already exists.' });
    }

    const user = await database.get('SELECT id, full_name, email, role FROM users WHERE id = ?', [result.rows[0].id]);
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
    console.error('Register failed.');
    response.status(500).json({ message: 'Could not create your account.' });
  }
});

app.post('/api/auth/login', authLimiter, async (request, response) => {
  try {
    const body = request.body || {};
    const email = normalizeEmail(body.email);
    const password = String(body.password || '');

    const user = await database.get('SELECT * FROM users WHERE LOWER(email) = ?', [email]);
    if (!user) {
      addAuditLog(null, 'login_failed', 'user', null, 'denied', { reason: 'unknown_account' });
      return response.status(401).json({ message: 'Email or password is incorrect.' });
    }

    if (user.account_status === 'SUSPENDED') {
      addAuditLog(user.id, 'login_failed', 'user', user.id, 'denied', { reason: 'account_suspended' });
      return response.status(403).json({ message: 'This account is suspended.' });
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
        if (user.role === 'admin') addAuditLog(user.id, 'administrator_login', 'session', user.id, 'success', { role: 'admin' });
        response.json({ message: 'Welcome back.', user: safeUser });
      });
    });
  } catch (error) {
    console.error('Login failed.');
    response.status(500).json({ message: 'Could not log you in.' });
  }
});

app.post('/api/auth/logout', requireLogin, asyncRoute(async (request, response) => {
  const userId = request.user.id;
  try {
    await new Promise((resolve, reject) => request.session.destroy((error) => error ? reject(error) : resolve()));
    await addAuditLog(userId, 'logout', 'session', userId, 'success');
    response.clearCookie('connect.sid', {
      httpOnly: true,
      sameSite: 'lax',
      secure: isProduction,
      path: '/',
    });
    response.json({ message: 'Logged out.' });
  } catch {
    response.status(500).json({ message: 'Could not log you out securely.' });
  }
}));

app.get('/api/auth/me', asyncRoute(async (request, response) => {
  if (!request.session.userId) {
    return response.json({ user: null });
  }
  const user = await database.get('SELECT id, full_name, email, role, account_status FROM users WHERE id = ?', [request.session.userId]);
  response.json({ user: publicUser(user) });
}));

app.get('/api/sports', requireLogin, asyncRoute(async (request, response) => {
  const sports = await database.all("SELECT id, name, description FROM sports WHERE status = 'ACTIVE' ORDER BY name ASC");
  response.json({ sports });
}));

app.get('/api/coaches', requireLogin, asyncRoute(async (request, response) => {
  const coaches = await database.all('SELECT id, full_name, role FROM users WHERE role = ?', ['coach']);
  response.json({ coaches });
}));

app.get('/api/coach-applications', requireLogin, asyncRoute(async (request, response) => {
  if (request.user.role === 'coach') {
    const applications = await database.all(`
      SELECT ca.*, u.full_name AS athlete_name, u.email AS athlete_email
      FROM coach_applications ca
      JOIN users u ON u.id = ca.athlete_id
      WHERE ca.coach_id = ?
      ORDER BY ca.created_at DESC, ca.id DESC
    `, [request.user.id]);
    return response.json({ applications });
  }

  if (request.user.role === 'athlete') {
    const applications = await database.all(`
      SELECT ca.*, u.full_name AS coach_name, u.email AS coach_email
      FROM coach_applications ca
      JOIN users u ON u.id = ca.coach_id
      WHERE ca.athlete_id = ?
      ORDER BY ca.created_at DESC, ca.id DESC
    `, [request.user.id]);
    return response.json({ applications });
  }

  return response.status(403).json({ message: 'Unsupported role.' });
}));

app.post('/api/coach-applications', requireLogin, asyncRoute(async (request, response) => {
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

  const coach = await database.get('SELECT id, full_name, role FROM users WHERE id = ? AND role = ?', [coachId, 'coach']);
  if (!coach) {
    return response.status(404).json({ message: 'Coach not found.' });
  }

  const duplicate = await database.get(
    "SELECT id FROM coach_applications WHERE coach_id = ? AND athlete_id = ? AND status = 'pending'",
    [coachId, request.user.id]
  );

  if (duplicate) {
    return response.status(409).json({ message: 'A pending application already exists for this coach.' });
  }
  if (await getCoachRelationship(coachId, request.user.id)) {
    return response.status(409).json({ message: 'You are already connected with this coach.' });
  }

  const result = await database.run(
    'INSERT INTO coach_applications (coach_id, athlete_id, message, status) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING RETURNING id',
    [coachId, request.user.id, message, 'pending']
  );
  if (!result.rows[0]) {
    return response.status(409).json({ message: 'A pending application already exists for this coach.' });
  }

  await addAuditLog(request.user.id, 'coach_application_submitted', 'coach_application', result.rows[0].id, 'success', { coach_id: coachId });
  response.status(201).json({ message: 'Application submitted.', application: { id: result.rows[0].id, coach_id: coachId, athlete_id: request.user.id, status: 'pending' } });
}));

app.put('/api/coach-applications/:id', requireLogin, asyncRoute(async (request, response) => {
  if (request.user.role !== 'coach') {
    return response.status(403).json({ message: 'Only coaches can manage applications.' });
  }

  const status = String((request.body || {}).status || '').trim().toLowerCase();
  if (!['accepted', 'rejected'].includes(status)) {
    return response.status(400).json({ message: 'Use accepted or rejected status.' });
  }

  const application = await database.get('SELECT * FROM coach_applications WHERE id = ?', [request.params.id]);
  if (!application) {
    return response.status(404).json({ message: 'Application not found.' });
  }
  if (application.coach_id !== request.user.id) {
    return response.status(403).json({ message: 'You can only manage applications addressed to you.' });
  }
  if (application.status !== 'pending') {
    return response.status(409).json({ message: 'Only pending applications can be changed.' });
  }

  await database.run('UPDATE coach_applications SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?', [status, request.params.id]);
  await addAuditLog(request.user.id, `application_${status}`, 'coach_application', application.id, 'success', { athlete_id: application.athlete_id });
  response.json({ message: `Application ${status}.` });
}));

app.get('/api/coach/summary', requireLogin, requireRole('coach'), asyncRoute(async (request, response) => {
  const acceptedAthletes = (await database.get(
    "SELECT COUNT(DISTINCT athlete_id) AS count FROM coach_applications WHERE coach_id = ? AND status = 'accepted'",
    [request.user.id]
  )).count;
  const pendingApplications = (await database.get(
    "SELECT COUNT(*) AS count FROM coach_applications WHERE coach_id = ? AND status = 'pending'",
    [request.user.id]
  )).count;
  const programs = (await database.get('SELECT COUNT(*) AS count FROM programs WHERE owner_user_id = ? AND coach_id = ?', [request.user.id, request.user.id])).count;
  const assignments = (await database.get(
    "SELECT COUNT(*) AS count FROM program_assignments WHERE coach_id = ? AND status = 'active'",
    [request.user.id]
  )).count;
  const progress = await database.get(`
    SELECT COUNT(ass.id) AS total_workouts,
      COALESCE(SUM(CASE WHEN ass.completed IS TRUE AND LOWER(ass.title) <> 'rest' AND LOWER(ass.sport) <> 'rest' THEN 1 ELSE 0 END), 0) AS completed
    FROM program_assignments pa
    JOIN assignment_sessions ass ON ass.assignment_id = pa.id
    WHERE pa.coach_id = ? AND pa.status = 'active'
      AND LOWER(ass.title) <> 'rest' AND LOWER(ass.sport) <> 'rest'
  `, [request.user.id]);
  const recentActivity = await database.all(`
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
      WHERE pa.coach_id = ? AND pa.status = 'active' AND ass.completed IS TRUE
    ) recent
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
}));

app.get('/api/athlete/summary', requireLogin, requireRole('athlete'), asyncRoute(async (request, response) => {
  const progress = await database.get(`
    SELECT COUNT(ass.id) AS total_workouts,
      COALESCE(SUM(CASE WHEN ass.completed IS TRUE AND LOWER(ass.title) <> 'rest' AND LOWER(ass.sport) <> 'rest' THEN 1 ELSE 0 END), 0) AS completed
    FROM program_assignments pa
    JOIN assignment_sessions ass ON ass.assignment_id = pa.id
    WHERE pa.athlete_id = ? AND pa.status = 'active'
      AND LOWER(ass.title) <> 'rest' AND LOWER(ass.sport) <> 'rest'
  `, [request.user.id]);
  const weekly = await database.get(`
    SELECT COUNT(*) AS completed
    FROM assignment_sessions ass
    JOIN program_assignments pa ON pa.id = ass.assignment_id
    WHERE pa.athlete_id = ? AND pa.status = 'active' AND ass.completed IS TRUE
      AND LOWER(ass.title) <> 'rest' AND LOWER(ass.sport) <> 'rest'
      AND ass.completed_at >= CURRENT_TIMESTAMP - INTERVAL '7 days'
  `, [request.user.id]);
  response.json({
    total_workouts: progress.total_workouts,
    completed: progress.completed,
    completed_this_week: weekly.completed,
    completion_rate: progress.total_workouts ? Math.round(progress.completed / progress.total_workouts * 100) : 0,
  });
}));

app.get('/api/athletes', requireLogin, requireRole('coach'), asyncRoute(async (request, response) => {
  const athletes = await database.all(`
    WITH latest_assignments AS (
      SELECT athlete_id, MAX(assigned_at) AS assigned_at
      FROM program_assignments
      WHERE coach_id = ? AND status = 'active'
      GROUP BY athlete_id
    ), athlete_progress AS (
      SELECT pa.athlete_id,
        COUNT(CASE WHEN LOWER(ass.title) <> 'rest' AND LOWER(ass.sport) <> 'rest' THEN ass.id END) AS total_workouts,
        COUNT(CASE WHEN ass.completed IS TRUE AND LOWER(ass.title) <> 'rest' AND LOWER(ass.sport) <> 'rest' THEN ass.id END) AS completed_workouts,
        MAX(CASE WHEN ass.completed IS TRUE THEN ass.completed_at END) AS last_training_activity
      FROM program_assignments pa
      LEFT JOIN assignment_sessions ass ON ass.assignment_id = pa.id
      WHERE pa.coach_id = ? AND pa.status = 'active'
      GROUP BY pa.athlete_id
    )
    SELECT u.id, u.full_name, u.email, ca.status, MAX(ca.updated_at) AS last_updated,
      p.name AS current_program,
      COALESCE(ap.total_workouts, 0) AS total_workouts,
      COALESCE(ap.completed_workouts, 0) AS completed_workouts,
      ap.last_training_activity
    FROM coach_applications ca
    JOIN users u ON u.id = ca.athlete_id
    LEFT JOIN latest_assignments la ON la.athlete_id = u.id
    LEFT JOIN program_assignments latest_pa ON latest_pa.athlete_id = la.athlete_id AND latest_pa.coach_id = ?
      AND latest_pa.status = 'active' AND latest_pa.assigned_at = la.assigned_at
    LEFT JOIN programs p ON p.id = latest_pa.program_id
    LEFT JOIN athlete_progress ap ON ap.athlete_id = u.id
    WHERE ca.coach_id = ? AND ca.status = 'accepted'
    GROUP BY u.id, u.full_name, u.email, ca.status, p.name, ap.total_workouts, ap.completed_workouts, ap.last_training_activity
    ORDER BY u.full_name ASC
  `, [request.user.id, request.user.id, request.user.id, request.user.id]);
  response.json({ athletes });
}));

app.get('/api/athletes/:id', requireLogin, requireRole('coach'), asyncRoute(async (request, response) => {
  const athleteId = Number(request.params.id);
  if (!Number.isSafeInteger(athleteId) || athleteId < 1) return response.status(400).json({ message: 'Select a valid athlete.' });
  const relationship = await getCoachRelationship(request.user.id, athleteId);
  if (!relationship) return response.status(404).json({ message: 'Athlete not found in your roster.' });

  const athlete = await database.get('SELECT id, full_name, email, created_at FROM users WHERE id = ? AND role = ?', [athleteId, 'athlete']);
  if (!athlete) return response.status(404).json({ message: 'Athlete not found in your roster.' });

  const assignments = await database.all(`
    SELECT pa.id AS assignment_id, pa.status, pa.assigned_at, p.id AS program_id, p.name, p.sport, p.goal,
      COUNT(CASE WHEN LOWER(ass.title) <> 'rest' AND LOWER(ass.sport) <> 'rest' THEN ass.id END) AS total_workouts,
      COALESCE(SUM(CASE WHEN ass.completed IS TRUE AND LOWER(ass.title) <> 'rest' AND LOWER(ass.sport) <> 'rest' THEN 1 ELSE 0 END), 0) AS completed_workouts,
      MAX(ass.completed_at) AS last_training_activity
    FROM program_assignments pa
    JOIN programs p ON p.id = pa.program_id
    LEFT JOIN assignment_sessions ass ON ass.assignment_id = pa.id
    WHERE pa.coach_id = ? AND pa.athlete_id = ?
    GROUP BY pa.id, p.id
    ORDER BY pa.assigned_at DESC
  `, [request.user.id, athleteId]);
  const summaries = await Promise.all(assignments.map(async (assignment) => ({
    ...assignment,
    completion_rate: assignment.total_workouts ? Math.round(assignment.completed_workouts / assignment.total_workouts * 100) : 0,
    sessions: (await listAssignmentSessions(assignment.assignment_id)).map(sanitizeProgramSession),
  })));

  response.json({ athlete: publicUser(athlete), assignments: summaries });
}));

app.get('/api/programs', requireLogin, asyncRoute(async (request, response) => {
  if (request.user.role === 'coach') {
    const ownPrograms = await database.all('SELECT * FROM programs WHERE owner_user_id = ? ORDER BY created_at DESC', [request.user.id]);
    return response.json({ programs: ownPrograms.map(serializeProgram) });
  }

  const personalPrograms = await database.all('SELECT * FROM programs WHERE owner_user_id = ? AND athlete_id = ? ORDER BY created_at DESC', [request.user.id, request.user.id]);
  const assignedPrograms = await database.all(`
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
}));

app.post('/api/programs', requireLogin, asyncRoute(async (request, response) => {
  await createProgramForUser(request, response);
}));

app.post('/api/programs/:id/assignments', requireLogin, requireRole('coach'), asyncRoute(async (request, response) => {
  const programId = Number(request.params.id);
  const athleteIds = request.body && request.body.athlete_ids;

  if (!Number.isSafeInteger(programId) || programId < 1) {
    return response.status(400).json({ message: 'Select a valid program.' });
  }
  if (!Array.isArray(athleteIds) || athleteIds.length === 0 || athleteIds.length > 100) {
    return response.status(400).json({ message: 'Select between 1 and 100 athletes.' });
  }

  const program = await getProgramById(programId);
  if (!program) {
    return response.status(404).json({ message: 'Program not found.' });
  }
  if (program.owner_user_id !== request.user.id || program.coach_id !== request.user.id) {
    return response.status(403).json({ message: 'You can only assign programs you own.' });
  }

  const results = [];
  const eligibleAthleteIds = [];
  const seenAthleteIds = new Set();

  for (const value of athleteIds) {
    const athleteId = Number(value);
    if (!Number.isSafeInteger(athleteId) || athleteId < 1) {
      results.push({ athlete_id: value, status: 'failed', reason: 'invalid_id' });
      continue;
    }
    if (seenAthleteIds.has(athleteId)) {
      results.push({ athlete_id: athleteId, status: 'skipped', reason: 'duplicate_selection' });
      continue;
    }
    seenAthleteIds.add(athleteId);

    if (!await getCoachRelationship(request.user.id, athleteId)) {
      results.push({ athlete_id: athleteId, status: 'failed', reason: 'not_eligible' });
      continue;
    }

    const existing = await database.get(
      "SELECT id FROM program_assignments WHERE program_id = ? AND athlete_id = ? AND status = 'active'",
      [programId, athleteId]
    );
    if (existing) {
      results.push({ athlete_id: athleteId, status: 'skipped', reason: 'already_assigned' });
      continue;
    }

    eligibleAthleteIds.push(athleteId);
  }

  await database.transaction(async () => {
    for (const athleteId of eligibleAthleteIds) {
      const assignmentResult = await database.run(
        'INSERT INTO program_assignments (program_id, coach_id, athlete_id, status) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING RETURNING id',
        [programId, request.user.id, athleteId, 'active']
      );
      if (!assignmentResult.rows[0]) {
        results.push({ athlete_id: athleteId, status: 'skipped', reason: 'already_assigned' });
        continue;
      }
      const assignmentId = assignmentResult.rows[0].id;
      await cloneAssignmentSessions(programId, assignmentId);
      results.push({ athlete_id: athleteId, assignment_id: assignmentId, status: 'assigned' });
    }
  });
  for (const result of results.filter((entry) => entry.status === 'assigned')) {
    await addAuditLog(request.user.id, 'program_assigned', 'program_assignment', result.assignment_id, 'success', { athlete_id: result.athlete_id, program_id: programId });
  }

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
}));

app.put('/api/programs/:id', requireLogin, asyncRoute(async (request, response) => {
  const programId = Number(request.params.id);
  const program = await getProgramById(programId);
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
  const activeSports = await database.all("SELECT name FROM sports WHERE status = 'ACTIVE'");
  const validSports = activeSports.map((entry) => entry.name);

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
      if (!sessionSport || sessionSport.length > 40 || !validSports.includes(sessionSport) || !Number.isInteger(duration) || duration < 0 || duration > 1440 || !Number.isFinite(distance) || distance < 0 || distance > 1000) {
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
  await database.transaction(async () => {
    await database.run(
      'UPDATE programs SET name = ?, sport = ?, goal = ?, description = ?, duration_weeks = ?, start_date = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
      [name, sport, goal, description, durationWeeks, startDate, programId]
    );
    const existingWeeks = new Map((await database.all('SELECT id, week_number FROM program_weeks WHERE program_id = ?', [programId])).map((week) => [week.week_number, week.id]));
    const retainedWeekIds = new Set();

    for (const week of normalizedWeeks) {
      let weekId = existingWeeks.get(week.week_number);
      if (!weekId) {
        const insertedWeek = await database.run('INSERT INTO program_weeks (program_id, week_number) VALUES (?, ?) RETURNING id', [programId, week.week_number]);
        weekId = insertedWeek.rows[0].id;
      }
      retainedWeekIds.add(weekId);

      const desiredSlots = new Set();
      for (const session of week.sessions) {
        const slot = `${session.day_of_week}:${session.session_period}`;
        desiredSlots.add(slot);
        const existingSession = await database.get(
          'SELECT id FROM program_sessions WHERE week_id = ? AND day_of_week = ? AND session_period = ?',
          [weekId, session.day_of_week, session.session_period]
        );
        if (existingSession) {
          await database.run(
            'UPDATE program_sessions SET title = ?, sport = ?, description = ?, duration_minutes = ?, distance_km = ?, intensity = ?, notes = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
            [session.title, session.sport, session.description, session.duration_minutes, session.distance_km, session.intensity, session.notes, existingSession.id]
          );
        } else {
          await database.run(
            'INSERT INTO program_sessions (program_id, week_id, day_of_week, session_period, title, sport, description, duration_minutes, distance_km, intensity, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
            [programId, weekId, session.day_of_week, session.session_period, session.title, session.sport, session.description, session.duration_minutes, session.distance_km, session.intensity, session.notes]
          );
        }
      }

      const storedSessions = await database.all('SELECT id, day_of_week, session_period FROM program_sessions WHERE week_id = ?', [weekId]);
      for (const session of storedSessions.filter((entry) => !desiredSlots.has(`${entry.day_of_week}:${entry.session_period}`))) {
        await database.run('DELETE FROM program_sessions WHERE id = ?', [session.id]);
      }
    }

    for (const weekId of existingWeeks.values()) {
      if (!retainedWeekIds.has(weekId)) await database.run('DELETE FROM program_weeks WHERE id = ?', [weekId]);
    }
  });

  await addAuditLog(request.user.id, 'program_updated', 'program', programId, 'success', { duration_weeks: durationWeeks });
  response.json({ message: 'Program updated. Existing athlete assignments were not changed.', program: serializeProgram(await getProgramById(programId)) });
}));

app.post('/api/programs/:id/duplicate', requireLogin, asyncRoute(async (request, response) => {
  const programId = Number(request.params.id);
  const source = await getProgramById(programId);
  if (!source) return response.status(404).json({ message: 'Program not found.' });
  if (source.owner_user_id !== request.user.id) {
    return response.status(403).json({ message: 'You can only duplicate programs you own.' });
  }

  const copy = await database.transaction(async () => {
    const inserted = await database.run(
      'INSERT INTO programs (owner_user_id, coach_id, athlete_id, name, sport, goal, description, duration_weeks, start_date) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id',
      [request.user.id, request.user.role === 'coach' ? request.user.id : null, request.user.role === 'athlete' ? request.user.id : null, `${source.name} copy`, source.sport, source.goal, source.description, source.duration_weeks, source.start_date]
    );
    const copyId = inserted.rows[0].id;
    const sourceWeeks = await database.all('SELECT * FROM program_weeks WHERE program_id = ? ORDER BY week_number', [programId]);

    for (const week of sourceWeeks) {
      const copiedWeek = await database.run('INSERT INTO program_weeks (program_id, week_number) VALUES (?, ?) RETURNING id', [copyId, week.week_number]);
      const sessions = await database.all('SELECT * FROM program_sessions WHERE week_id = ?', [week.id]);
      for (const session of sessions) {
        await database.run(
          'INSERT INTO program_sessions (program_id, week_id, day_of_week, session_period, title, sport, description, duration_minutes, distance_km, intensity, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          [copyId, copiedWeek.rows[0].id, session.day_of_week, session.session_period, session.title, session.sport, session.description, session.duration_minutes, session.distance_km, session.intensity, session.notes]
        );
      }
    }
    return copyId;
  });

  await addAuditLog(request.user.id, 'program_duplicated', 'program', copy, 'success', { source_program_id: programId });
  response.status(201).json({ message: 'Program duplicated.', program: serializeProgram(await getProgramById(copy)) });
}));

app.delete('/api/programs/:id', requireLogin, asyncRoute(async (request, response) => {
  const programId = Number(request.params.id);
  const program = await getProgramById(programId);
  if (!program) return response.status(404).json({ message: 'Program not found.' });
  if (program.owner_user_id !== request.user.id) {
    return response.status(403).json({ message: 'You can only delete programs you own.' });
  }

  const assignmentHistory = await database.get('SELECT COUNT(*) AS count FROM program_assignments WHERE program_id = ?', [programId]);
  if (assignmentHistory.count) {
    return response.status(409).json({ message: 'This program has assignment history and cannot be deleted.' });
  }

  await database.run('DELETE FROM programs WHERE id = ?', [programId]);
  await addAuditLog(request.user.id, 'program_deleted', 'program', programId, 'success');
  response.json({ message: 'Program deleted.' });
}));

app.get('/api/programs/:id', requireLogin, asyncRoute(async (request, response) => {
  const program = await getProgramById(request.params.id);
  if (!program) {
    return response.status(404).json({ message: 'Program not found.' });
  }

  const allowedForCoach = request.user.role === 'coach' && program.owner_user_id === request.user.id;
  const athleteAssignment = request.user.role === 'athlete'
    ? await database.get('SELECT id FROM program_assignments WHERE program_id = ? AND athlete_id = ? AND status = ?', [program.id, request.user.id, 'active'])
    : null;
  const allowedForAthlete = request.user.role === 'athlete' && (program.owner_user_id === request.user.id || program.athlete_id === request.user.id || !!athleteAssignment);

  if (!allowedForCoach && !allowedForAthlete) {
    return response.status(403).json({ message: 'This program is not available to your account.' });
  }

  const sessions = await listProgramSessions(program.id);
  response.json({ program: serializeProgram(program), sessions: sessions.map(sanitizeProgramSession) });
}));

app.get('/api/programs/:id/sessions', requireLogin, asyncRoute(async (request, response) => {
  const program = await getProgramById(request.params.id);
  if (!program) {
    return response.status(404).json({ message: 'Program not found.' });
  }

  if (request.user.role === 'coach' && program.owner_user_id !== request.user.id) {
    return response.status(403).json({ message: 'This program is not available to your account.' });
  }

  const assignment = request.user.role === 'athlete'
    ? await database.get('SELECT * FROM program_assignments WHERE program_id = ? AND athlete_id = ? AND status = ?', [program.id, request.user.id, 'active'])
    : null;

  if (request.user.role === 'athlete' && !assignment && program.owner_user_id !== request.user.id && program.athlete_id !== request.user.id) {
    return response.status(403).json({ message: 'This program is not assigned to you.' });
  }

  if (request.user.role === 'athlete' && assignment) {
    const sessions = (await listAssignmentSessions(assignment.id)).map(sanitizeProgramSession);
    return response.json({ assignment_id: assignment.id, sessions });
  }

  const sessions = (await listProgramSessions(program.id)).map(sanitizeProgramSession);
  response.json({ assignment_id: null, sessions });
}));

app.get('/api/programs/:id/progress', requireLogin, asyncRoute(async (request, response) => {
  const program = await getProgramById(request.params.id);
  if (!program) {
    return response.status(404).json({ message: 'Program not found.' });
  }

  if (request.user.role === 'coach' && program.owner_user_id !== request.user.id) {
    return response.status(403).json({ message: 'This progress record is not available.' });
  }

  const assignment = request.user.role === 'athlete'
    ? await database.get('SELECT * FROM program_assignments WHERE program_id = ? AND athlete_id = ? AND status = ?', [program.id, request.user.id, 'active'])
    : null;

  if (request.user.role !== 'coach' && !assignment && program.owner_user_id !== request.user.id && program.athlete_id !== request.user.id) {
    return response.status(403).json({ message: 'This progress record is not available.' });
  }

  let total = 0;
  let completed = 0;

  if (request.user.role === 'coach') {
    const aggregate = await database.get(`
        SELECT COUNT(ass.id) AS total,
          COALESCE(SUM(CASE WHEN ass.completed IS TRUE AND LOWER(ass.title) <> 'rest' AND LOWER(ass.sport) <> 'rest' THEN 1 ELSE 0 END), 0) AS completed
      FROM program_assignments pa
      JOIN assignment_sessions ass ON ass.assignment_id = pa.id
      WHERE pa.program_id = ? AND pa.coach_id = ? AND pa.status = 'active'
        AND LOWER(ass.title) <> 'rest' AND LOWER(ass.sport) <> 'rest'
    `, [program.id, request.user.id]);
    total = aggregate.total;
    completed = aggregate.completed;
  } else if (assignment) {
    const rows = await listAssignmentSessions(assignment.id);
    const trainingRows = rows.filter((row) => row.title.toLowerCase() !== 'rest' && row.sport.toLowerCase() !== 'rest');
    total = trainingRows.length;
    completed = trainingRows.filter((row) => row.completed === true).length;
  } else {
    const rows = (await listProgramSessions(program.id)).filter((row) => row.title.toLowerCase() !== 'rest' && row.sport.toLowerCase() !== 'rest');
    total = rows.length;
    completed = 0;
  }

  const completionRate = total ? Math.round((completed / total) * 100) : 0;
  response.json({ summary: { total, completed, completion_rate: completionRate } });
}));

app.put('/api/assignment-sessions/:id/complete', requireLogin, asyncRoute(async (request, response) => {
  const session = await database.get('SELECT * FROM assignment_sessions WHERE id = ?', [request.params.id]);
  if (!session) {
    return response.status(404).json({ message: 'Workout session not found.' });
  }
  if (session.title.toLowerCase() === 'rest' || session.sport.toLowerCase() === 'rest') {
    return response.status(400).json({ message: 'Rest sessions cannot be marked as completed workouts.' });
  }

  const assignment = await database.get("SELECT * FROM program_assignments WHERE id = ? AND athlete_id = ? AND status = 'active'", [session.assignment_id, request.user.id]);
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
    : session.completed === true;
  const note = String(body.athlete_completion_notes || session.athlete_completion_notes || '').trim();
  if (note.length > 2000) {
    return response.status(400).json({ message: 'Workout notes must be 2000 characters or fewer.' });
  }

  await database.run(
    'UPDATE assignment_sessions SET completed = ?, completed_at = ?, athlete_completion_notes = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
    [completed, completed ? new Date().toISOString() : null, note, session.id]
  );

  const saved = await database.get('SELECT * FROM assignment_sessions WHERE id = ?', [session.id]);
  await addAuditLog(request.user.id, 'workout_completed', 'assignment_session', saved.id, 'success', { completed: completed ? 1 : 0 });
  response.json({ message: completed ? 'Workout marked complete.' : 'Workout marked incomplete.', session: sanitizeProgramSession(saved) });
}));

app.get('/api/admin/dashboard', ...requireAdmin, asyncRoute(async (request, response) => {
  const stats = await database.get(`
    SELECT
      (SELECT COUNT(*) FROM users) AS total_users,
      (SELECT COUNT(*) FROM users WHERE role = 'coach') AS total_coaches,
      (SELECT COUNT(*) FROM users WHERE role = 'athlete') AS total_athletes,
      (SELECT COUNT(*) FROM sports) AS total_sports,
      (SELECT COUNT(*) FROM coach_applications WHERE status = 'pending') AS pending_applications,
      (SELECT COUNT(*) FROM programs) AS total_programs
  `);
  const recentActivity = await database.all(`
    SELECT al.id, al.action, al.resource_type, al.resource_id, al.outcome, al.metadata, al.created_at,
           u.full_name AS administrator_name
    FROM audit_logs al
    LEFT JOIN users u ON u.id = al.actor_user_id
    ORDER BY al.created_at DESC, al.id DESC
    LIMIT 12
  `);
  response.json({
    stats: {
      total_users: Number(stats.total_users || 0),
      total_coaches: Number(stats.total_coaches || 0),
      total_athletes: Number(stats.total_athletes || 0),
      total_sports: Number(stats.total_sports || 0),
      pending_applications: Number(stats.pending_applications || 0),
      total_programs: Number(stats.total_programs || 0),
    },
    recent_activity: recentActivity,
  });
}));

app.get('/api/admin/users', ...requireAdmin, asyncRoute(async (request, response) => {
  const search = String(request.query.search || '').trim();
  const role = String(request.query.role || '').trim().toLowerCase();
  const status = String(request.query.status || '').trim().toUpperCase();
  const sort = String(request.query.sort || 'created_desc').trim();
  const page = Math.max(1, Number.parseInt(request.query.page || '1', 10) || 1);
  const limit = Math.min(100, Math.max(1, Number.parseInt(request.query.limit || '25', 10) || 25));
  if (role && !['coach', 'athlete'].includes(role)) return response.status(400).json({ message: 'Filter by coach or athlete role.' });
  if (status && !['ACTIVE', 'SUSPENDED'].includes(status)) return response.status(400).json({ message: 'Filter by ACTIVE or SUSPENDED status.' });

  const conditions = ["role IN ('coach', 'athlete')"];
  const params = [];
  if (search) { const needle = `%${search.toLowerCase()}%`; params.push(needle, needle); conditions.push('(LOWER(full_name) LIKE ? OR LOWER(email) LIKE ?)'); }
  if (role) { params.push(role); conditions.push('role = ?'); }
  if (status) { params.push(status); conditions.push('account_status = ?'); }
  const where = conditions.join(' AND ');
  const orderBy = sort === 'name_asc' ? 'full_name ASC, id ASC' : sort === 'name_desc' ? 'full_name DESC, id DESC' : sort === 'created_asc' ? 'created_at ASC, id ASC' : 'created_at DESC, id DESC';
  const count = await database.get(`SELECT COUNT(*) AS count FROM users WHERE ${where}`, params);
  params.push(limit, (page - 1) * limit);
  const users = await database.all(`SELECT id, full_name, email, role, account_status, created_at, updated_at FROM users WHERE ${where} ORDER BY ${orderBy} LIMIT ? OFFSET ?`, params);
  response.json({ users, total: Number(count.count || 0), page, limit });
}));

app.get('/api/admin/users/:id', ...requireAdmin, asyncRoute(async (request, response) => {
  const user = await database.get('SELECT id, full_name, email, role, account_status, created_at, updated_at FROM users WHERE id = ? AND role IN (?, ?)', [request.params.id, 'coach', 'athlete']);
  if (!user) return response.status(404).json({ message: 'User not found.' });
  const details = await database.get(`
    SELECT
      (SELECT COUNT(*) FROM coach_applications ca WHERE ca.coach_id = u.id OR ca.athlete_id = u.id) AS applications,
      (SELECT COUNT(*) FROM programs p WHERE p.owner_user_id = u.id OR p.coach_id = u.id OR p.athlete_id = u.id) AS programs,
      (SELECT COUNT(*) FROM program_assignments pa WHERE pa.coach_id = u.id OR pa.athlete_id = u.id) AS assignments
    FROM users u WHERE u.id = ?
  `, [user.id]);
  response.json({ user: { ...user, applications: Number(details.applications || 0), programs: Number(details.programs || 0), assignments: Number(details.assignments || 0) } });
}));

app.put('/api/admin/users/:id', ...requireAdmin, asyncRoute(async (request, response) => {
  const userId = Number(request.params.id);
  if (!Number.isInteger(userId) || userId === request.user.id) {
    if (userId === request.user.id) return response.status(400).json({ message: 'Use account settings for your own administrator profile.' });
    return response.status(400).json({ message: 'Invalid user.' });
  }
  const fullName = String((request.body || {}).full_name || '').trim();
  const email = normalizeEmail((request.body || {}).email);
  if (!validText(fullName, 2) || fullName.length > 100 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return response.status(400).json({ message: 'Provide a valid name and email address.' });
  const existing = await database.get('SELECT id FROM users WHERE LOWER(email) = ? AND id <> ?', [email, userId]);
  if (existing) return response.status(409).json({ message: 'An account with that email already exists.' });
  const target = await database.get('SELECT id, role FROM users WHERE id = ? AND role IN (?, ?)', [userId, 'coach', 'athlete']);
  if (!target) return response.status(404).json({ message: 'User not found.' });
  await database.run('UPDATE users SET full_name = ?, email = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?', [fullName, email, userId]);
  await addAuditLog(request.user.id, 'user_updated', 'user', userId, 'success', { role: target.role });
  const saved = await database.get('SELECT id, full_name, email, role, account_status, created_at, updated_at FROM users WHERE id = ?', [userId]);
  response.json({ message: 'User updated.', user: saved });
}));

app.patch('/api/admin/users/:id/status', ...requireAdmin, asyncRoute(async (request, response) => {
  const userId = Number(request.params.id);
  if (userId === request.user.id) return response.status(400).json({ message: 'Administrators cannot suspend or reactivate their own account.' });
  const status = String((request.body || {}).account_status || '').trim().toUpperCase();
  if (!['ACTIVE', 'SUSPENDED'].includes(status)) return response.status(400).json({ message: 'Use ACTIVE or SUSPENDED status.' });
  const target = await database.get('SELECT id, role, account_status FROM users WHERE id = ? AND role IN (?, ?)', [userId, 'coach', 'athlete']);
  if (!target) return response.status(404).json({ message: 'User not found.' });
  await database.transaction(async () => {
    await database.run('UPDATE users SET account_status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?', [status, userId]);
    if (status === 'SUSPENDED') await database.run('DELETE FROM sessions WHERE user_id = ?', [userId]);
  });
  await addAuditLog(request.user.id, status === 'SUSPENDED' ? 'user_suspended' : 'user_reactivated', 'user', userId, 'success', { previous_status: target.account_status, status });
  response.json({ message: status === 'SUSPENDED' ? 'Account suspended.' : 'Account reactivated.', account_status: status });
}));

app.delete('/api/admin/users/:id', ...requireAdmin, asyncRoute(async (request, response) => {
  const userId = Number(request.params.id);
  if (userId === request.user.id) return response.status(400).json({ message: 'Administrators cannot delete their own account.' });
  const target = await database.get('SELECT id, full_name, role FROM users WHERE id = ? AND role IN (?, ?)', [userId, 'coach', 'athlete']);
  if (!target) return response.status(404).json({ message: 'User not found.' });
  const relationships = await database.get(`
    SELECT
      (SELECT COUNT(*) FROM coach_applications WHERE coach_id = ? OR athlete_id = ?) AS applications,
      (SELECT COUNT(*) FROM programs WHERE owner_user_id = ? OR coach_id = ? OR athlete_id = ?) AS programs,
      (SELECT COUNT(*) FROM program_assignments WHERE coach_id = ? OR athlete_id = ?) AS assignments
  `, [userId, userId, userId, userId, userId, userId, userId]);
  if (Number(relationships.applications || 0) || Number(relationships.programs || 0) || Number(relationships.assignments || 0)) {
    return response.status(409).json({ message: 'This account has applications or training records. Suspend it instead of deleting it to preserve history.' });
  }
  await database.transaction(async () => {
    await database.run('DELETE FROM sessions WHERE user_id = ?', [userId]);
    await database.run('DELETE FROM users WHERE id = ?', [userId]);
  });
  await addAuditLog(request.user.id, 'user_deleted', 'user', userId, 'success', { role: target.role });
  response.json({ message: 'Account deleted.' });
}));

app.get('/api/admin/sports', ...requireAdmin, asyncRoute(async (request, response) => {
  const sports = await database.all(`
    SELECT s.*, (
      SELECT COUNT(*) FROM programs p WHERE LOWER(p.sport) = LOWER(s.name)
    ) + (
      SELECT COUNT(*) FROM program_sessions ps WHERE LOWER(ps.sport) = LOWER(s.name)
    ) AS related_records
    FROM sports s ORDER BY s.name ASC
  `);
  response.json({ sports });
}));

app.post('/api/admin/sports', ...requireAdmin, asyncRoute(async (request, response) => {
  const name = String((request.body || {}).name || '').trim();
  const description = String((request.body || {}).description || '').trim();
  if (!validText(name, 2) || name.length > 80 || description.length > 500) return response.status(400).json({ message: 'Provide a valid sport name and description.' });
  if (await database.get('SELECT id FROM sports WHERE LOWER(name) = ?', [name.toLowerCase()])) return response.status(409).json({ message: 'A sport with that name already exists.' });
  const result = await database.run('INSERT INTO sports (name, description, status) VALUES (?, ?, ?) RETURNING id', [name, description, 'ACTIVE']);
  await addAuditLog(request.user.id, 'sport_created', 'sport', result.rows[0].id, 'success', { name });
  response.status(201).json({ message: 'Sport created.', sport: await database.get('SELECT * FROM sports WHERE id = ?', [result.rows[0].id]) });
}));

app.put('/api/admin/sports/:id', ...requireAdmin, asyncRoute(async (request, response) => {
  const sportId = Number(request.params.id);
  const name = String((request.body || {}).name || '').trim();
  const description = String((request.body || {}).description || '').trim();
  if (!validText(name, 2) || name.length > 80 || description.length > 500) return response.status(400).json({ message: 'Provide a valid sport name and description.' });
  const target = await database.get('SELECT * FROM sports WHERE id = ?', [sportId]);
  if (!target) return response.status(404).json({ message: 'Sport not found.' });
  const duplicate = await database.get('SELECT id FROM sports WHERE LOWER(name) = ? AND id <> ?', [name.toLowerCase(), sportId]);
  if (duplicate) return response.status(409).json({ message: 'A sport with that name already exists.' });
  await database.transaction(async () => {
    await database.run('UPDATE sports SET name = ?, description = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?', [name, description, sportId]);
    if (target.name !== name) {
      await database.run('UPDATE programs SET sport = ? WHERE LOWER(sport) = ?', [name, target.name.toLowerCase()]);
      await database.run('UPDATE program_sessions SET sport = ? WHERE LOWER(sport) = ?', [name, target.name.toLowerCase()]);
      await database.run('UPDATE assignment_sessions SET sport = ? WHERE LOWER(sport) = ?', [name, target.name.toLowerCase()]);
    }
  });
  await addAuditLog(request.user.id, 'sport_updated', 'sport', sportId, 'success', { previous_name: target.name, name });
  response.json({ message: 'Sport updated.', sport: await database.get('SELECT * FROM sports WHERE id = ?', [sportId]) });
}));

app.patch('/api/admin/sports/:id/status', ...requireAdmin, asyncRoute(async (request, response) => {
  const sportId = Number(request.params.id);
  const status = String((request.body || {}).status || '').trim().toUpperCase();
  if (!['ACTIVE', 'INACTIVE'].includes(status)) return response.status(400).json({ message: 'Use ACTIVE or INACTIVE status.' });
  const target = await database.get('SELECT * FROM sports WHERE id = ?', [sportId]);
  if (!target) return response.status(404).json({ message: 'Sport not found.' });
  await database.run('UPDATE sports SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?', [status, sportId]);
  await addAuditLog(request.user.id, status === 'ACTIVE' ? 'sport_activated' : 'sport_deactivated', 'sport', sportId, 'success', { name: target.name, status });
  response.json({ message: status === 'ACTIVE' ? 'Sport activated.' : 'Sport deactivated.', sport: await database.get('SELECT * FROM sports WHERE id = ?', [sportId]) });
}));

app.delete('/api/admin/sports/:id', ...requireAdmin, asyncRoute(async (request, response) => {
  const sportId = Number(request.params.id);
  const sport = await database.get('SELECT * FROM sports WHERE id = ?', [sportId]);
  if (!sport) return response.status(404).json({ message: 'Sport not found.' });
  const reference = await database.get(`
    SELECT (SELECT COUNT(*) FROM programs WHERE LOWER(sport) = LOWER(?)) +
           (SELECT COUNT(*) FROM program_sessions WHERE LOWER(sport) = LOWER(?)) +
           (SELECT COUNT(*) FROM assignment_sessions WHERE LOWER(sport) = LOWER(?)) AS count
  `, [sport.name, sport.name, sport.name]);
  if (Number(reference.count || 0) > 0) return response.status(409).json({ message: 'This sport is referenced by existing training records and cannot be deleted.' });
  await database.run('DELETE FROM sports WHERE id = ?', [sportId]);
  await addAuditLog(request.user.id, 'sport_deleted', 'sport', sportId, 'success', { name: sport.name });
  response.json({ message: 'Sport deleted.' });
}));

app.get('/api/admin/applications', ...requireAdmin, asyncRoute(async (request, response) => {
  const status = String(request.query.status || '').trim().toLowerCase();
  if (status && !['pending', 'accepted', 'rejected'].includes(status)) return response.status(400).json({ message: 'Invalid application status.' });
  const conditions = status ? 'WHERE ca.status = ?' : '';
  const params = status ? [status] : [];
  const applications = await database.all(`
    SELECT ca.*, coach.full_name AS coach_name, coach.email AS coach_email,
           athlete.full_name AS athlete_name, athlete.email AS athlete_email
    FROM coach_applications ca
    JOIN users coach ON coach.id = ca.coach_id
    JOIN users athlete ON athlete.id = ca.athlete_id
    ${conditions}
    ORDER BY ca.created_at DESC, ca.id DESC
  `, params);
  response.json({ applications });
}));

app.put('/api/admin/applications/:id', ...requireAdmin, asyncRoute(async (request, response) => {
  const status = String((request.body || {}).status || '').trim().toLowerCase();
  if (!['accepted', 'rejected'].includes(status)) return response.status(400).json({ message: 'Use accepted or rejected status.' });
  const application = await database.get('SELECT * FROM coach_applications WHERE id = ?', [request.params.id]);
  if (!application) return response.status(404).json({ message: 'Application not found.' });
  if (application.status !== 'pending') return response.status(409).json({ message: 'Only pending applications can be changed.' });
  await database.transaction(async () => {
    await database.run('UPDATE coach_applications SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?', [status, application.id]);
  });
  await addAuditLog(request.user.id, status === 'accepted' ? 'coach_application_approved' : 'coach_application_rejected', 'coach_application', application.id, 'success', { coach_id: application.coach_id, athlete_id: application.athlete_id });
  response.json({ message: `Application ${status}.` });
}));

app.get('/api/admin/audit', ...requireAdmin, asyncRoute(async (request, response) => {
  const search = String(request.query.search || '').trim();
  const action = String(request.query.action || '').trim();
  const from = String(request.query.from || '').trim();
  const to = String(request.query.to || '').trim();
  const page = Math.max(1, Number.parseInt(request.query.page || '1', 10) || 1);
  const limit = Math.min(100, Math.max(1, Number.parseInt(request.query.limit || '25', 10) || 25));
  const conditions = [];
  const params = [];
  if (search) { const needle = `%${search.toLowerCase()}%`; params.push(needle, needle, needle); conditions.push('(LOWER(al.action) LIKE ? OR LOWER(COALESCE(al.resource_type, \'\')) LIKE ? OR LOWER(COALESCE(u.full_name, \'\')) LIKE ?)'); }
  if (action) { params.push(action); conditions.push('al.action = ?'); }
  if (from) { params.push(from); conditions.push('al.created_at >= ?'); }
  if (to) { params.push(`${to} 23:59:59`); conditions.push('al.created_at <= ?'); }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const count = await database.get(`SELECT COUNT(*) AS count FROM audit_logs al LEFT JOIN users u ON u.id = al.actor_user_id ${where}`, params);
  params.push(limit, (page - 1) * limit);
  const logs = await database.all(`SELECT al.*, u.full_name AS administrator_name FROM audit_logs al LEFT JOIN users u ON u.id = al.actor_user_id ${where} ORDER BY al.created_at DESC, al.id DESC LIMIT ? OFFSET ?`, params);
  response.json({ logs, total: Number(count.count || 0), page, limit });
}));

app.put('/api/admin/profile', ...requireAdmin, asyncRoute(async (request, response) => {
  const fullName = String((request.body || {}).full_name || request.user.full_name).trim();
  const email = normalizeEmail((request.body || {}).email || request.user.email);
  const password = String((request.body || {}).password || '');
  if (!validText(fullName, 2) || fullName.length > 100 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return response.status(400).json({ message: 'Provide a valid name and email address.' });
  if (password && (password.length < 8 || password.length > 72 || !/[A-Za-z]/.test(password) || !/[0-9]/.test(password))) return response.status(400).json({ message: 'Password must contain at least 8 characters including a letter and number.' });
  const duplicate = await database.get('SELECT id FROM users WHERE LOWER(email) = ? AND id <> ?', [email, request.user.id]);
  if (duplicate) return response.status(409).json({ message: 'An account with that email already exists.' });
  await database.transaction(async () => {
    if (password) {
      const passwordHash = await bcrypt.hash(password, 10);
      await database.run('UPDATE users SET full_name = ?, email = ?, password_hash = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND role = ?', [fullName, email, passwordHash, request.user.id, 'admin']);
    } else {
      await database.run('UPDATE users SET full_name = ?, email = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND role = ?', [fullName, email, request.user.id, 'admin']);
    }
  });
  await addAuditLog(request.user.id, 'administrator_profile_updated', 'user', request.user.id, 'success', password ? { password_changed: true } : {});
  const saved = await database.get('SELECT id, full_name, email, role, account_status, created_at, updated_at FROM users WHERE id = ?', [request.user.id]);
  response.json({ message: 'Profile updated.', user: publicUser(saved) });
}));

app.get('/api/admin/profile', ...requireAdmin, asyncRoute(async (request, response) => {
  const user = await database.get('SELECT id, full_name, email, role, account_status, created_at, updated_at FROM users WHERE id = ?', [request.user.id]);
  response.json({ user: publicUser(user) });
}));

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
  console.error('Unhandled server error.');
  response.status(500).json({ message: 'Something went wrong while processing your request.' });
});

async function startServer(port = Number(process.env.PORT || 3000), host = '0.0.0.0') {
  await database.initialize();
  await ensureInitialAdministrator();
  return new Promise((resolve, reject) => {
    const server = app.listen(port, host, () => resolve(server));
    server.once('error', reject);
  });
}

function stopServer(server) {
  return new Promise((resolve, reject) => {
    if (!server) return resolve();
    server.close((error) => {
      if (error) reject(error);
      else {
        database.close().then(resolve, reject);
      }
    });
  });
}

if (require.main === module) {
  const port = Number(process.env.PORT || 3000);
  startServer(port).then((server) => {
    console.log(`TRIDAVSUR is running on http://localhost:${server.address().port}`);
    const shutdown = () => stopServer(server).then(() => process.exit(0)).catch((error) => {
      console.error('Unable to close server resources.');
      process.exit(1);
    });
    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);
  }).catch((error) => {
    console.error('Unable to start server. Check database connectivity and configuration.');
    process.exit(1);
  });
}

module.exports = { app, startServer, stopServer, ensureInitialAdministrator };
