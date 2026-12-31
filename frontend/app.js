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
  const tick = () => setStatus(`<span class="blink"></span>分析中… ${Math.floor((Date.now() - started) / 1000)} 秒（抓取官方資料並計算）`);
  tick();
  const interval = setInterval(tick, 500);
  try {
    const data = await api(`/api/analyze?q=${encodeURIComponent(q)}`);
    currentReport = data.report;
    renderReport(data.report);
    setStatus(`完成，用時 ${((Date.now() - started) / 1000).toFixed(1)} 秒・資料日 ${esc(data.report.tradeDate)}・儲存：${esc(data.savedTo)}`);
    if (token) refreshMember();
  } catch (e) {
    setStatus(`分析失敗：${esc(e.name === 'AbortError' ? '等待超過 60 秒，請再試一次' : e.message)}`, true);
  } finally { clearInterval(interval); }
}

function scoreTable(title, score) {
  return `<h3>${title}：${score.total}/100</h3><table><tr><th>項目</th><th>分數</th><th>依據</th></tr>` +
    score.parts.map(p => `<tr><td>${esc(p.label)}</td><td>${p.score}/${p.max}</td><td>${esc(p.basis)}</td></tr>`).join('') + '</table>';
}

function renderReport(r) {
  const chg = r.changePct == null ? '' : `<span class="${r.changePct >= 0 ? 'up' : 'down'}">${r.changePct >= 0 ? '+' : ''}${r.changePct}%</span>`;
  $('result').innerHTML = `<section class="card">
    <h2>${esc(r.code)} ${esc(r.name)} <small>${esc(r.exchange)}・${esc(r.currency)}</small></h2>
    <div class="grid">
      <div class="stat"><div class="k">收盤（${esc(r.tradeDate)}）</div><div class="v">${fmt(r.close)} ${chg}</div></div>
      <div class="stat"><div class="k">長線評分</div><div class="v">${r.scores.long.total}/100</div></div>
      <div class="stat"><div class="k">波段評分</div><div class="v">${r.scores.swing.total}/100</div></div>
      <div class="stat"><div class="k">資料完整度</div><div class="v">${r.completeness}%</div></div>
      <div class="stat"><div class="k">MA20 / MA60 / MA120</div><div class="v" style="font-size:16px">${fmt(r.indicators.ma20)} / ${fmt(r.indicators.ma60)} / ${fmt(r.indicators.ma120)}</div></div>
      <div class="stat"><div class="k">RSI14</div><div class="v">${fmt(r.indicators.rsi14, 1)}</div></div>
      <div class="stat"><div class="k">PE / 殖利率 / PB</div><div class="v" style="font-size:16px">${fmt(r.fundamentals?.pe)} / ${fmt(r.fundamentals?.dividendYield)}% / ${fmt(r.fundamentals?.pb)}</div></div>
      <div class="stat"><div class="k">報酬 1/3/6/12月</div><div class="v" style="font-size:15px">${[r.returns.m1, r.returns.m3, r.returns.m6, r.returns.m12].map(v => v == null ? '—' : v + '%').join(' / ')}</div></div>
      <div class="stat"><div class="k">60日支撐 / 壓力</div><div class="v" style="font-size:16px">${fmt(r.indicators.support60)} / ${fmt(r.indicators.resistance60)}</div></div>
      <div class="stat"><div class="k">停損參考</div><div class="v">${fmt(r.stopLossReference)}</div></div>
    </div>
    <h3>走勢圖（近 ${r.history.length} 個交易日）</h3><canvas id="chart" width="900" height="260"></canvas>
    <p>${esc(r.ai.summary)}</p><p class="meta">${esc(r.ai.note)}</p>
    ${scoreTable('長線投資評分', r.scores.long)}
    ${scoreTable('波段趨勢評分', r.scores.swing)}
    <h3>3／6 個月情境（無機率保證）</h3>
    <table><tr><th>期間</th><th>保守</th><th>中性</th><th>樂觀</th><th>假設</th></tr>
    ${r.scenarios.map(s => `<tr><td>${s.months} 個月</td><td>${fmt(s.conservative)}</td><td>${fmt(s.neutral)}</td><td>${fmt(s.optimistic)}</td><td>${esc(s.basis)}</td></tr>`).join('')}
    </table>
    <h3>籌碼面（三大法人）</h3>
    ${r.chip?.status === 'ok' ? `<table><tr><th>外資買賣超</th><th>投信</th><th>自營商</th><th>合計</th></tr>
      <tr><td>${fmt(r.chip.foreignNet, 0)} 股</td><td>${fmt(r.chip.trustNet, 0)} 股</td><td>${fmt(r.chip.dealerNet, 0)} 股</td><td>${fmt(r.chip.totalNet, 0)} 股</td></tr></table>
      <p class="meta">${esc(r.chip.source)}・資料日 ${esc(r.chip.dataDate)}</p>` : `<p class="meta">${esc(r.chip?.note || '籌碼面資料缺失')}</p>`}
    <h3>MOPS 月營收</h3>
    ${r.mopsRevenue?.status === 'ok' ? `<p>資料年月 ${esc(r.mopsRevenue.dataMonth)}・當月營收 ${fmt(r.mopsRevenue.revenue, 0)} 千元・月增 ${fmt(r.mopsRevenue.momPct, 1)}%・年增 ${fmt(r.mopsRevenue.yoyPct, 1)}%・累計年增 ${fmt(r.mopsRevenue.cumulativeYoyPct, 1)}%</p>
      <p class="meta">${esc(r.mopsRevenue.source)}</p>` : `<p class="meta">${esc(r.mopsRevenue?.note || 'MOPS 月營收缺失')}</p>`}
    <h3>重大訊息</h3>
    ${r.majorNews?.items?.length ? '<table><tr><th>發言日期</th><th>主旨</th></tr>' +
      r.majorNews.items.map(n => `<tr><td>${esc(n.date)}</td><td>${esc(n.title)}</td></tr>`).join('') + '</table>'
      : `<p class="meta">${esc(r.majorNews?.note || '近期無重大訊息')}</p>`}
    <p class="meta">${esc(r.majorNews?.source || '')}</p>
    <p class="meta">來源：${esc(r.source)}・資料日 ${esc(r.tradeDate)}・產生時間 ${esc(r.generatedAt)}<br>${esc(r.dataNotice)}<br>${esc(r.riskNotice)}</p>
  </section>`;
  drawChart(r.history);
  $('result').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function drawChart(history) {
  const canvas = $('chart'); if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const closes = history.map(h => h.close);
  const min = Math.min(...closes), max = Math.max(...closes), pad = (max - min) * 0.08 || 1;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.strokeStyle = '#e8c15a'; ctx.lineWidth = 2; ctx.beginPath();
  closes.forEach((c, i) => {
    const x = 20 + (canvas.width - 40) * i / (closes.length - 1);
    const y = canvas.height - 20 - (canvas.height - 40) * (c - min + pad) / (max - min + pad * 2);
    i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
  });
  ctx.stroke();
  ctx.fillStyle = '#9a927c'; ctx.font = '14px sans-serif';
  ctx.fillText(`高 ${max}　低 ${min}　${history[0].date} ~ ${history.at(-1).date}`, 20, 20);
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
      ? '<table><tr><th>時間</th><th>股票</th><th>資料日</th><th>收盤</th><th>長線/波段</th></tr>' +
        reports.reports.map(r => `<tr><td>${esc(String(r.createdAt).slice(0, 16).replace('T', ' '))}</td><td>${esc(r.code)} ${esc(r.name)}</td><td>${esc(r.tradeDate)}</td><td>${fmt(r.close)}</td><td>${r.longScore ?? '—'} / ${r.swingScore ?? '—'}</td></tr>`).join('') + '</table>'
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
