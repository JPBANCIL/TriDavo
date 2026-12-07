const test = require('node:test');
const assert = require('node:assert/strict');
const { newDb } = require('pg-mem');
const appDatabase = require('../database/database');
const bcrypt = require('bcryptjs');

process.env.NODE_ENV = 'test';
process.env.SESSION_SECRET = 'test-secret';
delete process.env.ADMIN_PASSWORD;
const memoryDatabase = newDb();
const { Pool: PostgresPool } = memoryDatabase.adapters.createPg();
appDatabase.replacePool(new PostgresPool());

const { app, startServer, stopServer, ensureInitialAdministrator } = require('../server');

let server;
let baseUrl;

async function request(pathname, options = {}) {
  const { headers: extraHeaders = {}, ...rest } = options;
  const response = await fetch(new URL(pathname, baseUrl), {
    ...rest,
    headers: {
      'Content-Type': 'application/json',
      ...extraHeaders,
    },
  });
  const text = await response.text();
  const data = text ? JSON.parse(text) : {};
  return { response, data };
}

function cookieValue(setCookieHeader) {
  if (!setCookieHeader) return '';
  return String(setCookieHeader).split(';')[0].trim();
}

test.before(async () => {
  server = await startServer(0);
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  if (server && server.listening) await stopServer(server);
  else await appDatabase.close();
});

test('initializes PostgreSQL tables and serves health without exposing local database files', { concurrency: false }, async () => {
  const users = await appDatabase.get("SELECT column_name FROM information_schema.columns WHERE table_name = 'users' AND column_name = 'password_hash'");
  const completion = await appDatabase.get("SELECT data_type FROM information_schema.columns WHERE table_name = 'assignment_sessions' AND column_name = 'completed'");
  const accountStatus = await appDatabase.get("SELECT column_name FROM information_schema.columns WHERE table_name = 'users' AND column_name = 'account_status'");
  const sportsTable = await appDatabase.get("SELECT table_name FROM information_schema.tables WHERE table_name = 'sports'");
  assert.ok(accountStatus);
  assert.ok(sportsTable);
  assert.ok(users);
  assert.match(completion.data_type, /^(bool|boolean)$/);
  const health = await request('/health');
  assert.equal(health.response.status, 200);
  assert.deepEqual(health.data, { status: 'ok' });
  for (const privatePath of ['/.env', '/local.db', '/session.sqlite-wal', '/archive.db.backup', '/server.log']) {
    const response = await request(privatePath);
    assert.equal(response.response.status, 404, privatePath);
  }
});

test('registers a coach and athlete account', { concurrency: false }, async () => {
  const coach = await request('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify({ full_name: 'Coach Test', email: 'coach@example.com', password: 'Password123', role: 'coach' }),
  });
  assert.equal(coach.response.status, 201, coach.data.message);

  const athlete = await request('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify({ full_name: 'Athlete Test', email: 'athlete@example.com', password: 'Password123', role: 'athlete' }),
  });
  assert.equal(athlete.response.status, 201, athlete.data.message);
});

test('login rejects bad credentials and allows authenticated coach access', { concurrency: false }, async () => {
  const bad = await request('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'coach@example.com', password: 'badpassword' }),
  });
  assert.equal(bad.response.status, 401);

  const good = await request('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'coach@example.com', password: 'Password123' }),
  });
  assert.equal(good.response.status, 200, good.data.message);
  assert.equal(good.data.user.role, 'coach');

  const me = await request('/api/auth/me', {
    headers: { Cookie: good.response.headers.get('set-cookie') },
  });
  assert.equal(me.response.status, 200);
  assert.equal(me.data.user.email, 'coach@example.com');
  const storedSessions = await appDatabase.get('SELECT COUNT(*) AS count FROM sessions');
  assert.ok(Number(storedSessions.count) > 0);

  const duplicate = await request('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify({ full_name: 'Duplicate User', email: 'coach@example.com', password: 'Password123', role: 'coach' }),
  });
  assert.equal(duplicate.response.status, 409);

  const logout = await request('/api/auth/logout', {
    method: 'POST',
    headers: { Cookie: cookieValue(good.response.headers.get('set-cookie')) },
  });
  assert.equal(logout.response.status, 200);
  const staleSession = await request('/api/programs', {
    headers: { Cookie: cookieValue(good.response.headers.get('set-cookie')) },
  });
  assert.equal(staleSession.response.status, 401);
});

