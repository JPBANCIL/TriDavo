const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

let db = null;
let initialized = false;

function resolveDbPath() {
  const configured = process.env.DATABASE_PATH || path.join(__dirname, 'tridavsur.db');
  return path.isAbsolute(configured) ? configured : path.resolve(process.cwd(), configured);
}

const database = {
  initialize() {
    if (initialized && db) return db;

    const dbPath = resolveDbPath();
    const dir = path.dirname(dbPath);
    fs.mkdirSync(dir, { recursive: true });

    db = new Database(dbPath);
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
  }
};

module.exports = database;
