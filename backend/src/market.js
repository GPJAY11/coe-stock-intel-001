// Legal free public sources only: TWSE (listed) + TPEx (OTC) official endpoints.
// Data is post-close daily data, NOT real-time intraday quotes.
const UA = { 'User-Agent': 'COE-STOCK-INTEL-001 DEV (free public data research)' };
const cache = new Map(); // key -> {at, value}
const CACHE_MS = 6 * 3600 * 1000;

async function fetchJson(url, timeoutMs = 15000, retries = 1) {
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, { headers: UA, signal: AbortSignal.timeout(timeoutMs) });
      if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`);
      return await res.json();
    } catch (e) { lastErr = e; await new Promise(r => setTimeout(r, 600)); }
  }
  throw lastErr;
}
async function cached(key, loader, ttlMs = CACHE_MS) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttlMs) return hit.value;
  const value = await loader();
  cache.set(key, { at: Date.now(), value });
  return value;
}
const num = (v) => { const n = Number(String(v ?? '').replace(/,/g, '').trim()); return Number.isFinite(n) ? n : null; };
function rocToIso(s) { // "1151230" or "115/12/30" -> "2026-12-30"
  const m = String(s).match(/^(\d{3})[/]?(\d{2})[/]?(\d{2})$/);
  return m ? `${Number(m[1]) + 1911}-${m[2]}-${m[3]}` : null;
}

// TWSE list is ~0.3MB; TPEx list is ~5MB and slow, so load TPEx only when needed.
async function loadTwseMaster() {
  return cached('master-twse', async () => {
    const rows = await fetchJson('https://openapi.twse.com.tw/v1/exchangeReport/STOCK_DAY_ALL', 30000);
    return rows.map(r => ({ code: r.Code, name: r.Name, market: 'TW', exchange: 'TWSE', currency: 'TWD',
      tradeDate: rocToIso(r.Date), close: num(r.ClosingPrice) }));
  });
}
async function loadTpexMaster() {
  return cached('master-tpex', async () => {
    const rows = await fetchJson('https://www.tpex.org.tw/openapi/v1/tpex_mainboard_quotes', 45000);
    return rows.map(r => ({ code: r.SecuritiesCompanyCode, name: r.CompanyName, market: 'TW', exchange: 'TPEx',
      currency: 'TWD', tradeDate: rocToIso(r.Date), close: num(r.Close) }));
  });
}
export async function loadMaster() {
  const [twse, tpex] = await Promise.allSettled([loadTwseMaster(), loadTpexMaster()]);
  const list = [...(twse.value || [])];
  for (const x of (tpex.value || [])) if (!list.some(y => y.code === x.code)) list.push(x);
  if (!list.length) throw new Error('官方股票清單暫時無法取得，請稍後重試');
  return list;
}

export async function searchStocks(q) {
  const s = String(q || '').trim().toUpperCase();
  if (!s) return [];
  const match = (list) => list.filter(x =>
    x.code.toUpperCase() === s || x.code.toUpperCase().startsWith(s) || x.name.includes(q.trim()));
  const twseHits = match(await loadTwseMaster().catch(() => []));
  if (twseHits.some(x => x.code.toUpperCase() === s || x.name === q.trim())) return twseHits.slice(0, 20);
  const tpexHits = match(await loadTpexMaster().catch(() => []));
  const merged = [...twseHits, ...tpexHits.filter(x => !twseHits.some(y => y.code === x.code))];
  if (!merged.length && !twseHits.length) {
    // Distinguish "not found" from source failure only when both lists loaded empty.
  }
  return merged.slice(0, 20);
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length); let i = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) { const idx = i++; out[idx] = await fn(items[idx]).catch(() => null); }
  }));
  return out;
}
function monthStarts(count = 13) {
  const out = []; const d = new Date(); d.setDate(1);
  for (let i = 0; i < count; i++) { out.push(new Date(d)); d.setMonth(d.getMonth() - 1); }
  return out;
}
const ymd = (d) => `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}01`;
const ymdSlash = (d) => `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, '0')}/01`;

export async function loadHistory(stock) {
  return cached(`history:${stock.exchange}:${stock.code}`, () => loadHistoryUncached(stock), 30 * 60 * 1000);
}
async function loadHistoryUncached(stock) {
  const months = monthStarts(13);
  let rows = [];
  if (stock.exchange === 'TWSE') {
    const parts = await mapLimit(months, 6, (d) =>
      fetchJson(`https://www.twse.com.tw/exchangeReport/STOCK_DAY?response=json&date=${ymd(d)}&stockNo=${encodeURIComponent(stock.code)}`, 8000, 0));
    for (const p of parts) if (p?.data) for (const r of p.data)
      rows.push({ date: rocToIso(r[0]), volume: num(r[1]), open: num(r[3]), high: num(r[4]), low: num(r[5]), close: num(r[6]) });
  } else {
    // TPEx official website endpoint (個股日成交資訊); OpenAPI only has latest-day snapshot.
    const parts = await mapLimit(months, 3, (d) =>
      fetchJson(`https://www.tpex.org.tw/www/zh-tw/afterTrading/tradingStock?code=${encodeURIComponent(stock.code)}&date=${ymdSlash(d)}`, 8000, 0));
    for (const p of parts) for (const t of (p?.tables || [])) for (const r of (t.data || []))
      rows.push({ date: rocToIso(r[0]), volume: num(r[1]) ? num(r[1]) * 1000 : null, open: num(r[3]), high: num(r[4]), low: num(r[5]), close: num(r[6]) });
  }
  const byDate = new Map();
  for (const r of rows) if (r.date && r.close > 0) byDate.set(r.date, r);
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
}

