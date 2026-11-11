const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const path = require('node:path');
const fs = require('node:fs');

process.env.NODE_ENV = 'test';
process.env.SESSION_SECRET = 'test-secret';

const testDbPath = path.join(__dirname, '..', 'database', 'tridavsur-test.db');
fs.rmSync(testDbPath, { force: true });
process.env.DATABASE_PATH = testDbPath;

const { app, startServer, stopServer } = require('../server');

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
  await stopServer(server);
  fs.rmSync(testDbPath, { force: true });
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
});

test('athlete can apply to coach and coach can accept', { concurrency: false }, async () => {
  const login = await request('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'athlete@example.com', password: 'Password123' }),
  });
  const athleteCookie = cookieValue(login.response.headers.get('set-cookie'));
  const apply = await request('/api/coach-applications', {
    method: 'POST',
    headers: { Cookie: athleteCookie },
    body: JSON.stringify({ coach_id: 1, message: 'I want to work with you.' }),
  });
  assert.equal(apply.response.status, 201, apply.data.message);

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

test('coach creates and assigns a program; athlete marks workout complete', { concurrency: false }, async () => {
  const coachLogin = await request('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'coach@example.com', password: 'Password123' }),
  });
  const coachCookie = cookieValue(coachLogin.response.headers.get('set-cookie'));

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
        ]
      }],
      athlete_ids: [2],
    }),
  });
  assert.equal(program.response.status, 201, program.data.message);
  const assignedProgramId = program.data.program.id;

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
  assert.ok(Array.isArray(sessions.data.sessions));

  const sessionId = sessions.data.sessions[0].id;
  const complete = await request(`/api/assignment-sessions/${sessionId}/complete`, {
    method: 'PUT',
    headers: { Cookie: athleteCookie },
    body: JSON.stringify({ completed: true, athlete_completion_notes: 'Done' }),
  });
  assert.equal(complete.response.status, 200, complete.data.message);
  assert.equal(complete.data.session.completed, true);

  const progress = await request(`/api/programs/${assignedProgramId}/progress`, { headers: { Cookie: athleteCookie } });
  assert.equal(progress.response.status, 200);
  assert.ok(progress.data.summary.total >= 1);
});
