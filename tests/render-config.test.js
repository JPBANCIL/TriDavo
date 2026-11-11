const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const projectRoot = path.join(__dirname, '..');
const temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'tridavsur-render-config-'));
const absoluteAppPath = path.join(temporaryDirectory, 'data', 'tridavsur.db');
const absoluteSessionPath = path.join(temporaryDirectory, 'data', 'sessions.db');

test.after(() => {
  fs.rmSync(temporaryDirectory, { recursive: true, force: true });
});

function loadProductionServer(overrides = {}) {
  return spawnSync(process.execPath, ['-e', "require('./server')"], {
    cwd: projectRoot,
    encoding: 'utf8',
    env: {
      ...process.env,
      NODE_ENV: 'production',
      SESSION_SECRET: 'test-production-secret-with-at-least-32-chars',
      DATABASE_PATH: absoluteAppPath,
      SESSION_DATABASE_PATH: absoluteSessionPath,
      ...overrides,
    },
  });
}

test('production requires an explicit app database path', () => {
  const result = loadProductionServer({ DATABASE_PATH: '' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /DATABASE_PATH must be configured in production/);
});

test('production requires an explicit session database path', () => {
  const result = loadProductionServer({ SESSION_DATABASE_PATH: '' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /SESSION_DATABASE_PATH must be configured in production/);
});

test('production rejects relative database paths', () => {
  const appPathResult = loadProductionServer({ DATABASE_PATH: 'database/tridavsur.db' });
  assert.notEqual(appPathResult.status, 0);
  assert.match(appPathResult.stderr, /DATABASE_PATH must be an absolute path in production/);

  const sessionPathResult = loadProductionServer({ SESSION_DATABASE_PATH: 'database/sessions.db' });
  assert.notEqual(sessionPathResult.status, 0);
  assert.match(sessionPathResult.stderr, /SESSION_DATABASE_PATH must be an absolute path in production/);
});

test('refuses database files inside the publicly served directory', () => {
  const publicDatabasePath = path.join(projectRoot, 'public', 'private-test.db');
  const appPathResult = loadProductionServer({ DATABASE_PATH: publicDatabasePath });
  assert.notEqual(appPathResult.status, 0);
  assert.match(appPathResult.stderr, /DATABASE_PATH must be outside the publicly served directory/);

  const sessionPathResult = loadProductionServer({ SESSION_DATABASE_PATH: publicDatabasePath });
  assert.notEqual(sessionPathResult.status, 0);
  assert.match(sessionPathResult.stderr, /SESSION_DATABASE_PATH must be outside the publicly served directory/);
});

test('production requires a strong session secret', () => {
  const result = loadProductionServer({ SESSION_SECRET: '' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /SESSION_SECRET must contain at least 32 characters in production/);
});

test('production starts with absolute persistent paths and serves health', () => {
  const script = `
    const { startServer, stopServer } = require('./server');
    (async () => {
      const server = await startServer(0);
      const response = await fetch('http://127.0.0.1:' + server.address().port + '/health');
      console.log(response.status + ':' + JSON.stringify(await response.json()));
      await stopServer(server);
      if (response.status !== 200) process.exitCode = 1;
    })().catch((error) => { console.error(error.message); process.exitCode = 1; });
  `;
  const result = spawnSync(process.execPath, ['-e', script], {
    cwd: projectRoot,
    encoding: 'utf8',
    env: {
      ...process.env,
      NODE_ENV: 'production',
      SESSION_SECRET: 'test-production-secret-with-at-least-32-chars',
      DATABASE_PATH: absoluteAppPath,
      SESSION_DATABASE_PATH: absoluteSessionPath,
      PORT: '0',
    },
  });

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /200:\{"status":"ok"\}/);
  assert.equal(fs.existsSync(absoluteAppPath), true);
  assert.equal(fs.existsSync(absoluteSessionPath), true);
});

test('production session survives a process restart with the configured session database', { concurrency: false }, () => {
  const appPath = path.join(temporaryDirectory, 'session-restart', 'app.db');
  const sessionPath = path.join(temporaryDirectory, 'session-restart', 'sessions.db');
  const baseEnvironment = {
    ...process.env,
    NODE_ENV: 'production',
    SESSION_SECRET: 'test-production-secret-with-at-least-32-chars',
    DATABASE_PATH: appPath,
    SESSION_DATABASE_PATH: sessionPath,
    PORT: '0',
  };
  const registerScript = `
    const { startServer, stopServer } = require('./server');
    (async () => {
      const server = await startServer(0);
      const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-forwarded-proto': 'https' },
        body: JSON.stringify({ full_name: 'Persistent Session', email: 'session@example.test', password: 'TestPassword123', role: 'athlete' })
      });
      const cookie = (response.headers.get('set-cookie') || '').split(';')[0];
      console.log(response.status + ':' + cookie);
      await stopServer(server);
      if (response.status !== 201 || !cookie) process.exitCode = 1;
    })().catch((error) => { console.error(error.message); process.exitCode = 1; });
  `;
  const firstProcess = spawnSync(process.execPath, ['-e', registerScript], {
    cwd: projectRoot,
    encoding: 'utf8',
    env: baseEnvironment,
  });
  assert.equal(firstProcess.status, 0, firstProcess.stderr);
  assert.match(firstProcess.stdout, /^201:connect\.sid=/);
  const cookie = firstProcess.stdout.trim().slice('201:'.length);

  const sessionScript = `
    const { startServer, stopServer } = require('./server');
    (async () => {
      const server = await startServer(0);
      const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/auth/me', {
        headers: { Cookie: process.env.TRIDAVSUR_TEST_COOKIE }
      });
      const body = await response.json();
      console.log(response.status + ':' + (body.user && body.user.email));
      await stopServer(server);
      if (response.status !== 200 || !body.user) process.exitCode = 1;
    })().catch((error) => { console.error(error.message); process.exitCode = 1; });
  `;
  const secondProcess = spawnSync(process.execPath, ['-e', sessionScript], {
    cwd: projectRoot,
    encoding: 'utf8',
    env: { ...baseEnvironment, TRIDAVSUR_TEST_COOKIE: cookie },
  });
  assert.equal(secondProcess.status, 0, secondProcess.stderr);
  assert.match(secondProcess.stdout, /200:session@example\.test/);
});
