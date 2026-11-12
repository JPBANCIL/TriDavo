const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const projectRoot = path.join(__dirname, '..');
const temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'tridavsur-render-config-'));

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
      DATABASE_URL: 'postgresql://127.0.0.1:5432/tridavsur_test',
      ...overrides,
    },
  });
}

test('production requires DATABASE_URL', () => {
  const result = loadProductionServer({ DATABASE_URL: '' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /DATABASE_URL must be configured in production/);
});

test('production requires a strong session secret', () => {
  const result = loadProductionServer({ SESSION_SECRET: '' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /SESSION_SECRET must contain at least 32 characters in production/);
});

test('production accepts a PostgreSQL URL without SQLite path configuration', () => {
  const result = loadProductionServer({});
  assert.equal(result.status, 0, result.stderr);
});

test('production SSL defaults to provider-compatible mode and supports explicit verification', () => {
  const script = "const { connectionOptions } = require('./database/database'); console.log(JSON.stringify(connectionOptions().ssl));";
  const defaultSsl = spawnSync(process.execPath, ['-e', script], {
    cwd: projectRoot,
    encoding: 'utf8',
    env: { ...process.env, NODE_ENV: 'production', DATABASE_URL: 'postgresql://localhost/db', PGSSLMODE: '' },
  });
  assert.equal(defaultSsl.status, 0, defaultSsl.stderr);
  assert.deepEqual(JSON.parse(defaultSsl.stdout), { rejectUnauthorized: false });

  const verifiedSsl = spawnSync(process.execPath, ['-e', script], {
    cwd: projectRoot,
    encoding: 'utf8',
    env: { ...process.env, NODE_ENV: 'production', DATABASE_URL: 'postgresql://localhost/db', PGSSLMODE: 'verify-full' },
  });
  assert.equal(verifiedSsl.status, 0, verifiedSsl.stderr);
  assert.deepEqual(JSON.parse(verifiedSsl.stdout), { rejectUnauthorized: true });
});

test('PostgreSQL startup no longer creates local SQLite files', () => {
  const appPath = path.join(temporaryDirectory, 'tridavsur.db');
  const sessionPath = path.join(temporaryDirectory, 'sessions.db');
  const result = loadProductionServer({ DATABASE_PATH: appPath, SESSION_DATABASE_PATH: sessionPath });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.existsSync(appPath), false);
  assert.equal(fs.existsSync(sessionPath), false);
});
