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
    const userId = sess && Number.isInteger(sess.userId) ? sess.userId : null;
    database.run(`
      INSERT INTO sessions (sid, sess, expires, user_id)
      VALUES (?, ?, ?, ?)
      ON CONFLICT (sid) DO UPDATE SET sess = EXCLUDED.sess, expires = EXCLUDED.expires, user_id = EXCLUDED.user_id
    `, [sid, JSON.stringify(sess || {}), expires, userId])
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
    const userId = sess && Number.isInteger(sess.userId) ? sess.userId : null;
    database.run('UPDATE sessions SET expires = ?, user_id = ? WHERE sid = ?', [expires, userId, sid])
      .then(() => callback && callback())
      .catch((error) => callback ? callback(error) : null);
  }
}

module.exports = PostgresSessionStore;