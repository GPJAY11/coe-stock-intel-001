import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDb, publicUser } from './db.js';
import { hashPassword, verifyPassword, signToken, verifyToken, jwtSecretIsDefault, sha256, randomToken } from './auth.js';
import { searchStocks, loadMaster, loadHistory, loadFundamentals, analyzeSeries, loadChip, loadMopsRevenue, loadMajorNews } from './market.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FRONTEND_DIR = path.join(__dirname, '..', '..', 'frontend');
const PORT = Number(process.env.PORT || 3000);
const ADMIN_EMAILS = (process.env.ADMIN_EMAILS || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
const CORS_ORIGINS = (process.env.CORS_ORIGINS || 'http://localhost:3000,http://127.0.0.1:3000')
  .split(',').map(s => s.trim()).filter(Boolean);

// --- AI adapter: rule-based by default. External AI requires env key + Lin approval (cost). ---
const aiAdapter = {
  provider: process.env.AI_PROVIDER || 'rule-based',
  enabled: (process.env.AI_PROVIDER || 'rule-based') === 'rule-based',
  summarize(report) {
    const L = report.scores.long.total, S = report.scores.swing.total;
    return {
      model: 'rule-based', version: 'coe-rules-v1',
      summary: `${report.code} ${report.name} 長線評分 ${L}/100、波段評分 ${S}/100（資料日 ${report.tradeDate}，完整度 ${report.completeness}%）。` +
        `趨勢：收盤 ${report.close}，MA20 ${report.indicators.ma20}、MA60 ${report.indicators.ma60}、MA120 ${report.indicators.ma120}，RSI14 ${report.indicators.rsi14}。` +
        (report.fundamentals ? `估值：PE ${report.fundamentals.pe ?? '缺失'}、殖利率 ${report.fundamentals.dividendYield ?? '缺失'}%、PB ${report.fundamentals.pb ?? '缺失'}。` : '基本面估值資料缺失。'),
      note: this.provider === 'rule-based'
        ? '規則式分析（可追溯公式），外部 AI API 未啟用；啟用需費用核准。'
        : `AI_PROVIDER=${this.provider} 已設定但外部 AI 呼叫在 DEV 未啟用（避免未核准費用）。`,
    };
  },
};

const db = await createDb();
console.log(`[coe-stock-webapp] db=${db.mode} ai=${aiAdapter.provider} jwtDefault=${jwtSecretIsDefault}`);

// --- rate limit (per IP + bucket) ---
const buckets = new Map();
function rateLimited(req, bucket, limitPerMin) {
  const ip = req.headers['x-forwarded-for']?.split(',')[0]?.trim() || req.socket.remoteAddress || 'unknown';
  const key = `${bucket}:${ip}`;
  const now = Date.now();
  const hits = (buckets.get(key) || []).filter(t => now - t < 60000);
  hits.push(now); buckets.set(key, hits);
  return hits.length > limitPerMin;
}
const ANALYZE_LIMIT = Number(process.env.ANALYZE_RATE_LIMIT || 30);
const AUTH_LIMIT = Number(process.env.AUTH_RATE_LIMIT || 20);

function sendJson(res, status, obj, req) {
  const origin = req.headers.origin;
  const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };
  if (origin && (CORS_ORIGINS.includes(origin) || CORS_ORIGINS.includes('*'))) {
    headers['Access-Control-Allow-Origin'] = origin;
    headers['Vary'] = 'Origin';
  }
  res.writeHead(status, headers);
  res.end(JSON.stringify(obj));
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', c => { data += c; if (data.length > 1e6) reject(Object.assign(new Error('body too large'), { status: 413 })); });
    req.on('end', () => { try { resolve(data ? JSON.parse(data) : {}); } catch { reject(Object.assign(new Error('invalid JSON'), { status: 400 })); } });
    req.on('error', reject);
  });
}
async function currentUser(req) {
  const m = String(req.headers.authorization || '').match(/^Bearer (.+)$/);
  const data = m ? verifyToken(m[1]) : null;
  if (!data) return null;
  if (await db.isBlacklisted(data.jti)) return null; // logout blacklist
  const dbUser = await db.getUserById(data.sub).catch(() => null);
  if (!dbUser || (dbUser.tokenVersion || 0) !== (data.tv || 0)) return null; // password reset invalidates old tokens
  if (dbUser.accountStatus && dbUser.accountStatus !== 'active') return null;
  return { ...data, email: dbUser.email, role: dbUser.role, displayName: dbUser.displayName };
}
async function requireUser(req, res) {
  const user = await currentUser(req);
  if (!user) { sendJson(res, 401, { ok: false, error: '請先登入' }, req); return null; }
  return user;
}
const deviceType = (req) => /mobile|android|iphone/i.test(req.headers['user-agent'] || '') ? 'mobile' : 'desktop';
const validPassword = (pw) => typeof pw === 'string' && pw.length >= 8 && /[A-Za-z]/.test(pw) && /\d/.test(pw);

