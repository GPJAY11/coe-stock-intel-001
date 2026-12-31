const API_BASE = (window.COE_API_BASE || '').replace(/\/$/, '');
const $ = (id) => document.getElementById(id);
let token = localStorage.getItem('coe_token') || '';
let currentReport = null;

async function api(path, options = {}) {
  const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
  if (token) headers.Authorization = `Bearer ${token}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 60000); // Lin: loading wait up to 60s
  try {
    const res = await fetch(API_BASE + path, { ...options, headers, signal: controller.signal });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
  } finally { clearTimeout(timer); }
}
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt = (v, d = 2) => v == null ? '缺失' : Number(v).toLocaleString('zh-TW', { maximumFractionDigits: d });

function setStatus(html, isError = false) {
  $('status').innerHTML = html;
  $('status').className = 'status' + (isError ? ' error' : '');
}

async function analyze(q) {
  q = String(q || '').trim();
  if (!q) { setStatus('請先輸入股票代號或名稱', true); $('q').focus(); return; }
  $('q').blur();
  const started = Date.now();
  const steps = ['抓取 TWSE／TPEx 官方行情', '計算技術指標與估值', '整理籌碼與 MOPS 資料', '產生長線／波段研究報告'];
  $('progress').hidden = false;
  const tick = () => {
    const sec = Math.floor((Date.now() - started) / 1000);
    const step = steps[Math.min(steps.length - 1, Math.floor(sec / 4))];
    setStatus(`<span class="blink"></span>分析中… ${sec} 秒・${step}（最長等待 60 秒）`);
    $('progressBar').style.width = Math.min(92, 8 + sec * 4) + '%';
  };
  tick();
  const interval = setInterval(tick, 500);
  try {
    const data = await api(`/api/analyze?q=${encodeURIComponent(q)}`);
    currentReport = data.report;
    $('progressBar').style.width = '100%';
    renderReport(data.report);
    setStatus(`完成，用時 ${((Date.now() - started) / 1000).toFixed(1)} 秒・資料日 ${esc(data.report.tradeDate)}・儲存：${esc(data.savedTo)}`);
    if (token) refreshMember();
  } catch (e) {
    setStatus(`分析失敗：${esc(e.name === 'AbortError' ? '等待超過 60 秒，請再試一次' : e.message)}`, true);
  } finally { clearInterval(interval); setTimeout(() => { $('progress').hidden = true; $('progressBar').style.width = '0'; }, 700); }
}

function gauge(label, value, sub) {
  const v = Math.max(0, Math.min(100, Number(value) || 0));
  const angle = Math.PI * (1 - v / 100);
  const x = 66 + 52 * Math.cos(angle), y = 72 - 52 * Math.sin(angle);
  const large = v > 50 ? 1 : 0;
  return `<div class="gauge"><div class="g-label">${label}</div>
    <svg viewBox="0 0 132 82"><path d="M14 72 A52 52 0 0 1 118 72" fill="none" stroke="rgba(255,255,255,.12)" stroke-width="10" stroke-linecap="round"/>
    <path d="M14 72 A52 52 0 ${large} 1 ${x.toFixed(1)} ${y.toFixed(1)}" fill="none" stroke="#e8c15a" stroke-width="10" stroke-linecap="round"/>
    <circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="6" fill="#fff0b8"/></svg>
    <div class="g-num">${v}</div><div class="g-sub">${sub}</div></div>`;
}
function scoreTable(title, score) {
  return `<h3>${title}：${score.total}/100</h3>` + score.parts.map(p =>
    `<div class="bar-row"><span>${esc(p.label)}</span><div class="bar-track"><div class="bar-fill" style="width:${p.max ? Math.round(p.score / p.max * 100) : 0}%"></div></div><span>${p.score}/${p.max}</span></div>
     <div class="meta" style="margin:0 0 6px">${esc(p.basis)}</div>`).join('');
}
function fiveAnalyses(r) {
  const chipText = r.chip?.status === 'ok'
    ? `三大法人合計 ${fmt(r.chip.totalNet, 0)} 股（外資 ${fmt(r.chip.foreignNet, 0)}、投信 ${fmt(r.chip.trustNet, 0)}、自營商 ${fmt(r.chip.dealerNet, 0)}），資料日 ${esc(r.chip.dataDate)}。`
    : esc(r.chip?.note || '籌碼面資料缺失，不推測。');
  const cards = [
    ['01', '基本面與估值', `PE ${fmt(r.fundamentals?.pe)}、殖利率 ${fmt(r.fundamentals?.dividendYield)}%、PB ${fmt(r.fundamentals?.pb)}。${r.mopsRevenue?.status === 'ok' ? `MOPS ${esc(r.mopsRevenue.dataMonth)} 月營收年增 ${fmt(r.mopsRevenue.yoyPct, 1)}%。` : 'MOPS 月營收缺失。'}`],
    ['02', '技術面', `MA20 ${fmt(r.indicators.ma20)}、MA60 ${fmt(r.indicators.ma60)}、MA120 ${fmt(r.indicators.ma120)}，RSI14 ${fmt(r.indicators.rsi14, 1)}，60 日支撐 ${fmt(r.indicators.support60)}／壓力 ${fmt(r.indicators.resistance60)}。`],
    ['03', '籌碼面', chipText],
    ['04', '長期投資研究', `長線評分 ${r.scores.long.total}/100，資料完整度 ${r.completeness}%。報酬 1/3/6/12 月：${[r.returns.m1, r.returns.m3, r.returns.m6, r.returns.m12].map(v => v == null ? '—' : v + '%').join(' / ')}。`],
    ['05', '波段研究與風險', `波段評分 ${r.scores.swing.total}/100，停損參考 ${fmt(r.stopLossReference)}。情境為假設區間，非保證收益；跌破失效條件應重新評估。`],
  ];
  return `<h3>五種分析</h3><div class="five">` + cards.map(c =>
    `<div class="five-card"><div class="f-no">${c[0]}</div><div class="f-title">${c[1]}</div><p>${c[2]}</p></div>`).join('') + '</div>';
}

function renderReport(r) {
  const chg = r.changePct == null ? '' : `<span class="${r.changePct >= 0 ? 'up' : 'down'}">${r.changePct >= 0 ? '+' : ''}${r.changePct}%</span>`;
  $('result').innerHTML = `<section class="card report-card">
    <div class="report-head">
      <div class="report-title">${esc(r.code)} ${esc(r.name)}<small>${esc(r.exchange)}・${esc(r.currency)}・官方盤後資料・資料日 ${esc(r.tradeDate)}</small></div>
      <div class="price-box"><div class="price">${fmt(r.close)}</div><div class="price-chg">${chg || '—'}</div></div>
    </div>
    <div class="gauges">
      ${gauge('長線評分', r.scores.long.total, '長期投資研究 / 100')}
      ${gauge('波段評分', r.scores.swing.total, '波段趨勢研究 / 100')}
      ${gauge('資料完整度', r.completeness, '完整度 %・缺失不編造')}
    </div>
    ${fiveAnalyses(r)}
    <div class="grid">
      <div class="stat"><div class="k">MA20 / MA60 / MA120</div><div class="v small">${fmt(r.indicators.ma20)} / ${fmt(r.indicators.ma60)} / ${fmt(r.indicators.ma120)}</div></div>
      <div class="stat"><div class="k">RSI14</div><div class="v">${fmt(r.indicators.rsi14, 1)}</div></div>
      <div class="stat"><div class="k">PE / 殖利率 / PB</div><div class="v small">${fmt(r.fundamentals?.pe)} / ${fmt(r.fundamentals?.dividendYield)}% / ${fmt(r.fundamentals?.pb)}</div></div>
      <div class="stat"><div class="k">報酬 1/3/6/12月</div><div class="v small">${[r.returns.m1, r.returns.m3, r.returns.m6, r.returns.m12].map(v => v == null ? '—' : v + '%').join(' / ')}</div></div>
      <div class="stat"><div class="k">60日支撐 / 壓力</div><div class="v small">${fmt(r.indicators.support60)} / ${fmt(r.indicators.resistance60)}</div></div>
      <div class="stat"><div class="k">停損參考</div><div class="v">${fmt(r.stopLossReference)}</div></div>
    </div>
    <h3>走勢圖（近 ${r.history.length} 個交易日）</h3><canvas id="chart" width="900" height="260"></canvas>
    <h3>AI 研究摘要</h3><div class="ai-summary">${esc(r.ai.summary)}</div><p class="meta">${esc(r.ai.note)}</p>
    ${scoreTable('長線投資評分', r.scores.long)}
    ${scoreTable('波段趨勢評分', r.scores.swing)}
    <h3>3／6 個月情境（無機率保證）</h3>
    <div class="table-wrap"><table><tr><th>期間</th><th>保守</th><th>中性</th><th>樂觀</th><th>假設</th></tr>
    ${r.scenarios.map(s => `<tr><td>${s.months} 個月</td><td>${fmt(s.conservative)}</td><td>${fmt(s.neutral)}</td><td>${fmt(s.optimistic)}</td><td>${esc(s.basis)}</td></tr>`).join('')}
    </table></div>
    <h3>籌碼面（三大法人）</h3>
    ${r.chip?.status === 'ok' ? `<div class="chip-grid">
      <div class="stat"><div class="k">外資買賣超</div><div class="v ${r.chip.foreignNet >= 0 ? 'up' : 'down'}">${fmt(r.chip.foreignNet, 0)} 股</div></div>
      <div class="stat"><div class="k">投信</div><div class="v ${r.chip.trustNet >= 0 ? 'up' : 'down'}">${fmt(r.chip.trustNet, 0)} 股</div></div>
      <div class="stat"><div class="k">自營商</div><div class="v ${r.chip.dealerNet >= 0 ? 'up' : 'down'}">${fmt(r.chip.dealerNet, 0)} 股</div></div>
      <div class="stat"><div class="k">合計</div><div class="v ${r.chip.totalNet >= 0 ? 'up' : 'down'}">${fmt(r.chip.totalNet, 0)} 股</div></div></div>
      <p class="meta">${esc(r.chip.source)}・資料日 ${esc(r.chip.dataDate)}</p>` : `<p class="meta">${esc(r.chip?.note || '籌碼面資料缺失')}</p>`}
    <h3>MOPS 月營收</h3>
    ${r.mopsRevenue?.status === 'ok' ? `<p>資料年月 ${esc(r.mopsRevenue.dataMonth)}・當月營收 ${fmt(r.mopsRevenue.revenue, 0)} 千元・月增 ${fmt(r.mopsRevenue.momPct, 1)}%・年增 ${fmt(r.mopsRevenue.yoyPct, 1)}%・累計年增 ${fmt(r.mopsRevenue.cumulativeYoyPct, 1)}%</p>
      <p class="meta">${esc(r.mopsRevenue.source)}</p>` : `<p class="meta">${esc(r.mopsRevenue?.note || 'MOPS 月營收缺失')}</p>`}
    <h3>重大訊息</h3>
    ${r.majorNews?.items?.length ? r.majorNews.items.map(n => `<div class="news-item"><b>${esc(n.date)}</b>${esc(n.title)}</div>`).join('')
      : `<p class="meta">${esc(r.majorNews?.note || '近期無重大訊息')}</p>`}
    <p class="meta">${esc(r.majorNews?.source || '')}</p>
    <p class="meta">來源：${esc(r.source)}・資料日 ${esc(r.tradeDate)}・產生時間 ${esc(r.generatedAt)}<br>${esc(r.dataNotice)}<br>${esc(r.riskNotice)}</p>
  </section>`;
  drawChart(r.history);
  $('result').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function drawChart(history) {
  const canvas = $('chart'); if (!canvas || !history.length) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = canvas.clientWidth || 900, h = canvas.clientHeight || 280;
  canvas.width = w * dpr; canvas.height = h * dpr;
  const ctx = canvas.getContext('2d'); ctx.scale(dpr, dpr);
  const closes = history.map(x => x.close);
  const min = Math.min(...closes), max = Math.max(...closes), pad = (max - min) * 0.1 || 1;
  const X = i => 46 + (w - 66) * i / Math.max(1, closes.length - 1);
  const Y = c => h - 34 - (h - 66) * (c - min + pad) / (max - min + pad * 2);
  ctx.clearRect(0, 0, w, h);
  ctx.strokeStyle = 'rgba(232,193,90,.14)'; ctx.fillStyle = '#a79b7d'; ctx.font = '12px sans-serif'; ctx.lineWidth = 1;
  for (let i = 0; i <= 4; i++) {
    const val = min + (max - min) * i / 4, y = Y(val);
    ctx.beginPath(); ctx.moveTo(46, y); ctx.lineTo(w - 20, y); ctx.stroke();
    ctx.fillText(fmt(val, val >= 1000 ? 0 : 1), 4, y + 4);
  }
  const grad = ctx.createLinearGradient(0, 0, 0, h);
  grad.addColorStop(0, 'rgba(232,193,90,.42)'); grad.addColorStop(1, 'rgba(232,193,90,.02)');
  ctx.beginPath();
  closes.forEach((c, i) => i ? ctx.lineTo(X(i), Y(c)) : ctx.moveTo(X(i), Y(c)));
  ctx.lineTo(X(closes.length - 1), h - 34); ctx.lineTo(X(0), h - 34); ctx.closePath();
  ctx.fillStyle = grad; ctx.fill();
  ctx.beginPath();
  closes.forEach((c, i) => i ? ctx.lineTo(X(i), Y(c)) : ctx.moveTo(X(i), Y(c)));
  ctx.strokeStyle = '#e8c15a'; ctx.lineWidth = 2.6; ctx.lineJoin = 'round';
  ctx.shadowColor = 'rgba(232,193,90,.65)'; ctx.shadowBlur = 10; ctx.stroke(); ctx.shadowBlur = 0;
  const last = closes.at(-1);
  ctx.beginPath(); ctx.arc(X(closes.length - 1), Y(last), 5, 0, Math.PI * 2);
  ctx.fillStyle = '#fff0b8'; ctx.fill(); ctx.strokeStyle = '#c9a227'; ctx.stroke();
  ctx.fillStyle = '#a79b7d';
  ctx.fillText(`${history[0].date} ~ ${history.at(-1).date}・高 ${fmt(max)}・低 ${fmt(min)}`, 46, h - 10);
}

// --- auth / member ---
async function refreshMember() {
  if (!token) { $('authArea').hidden = false; $('memberArea').hidden = true; return; }
  try {
    const me = await api('/api/auth/me');
    $('authArea').hidden = true; $('memberArea').hidden = false;
    $('meLine').textContent = `已登入：${me.user.displayName || ''} ${me.user.email}（${me.user.role}）`;
    const [watch, reports, research] = await Promise.all([api('/api/watchlist'), api('/api/reports'), api('/api/member/research')]);
    $('pfName').value = me.user.displayName || ''; if (me.profile) { $('pfStyle').value = me.profile.investmentStyle || 'long-term'; $('pfRisk').value = me.profile.riskPreference || 'balanced'; }
    $('research').innerHTML = research.research.length ? research.research.map(r => `<div class="row"><span>${esc(r.code)} ${esc(r.content)}</span><button data-del-rs="${esc(r.id)}">刪除</button></div>`).join('') : '<div class="hint">尚無研究紀錄</div>';
    document.querySelectorAll('[data-del-rs]').forEach(b => b.onclick = async () => { await api(`/api/member/research?id=${encodeURIComponent(b.dataset.delRs)}`, { method: 'DELETE' }); refreshMember(); });
    $('watchlist').innerHTML = watch.watchlist.length
      ? watch.watchlist.map(w => `<div class="row"><button data-analyze="${esc(w.code)}">${esc(w.code)} ${esc(w.name)}</button><button data-del="${esc(w.code)}">移除</button></div>`).join('')
      : '<div class="hint">尚無自選股</div>';
    $('reports').innerHTML = reports.reports.length
      ? '<div class="table-wrap"><table><tr><th>時間</th><th>股票</th><th>資料日</th><th>收盤</th><th>長線/波段</th></tr>' +
        reports.reports.map(r => `<tr><td>${esc(String(r.createdAt).slice(0, 16).replace('T', ' '))}</td><td>${esc(r.code)} ${esc(r.name)}</td><td>${esc(r.tradeDate)}</td><td>${fmt(r.close)}</td><td>${r.longScore ?? '—'} / ${r.swingScore ?? '—'}</td></tr>`).join('') + '</table></div>'
      : '<div class="hint">尚無個人報告（登入後查詢會自動保存）</div>';
    document.querySelectorAll('[data-analyze]').forEach(b => b.onclick = () => analyze(b.dataset.analyze));
    document.querySelectorAll('[data-del]').forEach(b => b.onclick = async () => {
      await api(`/api/watchlist?code=${encodeURIComponent(b.dataset.del)}`, { method: 'DELETE' }); refreshMember();
    });
  } catch { token = ''; localStorage.removeItem('coe_token'); refreshMember(); }
}
async function auth(path) {
  try {
    const data = await api(path, { method: 'POST', body: JSON.stringify({ email: $('email').value, password: $('password').value }) });
    token = data.token; localStorage.setItem('coe_token', token);
    setStatus(`歡迎，${esc(data.user.email)}`); refreshMember();
  } catch (e) { setStatus(esc(e.message), true); }
}

$('searchForm').addEventListener('submit', (e) => { e.preventDefault(); analyze($('q').value); });
document.querySelectorAll('.quick button').forEach(b => b.onclick = () => { $('q').value = b.dataset.q; analyze(b.dataset.q); });
$('authForm').addEventListener('submit', (e) => { e.preventDefault(); auth('/api/auth/login'); });
$('registerForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const data = await api('/api/auth/register', { method: 'POST', body: JSON.stringify({
      displayName: $('regName').value, email: $('regEmail').value, password: $('regPassword').value,
      confirmPassword: $('regConfirm').value, termsAccepted: $('regTerms').checked }) });
    token = data.token; localStorage.setItem('coe_token', token);
    setStatus(`註冊成功，歡迎 ${esc(data.user.displayName || data.user.email)}`); refreshMember();
  } catch (err) { setStatus(esc(err.message), true); }
});
$('forgotBtn').onclick = async () => {
  try {
    const data = await api('/api/auth/forgot', { method: 'POST', body: JSON.stringify({ email: $('email').value }) });
    setStatus(esc(data.message));
  } catch (err) { setStatus(esc(err.message), true); }
};
$('profileForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    await api('/api/member/profile', { method: 'PUT', body: JSON.stringify({
      displayName: $('pfName').value, investmentStyle: $('pfStyle').value, riskPreference: $('pfRisk').value }) });
    setStatus('個人設定已儲存'); refreshMember();
  } catch (err) { setStatus(esc(err.message), true); }
});
$('researchForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    await api('/api/member/research', { method: 'POST', body: JSON.stringify({
      code: $('rsCode').value || currentReport?.code, name: currentReport?.name, content: $('rsContent').value }) });
    $('rsContent').value = ''; setStatus('研究紀錄已保存'); refreshMember();
  } catch (err) { setStatus(esc(err.message), true); }
});
$('logoutBtn').onclick = async () => {
  try { await api('/api/auth/logout', { method: 'POST' }); } catch {}
  token = ''; localStorage.removeItem('coe_token'); setStatus('已登出'); refreshMember();
};
$('refreshMemberBtn').onclick = refreshMember;
$('addWatchBtn').onclick = async () => {
  if (!currentReport) { setStatus('請先查詢一檔股票，再加入自選', true); return; }
  try { await api('/api/watchlist', { method: 'POST', body: JSON.stringify({ code: currentReport.code }) }); refreshMember(); }
  catch (e) { setStatus(esc(e.message), true); }
};
refreshMember();