export async function loadFundamentals(stock) {
  try {
    if (stock.exchange === 'TWSE') {
      const all = await cached('bwibbu', () => fetchJson('https://openapi.twse.com.tw/v1/exchangeReport/BWIBBU_ALL', 30000));
      const r = all.find(x => x.Code === stock.code);
      return r ? { pe: num(r.PEratio), dividendYield: num(r.DividendYield), pb: num(r.PBratio),
        dataDate: rocToIso(r.Date), source: 'TWSE BWIBBU_ALL' } : null;
    }
    const all = await cached('tpexpe', () => fetchJson('https://www.tpex.org.tw/openapi/v1/tpex_mainboard_peratio_analysis', 30000));
    const r = all.find(x => x.SecuritiesCompanyCode === stock.code);
    return r ? { pe: num(r.PriceEarningRatio), dividendYield: num(r.YieldRatio), pb: num(r.PriceBookRatio),
      dataDate: rocToIso(r.Date), source: 'TPEx tpex_mainboard_peratio_analysis' } : null;
  } catch { return null; }
}

// ---- transparent calculations ----
const avg = (a) => a.length ? a.reduce((s, v) => s + v, 0) / a.length : null;
const round = (v, d = 2) => v == null ? null : Math.round(v * 10 ** d) / 10 ** d;
function ma(closes, n) { return closes.length >= n ? avg(closes.slice(-n)) : null; }
function rsi(closes, n = 14) {
  if (closes.length <= n) return null;
  let gain = 0, loss = 0;
  for (let i = closes.length - n; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff > 0) gain += diff; else loss -= diff;
  }
  if (loss === 0) return 100;
  return 100 - 100 / (1 + (gain / n) / (loss / n));
}
function ret(closes, days) {
  return closes.length > days ? (closes.at(-1) / closes.at(-1 - days) - 1) * 100 : null;
}