async function analyze(q) {
  const query = String(q || '').trim();
  if (!query) throw Object.assign(new Error('請輸入股票代號或名稱'), { status: 400 });
  const matches = await searchStocks(query);
  const stock = matches.find(m => m.code.toUpperCase() === query.toUpperCase())
    || matches.find(m => m.name === query) || (matches.length === 1 ? matches[0] : null);
  if (!stock) throw Object.assign(new Error(
    matches.length ? `找到多檔相符股票，請輸入代號：${matches.slice(0, 8).map(m => `${m.code} ${m.name}`).join('、')}`
                   : `查無股票「${query}」，請確認代號或名稱`), { status: 404 });
  const [history, fundamentals] = await Promise.all([loadHistory(stock), loadFundamentals(stock)]);
  if (history.length < 20) throw Object.assign(new Error(
    `${stock.code} ${stock.name} 官方歷史資料不足（${history.length} 筆），無法可靠分析`), { status: 422 });
  const report = analyzeSeries(stock, history, fundamentals);
  const [chip, revenue, news] = await Promise.allSettled([
    loadChip(stock, report.tradeDate), loadMopsRevenue(stock), loadMajorNews(stock)]);
  report.chip = chip.value || { status: 'missing', note: '籌碼面資料缺失，不編造。' };
  report.mopsRevenue = revenue.value || { status: 'missing', note: 'MOPS 月營收缺失，不編造。' };
  report.majorNews = news.value || { status: 'missing', items: [], note: '重大訊息缺失，不編造。' };
  report.ai = aiAdapter.summarize(report);
  report.riskNotice = '研究參考，非投資建議；不連券商、不自動交易、不保證獲利。情境為歷史漂移與波動推估，無機率保證。';
  report.generatedAt = new Date().toISOString();
  return report;
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.ico': 'image/x-icon' };
function serveStatic(req, res, pathname) {
  const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\//, '');
  const file = path.join(FRONTEND_DIR, rel);
  if (!file.startsWith(FRONTEND_DIR) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return false;
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
  res.end(fs.readFileSync(file));
  return true;
}

// --- AI analysis queue worker (DB task_queue, sequential, free) ---
let queueBusy = false;
async function processQueue() {
  if (queueBusy) return; queueBusy = true;
  try {
    let task;
    while ((task = await db.nextTask().catch(() => null))) {
      if (db.mode.startsWith('memory')) await db.updateTask(task.id, { status: 'running', attempts: (task.attempts || 0) + 1 });
      try {
        const report = await analyze(task.payload?.q || task.code);
        const id = await db.saveAnalysis(task.userId, report);
        await db.updateTask(task.id, { status: 'success', analysisId: id,
          result: { code: report.code, name: report.name, tradeDate: report.tradeDate, close: report.close,
            longScore: report.scores.long.total, swingScore: report.scores.swing.total } });
      } catch (e) { await db.updateTask(task.id, { status: 'failed', error: e.message }); }
    }
  } finally { queueBusy = false; }
}
setInterval(processQueue, 3000).unref?.();

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const p = url.pathname;
  try {
    if (req.method === 'OPTIONS') {
      const origin = req.headers.origin;
      const headers = { 'Access-Control-Allow-Methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type,Authorization' };
      if (origin && (CORS_ORIGINS.includes(origin) || CORS_ORIGINS.includes('*'))) headers['Access-Control-Allow-Origin'] = origin;
      res.writeHead(204, headers); return res.end();
    }

    if (p === '/health') return sendJson(res, 200, { ok: true, service: 'COE-STOCK-INTEL-001 webapp',
      env: process.env.NODE_ENV || 'dev', dbMode: db.mode, aiProvider: aiAdapter.provider,
      jwtSecretDefault: jwtSecretIsDefault, time: new Date().toISOString(),
      flags: { DRY_RUN: true, BILLING_ENABLED: false, LIVE_DEPLOY: false, AUTO_TRADE: false, BROKER_CONNECT: false } }, req);

    if (p === '/api/search' && req.method === 'GET') {
      if (rateLimited(req, 'search', 60)) return sendJson(res, 429, { ok: false, error: '查詢太頻繁，請稍後再試' }, req);
      return sendJson(res, 200, { ok: true, results: await searchStocks(url.searchParams.get('q') || '') }, req);
    }

    if (p === '/api/analyze' && req.method === 'GET') {
      if (rateLimited(req, 'analyze', ANALYZE_LIMIT)) return sendJson(res, 429, { ok: false, error: '分析請求太頻繁，請稍後再試' }, req);
      const q = url.searchParams.get('q') || '';
      const user = await currentUser(req);
      const started = Date.now();
      try {
        const report = await analyze(q);
        const id = await db.saveAnalysis(user?.sub, report);
        await db.logQuery({ userId: user?.sub, q, code: report.code, ok: true, ms: Date.now() - started });
        return sendJson(res, 200, { ok: true, analysisId: id, savedTo: db.mode, report }, req);
      } catch (e) {
        await db.logQuery({ userId: user?.sub, q, ok: false, ms: Date.now() - started, error: e.message });
        throw e;
      }
    }

    if (p === '/api/auth/register' && req.method === 'POST') {
      if (rateLimited(req, 'auth', AUTH_LIMIT)) return sendJson(res, 429, { ok: false, error: '嘗試太頻繁，請稍後再試' }, req);
      const { email, password, confirmPassword, displayName, termsAccepted } = await readBody(req);
      const clean = String(email || '').trim().toLowerCase();
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(clean)) return sendJson(res, 400, { ok: false, error: 'Email 格式不正確' }, req);
      if (!validPassword(String(password || ''))) return sendJson(res, 400, { ok: false, error: '密碼至少 8 碼，且須含英文字母與數字' }, req);
      if (confirmPassword !== undefined && confirmPassword !== password) return sendJson(res, 400, { ok: false, error: '兩次密碼不一致' }, req);
      if (!String(displayName || '').trim()) return sendJson(res, 400, { ok: false, error: '請填寫會員暱稱' }, req);
      if (termsAccepted !== true) return sendJson(res, 400, { ok: false, error: '請同意服務條款及隱私權政策' }, req);
      const role = ADMIN_EMAILS.includes(clean) ? 'admin' : 'member';
      const user = await db.createUser({ email: clean, passwordHash: hashPassword(String(password)), role,
        displayName: String(displayName).trim().slice(0, 50) });
      await db.logAudit(user.id, 'register', { email: clean });
      return sendJson(res, 201, { ok: true, token: signToken(user), user: publicUser(user),
        emailVerification: 'DEV/TEST 免費方案未寄驗證信，email_verified=false；正式上線前需核准 Email 服務。' }, req);
    }
    if (p === '/api/auth/login' && req.method === 'POST') {
      if (rateLimited(req, 'auth', AUTH_LIMIT)) return sendJson(res, 429, { ok: false, error: '嘗試太頻繁，請稍後再試' }, req);
      const { email, password } = await readBody(req);
      const clean = String(email || '').trim().toLowerCase();
      const user = await db.getUserByEmail(clean);
      if (!user || !verifyPassword(String(password || ''), user.passwordHash)) {
        await db.logLogin({ memberId: user?.id, email: clean, status: 'failed', deviceType: deviceType(req) });
        return sendJson(res, 401, { ok: false, error: 'Email 或密碼不正確' }, req);
      }
      if (user.accountStatus && user.accountStatus !== 'active')
        return sendJson(res, 403, { ok: false, error: '帳號已停用' }, req);
      await db.touchLogin(user.id);
      await db.logLogin({ memberId: user.id, email: clean, status: 'success', deviceType: deviceType(req) });
      return sendJson(res, 200, { ok: true, token: signToken(user), user: publicUser(user) }, req);
    }
    if (p === '/api/auth/logout' && req.method === 'POST') {
      const user = await requireUser(req, res); if (!user) return;
      await db.blacklistToken(user.jti, user.sub, user.exp);
      await db.logLogin({ memberId: user.sub, email: user.email, status: 'logout', deviceType: deviceType(req) });
      await db.logAudit(user.sub, 'logout', {});
      return sendJson(res, 200, { ok: true, message: '已登出，此 token 已失效' }, req);
    }
    if (p === '/api/auth/forgot' && req.method === 'POST') {
      if (rateLimited(req, 'auth', AUTH_LIMIT)) return sendJson(res, 429, { ok: false, error: '嘗試太頻繁，請稍後再試' }, req);
      const { email } = await readBody(req);
      const clean = String(email || '').trim().toLowerCase();
      const user = await db.getUserByEmail(clean);
      let devToken;
      if (user) {
        const token = randomToken();
        await db.createResetToken(user.id, sha256(token), new Date(Date.now() + 30 * 60000).toISOString());
        await db.logAudit(user.id, 'password_reset_requested', {});
        if (process.env.DEV_RETURN_RESET_TOKEN === 'true') devToken = token; // local DEV test only, never enable in TEST public
      }
      return sendJson(res, 200, { ok: true,
        message: '若此 Email 已註冊，重設連結將寄出（DEV/TEST 免費方案未啟用寄信服務，正式上線前需核准）。',
        ...(devToken ? { devResetToken: devToken } : {}) }, req);
    }
    if (p === '/api/auth/reset' && req.method === 'POST') {
      if (rateLimited(req, 'auth', AUTH_LIMIT)) return sendJson(res, 429, { ok: false, error: '嘗試太頻繁，請稍後再試' }, req);
      const { token, newPassword } = await readBody(req);
      if (!validPassword(String(newPassword || ''))) return sendJson(res, 400, { ok: false, error: '密碼至少 8 碼，且須含英文字母與數字' }, req);
      const memberId = token ? await db.consumeResetToken(sha256(token)) : null;
      if (!memberId) return sendJson(res, 400, { ok: false, error: '重設連結無效或已過期（30 分鐘）' }, req);
      await db.updatePassword(memberId, hashPassword(String(newPassword))); // bumps token_version: old tokens invalid
      await db.logAudit(memberId, 'password_reset_done', {});
      return sendJson(res, 200, { ok: true, message: '密碼已重設，請重新登入' }, req);
    }
    if (p === '/api/auth/me' && req.method === 'GET') {
      const user = await requireUser(req, res); if (!user) return;
      const prof = await db.getProfile(user.sub);
      return sendJson(res, 200, { ok: true, user: prof.user, profile: prof.profile }, req);
    }
    if (p === '/api/member/profile' && req.method === 'GET') {
      const user = await requireUser(req, res); if (!user) return;
      return sendJson(res, 200, { ok: true, ...(await db.getProfile(user.sub)) }, req);
    }
    if (p === '/api/member/profile' && (req.method === 'PUT' || req.method === 'PATCH')) {
      const user = await requireUser(req, res); if (!user) return;
      const body = await readBody(req);
      const allowed = {};
      for (const k of ['displayName','avatarUrl','preferredMarket','investmentStyle','riskPreference','notificationSettings'])
        if (body[k] !== undefined) allowed[k] = typeof body[k] === 'string' ? body[k].slice(0, 200) : body[k];
      if (allowed.displayName !== undefined && !String(allowed.displayName).trim())
        return sendJson(res, 400, { ok: false, error: '暱稱不可空白' }, req);
      const out = await db.updateProfile(user.sub, allowed);
      await db.logAudit(user.sub, 'profile_update', { fields: Object.keys(allowed) });
      return sendJson(res, 200, { ok: true, ...out }, req);
    }

    if (p === '/api/watchlist' && req.method === 'GET') {
      const user = await requireUser(req, res); if (!user) return;
      return sendJson(res, 200, { ok: true, watchlist: await db.listWatch(user.sub) }, req);
    }
    if (p === '/api/watchlist' && req.method === 'POST') {
      const user = await requireUser(req, res); if (!user) return;
      const { code } = await readBody(req);
      const matches = await searchStocks(String(code || ''));
      const stock = matches.find(m => m.code.toUpperCase() === String(code).toUpperCase());
      if (!stock) return sendJson(res, 404, { ok: false, error: `查無股票代號 ${code}` }, req);
      const watchlist = await db.addWatch(user.sub, stock.code, stock.name);
      await db.logAudit(user.sub, 'watchlist_add', { code: stock.code });
      return sendJson(res, 200, { ok: true, watchlist }, req);
    }
    if (p === '/api/watchlist' && req.method === 'DELETE') {
      const user = await requireUser(req, res); if (!user) return;
      const watchlist = await db.removeWatch(user.sub, url.searchParams.get('code') || '');
      await db.logAudit(user.sub, 'watchlist_remove', { code: url.searchParams.get('code') });
      return sendJson(res, 200, { ok: true, watchlist }, req);
    }

    if (p === '/api/member/research' && req.method === 'GET') {
      const user = await requireUser(req, res); if (!user) return;
      return sendJson(res, 200, { ok: true, research: await db.listResearch(user.sub) }, req);
    }
    if (p === '/api/member/research' && req.method === 'POST') {
      const user = await requireUser(req, res); if (!user) return;
      const { code, name, type, content, analysisDate } = await readBody(req);
      if (!String(code || '').trim() || !String(content || '').trim())
        return sendJson(res, 400, { ok: false, error: '請填股票代號與研究內容' }, req);
      const row = await db.addResearch(user.sub, { code: String(code).trim().toUpperCase(),
        name: name || null, type: type || 'note', content: String(content).slice(0, 5000),
        analysisDate: analysisDate || null });
      await db.logAudit(user.sub, 'research_add', { code: row.code });
      return sendJson(res, 201, { ok: true, research: row }, req);
    }
    if (p === '/api/member/research' && req.method === 'DELETE') {
      const user = await requireUser(req, res); if (!user) return;
      const ok = await db.removeResearch(user.sub, url.searchParams.get('id') || '');
      return sendJson(res, ok ? 200 : 404, { ok, ...(ok ? {} : { error: '找不到此研究紀錄' }) }, req);
    }
    if (p === '/api/member/reports' && req.method === 'GET') {
      const user = await requireUser(req, res); if (!user) return;
      return sendJson(res, 200, { ok: true, reports: await db.listMemberReports(user.sub) }, req);
    }
    if (p === '/api/member/reports' && req.method === 'POST') {
      const user = await requireUser(req, res); if (!user) return;
      const { title, content } = await readBody(req);
      if (!String(title || '').trim() || content === undefined)
        return sendJson(res, 400, { ok: false, error: '請填報告標題與內容' }, req);
      const row = await db.addMemberReport(user.sub, String(title).slice(0, 200), content);
      await db.logAudit(user.sub, 'member_report_save', { title: row.title });
      return sendJson(res, 201, { ok: true, report: row }, req);
    }

    if (p === '/api/reports' && req.method === 'GET') {
      const user = await requireUser(req, res); if (!user) return;
      return sendJson(res, 200, { ok: true, reports: await db.listReports(user.sub) }, req);
    }

    if (p === '/api/queue/analyze' && req.method === 'POST') {
      if (rateLimited(req, 'analyze', ANALYZE_LIMIT)) return sendJson(res, 429, { ok: false, error: '分析請求太頻繁，請稍後再試' }, req);
      const { q } = await readBody(req);
      if (!String(q || '').trim()) return sendJson(res, 400, { ok: false, error: '請輸入股票代號或名稱' }, req);
      const user = await currentUser(req);
      const task = await db.enqueueTask(user?.sub, 'analyze', String(q).trim(), { q: String(q).trim() });
      processQueue();
      return sendJson(res, 202, { ok: true, taskId: task.id, status: task.status,
        message: '已加入 AI 分析佇列，請以 taskId 查詢進度' }, req);
    }
    if (p.startsWith('/api/queue/') && req.method === 'GET') {
      const task = await db.getTask(p.slice('/api/queue/'.length)).catch(() => null);
      if (!task) return sendJson(res, 404, { ok: false, error: '找不到此任務' }, req);
      const user = await currentUser(req);
      if (task.userId && task.userId !== user?.sub && user?.role !== 'admin')
        return sendJson(res, 403, { ok: false, error: '無權查看此任務' }, req);
      return sendJson(res, 200, { ok: true, task: { id: task.id, status: task.status, code: task.code,
        attempts: task.attempts, error: task.error, result: task.result, analysisId: task.analysisId,
        createdAt: task.createdAt, updatedAt: task.updatedAt } }, req);
    }

    if (p === '/api/admin/stats' && req.method === 'GET') {
      const user = await requireUser(req, res); if (!user) return;
      if (user.role !== 'admin') return sendJson(res, 403, { ok: false, error: '僅管理者可存取' }, req);
      return sendJson(res, 200, { ok: true, dbMode: db.mode, stats: await db.stats(),
        aiProvider: aiAdapter.provider, corsOrigins: CORS_ORIGINS }, req);
    }
    if (p === '/api/admin/members' && req.method === 'GET') {
      const user = await requireUser(req, res); if (!user) return;
      if (user.role !== 'admin') return sendJson(res, 403, { ok: false, error: '僅管理者可存取' }, req);
      return sendJson(res, 200, { ok: true, members: await db.listMembers() }, req);
    }

    if (req.method === 'GET' && serveStatic(req, res, p)) return;
    return sendJson(res, 404, { ok: false, error: 'not found' }, req);
  } catch (e) {
    return sendJson(res, e.status || 500, { ok: false, error: e.message || 'server error' }, req);
  }
});

server.listen(PORT, () => console.log(`[coe-stock-webapp] listening on http://localhost:${PORT}`));
