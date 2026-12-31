import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const nowIso = () => new Date().toISOString();
const publicUser = (u) => u && ({ id: u.id, email: u.email, role: u.role, displayName: u.displayName || null,
  avatarUrl: u.avatarUrl || null, accountStatus: u.accountStatus || 'active',
  emailVerified: !!u.emailVerified, createdAt: u.createdAt, lastLoginAt: u.lastLoginAt || null });

// DEV memory store (explicitly reported in /health). Used when DATABASE_URL is absent.
class MemoryDb {
  constructor() {
    this.mode = 'memory-dev';
    this.users = new Map(); this.watchlist = []; this.analyses = []; this.queryLog = [];
    this.profiles = new Map(); this.research = []; this.memberReports = [];
    this.loginLogs = []; this.resetTokens = []; this.blacklist = new Set();
    this.audit = []; this.tasks = [];
  }
  async init() {}
  async createUser({ email, passwordHash, role, displayName }) {
    if ([...this.users.values()].some(u => u.email === email)) throw Object.assign(new Error('此 Email 已註冊'), { status: 409 });
    const user = { id: crypto.randomUUID(), email, passwordHash, role, displayName: displayName || null,
      accountStatus: 'active', emailVerified: false, tokenVersion: 0, createdAt: nowIso(), lastLoginAt: null };
    this.users.set(user.id, user);
    this.profiles.set(user.id, { memberId: user.id, preferredMarket: 'TW', investmentStyle: 'long-term',
      riskPreference: 'balanced', notificationSettings: {}, updatedAt: nowIso() });
    return user;
  }
  async getUserByEmail(email) { return [...this.users.values()].find(u => u.email === email) || null; }
  async getUserById(id) { return this.users.get(id) || null; }
  async touchLogin(id) { const u = this.users.get(id); if (u) u.lastLoginAt = nowIso(); }
  async updatePassword(id, passwordHash) { const u = this.users.get(id); if (u) { u.passwordHash = passwordHash; u.tokenVersion++; } }
  async logLogin({ memberId, email, status, deviceType }) {
    this.loginLogs.push({ id: crypto.randomUUID(), memberId: memberId || null, email, status, deviceType, at: nowIso() }); }
  async logAudit(userId, action, detail) { this.audit.push({ id: crypto.randomUUID(), userId, action, detail, at: nowIso() }); }
  async blacklistToken(jti) { if (jti) this.blacklist.add(jti); }
  async isBlacklisted(jti) { return !!jti && this.blacklist.has(jti); }
  async createResetToken(memberId, tokenHash, expiresAt) {
    this.resetTokens.push({ id: crypto.randomUUID(), memberId, tokenHash, expiresAt, usedAt: null }); }
  async consumeResetToken(tokenHash) {
    const t = this.resetTokens.find(x => x.tokenHash === tokenHash && !x.usedAt && new Date(x.expiresAt) > new Date());
    if (!t) return null; t.usedAt = nowIso(); return t.memberId; }
  async getProfile(userId) {
    const u = this.users.get(userId); if (!u) return null;
    return { user: publicUser(u), profile: this.profiles.get(userId) || null }; }
  async updateProfile(userId, { displayName, avatarUrl, preferredMarket, investmentStyle, riskPreference, notificationSettings }) {
    const u = this.users.get(userId); if (!u) return null;
    if (displayName !== undefined) u.displayName = displayName;
    if (avatarUrl !== undefined) u.avatarUrl = avatarUrl;
    const p = this.profiles.get(userId) || { memberId: userId };
    Object.assign(p, { preferredMarket: preferredMarket ?? p.preferredMarket ?? 'TW',
      investmentStyle: investmentStyle ?? p.investmentStyle ?? 'long-term',
      riskPreference: riskPreference ?? p.riskPreference ?? 'balanced',
      notificationSettings: notificationSettings ?? p.notificationSettings ?? {}, updatedAt: nowIso() });
    this.profiles.set(userId, p); return this.getProfile(userId); }
  async addWatch(userId, code, name) {
    if (!this.watchlist.some(w => w.userId === userId && w.code === code))
      this.watchlist.push({ id: crypto.randomUUID(), userId, code, name, createdAt: nowIso() });
    return this.listWatch(userId);
  }
  async listWatch(userId) { return this.watchlist.filter(w => w.userId === userId); }
  async removeWatch(userId, code) {
    this.watchlist = this.watchlist.filter(w => !(w.userId === userId && w.code === code));
    return this.listWatch(userId);
  }
  async addResearch(userId, r) {
    const row = { id: crypto.randomUUID(), userId, ...r, createdAt: nowIso() };
    this.research.push(row); return row; }
  async listResearch(userId) { return this.research.filter(r => r.userId === userId).slice().reverse(); }
  async removeResearch(userId, id) {
    const before = this.research.length;
    this.research = this.research.filter(r => !(r.userId === userId && r.id === id));
    return this.research.length < before; }
  async addMemberReport(userId, title, content) {
    const row = { id: crypto.randomUUID(), userId, title, content, createdAt: nowIso() };
    this.memberReports.push(row); return row; }
  async listMemberReports(userId) { return this.memberReports.filter(r => r.userId === userId).slice().reverse(); }
  async saveAnalysis(userId, report) {
    const row = { id: crypto.randomUUID(), userId: userId || null, code: report.code, name: report.name,
      tradeDate: report.tradeDate, createdAt: nowIso(), report };
    this.analyses.push(row); return row.id; }
  async listReports(userId, limit = 50) {
    return this.analyses.filter(a => a.userId === userId).slice(-limit).reverse()
      .map(a => ({ id: a.id, code: a.code, name: a.name, tradeDate: a.tradeDate, createdAt: a.createdAt,
        close: a.report.close, longScore: a.report.scores?.long?.total, swingScore: a.report.scores?.swing?.total })); }
  async enqueueTask(userId, taskType, code, payload) {
    const t = { id: crypto.randomUUID(), userId: userId || null, taskType, code, status: 'pending',
      attempts: 0, error: null, payload, result: null, analysisId: null, createdAt: nowIso(), updatedAt: nowIso() };
    this.tasks.push(t); return t; }
  async nextTask() { return this.tasks.find(t => t.status === 'pending') || null; }
  async updateTask(id, patch) { const t = this.tasks.find(x => x.id === id); if (t) Object.assign(t, patch, { updatedAt: nowIso() }); return t; }
  async getTask(id) { return this.tasks.find(t => t.id === id) || null; }
  async listMembers() { return [...this.users.values()].map(publicUser); }
  async logQuery(entry) { this.queryLog.push({ ...entry, at: nowIso() }); }
  async stats() {
    return { users: this.users.size, watchlist: this.watchlist.length, analyses: this.analyses.length,
      queries: this.queryLog.length, research: this.research.length, tasks: this.tasks.length,
      loginLogs: this.loginLogs.length, audit: this.audit.length }; }
}