test('athlete can apply to coach and coach can accept', { concurrency: false }, async () => {
  const login = await request('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'athlete@example.com', password: 'Password123' }),
  });
  const athleteCookie = cookieValue(login.response.headers.get('set-cookie'));
  const coachRecord = await appDatabase.get("SELECT id FROM users WHERE role = 'coach' AND email = 'coach@example.com'");
  assert.ok(coachRecord, 'Coach fixture must exist before application test');
  const apply = await request('/api/coach-applications', {
    method: 'POST',
    headers: { Cookie: athleteCookie },
    body: JSON.stringify({ coach_id: coachRecord.id, message: 'I want to work with you.' }),
  });
  assert.equal(apply.response.status, 201, apply.data.message);
  const duplicatePending = await request('/api/coach-applications', {
    method: 'POST',
    headers: { Cookie: athleteCookie },
    body: JSON.stringify({ coach_id: coachRecord.id, message: 'A duplicate request.' }),
  });
  assert.equal(duplicatePending.response.status, 409);

  const coachLogin = await request('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'coach@example.com', password: 'Password123' }),
  });
  const coachCookie = cookieValue(coachLogin.response.headers.get('set-cookie'));
  const list = await request('/api/coach-applications', {
    headers: { Cookie: coachCookie },
  });
  assert.equal(list.response.status, 200);
  assert.ok(Array.isArray(list.data.applications));

  const accepted = await request(`/api/coach-applications/${list.data.applications[0].id}`, {
    method: 'PUT',
    headers: { Cookie: coachCookie },
    body: JSON.stringify({ status: 'accepted' }),
  });
  assert.equal(accepted.response.status, 200, accepted.data.message);
});