export function analyzeSeries(stock, history, fundamentals) {
  const closes = history.map(h => h.close);
  const close = closes.at(-1);
  const prev = closes.at(-2);
  const ma20 = ma(closes, 20), ma60 = ma(closes, 60), ma120 = ma(closes, 120);
  const rsi14 = rsi(closes);
  const daily = [];
  for (let i = 1; i < closes.length; i++) daily.push(Math.log(closes[i] / closes[i - 1]));
  const mean = avg(daily) || 0;
  const sd = Math.sqrt(avg(daily.map(v => (v - mean) ** 2)) || 0);
  const annualVolPct = sd * Math.sqrt(252) * 100;
  let peak = -Infinity, maxDd = 0;
  for (const c of closes) { peak = Math.max(peak, c); maxDd = Math.min(maxDd, c / peak - 1); }
  const last60 = history.slice(-60);
  const support = Math.min(...last60.map(h => h.low ?? h.close));
  const resistance = Math.max(...last60.map(h => h.high ?? h.close));
  const returns = { m1: round(ret(closes, 21)), m3: round(ret(closes, 63)), m6: round(ret(closes, 126)), m12: round(ret(closes, 252)) };

  // Long-term score (0-100): trend 30 / valuation 25 / yield 15 / stability 15 / momentum 15
  const longParts = [];
  const add = (arr, label, score, max, basis) => arr.push({ label, score: round(Math.max(0, Math.min(max, score)), 1), max, basis });
  add(longParts, '長期趨勢', (ma120 && close > ma120 ? 18 : 6) + (ma60 && ma120 && ma60 > ma120 ? 12 : 4), 30,
    `收盤 ${close} / MA60 ${round(ma60)} / MA120 ${round(ma120)}`);
  const pe = fundamentals?.pe;
  add(longParts, '估值(本益比)', pe == null ? 8 : pe < 12 ? 25 : pe < 20 ? 20 : pe < 30 ? 14 : pe < 45 ? 8 : 4, 25,
    pe == null ? 'PE 資料缺失，以中性計分並降低完整度' : `PE ${pe}`);
  const dy = fundamentals?.dividendYield;
  add(longParts, '殖利率', dy == null ? 5 : Math.min(15, dy * 3), 15, dy == null ? '殖利率資料缺失' : `殖利率 ${dy}%`);
  add(longParts, '穩定性(波動/回撤)', Math.max(0, 15 - annualVolPct / 4 + maxDd * 20), 15,
    `年化波動 ${round(annualVolPct, 1)}%，期間最大回撤 ${round(maxDd * 100, 1)}%`);
  add(longParts, '中長期動能', returns.m6 == null ? 6 : Math.max(0, Math.min(15, 7.5 + returns.m6 / 4)), 15,
    `近6月報酬 ${returns.m6 ?? '資料不足'}%`);

  // Swing score (0-100): short trend 35 / RSI position 25 / breakout space 20 / volume 20
  const swingParts = [];
  add(swingParts, '短期趨勢', (ma20 && close > ma20 ? 20 : 6) + (ma20 && ma60 && ma20 > ma60 ? 15 : 5), 35,
    `收盤 ${close} / MA20 ${round(ma20)} / MA60 ${round(ma60)}`);
  add(swingParts, 'RSI 位置', rsi14 == null ? 10 : rsi14 >= 45 && rsi14 <= 65 ? 25 : rsi14 > 65 && rsi14 <= 75 ? 15 : rsi14 < 30 ? 12 : 8, 25,
    `RSI14 ${round(rsi14, 1)}`);
  const room = resistance > close ? (resistance / close - 1) * 100 : 0;
  add(swingParts, '壓力空間', Math.min(20, room * 1.5 + 4), 20, `60日壓力 ${round(resistance)}，空間 ${round(room, 1)}%`);
  const vols = history.map(h => h.volume).filter(v => v > 0);
  const volRatio = vols.length > 20 ? avg(vols.slice(-5)) / avg(vols.slice(-20)) : null;
  add(swingParts, '量能', volRatio == null ? 8 : Math.min(20, volRatio * 12), 20,
    volRatio == null ? '成交量資料不足' : `近5日均量/近20日均量 ${round(volRatio)}`);

  const total = (parts) => round(parts.reduce((s, p) => s + p.score, 0), 1);
  // 3/6-month scenarios from historical drift (capped) ± volatility band. No invented probabilities.
  const monthlyDrift = Math.max(-0.03, Math.min(0.03, mean * 21));
  const monthlyVol = sd * Math.sqrt(21);
  const scenario = (months) => {
    const center = close * (1 + monthlyDrift) ** months;
    const band = monthlyVol * Math.sqrt(months) * 0.8;
    return { months, conservative: round(center * (1 - band)), neutral: round(center), optimistic: round(center * (1 + band)),
      basis: `月漂移 ${(monthlyDrift * 100).toFixed(2)}%（歷史日報酬均值，封頂±3%），月波動 ${(monthlyVol * 100).toFixed(1)}%，區間 ±${(band * 100).toFixed(1)}%` };
  };
  const completeness = Math.round(
    (Math.min(history.length, 252) / 252) * 60 + (fundamentals ? 25 : 0) + (vols.length > 60 ? 15 : 5));

  return {
    code: stock.code, name: stock.name, market: stock.market, exchange: stock.exchange, currency: stock.currency,
    tradeDate: history.at(-1).date, close, changePct: prev ? round((close / prev - 1) * 100) : null,
    history: history.slice(-180),
    indicators: { ma20: round(ma20), ma60: round(ma60), ma120: round(ma120), rsi14: round(rsi14, 1),
      annualVolatilityPct: round(annualVolPct, 1), maxDrawdownPct: round(maxDd * 100, 1),
      support60: round(support), resistance60: round(resistance), volumeRatio5v20: round(volRatio) },
    returns, fundamentals,
    scores: { long: { total: total(longParts), parts: longParts }, swing: { total: total(swingParts), parts: swingParts } },
    scenarios: [scenario(3), scenario(6)],
    stopLossReference: round(Math.max(support, close * (1 - Math.max(0.05, monthlyVol)))),
    completeness,
    source: stock.exchange === 'TWSE' ? 'TWSE STOCK_DAY + BWIBBU_ALL（官方盤後資料）' : 'TPEx tradingStock + peratio_analysis（官方盤後資料）',
    dataNotice: '免費官方盤後資料，非即時行情；分析為研究參考，非投資建議，不保證獲利。',
  };
}

