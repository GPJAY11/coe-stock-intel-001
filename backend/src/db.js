import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// DEV memory store (explicitly reported in /health). Used when DATABASE_URL is absent.
class MemoryDb {
  constructor() {
    this.mode = 'memory-dev';
    this.users = new Map(); this.watchlist = []; this.analyses = []; this.queryLog = [];
  }
  async init() {}
  async createUser({ email, passwordHash, role }) {
    if ([...this.users.values()].some(u => u.email === email)) throw Object.assign(new Error('email already registered'), { status: 409 });
    const user = { id: crypto.randomUUID(), email, passwordHash, role, createdAt: new Date().toISOString() };
    this.users.set(user.id, user); return user;
  }
  async getUserByEmail(email) { return [...this.users.values()].find(u => u.email === email) || null; }
  async getUserById(id) { return this.users.get(id) || null; }
  async addWatch(userId, code, name) {
    if (!this.watchlist.some(w => w.userId === userId && w.code === code))
      this.watchlist.push({ id: crypto.randomUUID(), userId, code, name, createdAt: new Date().toISOString() });
    return this.listWatch(userId);
  }
  async listWatch(userId) { return this.watchlist.filter(w => w.userId === userId); }
  async removeWatch(userId, code) {
    this.watchlist = this.watchlist.filter(w => !(w.userId === userId && w.code === code));
    return this.listWatch(userId);
  }
  async saveAnalysis(userId, report) {
    const row = { id: crypto.randomUUID(), userId: userId || null, code: report.code, name: report.name,
      tradeDate: report.tradeDate, createdAt: new Date().toISOString(), report };
    this.analyses.push(row); return row.id; // append-only: history is never overwritten
  }
  async listReports(userId, limit = 50) {
    return this.analyses.filter(a => a.userId === userId).slice(-limit).reverse()
      .map(a => ({ id: a.id, code: a.code, name: a.name, tradeDate: a.tradeDate, createdAt: a.createdAt,
        close: a.report.close, longScore: a.report.scores?.long?.total, swingScore: a.report.scores?.swing?.total }));
  }
  async logQuery(entry) { this.queryLog.push({ ...entry, at: new Date().toISOString() }); }
  async stats() {
    return { users: this.users.size, watchlist: this.watchlist.length,
      analyses: this.analyses.length, queries: this.queryLog.length };
  }
}

class PostgresDb {
  constructor(pool) { this.mode = 'postgresql'; this.pool = pool; }
  async init() {
    const schemaPath = path.join(__dirname, '..', '..', 'db', 'schema.sql');
    if (fs.existsSync(schemaPath)) await this.pool.query(fs.readFileSync(schemaPath, 'utf8'));
  }
  async createUser({ email, passwordHash, role }) {
    try {
      const { rows } = await this.pool.query(
        'INSERT INTO users(email,password_hash,role) VALUES($1,$2,$3) RETURNING id,email,role,created_at AS "createdAt"',
        [email, passwordHash, role]);
      return rows[0];
    } catch (e) { if (e.code === '23505') throw Object.assign(new Error('email already registered'), { status: 409 }); throw e; }
  }
  async getUserByEmail(email) {
    const { rows } = await this.pool.query('SELECT id,email,password_hash AS "passwordHash",role FROM users WHERE email=$1', [email]);
    return rows[0] || null;
  }
  async getUserById(id) {
    const { rows } = await this.pool.query('SELECT id,email,role FROM users WHERE id=$1', [id]);
    return rows[0] || null;
  }
  async addWatch(userId, code, name) {
    await this.pool.query(
      `INSERT INTO watchlist(user_id,code,name,market,exchange,currency) VALUES($1,$2,$3,'TW','TWSE/TPEx','TWD')
       ON CONFLICT(user_id,code) DO NOTHING`, [userId, code, name]);
    return this.listWatch(userId);
  }
  async listWatch(userId) {
    const { rows } = await this.pool.query(
      'SELECT id,code,name,created_at AS "createdAt" FROM watchlist WHERE user_id=$1 ORDER BY created_at', [userId]);
    return rows;
  }
  async removeWatch(userId, code) {
    await this.pool.query('DELETE FROM watchlist WHERE user_id=$1 AND code=$2', [userId, code]);
    return this.listWatch(userId);
  }
  async saveAnalysis(userId, report) {
    const { rows } = await this.pool.query(
      `INSERT INTO analysis(user_id,code,name,market,exchange,currency,trade_date,close,long_score,swing_score,
         completeness,source,model_name,model_version,report_json,risk_notice)
       VALUES($1,$2,$3,$4,$5,'TWD',$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING id`,
      [userId || null, report.code, report.name, report.market, report.exchange, report.tradeDate, report.close,
       report.scores.long.total, report.scores.swing.total, report.completeness, report.source,
       report.ai.model, report.ai.version, JSON.stringify(report), report.riskNotice]);
    return rows[0].id;
  }
  async listReports(userId, limit = 50) {
    const { rows } = await this.pool.query(
      `SELECT id,code,name,trade_date AS "tradeDate",created_at AS "createdAt",close,
              long_score AS "longScore",swing_score AS "swingScore"
       FROM analysis WHERE user_id=$1 ORDER BY created_at DESC LIMIT $2`, [userId, limit]);
    return rows;
  }
  async logQuery({ userId, q, code, ok, ms, error }) {
    await this.pool.query('INSERT INTO query_log(user_id,query_text,code,ok,duration_ms,error) VALUES($1,$2,$3,$4,$5,$6)',
      [userId || null, q || '', code || null, !!ok, ms || null, error || null]).catch(() => {});
  }
  async stats() {
    const q = async (t) => Number((await this.pool.query(`SELECT COUNT(*)::int AS c FROM ${t}`)).rows[0].c);
    return { users: await q('users'), watchlist: await q('watchlist'), analyses: await q('analysis'), queries: await q('query_log') };
  }
}

export async function createDb() {
  if (!process.env.DATABASE_URL) return new MemoryDb();
  try {
    const pg = await import('pg');
    const pool = new pg.default.Pool({ connectionString: process.env.DATABASE_URL,
      ssl: process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined, max: 5 });
    const db = new PostgresDb(pool);
    await db.init();
    return db;
  } catch (e) {
    console.error('[db] PostgreSQL unavailable, falling back to DEV memory mode:', e.message);
    const db = new MemoryDb(); db.mode = 'memory-dev (DATABASE_URL set but pg/PostgreSQL unavailable)';
    return db;
  }
}