test('coach bulk assigns independent program copies and athlete marks workout complete', { concurrency: false }, async () => {
  const coachLogin = await request('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'coach@example.com', password: 'Password123' }),
  });
  const coachCookie = cookieValue(coachLogin.response.headers.get('set-cookie'));
  const coachSummary = await request('/api/coach/summary', { headers: { Cookie: coachCookie } });
  assert.equal(coachSummary.response.status, 200);
  assert.equal(coachSummary.data.accepted_athletes, 1);
  assert.equal(coachSummary.data.pending_applications, 0);
  const coachAthletes = await request('/api/athletes', { headers: { Cookie: coachCookie } });
  const firstAthlete = coachAthletes.data.athletes.find((athlete) => athlete.email === 'athlete@example.com');
  assert.ok(firstAthlete);

  const invalidWeekCount = await request('/api/programs', {
    method: 'POST',
    headers: { Cookie: coachCookie },
    body: JSON.stringify({ name: 'Invalid Duration', sport: 'Triathlon', goal: 'Test', duration_weeks: 2, weeks: [{ week_number: 1, sessions: [] }] }),
  });
  assert.equal(invalidWeekCount.response.status, 400);
  const duplicateSlot = await request('/api/programs', {
    method: 'POST',
    headers: { Cookie: coachCookie },
    body: JSON.stringify({
      name: 'Duplicate Slot', sport: 'Triathlon', goal: 'Test', duration_weeks: 1,
      weeks: [{ week_number: 1, sessions: [
        { day_of_week: 'Monday', session_period: 'AM', title: 'Run', sport: 'Running' },
        { day_of_week: 'Monday', session_period: 'AM', title: 'Swim', sport: 'Swimming' },
      ] }],
    }),
  });
  assert.equal(duplicateSlot.response.status, 400);
  const invalidWeekShape = await request('/api/programs', {
    method: 'POST',
    headers: { Cookie: coachCookie },
    body: JSON.stringify({ name: 'Invalid Week', sport: 'Triathlon', goal: 'Test', duration_weeks: 1, weeks: [null] }),
  });
  assert.equal(invalidWeekShape.response.status, 400);
  const invalidSessionShape = await request('/api/programs', {
    method: 'POST',
    headers: { Cookie: coachCookie },
    body: JSON.stringify({ name: 'Invalid Session', sport: 'Triathlon', goal: 'Test', duration_weeks: 1, weeks: [{ week_number: 1, sessions: [null] }] }),
  });
  assert.equal(invalidSessionShape.response.status, 400);

  const secondAthleteRegistration = await request('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify({ full_name: 'Second Athlete', email: 'second-athlete@example.com', password: 'Password123', role: 'athlete' }),
  });
  assert.equal(secondAthleteRegistration.response.status, 201);
  const secondAthleteCookie = cookieValue(secondAthleteRegistration.response.headers.get('set-cookie'));
  const secondApplication = await request('/api/coach-applications', {
    method: 'POST',
    headers: { Cookie: secondAthleteCookie },
    body: JSON.stringify({ coach_id: coachLogin.data.user.id, message: 'Please coach me.' }),
  });
  assert.equal(secondApplication.response.status, 201);
  const acceptSecondAthlete = await request(`/api/coach-applications/${secondApplication.data.application.id}`, {
    method: 'PUT',
    headers: { Cookie: coachCookie },
    body: JSON.stringify({ status: 'accepted' }),
  });
  assert.equal(acceptSecondAthlete.response.status, 200);

  const program = await request('/api/programs', {
    method: 'POST',
    headers: { Cookie: coachCookie },
    body: JSON.stringify({
      name: 'Base Build',
      sport: 'Triathlon',
      goal: 'Build endurance',
      description: 'First build block',
      duration_weeks: 1,
      start_date: '2026-11-12',
      weeks: [{
        week_number: 1,
        sessions: [
          { day_of_week: 'Monday', session_period: 'AM', title: 'Run', sport: 'Running', duration_minutes: 30, description: 'Easy aerobic run' },
          { day_of_week: 'Monday', session_period: 'PM', title: 'Recovery', sport: 'Recovery', duration_minutes: 20, description: 'Mobility' },
          { day_of_week: 'Tuesday', session_period: 'AM', title: 'Rest', sport: 'Rest' },
        ]
      }],
    }),
  });
  assert.equal(program.response.status, 201, program.data.message);
  const assignedProgramId = program.data.program.id;

  const athleteIds = [firstAthlete.id, secondAthleteRegistration.data.user.id];
  const assigned = await request(`/api/programs/${assignedProgramId}/assignments`, {
    method: 'POST',
    headers: { Cookie: coachCookie },
    body: JSON.stringify({ athlete_ids: athleteIds }),
  });
  assert.equal(assigned.response.status, 200, assigned.data.message);
  assert.equal(assigned.data.successful, 2);
  assert.equal(assigned.data.failed, 0);

  const coachProgress = await request(`/api/programs/${assignedProgramId}/progress`, { headers: { Cookie: coachCookie } });
  assert.equal(coachProgress.response.status, 200);
  assert.equal(coachProgress.data.summary.total, 4);
  assert.equal(coachProgress.data.summary.completed, 0);

  const repeatedAssignment = await request(`/api/programs/${assignedProgramId}/assignments`, {
    method: 'POST',
    headers: { Cookie: coachCookie },
    body: JSON.stringify({ athlete_ids: athleteIds }),
  });
  assert.equal(repeatedAssignment.response.status, 200);
  assert.equal(repeatedAssignment.data.successful, 0);
  assert.equal(repeatedAssignment.data.skipped, 2);

  const templateBeforeEdit = await request(`/api/programs/${assignedProgramId}/sessions`, { headers: { Cookie: coachCookie } });
  const originalTemplateSessionId = templateBeforeEdit.data.sessions.find((session) => session.title === 'Run').id;

  const updatedProgram = await request(`/api/programs/${assignedProgramId}`, {
    method: 'PUT',
    headers: { Cookie: coachCookie },
    body: JSON.stringify({
      name: 'Updated Base Build',
      sport: 'Triathlon',
      goal: 'Build endurance',
      description: 'Updated template only',
      duration_weeks: 1,
      weeks: [{
        week_number: 1,
        sessions: [
          { day_of_week: 'Monday', session_period: 'AM', title: 'Updated Run', sport: 'Running', duration_minutes: 35 },
          { day_of_week: 'Monday', session_period: 'PM', title: 'Recovery', sport: 'Recovery', duration_minutes: 20 },
        ],
      }],
    }),
  });
  assert.equal(updatedProgram.response.status, 200, updatedProgram.data.message);
  const templateAfterEdit = await request(`/api/programs/${assignedProgramId}/sessions`, { headers: { Cookie: coachCookie } });
  const updatedTemplateSession = templateAfterEdit.data.sessions.find((session) => session.title === 'Updated Run');
  assert.equal(updatedTemplateSession.id, originalTemplateSessionId);

  const duplicatedProgram = await request(`/api/programs/${assignedProgramId}/duplicate`, {
    method: 'POST',
    headers: { Cookie: coachCookie },
  });
  assert.equal(duplicatedProgram.response.status, 201, duplicatedProgram.data.message);
  const duplicatedSessions = await request(`/api/programs/${duplicatedProgram.data.program.id}/sessions`, {
    headers: { Cookie: coachCookie },
  });
  assert.equal(duplicatedSessions.data.sessions[0].title, 'Updated Run');

  const athleteLogin = await request('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'athlete@example.com', password: 'Password123' }),
  });
  const athleteCookie = cookieValue(athleteLogin.response.headers.get('set-cookie'));

  const athletePrograms = await request('/api/programs', { headers: { Cookie: athleteCookie } });
  assert.equal(athletePrograms.response.status, 200);
  assert.ok(athletePrograms.data.programs.some(program => program.id === assignedProgramId || program.assignment_id));

  const sessions = await request(`/api/programs/${assignedProgramId}/sessions`, { headers: { Cookie: athleteCookie } });
  assert.equal(sessions.response.status, 200);
  assert.equal(sessions.data.sessions.length, 3);
  assert.equal(sessions.data.sessions[0].title, 'Run');

  const sessionId = sessions.data.sessions[0].id;
  const complete = await request(`/api/assignment-sessions/${sessionId}/complete`, {
    method: 'PUT',
    headers: { Cookie: athleteCookie },
    body: JSON.stringify({ completed: true, athlete_completion_notes: 'Done' }),
  });
  assert.equal(complete.response.status, 200, complete.data.message);
  assert.equal(complete.data.session.completed, true);

  const updatedNote = await request(`/api/assignment-sessions/${sessionId}/complete`, {
    method: 'PUT',
    headers: { Cookie: athleteCookie },
    body: JSON.stringify({ athlete_completion_notes: 'Adjusted note, still complete.' }),
  });
  assert.equal(updatedNote.response.status, 200);
  assert.equal(updatedNote.data.session.completed, true);
  assert.equal(updatedNote.data.session.athlete_completion_notes, 'Adjusted note, still complete.');

  const coachSummaryAfterCompletion = await request('/api/coach/summary', { headers: { Cookie: coachCookie } });
  assert.ok(coachSummaryAfterCompletion.data.recent_activity.some((activity) => activity.action === 'workout_completed'));

  const progress = await request(`/api/programs/${assignedProgramId}/progress`, { headers: { Cookie: athleteCookie } });
  assert.equal(progress.response.status, 200);
  assert.equal(progress.data.summary.total, 2);
  assert.equal(progress.data.summary.completed, 1);
  const athleteSummary = await request('/api/athlete/summary', { headers: { Cookie: athleteCookie } });
  assert.equal(athleteSummary.response.status, 200);
  assert.equal(athleteSummary.data.total_workouts, 2);
  assert.equal(athleteSummary.data.completed, 1);

  const secondCoachRegistration = await request('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify({ full_name: 'Unrelated Coach', email: 'unrelated-coach@example.com', password: 'Password123', role: 'coach' }),
  });
  const unrelatedCoachCookie = cookieValue(secondCoachRegistration.response.headers.get('set-cookie'));
  const unrelatedMutation = await request(`/api/coach-applications/${1}`, {
    method: 'PUT',
    headers: { Cookie: unrelatedCoachCookie },
    body: JSON.stringify({ status: 'rejected' }),
  });
  assert.equal(unrelatedMutation.response.status, 403);
  const hiddenSessions = await request(`/api/programs/${assignedProgramId}/sessions`, { headers: { Cookie: unrelatedCoachCookie } });
  const hiddenProgress = await request(`/api/programs/${assignedProgramId}/progress`, { headers: { Cookie: unrelatedCoachCookie } });
  assert.equal(hiddenSessions.response.status, 403);
  assert.equal(hiddenProgress.response.status, 403);

  const rejectedApplication = await request('/api/coach-applications', {
    method: 'POST',
    headers: { Cookie: athleteCookie },
    body: JSON.stringify({ coach_id: secondCoachRegistration.data.user.id, message: 'Applying again after rejection.' }),
  });
  assert.equal(rejectedApplication.response.status, 201);
  const rejection = await request(`/api/coach-applications/${rejectedApplication.data.application.id}`, {
    method: 'PUT',
    headers: { Cookie: unrelatedCoachCookie },
    body: JSON.stringify({ status: 'rejected' }),
  });
  assert.equal(rejection.response.status, 200);
  const resubmission = await request('/api/coach-applications', {
    method: 'POST',
    headers: { Cookie: athleteCookie },
    body: JSON.stringify({ coach_id: secondCoachRegistration.data.user.id, message: 'Trying again.' }),
  });
  assert.equal(resubmission.response.status, 201);
  const duplicateResubmission = await request('/api/coach-applications', {
    method: 'POST',
    headers: { Cookie: athleteCookie },
    body: JSON.stringify({ coach_id: secondCoachRegistration.data.user.id, message: 'Duplicate pending.' }),
  });
  assert.equal(duplicateResubmission.response.status, 409);

  const secondAthleteLogin = await request('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'second-athlete@example.com', password: 'Password123' }),
  });
  const secondAthleteSessionList = await request(`/api/programs/${assignedProgramId}/sessions`, {
    headers: { Cookie: cookieValue(secondAthleteLogin.response.headers.get('set-cookie')) },
  });
  assert.equal(secondAthleteSessionList.response.status, 200);
  assert.equal(secondAthleteSessionList.data.sessions.length, 3);
  assert.ok(secondAthleteSessionList.data.sessions.every((session) => session.completed === false));
  const completeRest = await request(`/api/assignment-sessions/${secondAthleteSessionList.data.sessions.find((session) => session.title === 'Rest').id}/complete`, {
    method: 'PUT',
    headers: { Cookie: cookieValue(secondAthleteLogin.response.headers.get('set-cookie')) },
    body: JSON.stringify({ completed: true }),
  });
  assert.equal(completeRest.response.status, 400);

  const personalProgram = await request('/api/programs', {
    method: 'POST',
    headers: { Cookie: athleteCookie },
    body: JSON.stringify({
      name: 'Private Athlete Plan',
      sport: 'Running',
      goal: 'Build consistency',
      duration_weeks: 1,
      weeks: [{ week_number: 1, sessions: [] }],
    }),
  });
  assert.equal(personalProgram.response.status, 201);
  const privateProgramForOtherAthlete = await request(`/api/programs/${personalProgram.data.program.id}`, {
    headers: { Cookie: cookieValue(secondAthleteLogin.response.headers.get('set-cookie')) },
  });
  const privateProgramForCoach = await request(`/api/programs/${personalProgram.data.program.id}`, {
    headers: { Cookie: coachCookie },
  });
  assert.equal(privateProgramForOtherAthlete.response.status, 403);
  assert.equal(privateProgramForCoach.response.status, 403);

  const mutateOtherAthleteSession = await request(`/api/assignment-sessions/${secondAthleteSessionList.data.sessions[0].id}/complete`, {
    method: 'PUT',
    headers: { Cookie: athleteCookie },
    body: JSON.stringify({ completed: true }),
  });
  assert.equal(mutateOtherAthleteSession.response.status, 403);
});

