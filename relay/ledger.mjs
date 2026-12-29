import { DatabaseSync } from 'node:sqlite'
import { createHash, randomBytes } from 'node:crypto'

const digest = value => createHash('sha256').update(value).digest('hex')
function limit(value, name) {
  const result = Number(value)
  if (!Number.isSafeInteger(result) || result <= 0) throw new Error(name + '必须是正整数。')
  return result
}

// One database on the operator's host. There is no remote administration endpoint.
export class Ledger {
  #db
  constructor(path) {
    this.#db = new DatabaseSync(path)
    this.#db.exec(`
      PRAGMA busy_timeout = 3000;
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS clients (
        id INTEGER PRIMARY KEY, name TEXT NOT NULL, digest TEXT UNIQUE NOT NULL,
        quota INTEGER NOT NULL, used INTEGER DEFAULT 0, rpm INTEGER NOT NULL,
        minute INTEGER DEFAULT 0, requests INTEGER DEFAULT 0, active INTEGER DEFAULT 1
      );
      CREATE TABLE IF NOT EXISTS usage (
        client INTEGER NOT NULL, day TEXT NOT NULL, model TEXT NOT NULL, outcome TEXT NOT NULL,
        calls INTEGER NOT NULL DEFAULT 1, PRIMARY KEY (client, day, model, outcome)
      );`)
  }
  issue(name, quota = 1000, rpm = 30) {
    if (!name?.trim() || name.length > 80 || /[\x00-\x1f\x7f]/.test(name)) throw new Error('请输入用户名称。')
    const apiKey = 'sk-snug-' + randomBytes(32).toString('base64url')
    const row = this.#db.prepare('INSERT INTO clients(name, digest, quota, rpm) VALUES(?, ?, ?, ?)')
      .run(name.trim(), digest(apiKey), limit(quota, '调用上限'), limit(rpm, '每分钟调用上限'))
    return { id: row.lastInsertRowid, apiKey }
  }
  revoke(id) {
    const result = this.#db.prepare('UPDATE clients SET active = 0 WHERE id = ?').run(limit(id, '用户编号'))
    if (!result.changes) throw new Error('未找到用户。')
  }
  setLimits(id, quota, rpm) {
    const result = this.#db.prepare('UPDATE clients SET quota = ?, rpm = ? WHERE id = ? AND active = 1')
      .run(limit(quota, '调用上限'), limit(rpm, '每分钟调用上限'), limit(id, '用户编号'))
    if (!result.changes) throw new Error('未找到已启用的用户。')
  }
  authorize(header) {
    const match = /^Bearer (sk-snug-[A-Za-z0-9_-]{43})$/i.exec(header ?? '')
    return match && this.#db.prepare('SELECT id, quota, used, rpm FROM clients WHERE digest = ? AND active = 1').get(digest(match[1]))
  }
  // Re-check revocation and both limits atomically after reading the body.
  // Count each dispatched call, even if the caller later abandons the response.
  reserve(id) {
    const minute = Math.floor(Date.now() / 60000)
    const result = this.#db.prepare(`
      UPDATE clients SET used = used + 1, requests = CASE WHEN minute = ? THEN requests + 1 ELSE 1 END, minute = ?
      WHERE id = ? AND active = 1 AND used < quota AND (minute <> ? OR requests < rpm)
    `).run(minute, minute, id, minute)
    return result.changes === 1
  }
  record(id, model, outcome) {
    this.#db.prepare(`
      INSERT INTO usage(client, day, model, outcome) VALUES(?, ?, ?, ?)
      ON CONFLICT(client, day, model, outcome) DO UPDATE SET calls = calls + 1
    `).run(id, new Date().toISOString().slice(0, 10), model, outcome)
  }
  list() {
    return this.#db.prepare('SELECT id, name, quota, used, rpm, active FROM clients ORDER BY id').all()
  }
  usage(id) {
    return this.#db.prepare('SELECT day, model, outcome, calls FROM usage WHERE client = ? ORDER BY day DESC, model')
      .all(limit(id, '用户编号'))
  }
  close() { this.#db.close() }
}
