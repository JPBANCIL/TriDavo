const fs = require('fs');
const path = require('path');
const { AsyncLocalStorage } = require('async_hooks');
const { Pool, types } = require('pg');

types.setTypeParser(20, (value) => Number(value));

function connectionOptions() {
  if (process.env.NODE_ENV === 'production' && !process.env.DATABASE_URL) {
    throw new Error('DATABASE_URL must be configured in production.');
  }

  const options = process.env.DATABASE_URL
    ? { connectionString: process.env.DATABASE_URL }
    : {
      host: process.env.PGHOST || '127.0.0.1',
      port: Number(process.env.PGPORT || 5432),
      user: process.env.PGUSER || process.env.USER,
      password: process.env.PGPASSWORD,
      database: process.env.PGDATABASE || 'tridavsur',
    };

  if (process.env.PGSSLMODE === 'disable') {
    options.ssl = false;
  } else if (process.env.PGSSLMODE === 'verify-full') {
    options.ssl = { rejectUnauthorized: true };
  } else if (process.env.NODE_ENV === 'production' || process.env.PGSSLMODE === 'require') {
    options.ssl = { rejectUnauthorized: false };
  }

  return { ...options, max: Number(process.env.PGPOOL_MAX || 10) };
}

function postgresPlaceholders(sql) {
  let index = 0;
  let quote = null;
  let result = '';
  for (let position = 0; position < sql.length; position += 1) {
    const character = sql[position];
    if (quote) {
      result += character;
      if (character === quote && sql[position + 1] === quote) {
        result += sql[++position];
      } else if (character === quote) {
        quote = null;
      }
    } else if (character === "'" || character === '"') {
      quote = character;
      result += character;
    } else if (character === '?') {
      result += `$${++index}`;
    } else {
      result += character;
    }
  }
  return result;
}

let pool = new Pool(connectionOptions());
let initialized = null;
const transactionStorage = new AsyncLocalStorage();

const database = {
  async initialize() {
    if (!initialized) {
      initialized = fs.promises.readFile(path.join(__dirname, 'schema.sql'), 'utf8')
        .then((schema) => pool.query(schema))
        .catch((error) => {
          initialized = null;
          throw error;
        });
    }
    await initialized;
    return pool;
  },
  getPool() {
    return pool;
  },
  async run(sql, params = [], client = transactionStorage.getStore() || pool) {
    return client.query(postgresPlaceholders(sql), params);
  },
  async get(sql, params = [], client = transactionStorage.getStore() || pool) {
    const result = await this.run(sql, params, client);
    return result.rows[0] || null;
  },
  async all(sql, params = [], client = transactionStorage.getStore() || pool) {
    const result = await this.run(sql, params, client);
    return result.rows;
  },
  async transaction(callback) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const result = await transactionStorage.run(client, callback);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  },
  async close() {
    await pool.end();
    initialized = null;
  },
  replacePool(nextPool, schemaInitialized = false) {
    pool = nextPool;
    initialized = schemaInitialized ? Promise.resolve() : null;
  },
  connectionOptions,
  postgresPlaceholders,
};

module.exports = database;