// ---- Chip (三大法人), MOPS revenue & major announcements: free official sources ----
const missing = (what, source) => ({ status: 'missing', note: `${what}資料缺失（來源暫無或抓取失敗），不編造。`, source });
export async function loadChip(stock, tradeDate) {
  try {
    if (stock.exchange === 'TWSE') {
      const d = String(tradeDate || '').replace(/-/g, '');
      const j = await cached(`t86:${d}`, () =>
        fetchJson(`https://www.twse.com.tw/rwd/zh/fund/T86?date=${d}&selectType=ALLBUT0999&response=json`, 15000, 0), 3600e3);
      const r = (j.data || []).find(x => x[0] === stock.code);
      if (!r) return missing('籌碼面', 'TWSE T86');
      return { status: 'ok', dataDate: tradeDate, unit: '股', source: 'TWSE T86 三大法人買賣超日報（官方盤後）',
        foreignNet: num(r[4]), trustNet: num(r[10]), dealerNet: num(r[11]), totalNet: num(r[18]) };
    }
    const all = await cached('tpex3insti', () =>
      fetchJson('https://www.tpex.org.tw/openapi/v1/tpex_3insti_daily_trading', 30000, 2), 3600e3);
    const r = all.find(x => x.SecuritiesCompanyCode === stock.code);
    if (!r) return missing('籌碼面', 'TPEx tpex_3insti_daily_trading');
    return { status: 'ok', dataDate: rocToIso(r.Date), unit: '股',
      source: 'TPEx tpex_3insti_daily_trading 三大法人買賣超（官方盤後，最新一期）',
      foreignNet: num(r['ForeignInvestorsIncludeMainlandAreaInvestors-Difference'] ?? r['Foreign Investors include Mainland Area Investors (Foreign Dealers excluded)-Difference']),
      trustNet: num(r['SecuritiesInvestmentTrustCompanies-Difference']),
      dealerNet: num(r['Dealers-Difference']), totalNet: num(r.TotalDifference) };
  } catch { return missing('籌碼面', stock.exchange === 'TWSE' ? 'TWSE T86' : 'TPEx 3insti'); }
}
export async function loadMopsRevenue(stock) {
  try {
    const url = stock.exchange === 'TWSE'
      ? 'https://openapi.twse.com.tw/v1/opendata/t187ap05_L'
      : 'https://www.tpex.org.tw/openapi/v1/mopsfin_t187ap05_O';
    const all = await cached(`mopsrev:${stock.exchange}`, () => fetchJson(url, 20000, 1), 6 * 3600e3);
    const r = all.find(x => x['公司代號'] === stock.code);
    if (!r) return missing('MOPS 月營收', url);
    const ym = String(r['資料年月'] || '');
    return { status: 'ok', source: '公開資訊觀測站 MOPS 月營收（t187ap05，官方）', unit: '千元',
      dataMonth: ym.length === 5 ? `${Number(ym.slice(0, 3)) + 1911}-${ym.slice(3)}` : ym,
      revenue: num(r['營業收入-當月營收']), momPct: num(r['營業收入-上月比較增減(%)']),
      yoyPct: num(r['營業收入-去年同月增減(%)']), cumulativeYoyPct: num(r['累計營業收入-前期比較增減(%)']) };
  } catch { return missing('MOPS 月營收', 'MOPS t187ap05'); }
}
export async function loadMajorNews(stock) {
  try {
    const url = stock.exchange === 'TWSE'
      ? 'https://openapi.twse.com.tw/v1/opendata/t187ap04_L'
      : 'https://www.tpex.org.tw/openapi/v1/mopsfin_t187ap04_O';
    const all = await cached(`mopsnews:${stock.exchange}`, () => fetchJson(url, 30000, 2), 3600e3);
    const items = all.filter(x => (x['公司代號'] || x.SecuritiesCompanyCode) === stock.code)
      .slice(0, 5).map(x => ({ date: rocToIso(x['發言日期']), title: String(x['主旨'] || '').replace(/\s+/g, ' ').trim(),
        clause: x['符合條款'] || null }));
    return { status: items.length ? 'ok' : 'empty',
      note: items.length ? undefined : '近期重大訊息清單中無此公司公告（不代表無新聞）。',
      source: '公開資訊觀測站 MOPS 重大訊息（t187ap04，官方）', items };
  } catch { return { ...missing('重大訊息', 'MOPS t187ap04'), items: [] }; }
}
