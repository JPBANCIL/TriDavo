const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

let db = null;
let initialized = false;

function resolveConfiguredPath(configured, defaultPath) {
  if (!configured) return defaultPath;
  return path.isAbsolute(configured) ? path.normalize(configured) : path.resolve(__dirname, '..', configured);
}

function resolveDbPath() {
  return resolveConfiguredPath(process.env.DATABASE_PATH, path.join(__dirname, 'tridavsur.db'));
}

const database = {
  initialize() {
    if (initialized && db) return db;

    const dbPath = resolveDbPath();
    const dir = path.dirname(dbPath);
    fs.mkdirSync(dir, { recursive: true });

    db = new Database(dbPath);
    fs.chmodSync(dbPath, 0o600);
    db.pragma('journal_mode = WAL');
    db.pragma('busy_timeout = 5000');
    db.pragma('foreign_keys = ON');

    const schema = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
    db.exec(schema);
    initialized = true;
    return db;
  },
  getDb() {
    if (!db) this.initialize();
    return db;
  },
  run(sql, params = []) {
    return this.getDb().prepare(sql).run(...params);
  },
  get(sql, params = []) {
    return this.getDb().prepare(sql).get(...params);
  },
  all(sql, params = []) {
    return this.getDb().prepare(sql).all(...params);
  },
  transaction(fn) {
    return this.getDb().transaction(fn)();
  },
  close() {
    if (db) {
      db.close();
      db = null;
      initialized = false;
    }
  },
  resolveConfiguredPath,
  resolveDbPath,
};

module.exports = database;