test('administrator authentication, authorization, management, and audit workflows', { concurrency: false }, async () => {
  process.env.ADMIN_PASSWORD = 'AdminPass123';
  await ensureInitialAdministrator();

  const coachFixture = await request('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify({ full_name: 'Coach Test', email: 'coach@example.com', password: 'Password123', role: 'coach' }),
  });
  if (coachFixture.response.status !== 201 && coachFixture.response.status !== 409) {
    assert.fail(coachFixture.data.message || 'Could not initialize coach fixture');
  }
  const athleteFixture = await request('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify({ full_name: 'Athlete Test', email: 'athlete@example.com', password: 'Password123', role: 'athlete' }),
  });
  if (athleteFixture.response.status !== 201 && athleteFixture.response.status !== 409) {
    assert.fail(athleteFixture.data.message || 'Could not initialize athlete fixture');
  }

  const publicAdminRegistration = await request('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify({ full_name: 'Forbidden Admin', email: 'forbidden-admin@example.com', password: 'Password123', role: 'admin' }),
  });
  assert.equal(publicAdminRegistration.response.status, 400);

  const badAdminLogin = await request('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'admin@tridavo.com', password: 'wrongpassword' }),
  });
  assert.equal(badAdminLogin.response.status, 401);

  const adminLogin = await request('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'admin@tridavo.com', password: 'AdminPass123' }),
  });
  assert.equal(adminLogin.response.status, 200, adminLogin.data.message);
  assert.equal(adminLogin.data.user.role, 'admin');
  const adminCookie = cookieValue(adminLogin.response.headers.get('set-cookie'));

  const adminRecord = await appDatabase.get('SELECT password_hash, account_status FROM users WHERE email = ?', ['admin@tridavo.com']);
  assert.equal(adminRecord.account_status, 'ACTIVE');
  assert.equal(await bcrypt.compare('AdminPass123', adminRecord.password_hash), true);
  const originalAdminHash = adminRecord.password_hash;
  process.env.ADMIN_PASSWORD = 'DifferentPass123';
  await ensureInitialAdministrator();
  delete process.env.ADMIN_PASSWORD;
  const unchangedAdmin = await appDatabase.get('SELECT password_hash FROM users WHERE email = ?', ['admin@tridavo.com']);
  assert.equal(unchangedAdmin.password_hash, originalAdminHash);

  const coachLogin = await request('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'coach@example.com', password: 'Password123' }),
  });
  assert.equal(coachLogin.response.status, 200, coachLogin.data.message);
  const coachCookie = cookieValue(coachLogin.response.headers.get('set-cookie'));
  const coachForbidden = await request('/api/admin/dashboard', { headers: { Cookie: coachCookie } });
  assert.equal(coachForbidden.response.status, 403);

  const unauthenticated = await request('/api/admin/dashboard');
  assert.equal(unauthenticated.response.status, 401);

  const dashboard = await request('/api/admin/dashboard', { headers: { Cookie: adminCookie } });
  assert.equal(dashboard.response.status, 200);
  assert.ok(Number(dashboard.data.stats.total_users) >= 3);

  const users = await request('/api/admin/users?search=athlete&role=athlete', { headers: { Cookie: adminCookie } });
  assert.equal(users.response.status, 200);
  assert.ok(users.data.users.length >= 1);

  const athleteRecordForTest = await appDatabase.get('SELECT id FROM users WHERE email = ?', ['athlete@example.com']);
  const athleteLogin = await request('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'athlete@example.com', password: 'Password123' }),
  });
  const athleteCookie = cookieValue(athleteLogin.response.headers.get('set-cookie'));

  const suspend = await request(`/api/admin/users/${athleteRecordForTest.id}/status`, {
    method: 'PATCH',
    headers: { Cookie: adminCookie },
    body: JSON.stringify({ account_status: 'SUSPENDED' }),
  });
  assert.equal(suspend.response.status, 200, suspend.data.message);

  const invalidatedSession = await request('/api/programs', { headers: { Cookie: athleteCookie } });
  assert.equal(invalidatedSession.response.status, 401);
  const suspendedLogin = await request('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'athlete@example.com', password: 'Password123' }),
  });
  assert.equal(suspendedLogin.response.status, 403);

  const reactivate = await request(`/api/admin/users/${athleteRecordForTest.id}/status`, {
    method: 'PATCH',
    headers: { Cookie: adminCookie },
    body: JSON.stringify({ account_status: 'ACTIVE' }),
  });
  assert.equal(reactivate.response.status, 200);

  const edited = await request(`/api/admin/users/${athleteRecordForTest.id}`, {
    method: 'PUT',
    headers: { Cookie: adminCookie },
    body: JSON.stringify({ full_name: 'Athlete Test Updated', email: 'athlete@example.com' }),
  });
  assert.equal(edited.response.status, 200, edited.data.message);

  const addSport = await request('/api/admin/sports', {
    method: 'POST',
    headers: { Cookie: adminCookie },
    body: JSON.stringify({ name: 'Rowing', description: 'Rowing and sculling sessions.' }),
  });
  assert.equal(addSport.response.status, 201, addSport.data.message);
  const rowingId = addSport.data.sport.id;

  const duplicateSport = await request('/api/admin/sports', {
    method: 'POST',
    headers: { Cookie: adminCookie },
    body: JSON.stringify({ name: 'rowing', description: 'Duplicate.' }),
  });
  assert.equal(duplicateSport.response.status, 409);

  const deactivateSport = await request(`/api/admin/sports/${rowingId}/status`, {
    method: 'PATCH',
    headers: { Cookie: adminCookie },
    body: JSON.stringify({ status: 'INACTIVE' }),
  });
  assert.equal(deactivateSport.response.status, 200);
  const deleteSport = await request(`/api/admin/sports/${rowingId}`, {
    method: 'DELETE',
    headers: { Cookie: adminCookie },
  });
  assert.equal(deleteSport.response.status, 200, deleteSport.data.message);

  const coachRecordForTest = await appDatabase.get("SELECT id FROM users WHERE role = 'coach' ORDER BY id LIMIT 1");
  await appDatabase.run('INSERT INTO coach_applications (coach_id, athlete_id, message, status) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING', [coachRecordForTest.id, athleteRecordForTest.id, 'Administrator workflow test.', 'pending']);
  const application = await appDatabase.get('SELECT id FROM coach_applications WHERE coach_id = ? AND athlete_id = ? AND status = ? ORDER BY id DESC LIMIT 1', [coachRecordForTest.id, athleteRecordForTest.id, 'pending']);
  assert.ok(application);
  const rejectApplication = await request(`/api/admin/applications/${application.id}`, {
    method: 'PUT',
    headers: { Cookie: adminCookie },
    body: JSON.stringify({ status: 'rejected' }),
  });
  assert.equal(rejectApplication.response.status, 200, rejectApplication.data.message);

  const audit = await request('/api/admin/audit?action=user_suspended', { headers: { Cookie: adminCookie } });
  assert.equal(audit.response.status, 200);
  assert.ok(audit.data.logs.some((log) => log.action === 'user_suspended'));

  const coachCannotAudit = await request('/api/admin/audit', { headers: { Cookie: coachCookie } });
  assert.equal(coachCannotAudit.response.status, 403);

  const athleteAuditLogin = await request('/api/auth/login', { method: 'POST', body: JSON.stringify({ email: 'athlete@example.com', password: 'Password123' }) });
  const athleteCannotAudit = await request('/api/admin/audit', { headers: { Cookie: cookieValue(athleteAuditLogin.response.headers.get('set-cookie')) } });
  assert.equal(athleteCannotAudit.response.status, 403);

  const adminId = await appDatabase.get("SELECT id FROM users WHERE role = 'admin' LIMIT 1");
  const selfSuspend = await request(`/api/admin/users/${adminId.id}/status`, {
    method: 'PATCH',
    headers: { Cookie: adminCookie },
    body: JSON.stringify({ account_status: 'SUSPENDED' }),
  });
  assert.equal(selfSuspend.response.status, 400);

  const relationshipDelete = await request(`/api/admin/users/${athleteRecordForTest.id}`, {
    method: 'DELETE',
    headers: { Cookie: adminCookie },
  });
  assert.equal(relationshipDelete.response.status, 409);

  const selfDelete = await request(`/api/admin/users/${adminId.id}`, {
    method: 'DELETE',
    headers: { Cookie: adminCookie },
  });
  assert.equal(selfDelete.response.status, 400);

  const triathlon = await appDatabase.get("SELECT id FROM sports WHERE LOWER(name) = 'triathlon'");
  if (triathlon) {
    await appDatabase.run("INSERT INTO programs (owner_user_id, name, sport, goal, description, duration_weeks) VALUES (?, 'Referenced Sport Plan', 'Triathlon', 'Safety test', '', 1)", [coachRecordForTest.id]);
    const referencedDelete = await request(`/api/admin/sports/${triathlon.id}`, {
      method: 'DELETE',
      headers: { Cookie: adminCookie },
    });
    assert.equal(referencedDelete.response.status, 409);
  }
});

test('PostgreSQL session survives an application listener and pool restart', { concurrency: false }, async () => {
  const login = await request('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'coach@example.com', password: 'Password123' }),
  });
  assert.equal(login.response.status, 200);
  const cookie = cookieValue(login.response.headers.get('set-cookie'));

  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  appDatabase.replacePool(new PostgresPool(), true);
  server = await startServer(0);
  baseUrl = `http://127.0.0.1:${server.address().port}`;

  const me = await request('/api/auth/me', { headers: { Cookie: cookie } });
  assert.equal(me.response.status, 200);
  assert.equal(me.data.user.email, 'coach@example.com');
});
