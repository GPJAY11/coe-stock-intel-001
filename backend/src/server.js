import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDb } from './db.js';
import { hashPassword, verifyPassword, signToken, verifyToken, jwtSecretIsDefault } from './auth.js';
import { searchStocks, loadMaster, loadHistory, loadFundamentals, analyzeSeries } from './market.js';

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
function currentUser(req) {
  const m = String(req.headers.authorization || '').match(/^Bearer (.+)$/);
  return m ? verifyToken(m[1]) : null;
}
function requireUser(req, res) {
  const user = currentUser(req);
  if (!user) { sendJson(res, 401, { ok: false, error: '請先登入' }, req); return null; }
  return user;
}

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
  report.ai = aiAdapter.summarize(report);
  report.riskNotice = '研究參考，非投資建議；不連券商、不自動交易、不保證獲利。情境為歷史漂移與波動推估，無機率保證。';
  report.generatedAt = new Date().toISOString();
  return report;
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png' };
function serveStatic(req, res, pathname) {
  const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\//, '');
  const file = path.join(FRONTEND_DIR, rel);
  if (!file.startsWith(FRONTEND_DIR) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return false;
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
  res.end(fs.readFileSync(file));
  return true;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const p = url.pathname;
  try {
    if (req.method === 'OPTIONS') {
      const origin = req.headers.origin;
      const headers = { 'Access-Control-Allow-Methods': 'GET,POST,DELETE,OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type,Authorization' };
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
      const user = currentUser(req);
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
      const { email, password } = await readBody(req);
      const clean = String(email || '').trim().toLowerCase();
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(clean)) return sendJson(res, 400, { ok: false, error: 'Email 格式不正確' }, req);
      if (!password || String(password).length < 8) return sendJson(res, 400, { ok: false, error: '密碼至少 8 碼' }, req);
      const role = ADMIN_EMAILS.includes(clean) ? 'admin' : 'member';
      const user = await db.createUser({ email: clean, passwordHash: hashPassword(String(password)), role });
      return sendJson(res, 201, { ok: true, token: signToken(user), user: { id: user.id, email: user.email, role: user.role } }, req);
    }
    if (p === '/api/auth/login' && req.method === 'POST') {
      if (rateLimited(req, 'auth', AUTH_LIMIT)) return sendJson(res, 429, { ok: false, error: '嘗試太頻繁，請稍後再試' }, req);
      const { email, password } = await readBody(req);
      const user = await db.getUserByEmail(String(email || '').trim().toLowerCase());
      if (!user || !verifyPassword(String(password || ''), user.passwordHash))
        return sendJson(res, 401, { ok: false, error: 'Email 或密碼不正確' }, req);
      return sendJson(res, 200, { ok: true, token: signToken(user), user: { id: user.id, email: user.email, role: user.role } }, req);
    }
    if (p === '/api/auth/me' && req.method === 'GET') {
      const user = requireUser(req, res); if (!user) return;
      return sendJson(res, 200, { ok: true, user: { id: user.sub, email: user.email, role: user.role } }, req);
    }

    if (p === '/api/watchlist' && req.method === 'GET') {
      const user = requireUser(req, res); if (!user) return;
      return sendJson(res, 200, { ok: true, watchlist: await db.listWatch(user.sub) }, req);
    }
    if (p === '/api/watchlist' && req.method === 'POST') {
      const user = requireUser(req, res); if (!user) return;
      const { code } = await readBody(req);
      const matches = await searchStocks(String(code || ''));
      const stock = matches.find(m => m.code.toUpperCase() === String(code).toUpperCase());
      if (!stock) return sendJson(res, 404, { ok: false, error: `查無股票代號 ${code}` }, req);
      return sendJson(res, 200, { ok: true, watchlist: await db.addWatch(user.sub, stock.code, stock.name) }, req);
    }
    if (p === '/api/watchlist' && req.method === 'DELETE') {
      const user = requireUser(req, res); if (!user) return;
      return sendJson(res, 200, { ok: true, watchlist: await db.removeWatch(user.sub, url.searchParams.get('code') || '') }, req);
    }

    if (p === '/api/reports' && req.method === 'GET') {
      const user = requireUser(req, res); if (!user) return;
      return sendJson(res, 200, { ok: true, reports: await db.listReports(user.sub) }, req);
    }

    if (p === '/api/admin/stats' && req.method === 'GET') {
      const user = requireUser(req, res); if (!user) return;
      if (user.role !== 'admin') return sendJson(res, 403, { ok: false, error: '僅管理者可存取' }, req);
      return sendJson(res, 200, { ok: true, dbMode: db.mode, stats: await db.stats(),
        aiProvider: aiAdapter.provider, corsOrigins: CORS_ORIGINS }, req);
    }

    if (req.method === 'GET' && serveStatic(req, res, p)) return;
    return sendJson(res, 404, { ok: false, error: 'not found' }, req);
  } catch (e) {
    return sendJson(res, e.status || 500, { ok: false, error: e.message || 'server error' }, req);
  }
});

server.listen(PORT, () => console.log(`[coe-stock-webapp] listening on http://localhost:${PORT}`));