class PostgresDb {
  constructor(pool) { this.mode = 'postgresql'; this.pool = pool; }
  async init() {
    const schemaPath = path.join(__dirname, '..', '..', 'db', 'schema.sql');
    if (fs.existsSync(schemaPath)) await this.pool.query(fs.readFileSync(schemaPath, 'utf8'));
  }
  userCols = `id,email,role,display_name AS "displayName",avatar_url AS "avatarUrl",
    account_status AS "accountStatus",email_verified AS "emailVerified",token_version AS "tokenVersion",
    created_at AS "createdAt",last_login_at AS "lastLoginAt"`;
  async createUser({ email, passwordHash, role, displayName }) {
    try {
      const { rows } = await this.pool.query(
        `INSERT INTO users(email,password_hash,role,display_name,terms_accepted_at) VALUES($1,$2,$3,$4,now())
         RETURNING ${this.userCols}`, [email, passwordHash, role, displayName || null]);
      await this.pool.query('INSERT INTO member_profiles(member_id) VALUES($1) ON CONFLICT DO NOTHING', [rows[0].id]);
      return rows[0];
    } catch (e) { if (e.code === '23505') throw Object.assign(new Error('此 Email 已註冊'), { status: 409 }); throw e; }
  }
  async getUserByEmail(email) {
    const { rows } = await this.pool.query(
      `SELECT ${this.userCols},password_hash AS "passwordHash" FROM users WHERE email=$1`, [email]);
    return rows[0] || null;
  }
  async getUserById(id) {
    const { rows } = await this.pool.query(`SELECT ${this.userCols} FROM users WHERE id=$1`, [id]);
    return rows[0] || null;
  }
  async touchLogin(id) { await this.pool.query('UPDATE users SET last_login_at=now(),updated_at=now() WHERE id=$1', [id]); }
  async updatePassword(id, passwordHash) {
    await this.pool.query('UPDATE users SET password_hash=$2,token_version=token_version+1,updated_at=now() WHERE id=$1', [id, passwordHash]); }
  async logLogin({ memberId, email, status, deviceType }) {
    await this.pool.query('INSERT INTO member_login_logs(member_id,email,login_status,device_type) VALUES($1,$2,$3,$4)',
      [memberId || null, email || null, status, deviceType || null]).catch(() => {}); }
  async logAudit(userId, action, detail) {
    await this.pool.query('INSERT INTO audit_log(user_id,action,detail) VALUES($1,$2,$3)',
      [userId || null, action, JSON.stringify(detail || {})]).catch(() => {}); }
  async blacklistToken(jti, memberId, exp) {
    if (jti) await this.pool.query(
      'INSERT INTO token_blacklist(jti,member_id,expires_at) VALUES($1,$2,to_timestamp($3)) ON CONFLICT DO NOTHING',
      [jti, memberId || null, exp || Math.floor(Date.now() / 1000) + 7 * 86400]).catch(() => {}); }
  async isBlacklisted(jti) {
    if (!jti) return false;
    const { rows } = await this.pool.query('SELECT 1 FROM token_blacklist WHERE jti=$1', [jti]);
    return rows.length > 0; }
  async createResetToken(memberId, tokenHash, expiresAt) {
    await this.pool.query('INSERT INTO password_reset_tokens(member_id,token_hash,expires_at) VALUES($1,$2,$3)',
      [memberId, tokenHash, expiresAt]); }
  async consumeResetToken(tokenHash) {
    const { rows } = await this.pool.query(
      `UPDATE password_reset_tokens SET used_at=now() WHERE token_hash=$1 AND used_at IS NULL AND expires_at>now()
       RETURNING member_id`, [tokenHash]);
    return rows[0]?.member_id || null; }
  async getProfile(userId) {
    const user = await this.getUserById(userId); if (!user) return null;
    const { rows } = await this.pool.query(
      `SELECT member_id AS "memberId",preferred_market AS "preferredMarket",investment_style AS "investmentStyle",
              risk_preference AS "riskPreference",notification_settings AS "notificationSettings",updated_at AS "updatedAt"
       FROM member_profiles WHERE member_id=$1`, [userId]);
    return { user: publicUser(user), profile: rows[0] || null }; }
  async updateProfile(userId, p) {
    await this.pool.query(
      `UPDATE users SET display_name=COALESCE($2,display_name),avatar_url=COALESCE($3,avatar_url),updated_at=now() WHERE id=$1`,
      [userId, p.displayName ?? null, p.avatarUrl ?? null]);
    await this.pool.query(
      `INSERT INTO member_profiles(member_id,preferred_market,investment_style,risk_preference,notification_settings)
       VALUES($1,COALESCE($2,'TW'),COALESCE($3,'long-term'),COALESCE($4,'balanced'),COALESCE($5,'{}'::jsonb))
       ON CONFLICT(member_id) DO UPDATE SET
         preferred_market=COALESCE($2,member_profiles.preferred_market),
         investment_style=COALESCE($3,member_profiles.investment_style),
         risk_preference=COALESCE($4,member_profiles.risk_preference),
         notification_settings=COALESCE($5,member_profiles.notification_settings),updated_at=now()`,
      [userId, p.preferredMarket ?? null, p.investmentStyle ?? null, p.riskPreference ?? null,
       p.notificationSettings ? JSON.stringify(p.notificationSettings) : null]);
    return this.getProfile(userId); }
  async addWatch(userId, code, name) {
    await this.pool.query(
      `INSERT INTO watchlist(user_id,code,name,market,exchange,currency) VALUES($1,$2,$3,'TW','TWSE/TPEx','TWD')
       ON CONFLICT(user_id,code) DO NOTHING`, [userId, code, name]);
    return this.listWatch(userId); }
  async listWatch(userId) {
    const { rows } = await this.pool.query(
      'SELECT id,code,name,created_at AS "createdAt" FROM watchlist WHERE user_id=$1 ORDER BY created_at', [userId]);
    return rows; }
  async removeWatch(userId, code) {
    await this.pool.query('DELETE FROM watchlist WHERE user_id=$1 AND code=$2', [userId, code]);
    return this.listWatch(userId); }
  async addResearch(userId, r) {
    const { rows } = await this.pool.query(
      `INSERT INTO member_research(member_id,stock_code,stock_name,market,research_type,research_content,analysis_date)
       VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING research_id AS id,stock_code AS code,stock_name AS name,
       research_type AS type,research_content AS content,analysis_date AS "analysisDate",created_at AS "createdAt"`,
      [userId, r.code, r.name || null, r.market || 'TW', r.type || 'note', r.content, r.analysisDate || null]);
    return rows[0]; }
  async listResearch(userId) {
    const { rows } = await this.pool.query(
      `SELECT research_id AS id,stock_code AS code,stock_name AS name,research_type AS type,
              research_content AS content,analysis_date AS "analysisDate",created_at AS "createdAt"
       FROM member_research WHERE member_id=$1 ORDER BY created_at DESC LIMIT 100`, [userId]);
    return rows; }
  async removeResearch(userId, id) {
    const r = await this.pool.query('DELETE FROM member_research WHERE member_id=$1 AND research_id=$2', [userId, id]);
    return r.rowCount > 0; }
  async addMemberReport(userId, title, content) {
    const { rows } = await this.pool.query(
      `INSERT INTO member_reports(member_id,report_title,report_content) VALUES($1,$2,$3)
       RETURNING report_id AS id,report_title AS title,report_content AS content,created_at AS "createdAt"`,
      [userId, title, JSON.stringify(content)]);
    return rows[0]; }
  async listMemberReports(userId) {
    const { rows } = await this.pool.query(
      `SELECT report_id AS id,report_title AS title,report_content AS content,created_at AS "createdAt"
       FROM member_reports WHERE member_id=$1 ORDER BY created_at DESC LIMIT 100`, [userId]);
    return rows; }
  async saveAnalysis(userId, report) {
    const { rows } = await this.pool.query(
      `INSERT INTO analysis(user_id,code,name,market,exchange,currency,trade_date,close,long_score,swing_score,
         completeness,source,model_name,model_version,report_json,risk_notice)
       VALUES($1,$2,$3,$4,$5,'TWD',$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING id`,
      [userId || null, report.code, report.name, report.market, report.exchange, report.tradeDate, report.close,
       report.scores.long.total, report.scores.swing.total, report.completeness, report.source,
       report.ai.model, report.ai.version, JSON.stringify(report), report.riskNotice]);
    return rows[0].id; }
  async listReports(userId, limit = 50) {
    const { rows } = await this.pool.query(
      `SELECT id,code,name,trade_date AS "tradeDate",created_at AS "createdAt",close,
              long_score AS "longScore",swing_score AS "swingScore"
       FROM analysis WHERE user_id=$1 ORDER BY created_at DESC LIMIT $2`, [userId, limit]);
    return rows; }
  async enqueueTask(userId, taskType, code, payload) {
    const { rows } = await this.pool.query(
      `INSERT INTO task_queue(user_id,task_type,code,payload) VALUES($1,$2,$3,$4)
       RETURNING id,status,task_type AS "taskType",code,created_at AS "createdAt"`,
      [userId || null, taskType, code || null, JSON.stringify(payload || {})]);
    return rows[0]; }
  async nextTask() {
    const { rows } = await this.pool.query(
      `UPDATE task_queue SET status='running',attempts=attempts+1,updated_at=now()
       WHERE id=(SELECT id FROM task_queue WHERE status='pending' ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED)
       RETURNING id,user_id AS "userId",task_type AS "taskType",code,payload,status,attempts`);
    return rows[0] || null; }
  async updateTask(id, patch) {
    const { rows } = await this.pool.query(
      `UPDATE task_queue SET status=COALESCE($2,status),error=$3,result=COALESCE($4,result),
         analysis_id=COALESCE($5,analysis_id),updated_at=now() WHERE id=$1
       RETURNING id,status,error,result,analysis_id AS "analysisId",updated_at AS "updatedAt"`,
      [id, patch.status ?? null, patch.error ?? null,
       patch.result ? JSON.stringify(patch.result) : null, patch.analysisId ?? null]);
    return rows[0]; }
  async getTask(id) {
    const { rows } = await this.pool.query(
      `SELECT id,user_id AS "userId",task_type AS "taskType",code,status,attempts,error,result,
              analysis_id AS "analysisId",created_at AS "createdAt",updated_at AS "updatedAt"
       FROM task_queue WHERE id=$1`, [id]);
    return rows[0] || null; }
  async listMembers() {
    const { rows } = await this.pool.query(`SELECT ${this.userCols} FROM users ORDER BY created_at DESC LIMIT 200`);
    return rows.map(publicUser); }
  async logQuery({ userId, q, code, ok, ms, error }) {
    await this.pool.query('INSERT INTO query_log(user_id,query_text,code,ok,duration_ms,error) VALUES($1,$2,$3,$4,$5,$6)',
      [userId || null, q || '', code || null, !!ok, ms || null, error || null]).catch(() => {}); }
  async stats() {
    const q = async (t) => Number((await this.pool.query(`SELECT COUNT(*)::int AS c FROM ${t}`)).rows[0].c);
    return { users: await q('users'), watchlist: await q('watchlist'), analyses: await q('analysis'),
      queries: await q('query_log'), research: await q('member_research'), tasks: await q('task_queue'),
      loginLogs: await q('member_login_logs'), audit: await q('audit_log') }; }
}

export { publicUser };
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
