const session = require('express-session');
const database = require('./database');

class PostgresSessionStore extends session.Store {
  get(sid, callback) {
    (async () => {
      const row = await database.get('SELECT sess FROM sessions WHERE sid = ? AND (expires IS NULL OR expires > CURRENT_TIMESTAMP)', [sid]);
      if (!row) await database.run('DELETE FROM sessions WHERE sid = ? AND expires <= CURRENT_TIMESTAMP', [sid]);
      callback(null, row ? row.sess : null);
    })().catch(callback);
  }

  set(sid, sess, callback) {
    const expires = sess && sess.cookie && sess.cookie.expires ? new Date(sess.cookie.expires) : null;
    database.run(`
      INSERT INTO sessions (sid, sess, expires)
      VALUES (?, ?, ?)
      ON CONFLICT (sid) DO UPDATE SET sess = EXCLUDED.sess, expires = EXCLUDED.expires
    `, [sid, JSON.stringify(sess || {}), expires])
      .then(() => callback && callback())
      .catch((error) => callback ? callback(error) : null);
  }

  destroy(sid, callback) {
    database.run('DELETE FROM sessions WHERE sid = ?', [sid])
      .then(() => callback && callback())
      .catch((error) => callback ? callback(error) : null);
  }

  touch(sid, sess, callback) {
    const expires = sess && sess.cookie && sess.cookie.expires ? new Date(sess.cookie.expires) : null;
    database.run('UPDATE sessions SET expires = ? WHERE sid = ?', [expires, sid])
      .then(() => callback && callback())
      .catch((error) => callback ? callback(error) : null);
  }
}

module.exports = PostgresSessionStore;