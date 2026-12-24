// ═══════════════════════════════════════════════════════════════
// MT5 COMMAND CENTER — FUTURISTIC DASHBOARD ENGINE (vanilla JS)
// Owner mode  : unlocked with the master passcode (all profiles + management)
// Shared mode : opened with ?share=TOKEN — read-only, locked to one profile/date
// ═══════════════════════════════════════════════════════════════

const SHARE_TOKEN = new URLSearchParams(location.search).get('share');
const TOKEN_KEY = 'mt5_admin_token';
const PROFILE_KEY = 'mt5_profile';
const isShare = () => !!SHARE_TOKEN;

let session = null;
let profiles = [];
let currentProfile = isShare() ? 'all' : (localStorage.getItem(PROFILE_KEY) || 'all');
// The header filters are multi-select. An empty selection means "All".
let selectedAccounts = [];
let selectedEAs = [];
let accountOptions = [];
let eaOptions = [];
let accountOptionsSignature = null;
let eaOptionsSignature = null;

const todayInit = new Date();
let currentFrom = `${todayInit.getFullYear()}-${String(todayInit.getMonth() + 1).padStart(2, '0')}-01`;
let currentTo = `${todayInit.getFullYear()}-${String(todayInit.getMonth() + 1).padStart(2, '0')}-${String(todayInit.getDate()).padStart(2, '0')}`;

let calendarDate = new Date();
let refreshTimer = null;
let firstLoad = true;

// ─── HELPERS ───
function toYMD(d) { const z = new Date(d.getTime() - d.getTimezoneOffset() * 60000); return z.toISOString().slice(0, 10); }
function dateParams() { const q = []; if (currentFrom) q.push('from=' + currentFrom); if (currentTo) q.push('to=' + currentTo); return q; }
const formatUSD = (num) => {
  const v = Number(num) || 0;
  return (v >= 0 ? '+$' : '-$') + Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
};
const formatPlainUSD = (num) => '$' + (Number(num) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const compact = (v) => Math.abs(v) >= 1000 ? '$' + (v / 1000).toFixed(1) + 'k' : '$' + v.toFixed(0);
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtPrice = (v) => (Number(v) ? Number(v).toFixed(5).replace(/0+$/, '').replace(/\.$/, '') : '—');
const fmtDate = (s) => (s ? esc(String(s).slice(0, 16)) : '—');
const magicChip = (m) => `<button type="button" class="magic-chip" data-magic="${esc(m)}" data-testid="magic-chip-${esc(m)}" title="Rename this magic number"><i data-lucide="hash" class="w-2.5 h-2.5"></i>${esc(m)}</button>`;

function toast(msg, type = 'ok') {
  const el = document.createElement('div');
  el.className = `toast ${type === 'error' ? 'error' : ''}`; el.textContent = msg; el.setAttribute('data-testid', 'toast');
  $('toasts').appendChild(el); setTimeout(() => el.remove(), 3200);
}

// ─── API ───
class AuthError extends Error {}
function authHeaders() {
  const h = { Accept: 'application/json' };
  if (isShare()) h['X-Share-Token'] = SHARE_TOKEN;
  else { const t = localStorage.getItem(TOKEN_KEY); if (t) h.Authorization = 'Bearer ' + t; }
  return h;
}
async function request(path, { method = 'GET', body } = {}) {
  const headers = authHeaders();
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  let url = '/api' + path;
  if (!isShare() && method === 'GET' && currentProfile !== 'all') url += (url.includes('?') ? '&' : '?') + 'profile=' + encodeURIComponent(currentProfile);
  const res = await fetch(url, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  if (res.status === 401 || (res.status === 403 && isShare())) { handleAuthFailure(); throw new AuthError('auth'); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.success === false) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}
async function api(path) {
  try { return await request(path); } catch (e) { return null; }
}

// ═══════════════════════════════════════════════════════════════
// LOCK SCREEN / SESSION
// ═══════════════════════════════════════════════════════════════
function showLock(message = '') {
  stopRefresh();
  document.body.classList.add('locked');
  $('lockForm').classList.toggle('hidden', isShare());
  $('shareInvalid').classList.toggle('hidden', !isShare());
  $('lockError').textContent = message;
  if (!isShare()) setTimeout(() => $('passcodeInput').focus(), 50);
}
function hideLock() { document.body.classList.remove('locked'); }
function handleAuthFailure() {
  if (!isShare()) localStorage.removeItem(TOKEN_KEY);
  showLock(isShare() ? '' : 'Session expired — please unlock again.');
}
function stopRefresh() { if (refreshTimer) { clearInterval(refreshTimer); refreshTimer = null; } }

function initLock() {
  $('unlockForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('unlockBtn'); btn.disabled = true; $('lockError').textContent = '';
    try {
      const res = await fetch('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ passcode: $('passcodeInput').value }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.token) throw new Error(data.error || 'Unlock failed');
      localStorage.setItem(TOKEN_KEY, data.token);
      $('passcodeInput').value = '';
      await boot();
    } catch (err) {
      $('lockError').textContent = err.message;
      const card = document.querySelector('.lock-card'); card.classList.remove('shake'); void card.offsetWidth; card.classList.add('shake');
    } finally { btn.disabled = false; }
  });
  $('lockBtn').addEventListener('click', () => { localStorage.removeItem(TOKEN_KEY); showLock(); });
}

async function boot() {
  if (!isShare() && !localStorage.getItem(TOKEN_KEY)) return showLock();
  try { session = await request('/session'); }
  catch (e) { if (!(e instanceof AuthError)) showLock('Server unreachable — try again.'); return; }
  applyModeUI();
  if (!isShare()) await loadProfiles();
  hideLock();
  firstLoad = true;
  await refreshDashboard();
  stopRefresh();
  refreshTimer = setInterval(() => {
    if (document.hidden) return;
    refreshDashboard(false, Date.now() - lastHeavyRefresh >= HEAVY_REFRESH_MS);
  }, 5000);
}

function applyModeUI() {
  if (!isShare()) { document.body.classList.remove('share-mode'); return; }
  document.body.classList.add('share-mode');
  const p = session.profile ? session.profile.name : 'Shared';
  $('shareBadgeText').textContent = `Shared view • ${p}${session.min_date ? ' • since ' + session.min_date : ''}`;
  $('heroTag').textContent = `Shared performance • ${p}`;
  if (session.min_date) { $('fromDate').min = session.min_date; $('toDate').min = session.min_date; }
}

// ═══════════════════════════════════════════════════════════════
// BACKGROUND: starfield + cursor spotlight
// ═══════════════════════════════════════════════════════════════
function initBackground() {
  const spot = $('spotlight');
  if (spot) {
    let frame;
    window.addEventListener('mousemove', (e) => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        spot.style.background = `radial-gradient(600px circle at ${e.clientX}px ${e.clientY}px, rgba(34,211,238,0.07), transparent 70%)`;
      });
    });
  }
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const canvas = $('stars'); if (!canvas) return;
  const ctx = canvas.getContext('2d'); const DPR = Math.min(devicePixelRatio || 1, 2);
  let w, h, stars;
  const resize = () => {
    w = canvas.width = innerWidth * DPR; h = canvas.height = innerHeight * DPR;
    canvas.style.width = innerWidth + 'px'; canvas.style.height = innerHeight + 'px';
    const count = Math.floor((innerWidth * innerHeight) / 11000);
    stars = Array.from({ length: count }, () => ({ x: Math.random() * w, y: Math.random() * h, z: Math.random() * 0.8 + 0.2, r: Math.random() * 1.4 * DPR + 0.3, tw: Math.random() * Math.PI * 2 }));
  };
  resize(); addEventListener('resize', resize);
  (function draw() {
    ctx.clearRect(0, 0, w, h);
    for (const s of stars) {
      s.y += s.z * 0.12 * DPR; s.tw += 0.02; if (s.y > h) s.y = 0;
      const a = 0.35 + Math.sin(s.tw) * 0.35; const hue = s.z > 0.7 ? '180,230,255' : '150,180,255';
      ctx.beginPath(); ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2); ctx.fillStyle = `rgba(${hue},${a})`; ctx.fill();
    }
    requestAnimationFrame(draw);
  })();
}

function animateValue(el, end, { decimals = 0, prefix = '', suffix = '', duration = 1600 } = {}) {
  if (!el) return;
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const fmt = (v) => prefix + v.toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals }) + suffix;
  if (reduced) { el.textContent = fmt(end); return; }
  const t0 = performance.now();
  (function tick(now) {
    const p = Math.min((now - t0) / duration, 1); const eased = 1 - Math.pow(1 - p, 3);
    el.textContent = fmt(end * eased);
    if (p < 1) requestAnimationFrame(tick); else el.textContent = fmt(end);
  })(performance.now());
}
function updateHero(id, value, { decimals = 0, prefix = '', suffix = '' } = {}) {
  const el = $(id); if (!el) return;
  if (firstLoad) animateValue(el, value, { decimals, prefix, suffix });
  else el.textContent = prefix + Number(value).toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals }) + suffix;
}
function typeHeadline(text) {
  const el = $('typed'); if (!el) return; let i = 0;
  const id = setInterval(() => {
    i++; el.textContent = text.slice(0, i);
    if (i >= text.length) { clearInterval(id); setTimeout(() => { const c = $('typeCaret'); if (c) c.style.display = 'none'; }, 1200); }
  }, 90);
}
function initReveal() {
  const obs = new IntersectionObserver((entries) => {
    entries.forEach((en) => { if (en.isIntersecting) { en.target.classList.add('visible'); obs.unobserve(en.target); } });
  }, { threshold: 0.12, rootMargin: '0px 0px -40px 0px' });
  document.querySelectorAll('.reveal').forEach((n) => obs.observe(n));
}

// ═══════════════════════════════════════════════════════════════
// INIT
// ═══════════════════════════════════════════════════════════════
document.addEventListener('DOMContentLoaded', async () => {
  lucide.createIcons();
  initBackground();
  initReveal();
  typeHeadline('Center');
  initLock();
  initModal();
  initTradesModal();
  initDayTradesModal();
  initMultiSelectFilters();
  $('profileFilter').addEventListener('change', (e) => {
    currentProfile = e.target.value; localStorage.setItem(PROFILE_KEY, currentProfile);
    selectedAccounts = []; selectedEAs = [];
    accountOptions = []; eaOptions = [];
    accountOptionsSignature = null; eaOptionsSignature = null;
    renderAccountFilter(); renderEAFilter();
    refreshDashboard();
  });
  $('refreshBtn').addEventListener('click', () => refreshDashboard(true));
  $('eaNamesBtn').addEventListener('click', () => openEANames());
  $('profilesBtn').addEventListener('click', () => openProfiles());
  $('shareBtn').addEventListener('click', () => openShare());
  document.addEventListener('click', (e) => {
    const chip = e.target.closest('button.magic-chip[data-magic]');
    if (chip && !isShare()) openEANames(Number(chip.dataset.magic));
    const tradesBtn = e.target.closest('button[data-show-trades]');
    if (tradesBtn) openEATrades(tradesBtn.dataset.showTrades);
  });
  initRangeFilter();
  initDDMode();
  document.addEventListener('visibilitychange', () => {
    if (document.hidden || document.body.classList.contains('locked')) return;
    refreshDashboard(false, Date.now() - lastHeavyRefresh >= HEAVY_REFRESH_MS);
  });
  setTimeout(() => $('loader').classList.add('hidden'), 1200);
  await boot();
});

function initRangeFilter() {
  const sel = $('rangeFilter'); const custom = $('customRange');
  sel.addEventListener('change', (e) => {
    const v = e.target.value; const today = new Date();
    if (v === 'custom') {
      custom.classList.remove('hidden'); custom.classList.add('flex');
      $('toDate').value = toYMD(today);
      const f = new Date(today); f.setDate(f.getDate() - 30); $('fromDate').value = toYMD(f);
      return;
    }
    custom.classList.add('hidden'); custom.classList.remove('flex');
    if (v === 'all') { currentFrom = null; currentTo = null; }
    else if (v === 'current_month') { currentFrom = toYMD(new Date(today.getFullYear(), today.getMonth(), 1)); currentTo = toYMD(today); }
    else if (v === '7d') { const f = new Date(today); f.setDate(f.getDate() - 6); currentFrom = toYMD(f); currentTo = toYMD(today); }
    else if (v === '30d') { const f = new Date(today); f.setDate(f.getDate() - 29); currentFrom = toYMD(f); currentTo = toYMD(today); }
    refreshDashboard();
  });
  $('applyRange').addEventListener('click', () => {
    currentFrom = $('fromDate').value || null;
    currentTo = $('toDate').value || null;
    refreshDashboard();
  });
}

let refreshing = false;
let refreshQueued = false;
let queuedSpin = false;
let queuedHeavy = false;
let lastHeavyRefresh = 0;
const HEAVY_REFRESH_MS = 15000;
async function refreshDashboard(spin = false, includeHeavy = true) {
  if (document.body.classList.contains('locked')) return;
  // A filter can change while the 5-second poll is still in flight. Remember the
  // change and run one more cycle with the new selection instead of dropping it.
  if (refreshing) { refreshQueued = true; queuedSpin = queuedSpin || spin; queuedHeavy = queuedHeavy || includeHeavy; return; }
  refreshing = true;
  if (spin) { const ic = $('refreshIcon'); ic.classList.add('spin-once'); setTimeout(() => ic.classList.remove('spin-once'), 700); }
  try {
    // Equity/drawdown are the heavy sections. Refresh them on initial/manual/filter
    // updates, but only every 15s during background polling; lightweight stats keep
    // their 5s cadence so opening Show trades is not competing with a constant queue
    // of drawdown calculations.
    const withHeavy = includeHeavy || !lastHeavyRefresh || Date.now() - lastHeavyRefresh >= HEAVY_REFRESH_MS;
    if (withHeavy) lastHeavyRefresh = Date.now();
    const jobs = [fetchAccountsList(), fetchEAList(), fetchOverview(), fetchCalendar(), fetchPositions(), fetchPendingOrders()];
    if (withHeavy) jobs.push(fetchEquity(), fetchDrawdown());
    await Promise.all(jobs);
    $('lastUpdated').textContent = new Date().toLocaleTimeString();
    $('dataMode').textContent = isShare() ? 'Shared read-only view' : 'Cloud Sync';
    // If the trades popup is open, follow the top filters (period / account / EA / profile)
    if (tmState.open && tmState.ea) {
      const sig = filterSignature();
      if (sig !== tmState.sig) { tmState.sig = sig; loadEATrades(false); }
      // Slippage Inspector reports asynchronously. Keep the first page fresh so a row's
      // slippage appears without having to close and reopen Show trades.
      else if (!tmState.loading && tmState.trades.length <= TM_PAGE && Date.now() - tmState.lastLoadedAt >= 30000) loadEATrades(false);
    }
    // keep an open calendar day in sync with the top filters
    if (dayState.open && dayState.date) {
      const sig = filterSignature();
      if (sig !== dayState.sig) { dayState.sig = sig; loadDayTrades(); }
    }
    lucide.createIcons();
    firstLoad = false;
  } finally {
    refreshing = false;
    if (refreshQueued) {
      const again = queuedSpin;
      const againHeavy = queuedHeavy;
      refreshQueued = false; queuedSpin = false; queuedHeavy = false;
      refreshDashboard(again, againHeavy);
    }
  }
}

// Repeated query parameters keep commas and other punctuation inside EA names intact:
// ?account=1001&account=1002&ea=Gold%20Sniper&ea=Grid%20Master
function addMultiFilter(params, name, values) {
  const clean = [...new Set((values || []).map(String).filter((v) => v && v !== 'all'))];
  if (!clean.length) params.append(name, 'all');
  else clean.forEach((v) => params.append(name, v));
}
function filterParams({ includeEA = true } = {}) {
  const params = new URLSearchParams();
  addMultiFilter(params, 'account', selectedAccounts);
  if (includeEA) addMultiFilter(params, 'ea', selectedEAs);
  return params;
}
const filterQS = () => filterParams().toString();

// Human-readable summary of the range/account/EA the EA sections are currently using
function eaScopeLabel() {
  const acc = !selectedAccounts.length ? 'All accounts'
    : selectedAccounts.length === 1 ? `Account #${selectedAccounts[0]}`
    : `${selectedAccounts.length} accounts`;
  let label = `${tmPeriodLabel()} • ${acc}`;
  if (selectedEAs.length) label += selectedEAs.length === 1 ? ` • ${selectedEAs[0]}` : ` • ${selectedEAs.length} EAs`;
  return label;
}

// 1. OVERVIEW
async function fetchOverview() {
  const dp = dateParams();
  const d = await api(`/overview?${filterQS()}${dp.length ? '&' + dp.join('&') : ''}`);
  if (!d) return;
  const set = (id, t) => { const e = $(id); if (e) e.textContent = t; };
  if (firstLoad) {
    animateValue($('totalBalance'), d.total_balance, { decimals: 2, prefix: '$' });
    animateValue($('monthPnl'), Math.abs(d.month_pnl), { decimals: 2, prefix: d.month_pnl >= 0 ? '+$' : '-$' });
  } else {
    set('totalBalance', formatPlainUSD(d.total_balance));
    set('monthPnl', formatUSD(d.month_pnl));
  }
  set('totalEquity', formatPlainUSD(d.total_equity));
  set('accountCountBadge', `${d.total_accounts} Accs`);
  set('totalClosedPnl', formatUSD(d.total_closed_profit));

  const today = $('todayPnl'); today.textContent = formatUSD(d.today_pnl);
  today.className = `text-2xl font-extrabold tracking-tight font-display ${d.today_pnl >= 0 ? 'text-emerald-400' : 'text-rose-400'}`;
  $('todayIcon').setAttribute('data-lucide', d.today_pnl >= 0 ? 'trending-up' : 'trending-down');
  $('todayIconWrap').className = `p-2 rounded-lg ${d.today_pnl >= 0 ? 'bg-emerald-500/10 text-emerald-400' : 'bg-rose-500/10 text-rose-400'}`;
  $('todayOrb').style.background = d.today_pnl >= 0 ? '#34d399' : '#fb7185';
  $('todayCard').style.setProperty('--accent', d.today_pnl >= 0 ? '#34d399' : '#fb7185');

  const fl = $('floatingPnl'); fl.textContent = formatUSD(d.floating_pnl);
  fl.className = `font-semibold ${d.floating_pnl >= 0 ? 'text-emerald-400' : 'text-rose-400'}`;
  set('openCount', d.open_trades_count);
  $('monthPnl').className = `text-2xl font-extrabold tracking-tight font-display ${d.month_pnl >= 0 ? 'text-emerald-400' : 'text-rose-400'}`;
  set('winRate', `${d.win_rate}%`);
  set('profitFactor', d.profit_factor);
  set('totalTradesCount', `${d.total_trades} (${d.wins}W / ${d.losses}L)`);

  updateHero('heroAccounts', d.total_accounts);
  updateHero('heroProfit', d.total_closed_profit, { prefix: '$' });
  updateHero('heroWin', Number(d.win_rate), { decimals: 1, suffix: '%' });
  renderDonut(d.wins, d.losses);
}

// 2. ACCOUNTS (+ checkbox filter, account cards, hero count)
async function fetchAccountsList() {
  const d = await api('/accounts');
  if (!d) return;
  const accounts = d.accounts || [];
  accountOptions = accounts;
  const available = new Set(accounts.map((a) => String(a.account_number)));
  const before = selectedAccounts.join('\u0000');
  selectedAccounts = selectedAccounts.filter((v) => available.has(String(v)));
  if (before !== selectedAccounts.join('\u0000')) refreshQueued = true;
  renderAccountFilter();

  const chosen = new Set(selectedAccounts.map(String));
  const shown = selectedAccounts.length ? accounts.filter((a) => chosen.has(String(a.account_number))) : accounts;
  const grid = $('accountsGrid');
  if (!shown.length) { grid.innerHTML = '<div class="col-span-2 text-center py-6 text-slate-500 text-sm">No MT5 terminals connected in this view</div>'; return; }
  grid.innerHTML = shown.map((acc) => {
    const pos = acc.today_profit >= 0; const pct = Math.min(Math.abs(acc.today_profit) / (acc.balance || 1) * 1000, 100);
    return `<div class="tilt-card bg-slate-900/60 border border-white/5 p-4 rounded-xl hover:border-cyan-400/30 transition-all duration-300" data-testid="account-card-${esc(acc.account_number)}">
      <div class="flex justify-between items-start mb-2"><div><h3 class="font-bold text-sm text-white">${esc(acc.account_name || 'Account #' + acc.account_number)}</h3><p class="text-xs text-slate-400">${esc(acc.broker || 'MT5')} • #${esc(acc.account_number)}</p></div><div class="flex flex-col items-end gap-1"><span class="px-2 py-0.5 rounded text-[10px] font-mono ${pos ? 'bg-emerald-500/10 text-emerald-400' : 'bg-rose-500/10 text-rose-400'}">${acc.open_count} Open</span>${acc.pending_count ? `<span class="px-2 py-0.5 rounded text-[10px] font-mono bg-sky-500/10 text-sky-300">${acc.pending_count} Pending</span>` : ''}</div></div>
      <div class="mt-3 flex justify-between items-baseline"><div><span class="text-[10px] text-slate-500 uppercase block">Balance</span><span class="font-semibold text-sm text-slate-200">${formatPlainUSD(acc.balance)}</span></div><div class="text-right"><span class="text-[10px] text-slate-500 uppercase block">Today</span><span class="font-semibold text-sm ${pos ? 'text-emerald-400' : 'text-rose-400'}">${formatUSD(acc.today_profit)}</span></div></div>
      <div class="mt-2 w-full bg-slate-800 rounded-full h-1 overflow-hidden"><div class="h-1 rounded-full" style="width:${pct}%;background:${pos ? 'linear-gradient(90deg,#34d399,#22d3ee)' : 'linear-gradient(90deg,#fb7185,#f59e0b)'}"></div></div>
    </div>`;
  }).join('');
}

function renderAccountFilter() {
  const options = accountOptions;
  const sig = JSON.stringify(options.map((a) => [String(a.account_number), a.account_name || '', a.broker || '']));
  if (sig !== accountOptionsSignature) {
    accountOptionsSignature = sig;
    $('accountOptions').innerHTML = options.map((a) => `
      <label class="multi-option" data-testid="account-filter-option-${esc(a.account_number)}">
        <input type="checkbox" value="${esc(a.account_number)}" data-account-value />
        <span class="multi-option-main">
          <span class="multi-option-name">${esc(a.account_name || `Account #${a.account_number}`)}</span>
          <span class="multi-option-meta">${[a.broker, `#${a.account_number}`].filter(Boolean).map(esc).join(' • ')}</span>
        </span>
      </label>`).join('') || '<div class="multi-empty">No accounts available in this view</div>';
  }

  const allActive = selectedAccounts.length === 0;
  const chosen = new Set(selectedAccounts.map(String));
  const everyChosen = options.length > 0 && options.every((a) => chosen.has(String(a.account_number)));
  const master = $('accountSelectAll');
  master.checked = allActive || everyChosen;
  master.disabled = !options.length;
  $('accountOptions').querySelectorAll('input[data-account-value]').forEach((cb) => {
    cb.checked = !allActive && chosen.has(cb.value);
  });

  const count = selectedAccounts.length;
  $('accountFilterLabel').textContent = allActive ? 'All Accounts' : `${count} Account${count === 1 ? '' : 's'}`;
  $('accountFilter').title = allActive
    ? 'Showing all accounts — open to tick specific accounts'
    : `${count} account${count === 1 ? '' : 's'} selected: ${selectedAccounts.map((n) => '#' + n).join(', ')}`;
}

// 3. EA LIST (+ checkbox filter + bar chart + leaderboard) — EAs are grouped by name
async function fetchEAList() {
  // The account filter is applied server-side; the EA filter is applied below so the
  // checkbox list keeps listing every EA available in the selected accounts and range.
  const listQS = filterParams({ includeEA: false });
  if (currentFrom) listQS.set('from', currentFrom);
  if (currentTo) listQS.set('to', currentTo);
  const d = await api('/eas?' + listQS.toString());
  if (!d) return;
  const all = d.eas || [];
  // Keep a previously ticked EA visible even if the current accounts/date range have no
  // row for it, so the user can see why the dashboard is empty and untick it there.
  const merged = all.slice();
  selectedEAs.forEach((name) => {
    if (!merged.some((e) => e.ea_name === name)) merged.push({ ea_name: name, color: '#64748b', magic_numbers: [], missing: true });
  });
  eaOptions = merged;
  renderEAFilter();

  const scopeEl = $('eaChartScope');
  if (scopeEl) scopeEl.textContent = eaScopeLabel();
  $('eaNameOptions').innerHTML = all.map((e) => `<option value="${esc(e.ea_name)}"></option>`).join('');
  const chosen = new Set(selectedEAs);
  const shown = selectedEAs.length ? all.filter((e) => chosen.has(e.ea_name)) : all;
  updateHero('heroEAs', shown.length);
  renderBars(shown);
  renderLeaderboard(shown);
}

function renderEAFilter() {
  const options = eaOptions.slice().sort((a, b) => a.ea_name.localeCompare(b.ea_name));
  const sig = JSON.stringify(options.map((e) => [e.ea_name, !!e.missing, (e.magic_numbers || []).length, e.color || '']));
  if (sig !== eaOptionsSignature) {
    eaOptionsSignature = sig;
    $('eaOptions').innerHTML = options.map((e) => {
      const magics = Array.isArray(e.magic_numbers) ? e.magic_numbers : [];
      const meta = e.missing ? 'No data in this account / date selection'
        : magics.length > 1 ? `${magics.length} magic numbers merged`
        : magics.length ? `Magic #${magics[0]}`
        : 'No closed trades in this date range';
      return `<label class="multi-option" data-testid="ea-filter-option-${esc(e.ea_name)}">
        <input type="checkbox" value="${esc(e.ea_name)}" data-ea-value />
        <span class="multi-option-dot" style="background:${esc(e.color || '#818cf8')}"></span>
        <span class="multi-option-main">
          <span class="multi-option-name">${esc(e.ea_name)}</span>
          <span class="multi-option-meta">${esc(meta)}</span>
        </span>
      </label>`;
    }).join('') || '<div class="multi-empty">No EAs available in this view</div>';
  }

  const allActive = selectedEAs.length === 0;
  const chosen = new Set(selectedEAs);
  const everyChosen = options.length > 0 && options.every((e) => chosen.has(e.ea_name));
  const master = $('eaSelectAll');
  master.checked = allActive || everyChosen;
  master.disabled = !options.length;
  $('eaOptions').querySelectorAll('input[data-ea-value]').forEach((cb) => {
    cb.checked = !allActive && chosen.has(cb.value);
  });

  const count = selectedEAs.length;
  $('eaFilterLabel').textContent = allActive ? 'All EAs' : `${count} EA${count === 1 ? '' : 's'}`;
  $('eaFilter').title = allActive
    ? 'Showing all EAs — open to tick specific EAs'
    : `${count} EA${count === 1 ? '' : 's'} selected: ${selectedEAs.join(', ')}`;
}

function initMultiSelectFilters() {
  const groups = [
    { root: $('accountFilterGroup'), button: $('accountFilter'), menu: $('accountFilterMenu'), align: 'right' },
    { root: $('eaFilterGroup'), button: $('eaFilter'), menu: $('eaFilterMenu'), align: 'left' }
  ];
  const closeMenus = (except = null) => groups.forEach((g) => {
    if (g.root === except) return;
    g.root.classList.remove('is-open'); g.menu.hidden = true; g.button.setAttribute('aria-expanded', 'false');
  });
  const openMenu = (g) => {
    closeMenus(g.root);
    g.root.classList.add('is-open'); g.menu.hidden = false; g.button.setAttribute('aria-expanded', 'true');
    // Keep the panel inside the viewport even when its trigger sits near the right edge.
    const rect = g.root.getBoundingClientRect();
    const width = g.menu.getBoundingClientRect().width;
    const margin = 12;
    // Account opens leftwards, EA opens rightwards, so the panels stay clear of each other.
    const preferred = g.align === 'right' ? rect.right - width : rect.left;
    const left = Math.max(margin, Math.min(preferred, window.innerWidth - margin - width));
    g.menu.style.left = `${left - rect.left}px`;
  };

  groups.forEach((g) => g.button.addEventListener('click', () => {
    if (g.menu.hidden) openMenu(g); else closeMenus();
  }));
  document.addEventListener('click', (e) => { if (!e.target.closest('.multi-select')) closeMenus(); });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    const active = groups.find((g) => !g.menu.hidden);
    if (active) { closeMenus(); active.button.focus(); }
  });
  window.addEventListener('resize', () => closeMenus());

  $('accountFilterMenu').addEventListener('change', (e) => {
    const t = e.target;
    let changed = false;
    if (t.id === 'accountSelectAll') {
      // Clicking the ticked "All Accounts" row resets to the implicit-all state. That
      // also makes future accounts visible when every current account was ticked by hand.
      if (selectedAccounts.length) { selectedAccounts = []; changed = true; }
    } else if (t.matches('input[data-account-value]')) {
      if (t.checked) {
        if (!selectedAccounts.length) { selectedAccounts = [t.value]; changed = true; }
        else if (!selectedAccounts.includes(t.value)) { selectedAccounts = [...selectedAccounts, t.value]; changed = true; }
      } else if (selectedAccounts.includes(t.value)) {
        selectedAccounts = selectedAccounts.filter((v) => v !== t.value); changed = true;
      }
    }
    renderAccountFilter();
    if (changed) refreshDashboard();
  });

  $('eaFilterMenu').addEventListener('change', (e) => {
    const t = e.target;
    let changed = false;
    if (t.id === 'eaSelectAll') {
      if (selectedEAs.length) { selectedEAs = []; changed = true; }
    } else if (t.matches('input[data-ea-value]')) {
      if (t.checked) {
        if (!selectedEAs.length) { selectedEAs = [t.value]; changed = true; }
        else if (!selectedEAs.includes(t.value)) { selectedEAs = [...selectedEAs, t.value]; changed = true; }
      } else if (selectedEAs.includes(t.value)) {
        selectedEAs = selectedEAs.filter((v) => v !== t.value); changed = true;
      }
    }
    renderEAFilter();
    if (changed) refreshDashboard();
  });
}

function renderBars(eas) {
  const box = $('eaChart'); const max = Math.max(...eas.map((e) => Math.abs(e.total_pnl)), 1);
  if (!eas.length) { box.innerHTML = '<div class="text-center py-6 text-slate-600 text-sm">No EA data in this range</div>'; return; }
  box.innerHTML = eas.map((ea, i) => {
    const pct = (Math.abs(ea.total_pnl) / max) * 100; const pos = ea.total_pnl >= 0;
    return `<div><div class="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-xs mb-1"><span class="font-semibold text-slate-200 truncate">${esc(ea.ea_name)}${ea.magic_numbers.length > 1 ? ` <span class="text-[10px] text-slate-500 font-normal">• ${ea.magic_numbers.length} merged</span>` : ''}</span><span class="flex items-center gap-2 shrink-0"><span class="font-mono font-bold ${pos ? 'text-emerald-400' : 'text-rose-400'}">${formatUSD(ea.total_pnl)}</span>${showTradesBtn(ea.ea_name, `show-trades-${i}`)}</span></div>
      <div class="h-2.5 w-full rounded-full bg-slate-800/60 overflow-hidden"><div class="h-full rounded-full eq-bar" data-w="${pct}" style="transition-delay:${i * 90}ms;background:${pos ? 'linear-gradient(90deg,#22d3ee,#34d399)' : 'linear-gradient(90deg,#fb7185,#f59e0b)'};box-shadow:${pos ? '0 0 12px rgba(34,211,238,0.4)' : '0 0 12px rgba(251,113,133,0.4)'}"></div></div></div>`;
  }).join('');
  requestAnimationFrame(() => box.querySelectorAll('.eq-bar').forEach((b) => { b.style.width = b.dataset.w + '%'; }));
}

// "Show trades" trigger — opens the closed-trade history popup for one EA
function showTradesBtn(eaName, testid) {
  return `<button type="button" class="btn-trades" data-show-trades="${esc(eaName)}" data-testid="${esc(testid)}" title="Show every closed trade of ${esc(eaName)} in the selected period"><i data-lucide="list" class="w-3 h-3"></i>Show trades</button>`;
}

function renderLeaderboard(eas) {
  const tb = $('eaLeaderboardBody');
  if (!eas.length) { tb.innerHTML = '<tr><td colspan="9" class="text-center py-8 text-slate-600">No EA data available yet</td></tr>'; return; }
  const medal = ['🥇', '🥈', '🥉'];
  tb.innerHTML = eas.map((ea, i) => {
    const wr = ea.total_trades > 0 ? ((ea.wins / ea.total_trades) * 100).toFixed(1) : '0.0';
    const avg = ea.total_trades > 0 ? ea.total_pnl / ea.total_trades : 0; const pos = ea.total_pnl >= 0;
    return `<tr class="hover:bg-white/5 transition-colors" data-testid="leaderboard-row-${i}"><td class="p-3 text-center text-base">${i < 3 ? medal[i] : '<span class="text-slate-500 font-mono text-sm">#' + (i + 1) + '</span>'}</td>
      <td class="p-3"><div class="flex items-center gap-3"><span class="w-3 h-3 rounded-full shrink-0" style="background:${esc(ea.color)};box-shadow:0 0 10px ${esc(ea.color)}88"></span><div><span class="font-bold text-white text-sm" data-testid="leaderboard-ea-name-${i}">${esc(ea.ea_name)}</span><div class="mt-1 flex flex-wrap gap-1">${ea.magic_numbers.map(magicChip).join('')}</div></div></div></td>
      <td class="p-3 text-right font-mono font-bold ${pos ? 'text-emerald-400' : 'text-rose-400'}">${formatUSD(ea.total_pnl)}</td>
      <td class="p-3 text-center font-mono text-slate-300">${ea.total_trades}</td>
      <td class="p-3 text-center"><span class="text-emerald-400 font-semibold">${ea.wins}</span><span class="text-slate-600 mx-1">/</span><span class="text-rose-400 font-semibold">${ea.losses}</span></td>
      <td class="p-3"><div class="flex items-center justify-center gap-2"><div class="w-16 bg-slate-800 rounded-full h-2 overflow-hidden"><div class="h-2 rounded-full" style="width:${wr}%;background:${Number(wr) >= 50 ? 'linear-gradient(90deg,#34d399,#22d3ee)' : 'linear-gradient(90deg,#fb7185,#f59e0b)'}"></div></div><span class="text-xs font-bold ${Number(wr) >= 50 ? 'text-emerald-400' : 'text-rose-400'}">${wr}%</span></div></td>
      <td class="p-3 text-right font-mono text-xs ${avg >= 0 ? 'text-emerald-400' : 'text-rose-400'}">${formatUSD(avg)}</td>
      <td class="p-3 text-right font-mono text-xs ${ea.open_pnl >= 0 ? 'text-cyan-400' : 'text-rose-400'}">${formatUSD(ea.open_pnl)}${ea.pending_count ? `<br><span class="text-[10px] text-sky-300">${ea.pending_count} pending</span>` : ''}</td>
      <td class="p-3 text-center">${showTradesBtn(ea.ea_name, `leaderboard-show-trades-${i}`)}</td></tr>`;
  }).join('');
}

// WIN/LOSS DONUT
function renderDonut(wins, losses) {
  const box = $('winLossChart'); const total = wins + losses || 1; const winPct = (wins / total) * 100;
  const R = 70, C = 2 * Math.PI * R; const len = (winPct / 100) * C;
  box.innerHTML = `<div class="flex flex-col items-center"><div class="relative w-[180px] h-[180px]"><svg viewBox="0 0 180 180" class="w-full h-full" style="transform:rotate(-90deg)"><defs><linearGradient id="winGrad" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#22d3ee"/><stop offset="100%" stop-color="#34d399"/></linearGradient></defs><circle cx="90" cy="90" r="${R}" fill="none" stroke="#fb7185" stroke-width="16" stroke-opacity="0.85"/><circle cx="90" cy="90" r="${R}" fill="none" stroke="url(#winGrad)" stroke-width="16" stroke-linecap="round" stroke-dasharray="0 ${C}" style="filter:drop-shadow(0 0 6px rgba(34,211,238,0.5))" id="donutArc"/></svg><div class="absolute inset-0 flex flex-col items-center justify-center"><span class="text-[10px] uppercase tracking-widest text-slate-500">Win Rate</span><span class="text-3xl font-extrabold text-white">${winPct.toFixed(1)}%</span></div></div><div class="mt-4 flex items-center gap-5 text-xs"><span class="flex items-center gap-2"><span class="w-2.5 h-2.5 rounded-sm bg-cyan-400"></span><span class="text-slate-300">${wins} Wins</span></span><span class="flex items-center gap-2"><span class="w-2.5 h-2.5 rounded-sm bg-rose-400"></span><span class="text-slate-300">${losses} Losses</span></span></div></div>`;
  requestAnimationFrame(() => { const arc = $('donutArc'); if (arc) { arc.style.transition = 'stroke-dasharray 1.3s cubic-bezier(.22,1,.36,1)'; arc.setAttribute('stroke-dasharray', `${len} ${C}`); } });
}

// 4. GROWTH CURVE — cumulative P&L for the period (starts at 0) + underwater strip (custom SVG)
let eqData = null;
let ddMode = 'usd';
const parseT = (s) => new Date(String(s).replace(' ', 'T')).getTime();
const fmtStamp = (t) => new Date(t).toLocaleString('en-US', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });

// Axis label for money: "$0", "-$250", "$1.5k" — decimals follow the tick step
function axisMoney(v, step = 1) {
  const a = Math.abs(v), neg = v < -1e-9;
  const dec = step >= 1 ? (Number.isInteger(step) ? 0 : 1) : step >= 0.1 ? 1 : 2;
  let num;
  if (a >= 1000) num = (a / 1000).toFixed(a % 1000 < 1e-9 ? 0 : 1) + 'k';
  else num = a.toLocaleString('en-US', { minimumFractionDigits: dec, maximumFractionDigits: dec });
  return (neg ? '-$' : '$') + num;
}

// "Nice" axis: 1/2/2.5/5 x 10^n steps that always include zero, so the ticks read
// 0, 100, 200, … and re-space automatically as the profit grows.
function niceScale(min, max, maxTicks = 6) {
  if (!isFinite(min) || !isFinite(max)) { min = 0; max = 100; }
  if (min > 0) min = 0;   // the curve always starts at 0 → keep zero on the axis
  if (max < 0) max = 0;
  if (Math.abs(max - min) < 1e-9) max = min + 100;
  const raw = (max - min) / Math.max(2, maxTicks - 1);
  const mag = Math.pow(10, Math.floor(Math.log10(raw || 1)));
  const norm = raw / mag;
  const step = (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10) * mag;
  let lo = Math.floor(min / step + 1e-9) * step;
  let hi = Math.ceil(max / step - 1e-9) * step;
  // keep a little air above/below so the peak and trough never sit on the frame
  if (Math.abs(hi - max) < 1e-9) hi += step;
  if (Math.abs(lo - min) < 1e-9 && min < 0) lo -= step;
  const ticks = [];
  for (let v = lo; v <= hi + step / 2; v += step) ticks.push(Number(v.toFixed(10)));
  return { lo, hi: hi === lo ? lo + step : hi, step, ticks };
}

// ─── adaptive time axis ───
// Picks a clock-aligned step (minutes / hours / days / months) from the visible span, so the
// x-axis reads like a real time axis instead of five arbitrary timestamps.
const MIN_MS = 60000, HOUR_MS = 3600000, DAY_MS = 86400000;

function timeStep(spanMs) {
  const TARGET = 4; // aim for 3–5 ticks so the axis stays readable at any zoom
  if (spanMs > 60 * DAY_MS) {
    const months = [1, 2, 3, 6, 12].find((m) => spanMs / (m * 30 * DAY_MS) <= TARGET) || 12;
    return { months, ms: 0 };
  }
  const steps = [1, 2, 5, 10, 15, 30].map((m) => m * MIN_MS)
    .concat([1, 2, 3, 6, 12].map((h) => h * HOUR_MS))
    .concat([1, 2, 3, 7, 14, 28].map((d) => d * DAY_MS));
  return { months: 0, ms: steps.find((s) => spanMs / s <= TARGET) || 28 * DAY_MS };
}

// snap a timestamp back to its local clock boundary (midnight / whole hour / month start)
function stepFloor(t, step) {
  const d = new Date(t);
  if (step.months) { d.setDate(1); d.setHours(0, 0, 0, 0); return d.getTime(); }
  if (step.ms >= DAY_MS) { d.setHours(0, 0, 0, 0); return d.getTime(); }
  const midnight = new Date(t); midnight.setHours(0, 0, 0, 0);
  return midnight.getTime() + Math.floor((t - midnight.getTime()) / step.ms) * step.ms;
}

function timeTicks(from, to, step) {
  const out = [];
  if (step.months) {
    const d = new Date(from);
    while (d.getTime() <= to && out.length < 12) { out.push(d.getTime()); d.setMonth(d.getMonth() + step.months); }
    return out;
  }
  for (let t = from; t <= to + 1 && out.length < 12; t += step.ms) out.push(t);
  return out;
}

function timeLabel(t, step) {
  const d = new Date(t);
  if (step.months) return d.toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
  if (step.ms < DAY_MS) {
    const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    return `${d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} ${hm}`;
  }
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

async function fetchEquity() {
  const dp = dateParams();
  const d = await api(`/charts/equity-curve?${filterQS()}${dp.length ? '&' + dp.join('&') : ''}`);
  if (d) { eqData = d; renderEquity(); }
}

function initDDMode() {
  const sync = () => document.querySelectorAll('.dd-mode').forEach((b) => b.classList.toggle('active', b.dataset.mode === ddMode));
  document.querySelectorAll('.dd-mode').forEach((b) => b.addEventListener('click', () => { ddMode = b.dataset.mode; sync(); renderEquity(true); }));
  sync();
}

const stepPath = (pts) => pts.reduce((acc, p, i) => acc + (i ? ` H ${p.x} V ${p.y}` : `M ${p.x},${p.y}`), '');

function renderEquity(noAnim = false) {
  const box = $('equityChart'), uw = $('underwaterChart');
  const rangeEl = $('eqRangeLabel');
  if (rangeEl) rangeEl.textContent = eaScopeLabel();
  const d = eqData;
  if (!d || !d.curve || !d.curve.length) {
    box.innerHTML = '<div class="h-[200px] flex items-center justify-center text-slate-600 text-sm">No closed trades in this range</div>';
    uw.innerHTML = ''; return;
  }
  const startingBalance = Number(d.start_balance) || 0;
  // v = running P&L for the selected period. The first point is always 0, so the axis
  // shows profit/loss instead of the account balance.
  const curvePts = d.curve.map((p) => {
    const cum = Number(p.cumulative_profit) || 0;
    return { t: parseT(p.time), v: cum, c: cum, dd: p.dd, ddp: p.dd_pct, p: Number(p.profit) || 0 };
  });
  const firstTradeT = Math.min(...curvePts.map((p) => p.t));
  const lastTradeT = Math.max(...curvePts.map((p) => p.t));
  // x domain: start on the clock boundary before the first trade, so ticks land on real
  // times (00:00, 06:00, a whole day…) instead of arbitrary fractions of the range.
  const xStep = timeStep(Math.max(1, lastTradeT - firstTradeT));
  const minX = stepFloor(firstTradeT, xStep);
  const maxX = lastTradeT > minX ? lastTradeT : minX + Math.max(xStep.ms || 30 * DAY_MS, HOUR_MS);
  const data = [{ t: minX, v: 0, c: 0, dd: 0, ddp: 0, p: 0, start: true }, ...curvePts];
  const anim = firstLoad && !noAnim;
  const W = 1000, H = 360, padT = 20, padB = 26, padL = 58, padR = 14;
  const UH = 120, uPadT = 6, uPadB = 18;
  const scale = niceScale(Math.min(...data.map((p) => p.v)), Math.max(...data.map((p) => p.v)), 6);
  const minY = scale.lo, maxY = scale.hi;
  const sx = (x) => padL + ((x - minX) / (maxX - minX || 1)) * (W - padL - padR);
  const sy = (y) => padT + (1 - (y - minY) / (maxY - minY || 1)) * (H - padT - padB);
  const pts = data.map((p) => ({ ...p, x: sx(p.t), y: sy(p.v) }));
  const line = stepPath(pts);
  const last = pts[pts.length - 1];
  const zeroY = sy(0);
  const area = `${line} H ${last.x} V ${zeroY} H ${pts[0].x} Z`;
  let peak = 0, valley = 0; pts.forEach((p, i) => { if (p.v > pts[peak].v) peak = i; if (p.v < pts[valley].v) valley = i; });

  let grid = '', labels = '';
  scale.ticks.forEach((val) => {
    const y = sy(val); const isZero = Math.abs(val) < 1e-9;
    grid += `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="${isZero ? 'rgba(148,163,184,0.38)' : 'rgba(148,163,184,0.08)'}" stroke-dasharray="${isZero ? '4 5' : '5 6'}"/>`;
    labels += `<span class="absolute text-[10px] font-mono whitespace-nowrap ${isZero ? 'text-slate-300' : 'text-slate-500'} text-right" style="left:0;width:${((padL - 6) / W) * 100}%;padding-right:4px;top:${(y / H) * 100}%;transform:translateY(-50%)">${axisMoney(val, scale.step)}</span>`;
  });
  let vgrid = '', xLabels = '';
  let lastLabel = '';
  timeTicks(minX, maxX, xStep).forEach((t) => {
    const x = sx(t);
    if (x < padL - 0.5 || x > W - padR + 0.5) return;
    vgrid += `<line x1="${x}" y1="${padT}" x2="${x}" y2="${H - padB}" stroke="rgba(148,163,184,0.055)" stroke-dasharray="3 6"/>`;
    const label = timeLabel(t, xStep);
    if (label === lastLabel) return; // e.g. two month ticks in the same month
    lastLabel = label;
    const pct = (x / W) * 100;
    const align = pct < 5 ? '0' : pct > 95 ? '-100%' : '-50%';
    xLabels += `<span class="absolute bottom-0 text-[10px] font-mono whitespace-nowrap text-slate-500" style="left:${pct}%;transform:translateX(${align})">${label}</span>`;
  });
  let zone = '';
  const dd = d.drawdown || {};
  if (dd.peak_time && dd.trough_time) {
    const x1 = Math.max(padL, sx(parseT(dd.peak_time))), x2 = Math.min(W - padR, sx(parseT(dd.trough_time)));
    if (x2 > x1) zone = `<rect x="${x1}" y="${padT}" width="${x2 - x1}" height="${H - padT - padB}" fill="#fb7185" fill-opacity="0.08"/><line x1="${x1}" y1="${padT}" x2="${x1}" y2="${H - padB}" stroke="rgba(251,113,133,0.35)" stroke-dasharray="3 4"/><line x1="${x2}" y1="${padT}" x2="${x2}" y2="${H - padB}" stroke="rgba(251,113,133,0.35)" stroke-dasharray="3 4"/>`;
  }
  const peakMark = pts[peak].v > 0 ? `<circle cx="${pts[peak].x}" cy="${pts[peak].y}" r="5" fill="#34d399" stroke="#05070f" stroke-width="2"/>` : '';
  const valleyMark = pts[valley].v < 0 ? `<circle cx="${pts[valley].x}" cy="${pts[valley].y}" r="5" fill="#fb7185" stroke="#05070f" stroke-width="2"/>` : '';

  box.innerHTML = `
    <svg id="eqSvg" viewBox="0 0 ${W} ${H}" class="w-full h-[360px]" preserveAspectRatio="none" data-testid="growth-curve-svg">
      <defs>
        <linearGradient id="eqFill" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#22d3ee" stop-opacity="0.32"/><stop offset="45%" stop-color="#a855f7" stop-opacity="0.12"/><stop offset="100%" stop-color="#7c3aed" stop-opacity="0"/></linearGradient>
        <linearGradient id="eqStroke" x1="0" y1="0" x2="1" y2="0"><stop offset="0%" stop-color="#22d3ee"/><stop offset="100%" stop-color="#a855f7"/></linearGradient>
        <filter id="eqGlow" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="2.5" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>
      </defs>
      ${grid}
      ${vgrid}
      ${zone}
      <line x1="${padL}" y1="${zeroY}" x2="${W - padR}" y2="${zeroY}" stroke="rgba(148,163,184,0.55)" stroke-dasharray="4 5"/>
      <path d="${area}" fill="url(#eqFill)" class="${anim ? 'eq-area' : ''}"/>
      <path d="${line}" pathLength="4000" fill="none" stroke="url(#eqStroke)" stroke-width="2" stroke-linejoin="round" filter="url(#eqGlow)" class="${anim ? 'eq-line' : ''}"/>
      ${peakMark}
      ${valleyMark}
      <circle cx="${last.x}" cy="${last.y}" r="6" fill="#22d3ee" stroke="#05070f" stroke-width="2" class="pulse-dot"/>
      <g id="eqCross" style="display:none"><line id="eqCrossLine" y1="${padT}" y2="${H - padB}" stroke="rgba(34,211,238,0.4)" stroke-dasharray="3 3"/><circle id="eqCrossDot" r="5" fill="#fff" stroke="#22d3ee" stroke-width="2"/></g>
    </svg>
    <div class="absolute inset-0 pointer-events-none">${labels}${xLabels}</div>
    <div id="eqTip" class="eq-tooltip" style="display:none" data-testid="growth-curve-tooltip"></div>`;

  // Underwater strip
  const key = ddMode === 'usd' ? 'dd' : 'ddp';
  const ddMax = Math.max(...data.map((p) => p[key]));   // real max drawdown in the strip
  const minU = Math.min(-ddMax, -0.01);                 // geometry floor (keeps a flat strip visible)
  const uy = (v) => uPadT + (v / minU) * (UH - uPadT - uPadB);
  const upts = data.map((p) => ({ x: sx(p.t), y: uy(-p[key]) }));
  const uline = stepPath(upts);
  const uarea = `${uline} H ${upts[upts.length - 1].x} V ${uy(0)} H ${upts[0].x} Z`;
  const ufmt = (v) => (Math.abs(v) < 0.005 ? '0' : ddMode === 'usd' ? '-' + compact(Math.abs(v)) : v.toFixed(1) + '%');
  uw.innerHTML = `
    <svg id="uwSvg" viewBox="0 0 ${W} ${UH}" class="w-full h-[120px]" preserveAspectRatio="none">
      <line x1="${padL}" y1="${uy(0)}" x2="${W - padR}" y2="${uy(0)}" stroke="rgba(100,116,139,0.45)" stroke-dasharray="4 5"/>
      <line x1="${padL}" y1="${uy(minU / 2)}" x2="${W - padR}" y2="${uy(minU / 2)}" stroke="rgba(148,163,184,0.08)" stroke-dasharray="5 6"/>
      <path d="${uarea}" fill="#fb7185" fill-opacity="0.18"/>
      <path d="${uline}" fill="none" stroke="#fb7185" stroke-width="1.4" stroke-linejoin="round"/>
      <line id="uwCross" y1="${uPadT}" y2="${UH - uPadB}" stroke="rgba(34,211,238,0.4)" stroke-dasharray="3 3" style="display:none"/>
    </svg>
    <div class="absolute inset-0 pointer-events-none">
      <span class="absolute text-[10px] font-mono whitespace-nowrap text-slate-500 text-right" style="left:0;width:${((padL - 6) / W) * 100}%;padding-right:4px;top:${(uy(0) / UH) * 100}%;transform:translateY(-50%)">0</span>
      ${ddMax > 0.005 ? `<span class="absolute text-[10px] font-mono whitespace-nowrap text-rose-300/70 text-right" style="left:0;width:${((padL - 6) / W) * 100}%;padding-right:4px;top:${(uy(minU) / UH) * 100}%;transform:translateY(-50%)">${ufmt(-ddMax)}</span>` : ''}
    </div>`;

  const tip = $('eqTip');
  const show = (e, svgEl) => {
    const rect = svgEl.getBoundingClientRect(); const relX = ((e.clientX - rect.left) / rect.width) * W;
    let n = 0, dist = Infinity; pts.forEach((p, i) => { const dx = Math.abs(p.x - relX); if (dx < dist) { dist = dx; n = i; } });
    const p = pts[n];
    $('eqCross').style.display = ''; $('eqCrossLine').setAttribute('x1', p.x); $('eqCrossLine').setAttribute('x2', p.x);
    $('eqCrossDot').setAttribute('cx', p.x); $('eqCrossDot').setAttribute('cy', p.y);
    const uc = $('uwCross'); uc.style.display = ''; uc.setAttribute('x1', p.x); uc.setAttribute('x2', p.x);
    tip.style.display = ''; tip.style.left = Math.min(Math.max((p.x / W) * 100, 8), 92) + '%'; tip.style.top = (p.y / H) * 100 + '%'; tip.style.marginTop = '-14px';
    tip.innerHTML = `<div class="box"><div class="text-[10px] text-slate-400">${p.start ? 'Period start' : fmtStamp(p.t)}</div>
      <div class="text-[10px] uppercase tracking-wider text-slate-500">Cumulative P&amp;L</div>
      <div class="text-base font-extrabold ${p.start ? 'text-slate-200' : p.v >= 0 ? 'text-emerald-300' : 'text-rose-300'}">${p.start ? formatPlainUSD(0) : formatUSD(p.v)}</div>
      ${p.start
        ? `<div class="text-[11px] text-slate-400">Starting balance ${formatPlainUSD(startingBalance)}</div>`
        : `<div class="text-[11px] text-slate-400">Trade <span class="${p.p >= 0 ? 'text-emerald-400' : 'text-rose-400'}">${formatUSD(p.p)}</span> • DD from peak <span class="text-rose-300">${formatPlainUSD(p.dd)}</span> (${Number(p.ddp).toFixed(2)}%)</div>`}</div>`;
  };
  const hide = () => { $('eqCross').style.display = 'none'; $('uwCross').style.display = 'none'; tip.style.display = 'none'; };
  [$('eqSvg'), $('uwSvg')].forEach((el) => { el.addEventListener('mousemove', (e) => show(e, el)); el.addEventListener('mouseleave', hide); });
}

// 4b. DRAWDOWN — KPI card + live per-EA table
const ddAmt = (v) => (Number(v) > 0 ? '-' : '') + formatPlainUSD(v);
const ddPct = (v) => (Number(v) > 0 ? '-' : '') + Number(v || 0).toFixed(2) + '%';

async function fetchDrawdown() {
  const dp = dateParams();
  const d = await api(`/drawdown?${filterQS()}${dp.length ? '&' + dp.join('&') : ''}`);
  if (!d) return;
  const o = d.overall;
  const set = (id, t) => { const e = $(id); if (e) e.textContent = t; };
  set('ddEquity', ddAmt(o.equity.max_dd)); set('ddEquityPct', ddPct(o.equity.max_dd_pct));
  set('ddBalance', ddAmt(o.balance.max_dd)); set('ddBalancePct', ddPct(o.balance.max_dd_pct));
  set('ddCurrent', ddAmt(o.equity.current_dd)); set('ddCurrentPct', ddPct(o.equity.current_dd_pct));
  renderDrawdownTable(d.eas);
  const noSamples = d.eas.filter((e) => !e.equity_samples).length;
  set('ddSamplesNote', noSamples ? 'Equity drawdown uses floating P&L saved once a minute while positions are open. Until history builds up, earlier periods fall back to the closed-trade balance plus the live floating value.' : '');
}

function ddCell(s, color) {
  const w = Math.min(Number(s.max_dd_pct) * 4, 100);
  return `<div class="min-w-[150px]"><div class="flex items-baseline gap-2"><span class="font-mono font-bold ${color}">${ddAmt(s.max_dd)}</span><span class="text-[11px] font-mono text-slate-400">${ddPct(s.max_dd_pct)}</span></div>
    <div class="mt-1.5 h-1.5 w-full rounded-full bg-slate-800/70 overflow-hidden"><div class="h-full rounded-full" style="width:${w}%;background:linear-gradient(90deg,#fb7185,#f59e0b)"></div></div></div>`;
}

function renderDrawdownTable(eas) {
  const tb = $('eaDrawdownBody');
  if (!eas.length) { tb.innerHTML = '<tr><td colspan="6" class="text-center py-8 text-slate-600">No EA activity in this range</td></tr>'; return; }
  const span = (s) => (s.peak_time ? `<span class="text-slate-300">${fmtDate(s.peak_time)}</span><span class="text-slate-600 mx-1">→</span><span class="text-rose-300">${fmtDate(s.trough_time)}</span>` : '<span class="text-slate-600">No drawdown</span>');
  tb.innerHTML = eas.map((ea, i) => `<tr class="hover:bg-white/5 transition-colors" data-testid="ea-drawdown-row-${i}">
    <td class="p-3"><div class="flex items-center gap-3"><span class="w-3 h-3 rounded-full shrink-0" style="background:${esc(ea.color)};box-shadow:0 0 10px ${esc(ea.color)}88"></span><div><span class="font-bold text-white text-sm" data-testid="ea-drawdown-name-${i}">${esc(ea.ea_name)}</span><div class="mt-1 flex flex-wrap gap-1">${ea.magic_numbers.map(magicChip).join('')}</div></div></div></td>
    <td class="p-3" data-testid="ea-drawdown-equity-${i}">${ddCell(ea.equity, 'text-rose-400')}</td>
    <td class="p-3" data-testid="ea-drawdown-balance-${i}">${ddCell(ea.balance, 'text-amber-300')}</td>
    <td class="p-3 text-right font-mono text-xs" data-testid="ea-drawdown-current-${i}"><div class="${ea.equity.current_dd > 0 ? 'text-rose-300' : 'text-slate-400'}">${ddAmt(ea.equity.current_dd)}</div><div class="text-[10px] text-slate-500">${ddPct(ea.equity.current_dd_pct)}</div></td>
    <td class="p-3 font-mono text-[11px]">${span(ea.equity.max_dd >= ea.balance.max_dd ? ea.equity : ea.balance)}</td>
    <td class="p-3 text-right font-mono text-xs ${ea.floating_now >= 0 ? 'text-cyan-400' : 'text-rose-400'}" data-testid="ea-drawdown-floating-${i}">${formatUSD(ea.floating_now)}</td></tr>`).join('');
}

// 5. CALENDAR — month heatmap · weekly totals · per-day trade drill-down
const CAL_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const CAL_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const CAL_DOW = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

let calendarMode = 'days';
let calendarPayload = null;
let calendarOpenWeek = null;
let dayState = { open: false, date: null, sig: '', data: null, ea: 'all', sort: 'close' };

const calKey = (y, m, d) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
const calDayLabel = (k) => String(k || '').replace(/-/g, '.');
const calWeekday = (k) => {
  const [y, m, d] = String(k).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' });
};
const calMs = (s) => Date.parse(String(s).replace(/\./g, '-').replace(' ', 'T').slice(0, 19) + 'Z');
const calClock = (s) => (s ? String(s).replace(/\./g, '-').slice(11, 19) || '—' : '—');
const calStamp = (open, close) => {
  if (!open) return '—';
  const o = String(open).replace(/\./g, '-');
  return o.slice(0, 10) === String(close).replace(/\./g, '-').slice(0, 10) ? calClock(open) : `${o.slice(5, 10)} ${calClock(open)}`;
};
const calHeld = (open, close) => {
  const a = calMs(open), b = calMs(close);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return '—';
  const s = Math.max(0, Math.round((b - a) / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, '0')}s`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ${String(m % 60).padStart(2, '0')}m`;
  return `${Math.floor(h / 24)}d ${String(h % 24).padStart(2, '0')}h`;
};
const calPrice = (v) => {
  const n = Number(v);
  if (!n) return '—';
  return n.toFixed(Math.abs(n) >= 100 ? 2 : Math.abs(n) >= 10 ? 3 : 5);
};
const calHeat = (v, maxAbs) => {
  const a = 0.06 + 0.34 * Math.min(1, Math.abs(v) / Math.max(maxAbs, 1));
  return `background: rgba(${v >= 0 ? '16,185,129' : '244,63,94'}, ${a.toFixed(3)});`;
};
const calTone = (v) => (v >= 0 ? 'text-emerald-400' : 'text-rose-400');

// Monday-first week buckets for the month currently on screen
function calWeeks(y, m, dayMap) {
  const dim = new Date(y, m, 0).getDate();
  const firstDow = new Date(y, m - 1, 1).getDay();
  const offset = firstDow === 0 ? 6 : firstDow - 1;
  const cells = [];
  for (let i = 0; i < offset; i++) cells.push(null);
  for (let d = 1; d <= dim; d++) cells.push(calKey(y, m, d));
  while (cells.length % 7) cells.push(null);
  const weeks = [];
  for (let i = 0; i < cells.length; i += 7) {
    const slice = cells.slice(i, i + 7);
    const present = slice.map((k) => (k && dayMap[k] ? dayMap[k] : null)).filter(Boolean);
    const keys = slice.filter(Boolean);
    weeks.push({
      index: weeks.length,
      cells: slice,
      days: present,
      total: present.reduce((s2, d) => s2 + d.profit, 0),
      trades: present.reduce((s2, d) => s2 + d.trades_count, 0),
      winDays: present.filter((d) => d.profit > 0).length,
      lossDays: present.filter((d) => d.profit < 0).length,
      first: keys[0],
      last: keys[keys.length - 1],
      label: 'W' + (weeks.length + 1)
    });
  }
  return weeks;
}

function calSummary(days, total) {
  const best = days.reduce((a, d) => (!a || d.profit > a.profit ? d : a), null);
  const worst = days.reduce((a, d) => (!a || d.profit < a.profit ? d : a), null);
  return {
    trading: days.length,
    trades: days.reduce((s2, d) => s2 + d.trades_count, 0),
    winDays: days.filter((d) => d.profit > 0).length,
    lossDays: days.filter((d) => d.profit < 0).length,
    best,
    worst,
    avg: days.length ? total / days.length : 0
  };
}

function renderCalendarSummary(s) {
  const chip = (label, value, cls = 'text-slate-200') =>
    `<div class="cal-stat"><span class="cal-stat-label">${label}</span><span class="cal-stat-value ${cls}">${value}</span></div>`;
  $('calendarSummary').innerHTML = [
    chip('Trading days', s.trading),
    chip('Trades', s.trades),
    chip('Win days', s.winDays, 'text-emerald-400'),
    chip('Loss days', s.lossDays, 'text-rose-400'),
    chip('Best day', s.best ? formatUSD(s.best.profit) : '—', 'text-emerald-400'),
    chip('Worst day', s.worst ? formatUSD(s.worst.profit) : '—', 'text-rose-400'),
    chip('Avg / day', formatUSD(s.avg), calTone(s.avg))
  ].join('');
}

function calCellHtml(key, dayMap, maxAbs, todayStr) {
  const dd = dayMap[key];
  const dayNum = Number(key.slice(8));
  const isToday = key === todayStr;
  const active = dayState.open && dayState.date === key;
  if (!dd) {
    return `<div class="cal-cell cal-cell-empty ${isToday ? 'cal-today' : ''}"><span class="cal-daynum">${dayNum}</span><span class="cal-none">—</span></div>`;
  }
  const pos = dd.profit >= 0;
  const title = `${calDayLabel(key)} · ${dd.trades_count} trade${dd.trades_count === 1 ? '' : 's'} · ${dd.wins}W ${dd.losses}L · ${formatUSD(dd.profit)}`;
  return `<button type="button" class="cal-cell cal-cell-data ${pos ? 'cal-win' : 'cal-loss'} ${isToday ? 'cal-today' : ''} ${active ? 'cal-active' : ''}" data-cal-day="${key}" data-testid="calendar-day-${key}" title="${esc(title)}" style="${calHeat(dd.profit, maxAbs)}">
      <span class="cal-cell-top"><span class="cal-daynum">${dayNum}</span><span class="cal-wl">${dd.wins}W ${dd.losses}L</span></span>
      <span class="cal-cell-bot"><span class="cal-pnl">${formatUSD(dd.profit)}</span><span class="cal-meta">${dd.trades_count}t</span></span>
    </button>`;
}

function renderCalendarGrid(d, weeks, dayMap) {
  const maxAbs = Math.max(1, ...d.days.map((x) => Math.abs(x.profit)));
  const todayStr = toYMD(new Date());
  let html = '';
  weeks.forEach((w) => {
    w.cells.forEach((key) => {
      html += key ? calCellHtml(key, dayMap, maxAbs, todayStr) : '<div class="cal-cell cal-cell-pad"></div>';
    });
    const pos = w.total >= 0;
    const empty = !w.days.length;
    html += `<button type="button" class="cal-week" data-week-jump="${w.index}" data-testid="calendar-week-${w.index}" title="${w.label} · ${w.days.length} trading day(s) · ${w.trades} trades · click to list the week">
        <span class="cal-week-label">${w.label}</span>
        <span class="cal-week-pnl ${empty ? 'text-slate-600' : pos ? 'text-emerald-400' : 'text-rose-400'}">${empty ? '—' : formatUSD(w.total)}</span>
        <span class="cal-week-meta">${empty ? 'no trades' : `${w.days.length}d · ${w.trades}t`}</span>
      </button>`;
  });
  $('calendarGrid').innerHTML = `<div class="cal-grid">${html}</div>`;
}

function renderCalendarWeeks(d, weeks) {
  const maxAbs = Math.max(1, ...weeks.map((w) => Math.abs(w.total)));
  const head = `<div class="cal-wthead"><span>Week</span><span>Period</span><span class="text-center">Trading days</span><span class="text-center">Trades</span><span class="text-center">Win / loss days</span><span>Share</span><span class="text-right">Week P&amp;L</span></div>`;
  const rows = weeks.map((w) => {
    const open = calendarOpenWeek === w.index;
    const bar = Math.min(100, (Math.abs(w.total) / maxAbs) * 100);
    const chips = open
      ? `<div class="cal-wdays">${w.days.length ? w.days.map((day) => `
            <button type="button" class="cal-dchip" data-cal-day="${day.date}" data-testid="calendar-week-day-${day.date}" style="${calHeat(day.profit, maxAbs)}">
              <span class="cal-dchip-date">${calDayLabel(day.date).slice(5)}</span>
              <span class="cal-dchip-pnl ${calTone(day.profit)}">${formatUSD(day.profit)}</span>
              <span class="cal-dchip-meta">${day.trades_count}t · ${day.wins}W ${day.losses}L</span>
            </button>`).join('') : '<span class="text-[11px] text-slate-600">No trades closed this week.</span>'}</div>`
      : '';
    return `<div class="cal-wrow ${open ? 'is-open' : ''}" data-week-toggle="${w.index}" data-testid="calendar-week-summary-${w.index}">
        <div class="cal-wrow-main">
          <span class="font-display text-xs font-bold text-cyan-300">${w.label}</span>
          <span class="font-mono text-[11px] text-slate-400">${calDayLabel(w.first).slice(5)} → ${calDayLabel(w.last).slice(5)}</span>
          <span class="text-center font-mono text-xs text-slate-300">${w.days.length}</span>
          <span class="text-center font-mono text-xs text-slate-400">${w.trades}</span>
          <span class="text-center font-mono text-[11px]"><span class="text-emerald-400">${w.winDays}W</span> <span class="text-rose-400">${w.lossDays}L</span></span>
          <span class="cal-wbar-wrap"><span class="cal-wbar ${w.total >= 0 ? 'bg-emerald-400' : 'bg-rose-400'}" style="width:${bar}%"></span></span>
          <span class="text-right font-mono text-xs font-bold ${w.days.length ? calTone(w.total) : 'text-slate-600'}">${w.days.length ? formatUSD(w.total) : '—'}</span>
        </div>
        ${chips}
      </div>`;
  }).join('');
  $('calendarGrid').innerHTML = `<div class="cal-wtable">${head}${rows}</div>`;
}

function renderCalendar() {
  const d = calendarPayload;
  if (!d) return;
  const dayMap = {};
  d.days.forEach((x) => { dayMap[x.date] = x; });
  const weeks = calWeeks(d.year, d.month, dayMap);
  renderCalendarSummary(calSummary(d.days, d.month_total_pnl));

  $('calendarHead').classList.toggle('hidden', calendarMode !== 'days');
  if (calendarMode === 'days') renderCalendarGrid(d, weeks, dayMap);
  else renderCalendarWeeks(d, weeks);

  $('calendarGrid').querySelectorAll('[data-cal-day]').forEach((b) => b.addEventListener('click', () => openDayTrades(b.dataset.calDay)));
  $('calendarGrid').querySelectorAll('[data-week-toggle]').forEach((el) => el.addEventListener('click', () => {
    calendarOpenWeek = calendarOpenWeek === Number(el.dataset.weekToggle) ? null : Number(el.dataset.weekToggle);
    renderCalendar();
  }));
  $('calendarGrid').querySelectorAll('[data-week-jump]').forEach((el) => el.addEventListener('click', () => {
    calendarMode = 'weeks';
    calendarOpenWeek = Number(el.dataset.weekJump);
    setCalendarModeButtons();
    renderCalendar();
  }));
  lucide.createIcons();
}

function setCalendarModeButtons() {
  document.querySelectorAll('[data-cal-mode]').forEach((b) => b.classList.toggle('is-active', b.dataset.calMode === calendarMode));
}
function setCalendarMode(mode) {
  calendarMode = mode === 'weeks' ? 'weeks' : 'days';
  calendarOpenWeek = null;
  setCalendarModeButtons();
  renderCalendar();
}

async function fetchCalendar() {
  const year = calendarDate.getFullYear(), month = calendarDate.getMonth() + 1;
  const d = await api(`/calendar?year=${year}&month=${month}&${filterQS()}`);
  if (!d) return;
  calendarPayload = d;
  $('calendarCurrentMonth').textContent = `${CAL_MONTHS[month - 1]} ${year}`;
  const mt = $('calendarMonthTotal');
  mt.textContent = formatUSD(d.month_total_pnl);
  mt.className = `font-bold ${d.month_total_pnl >= 0 ? 'text-emerald-400' : 'text-rose-400'}`;
  renderCalendar();
}
function changeMonth(delta) { calendarDate.setMonth(calendarDate.getMonth() + delta); calendarOpenWeek = null; fetchCalendar(); }

// ─── day drill-down: every trade closed on the selected day ───
function initDayTradesModal() {
  $('dayTradesModal').addEventListener('click', (e) => { if (e.target.closest('[data-cd-close]')) closeDayTrades(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && dayState.open) closeDayTrades(); });
  document.querySelectorAll('[data-cal-mode]').forEach((b) => b.addEventListener('click', () => setCalendarMode(b.dataset.calMode)));
}

function closeDayTrades() {
  dayState = { open: false, date: null, sig: '', data: null, ea: 'all', sort: 'close' };
  document.body.classList.remove('modal-open');
  const m = $('dayTradesModal'); m.classList.add('hidden'); m.classList.remove('flex');
  $('calendarGrid').querySelectorAll('.cal-active').forEach((el) => el.classList.remove('cal-active'));
}

async function openDayTrades(date) {
  if (!date) return;
  dayState = { open: true, date, sig: filterSignature(), data: null, ea: 'all', sort: 'close' };
  $('cdTitle').textContent = `${calDayLabel(date)} · ${calWeekday(date)}`;
  $('cdSub').textContent = 'Trades closed on this day';
  $('cdStats').innerHTML = '';
  $('cdEAs').innerHTML = '';
  $('cdBody').innerHTML = '<tr><td colspan="11" class="text-center py-12 text-slate-500">Loading trades…</td></tr>';
  $('cdFooter').textContent = '—';
  const m = $('dayTradesModal'); m.classList.remove('hidden'); m.classList.add('flex');
  document.body.classList.add('modal-open');
  lucide.createIcons();
  await loadDayTrades();
}

async function loadDayTrades() {
  if (!dayState.open || !dayState.date) return;
  const d = await request(`/calendar/day?date=${encodeURIComponent(dayState.date)}&${filterQS()}`).catch((e) => {
    if (!(e instanceof AuthError)) toast(e.message, 'error');
    return null;
  });
  if (!d) return;
  dayState.data = d;
  renderDayTrades();
}

function renderDayTrades() {
  const d = dayState.data;
  if (!d) return;
  const t = d.totals || {};
  const all = d.trades || [];
  const rows = dayState.ea === 'all' ? all : all.filter((x) => String(x.magic_number) === String(dayState.ea));
  const sorted = rows.slice().sort((a, b) => {
    if (dayState.sort === 'pnl') return b.net_profit - a.net_profit;
    return calMs(a.close_time) - calMs(b.close_time);
  });

  $('cdSub').textContent = `${t.trades || 0} closed · ${(t.volume || 0).toFixed(2)} lots`;
  const stat = (label, value, cls = 'text-white', sub = '') =>
    `<div class="tm-stat"><span class="tm-stat-label">${label}</span><span class="tm-stat-value ${cls}">${value}</span>${sub ? `<span class="text-[10px] text-slate-500 font-mono">${sub}</span>` : ''}</div>`;
  $('cdStats').innerHTML = [
    stat('Day P&L', formatUSD(t.net_pnl || 0), (t.net_pnl || 0) >= 0 ? 'text-emerald-400' : 'text-rose-400'),
    stat('Closed trades', t.trades || 0, 'text-white', `${t.wins || 0}W / ${t.losses || 0}L`),
    stat('Volume', `${(t.volume || 0).toFixed(2)} lots`, 'text-cyan-300'),
    stat('Best / worst', `${formatUSD(t.best || 0)}`, 'text-slate-200', `worst ${formatUSD(t.worst || 0)}`)
  ].join('');

  $('cdEAs').innerHTML = [
    `<span class="cal-ea-label">By EA</span>`,
    `<button type="button" class="cal-ea-chip ${dayState.ea === 'all' ? 'is-active' : ''}" data-cd-ea="all" data-testid="day-trades-filter-all">All (${all.length})</button>`,
    ...(d.by_ea || []).map((e) =>
      `<button type="button" class="cal-ea-chip ${String(dayState.ea) === String(e.magic_number) ? 'is-active' : ''}" data-cd-ea="${e.magic_number}" data-testid="day-trades-filter-${e.magic_number}">
         <span class="cal-ea-dot" style="background:${esc(e.ea_color)}"></span>
         <span class="cal-ea-name">${esc(e.ea_name)}</span>
         <span class="${e.net_pnl >= 0 ? 'text-emerald-400' : 'text-rose-400'} font-mono">${formatUSD(e.net_pnl)}</span>
         <span class="cal-ea-count">(${e.trades})</span>
       </button>`)
  ].join('');
  $('cdEAs').querySelectorAll('[data-cd-ea]').forEach((b) => b.addEventListener('click', () => {
    dayState.ea = b.dataset.cdEa;
    renderDayTrades();
  }));

  const body = $('cdBody');
  if (!sorted.length) {
    body.innerHTML = '<tr><td colspan="11" class="text-center py-12 text-slate-500">No trades were closed on this day.</td></tr>';
  } else {
    body.innerHTML = sorted.map((x, i) => {
      const tag = /^\s*(s\/l|sl|t\/p|tp)\b/i.exec(String(x.comment || ''));
      const tagHtml = tag ? `<span class="cal-tag ${/^s/.test(tag[1].toLowerCase()) ? 'cal-tag-sl' : 'cal-tag-tp'}">${/^s/.test(tag[1].toLowerCase()) ? 'SL' : 'TP'}</span>` : '';
      const buy = String(x.trade_type).toUpperCase() === 'BUY';
      return `<tr class="${x.net_profit > 0 ? 'tm-row-win' : x.net_profit < 0 ? 'tm-row-loss' : ''}" data-testid="day-trades-row-${i}">
        <td class="font-mono text-[11px] text-slate-600">${i + 1}</td>
        <td class="font-mono text-[11px]">${esc(calStamp(x.open_time, x.close_time))}</td>
        <td class="font-mono text-[11px]">${esc(calClock(x.close_time))} ${tagHtml}</td>
        <td class="font-mono text-[11px] text-slate-400">${esc(calHeld(x.open_time, x.close_time))}</td>
        <td><span class="cal-ea-cell"><span class="cal-ea-dot" style="background:${esc(x.ea_color)}"></span>${esc(x.ea_name)}</span></td>
        <td class="font-mono text-[11px] text-slate-400">${esc(x.symbol)}</td>
        <td><span class="tm-tag ${buy ? 'tm-tag-buy' : 'tm-tag-sell'}">${esc(String(x.trade_type).toUpperCase())}</span></td>
        <td class="text-right font-mono text-[11px]">${Number(x.volume).toFixed(2)}</td>
        <td class="text-right font-mono text-[11px] text-slate-400">${calPrice(x.open_price)} <span class="text-slate-600">→</span> <span class="text-slate-200">${calPrice(x.close_price)}</span></td>
        ${tradeSlippageCell(x, i, 'day-trade')}
        <td class="text-right"><span class="tm-pnl ${x.net_profit > 0 ? 'tm-pnl-win' : x.net_profit < 0 ? 'tm-pnl-loss' : 'tm-pnl-flat'}">${formatUSD(x.net_profit)}</span></td>
      </tr>`;
    }).join('');
  }

  const cal = (calendarPayload && calendarPayload.days || []).find((x) => x.date === dayState.date);
  const differs = cal ? Math.abs(Number(cal.profit) - Number(t.net_pnl || 0)) : 0;
  $('cdFooter').innerHTML = dayState.ea !== 'all'
    ? `showing ${sorted.length} of ${all.length} · <span class="${calTone(t.net_pnl || 0)}">${all.length} closed today (${formatUSD(t.net_pnl || 0)})</span>`
    : `<span class="${calTone(t.net_pnl || 0)}">${all.length} closed today (${formatUSD(t.net_pnl || 0)})</span> ${!cal ? '' : differs < 0.005 ? '· matches the calendar cell' : `· calendar cell ${formatUSD(cal.profit)}`}`;
  lucide.createIcons();
}

// 6. OPEN POSITIONS
async function fetchPositions() {
  const d = await api(`/open-positions?${filterQS()}`);
  if (!d) return;
  const positions = d.positions;
  $('liveOpenBadge').textContent = `${positions.length} Active`;
  const tb = $('openPositionsTable');
  if (!positions.length) { tb.innerHTML = '<tr><td colspan="6" class="text-center py-8 text-slate-600">No active floating positions</td></tr>'; return; }
  tb.innerHTML = positions.map((p) => {
    const net = p.profit + p.swap;
    return `<tr class="hover:bg-white/5 transition-colors"><td class="p-2.5"><span class="font-semibold text-white">${esc(p.ea_name)}</span><div class="mt-0.5 flex items-center gap-1.5">${magicChip(p.magic_number)}<span class="text-[10px] text-slate-500">#${esc(p.account_number)}</span></div></td><td class="p-2.5 font-bold text-slate-200">${esc(p.symbol)}</td><td class="p-2.5"><span class="px-2 py-0.5 rounded-full text-[10px] font-bold ${p.trade_type === 'BUY' ? 'bg-cyan-500/15 text-cyan-400 border border-cyan-500/25' : 'bg-amber-500/15 text-amber-400 border border-amber-500/25'}">${esc(p.trade_type)}</span></td><td class="p-2.5 font-mono text-slate-300">${p.volume}</td><td class="p-2.5 font-mono text-slate-300">${fmtPrice(p.open_price)}</td><td class="p-2.5 text-right font-mono font-bold ${net >= 0 ? 'text-emerald-400' : 'text-rose-400'}">${formatUSD(net)}</td></tr>`;
  }).join('');
}

// 7. PENDING ORDERS
async function fetchPendingOrders() {
  const d = await api(`/pending-orders?${filterQS()}`);
  if (!d) return;
  const orders = d.orders;
  $('pendingBadge').textContent = `${orders.length} Pending`;
  const tb = $('pendingOrdersTable');
  if (!orders.length) { tb.innerHTML = '<tr><td colspan="13" class="text-center py-8 text-slate-600">No pending orders</td></tr>'; return; }
  tb.innerHTML = orders.map((o) => {
    const buy = o.order_type.startsWith('BUY');
    const dist = o.price_current ? ((o.price_open - o.price_current) / o.price_current) * 100 : 0;
    return `<tr class="hover:bg-white/5 transition-colors" data-testid="pending-order-row-${esc(o.ticket)}">
      <td class="p-2.5"><span class="font-semibold text-white">${esc(o.ea_name)}</span><div class="mt-0.5 flex items-center gap-1.5">${magicChip(o.magic_number)}<span class="text-[10px] text-slate-500">#${esc(o.account_number)}</span></div></td>
      <td class="p-2.5 font-mono text-slate-400">${esc(o.ticket)}</td>
      <td class="p-2.5 font-bold text-slate-200">${esc(o.symbol)}</td>
      <td class="p-2.5"><span class="type-pill ${buy ? 'bg-cyan-500/15 text-cyan-300 border-cyan-500/25' : 'bg-amber-500/15 text-amber-300 border-amber-500/25'}">${esc(o.order_type.replace(/_/g, ' '))}</span></td>
      <td class="p-2.5 text-right font-mono">${o.volume}</td>
      <td class="p-2.5 text-right font-mono text-white">${fmtPrice(o.price_open)}</td>
      <td class="p-2.5 text-right font-mono">${fmtPrice(o.price_current)}</td>
      <td class="p-2.5 text-right font-mono ${Math.abs(dist) < 0.1 ? 'text-amber-300' : 'text-slate-400'}">${o.price_current ? (dist >= 0 ? '+' : '') + dist.toFixed(2) + '%' : '—'}</td>
      <td class="p-2.5 text-right font-mono text-rose-300">${fmtPrice(o.sl)}</td>
      <td class="p-2.5 text-right font-mono text-emerald-300">${fmtPrice(o.tp)}</td>
      <td class="p-2.5 font-mono text-slate-400">${fmtDate(o.setup_time)}</td>
      <td class="p-2.5 font-mono text-slate-400">${o.expiration ? fmtDate(o.expiration) : 'GTC'}</td>
      <td class="p-2.5 text-slate-400 max-w-[160px] truncate" title="${esc(o.comment)}">${esc(o.comment) || '—'}</td></tr>`;
  }).join('');
}

// ═══════════════════════════════════════════════════════════════
// EA TRADES POPUP — every closed trade of one EA for the selected period
// ═══════════════════════════════════════════════════════════════
const TM_PAGE = 100;
let tmState = { open: false, ea: null, trades: [], total: 0, totals: null, loading: false, sig: '', lastLoadedAt: 0 };

const fmtDayLabel = (ymd) => {
  const d = new Date(ymd + 'T00:00:00');
  return isNaN(d.getTime()) ? ymd : d.toLocaleDateString('en-US', { day: 'numeric', month: 'short', year: 'numeric' });
};
function tmPeriodLabel() {
  if (currentFrom && currentTo) return currentFrom === currentTo ? fmtDayLabel(currentFrom) : `${fmtDayLabel(currentFrom)} → ${fmtDayLabel(currentTo)}`;
  if (currentFrom) return `From ${fmtDayLabel(currentFrom)}`;
  if (currentTo) return `Until ${fmtDayLabel(currentTo)}`;
  return 'All time';
}
const filterSignature = () => JSON.stringify([
  currentProfile, selectedAccounts.slice().sort(), selectedEAs.slice().sort(), currentFrom || '', currentTo || ''
]);
function tmQuery(ea, offset) {
  // The popup belongs to one specific EA, so only the multi-account filter is forwarded.
  const params = filterParams({ includeEA: false });
  params.set('ea', ea); params.set('limit', TM_PAGE); params.set('offset', offset);
  if (currentFrom) params.set('from', currentFrom);
  if (currentTo) params.set('to', currentTo);
  return '/ea-trades?' + params.toString();
}

function initTradesModal() {
  $('tradesModal').addEventListener('click', (e) => { if (e.target.closest('[data-tm-close]')) closeTradesModal(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && tmState.open) closeTradesModal(); });
}
function closeTradesModal() {
  tmState.open = false; tmState.ea = null; tmState.trades = [];
  document.body.classList.remove('modal-open');
  const m = $('tradesModal'); m.classList.add('hidden'); m.classList.remove('flex');
}

async function openEATrades(eaName) {
  if (!eaName) return;
  tmState = { open: true, ea: eaName, trades: [], total: 0, totals: null, loading: false, sig: filterSignature(), lastLoadedAt: 0 };
  $('tmTitle').textContent = `Trades — ${eaName}`;
  $('tmPeriodText').textContent = tmPeriodLabel();
  $('tmMeta').textContent = '';
  $('tmStats').innerHTML = '';
  $('tmBody').innerHTML = '<tr><td colspan="6" class="text-center py-12 text-slate-500">Loading trades…</td></tr>';
  $('tmMore').classList.add('hidden'); $('tmMore').classList.remove('flex');
  const m = $('tradesModal'); m.classList.remove('hidden'); m.classList.add('flex');
  document.body.classList.add('modal-open');
  lucide.createIcons();
  await loadEATrades(false);
}

async function loadEATrades(append) {
  if (!tmState.open || !tmState.ea || tmState.loading) return;
  tmState.loading = true;
  try {
    const d = await request(tmQuery(tmState.ea, append ? tmState.trades.length : 0));
    tmState.trades = append ? tmState.trades.concat(d.trades || []) : (d.trades || []);
    tmState.total = d.total || 0;
    tmState.totals = d.totals || null;
    $('tmTitle').textContent = `Trades — ${d.ea.ea_name}`;
    $('tmPeriodText').textContent = tmPeriodLabel();
    renderTradesStats(d.totals);
    renderTradesRows();
    const magics = (d.ea.magic_numbers || []).join(', ');
    $('tmMeta').textContent = `${tmState.trades.length} of ${tmState.total} trade${tmState.total === 1 ? '' : 's'}${magics ? ' • magic ' + magics : ''}`;
    tmState.lastLoadedAt = Date.now();
    renderTradesMore();
  } catch (e) {
    if (!(e instanceof AuthError)) {
      toast(e.message, 'error');
      if (!append) $('tmBody').innerHTML = `<tr><td colspan="6" class="text-center py-12 text-rose-300">${esc(e.message)}</td></tr>`;
    }
  } finally { tmState.loading = false; lucide.createIcons(); }
}

function renderTradesStats(t) {
  const s = t || { net_pnl: 0, trades: 0, wins: 0, losses: 0, win_rate: 0, volume: 0 };
  const pnlPos = Number(s.net_pnl) >= 0; const wr = Number(s.win_rate) || 0;
  $('tmStats').innerHTML = `
    <div class="tm-stat" data-testid="ea-trades-stat-net-pnl"><span class="tm-stat-label">Net P&amp;L</span><span class="tm-stat-value ${pnlPos ? 'text-emerald-400' : 'text-rose-400'}">${formatUSD(s.net_pnl)}</span></div>
    <div class="tm-stat" data-testid="ea-trades-stat-trades"><span class="tm-stat-label">Trades</span><span class="tm-stat-value text-white">${s.trades || 0}</span></div>
    <div class="tm-stat" data-testid="ea-trades-stat-wl"><span class="tm-stat-label">W / L</span><span class="tm-stat-value"><span class="text-emerald-400">${s.wins || 0}</span><span class="text-slate-500"> / </span><span class="text-rose-400">${s.losses || 0}</span></span></div>
    <div class="tm-stat" data-testid="ea-trades-stat-win-rate"><span class="tm-stat-label">Win Rate</span><span class="tm-stat-value ${wr >= 50 ? 'text-emerald-400' : 'text-rose-400'}">${wr.toFixed(1)}%</span></div>`;
}

// Slippage reported by SlippageInspector.mq5. Positive = better fill than the reference,
// negative = worse fill (the same sign convention as its chart panel).
function tradeSlippageCell(t, i, prefix = 'ea-trade') {
  const testid = `${prefix}-slippage-${i}`;
  const s = t.slippage;
  if (!s) {
    return `<td class="text-right"><span class="tm-slip tm-slip-none" data-testid="${testid}" title="Not reported yet by Slippage Inspector">—</span></td>`;
  }
  const pts = Number(s.points), cost = Number(s.cost);
  if (s.status !== 'ok' || s.points == null || s.cost == null || !Number.isFinite(pts) || !Number.isFinite(cost)) {
    return `<td class="text-right"><span class="tm-slip tm-slip-na" data-testid="${testid}" title="Slippage Inspector could not reconstruct a reliable reference price for this trade">N/A</span></td>`;
  }
  const points = Math.abs(pts) < 0.05 ? 0 : pts;
  const money = Math.abs(cost) < 0.005 ? 0 : cost;
  const tone = !points && !money ? 'flat' : (points || money) > 0 ? 'good' : 'bad';
  const pointsText = `${points > 0 ? '+' : ''}${points.toFixed(1)} pts`;
  const costText = !money ? '$0.00' : formatUSD(money);
  const title = `Whole-position slippage reported by Slippage Inspector • reference: ${s.source || 'n/a'} • positive = better fill, negative = worse fill`;
  return `<td class="text-right"><span class="tm-slip tm-slip-${tone}" data-testid="${testid}" title="${esc(title)}"><span>${pointsText}</span><span class="tm-slip-cost">${costText}</span></span></td>`;
}

function renderTradesRows() {
  const tb = $('tmBody');
  if (!tmState.trades.length) {
    tb.innerHTML = `<tr><td colspan="6" class="text-center py-12 text-slate-500">No closed trades for this EA in <span class="text-slate-300">${esc(tmPeriodLabel())}</span></td></tr>`;
    return;
  }
  tb.innerHTML = tmState.trades.map((t, i) => {
    const net = Number(t.net_profit) || 0;
    const win = net >= 0; // profit rows are green, losing rows are red
    const buy = String(t.trade_type || '').toUpperCase() === 'BUY';
    return `<tr class="${win ? 'tm-row-win' : 'tm-row-loss'}" data-result="${win ? 'win' : 'loss'}" data-testid="ea-trade-row-${i}" title="Ticket ${esc(t.ticket)} • Account ${esc(t.account_number)}${t.comment ? ' • ' + esc(t.comment) : ''}">
      <td><div class="flex items-center gap-2"><span class="font-bold text-white">${esc(t.symbol)}</span><span class="tm-tag ${buy ? 'tm-tag-buy' : 'tm-tag-sell'}">${esc(t.trade_type || '')}</span></div></td>
      <td class="font-mono text-slate-300">${(Number(t.volume) || 0).toFixed(2)}</td>
      <td class="font-mono text-slate-300">${fmtDate(t.open_time)}</td>
      <td class="font-mono text-slate-300">${fmtDate(t.close_time)}</td>
      ${tradeSlippageCell(t, i)}
      <td class="text-right"><span class="tm-pnl ${win ? 'tm-pnl-win' : 'tm-pnl-loss'}" data-testid="ea-trade-pnl-${i}">${formatUSD(net)}</span></td></tr>`;
  }).join('');
}

function renderTradesMore() {
  const box = $('tmMore');
  const left = tmState.total - tmState.trades.length;
  if (left <= 0) { box.classList.add('hidden'); box.classList.remove('flex'); box.innerHTML = ''; return; }
  box.classList.remove('hidden'); box.classList.add('flex');
  box.innerHTML = `<button type="button" id="tmMoreBtn" class="btn-ghost" data-testid="ea-trades-load-more"><i data-lucide="chevron-down" class="w-3.5 h-3.5"></i>Load ${Math.min(TM_PAGE, left)} more (${left} left)</button>`;
  $('tmMoreBtn').addEventListener('click', () => loadEATrades(true));
}

// ═══════════════════════════════════════════════════════════════
// MODALS (owner only)
// ═══════════════════════════════════════════════════════════════
function initModal() {
  $('modal').addEventListener('click', (e) => { if (e.target.closest('[data-close]')) closeModal(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModal(); });
}
function openModal(title, html) {
  $('modalTitle').textContent = title; $('modalBody').innerHTML = html;
  $('modal').classList.remove('hidden'); $('modal').classList.add('flex');
  lucide.createIcons();
  return $('modalBody');
}
function closeModal() { $('modal').classList.add('hidden'); $('modal').classList.remove('flex'); }

async function loadProfiles() {
  const d = await api('/profiles');
  if (!d) return;
  profiles = d.profiles;
  const sel = $('profileFilter');
  sel.innerHTML = '<option value="all">All Profiles</option>' + profiles.map((p) => `<option value="${p.id}">${esc(p.name)} (${p.accounts.length})</option>`).join('');
  if (currentProfile !== 'all' && !profiles.some((p) => String(p.id) === String(currentProfile))) { currentProfile = 'all'; localStorage.setItem(PROFILE_KEY, 'all'); }
  sel.value = currentProfile;
}

// ─── EA NAMES ───
async function openEANames(focusMagic) {
  let d;
  try { d = await request('/ea-names'); } catch (e) { if (!(e instanceof AuthError)) toast(e.message, 'error'); return; }
  const names = [...new Set(d.names.filter((n) => !n.is_default).map((n) => n.ea_name))];
  const total = d.names.length;
  $('eaNameOptions').innerHTML = names.map((n) => `<option value="${esc(n)}"></option>`).join('');
  const rows = d.names.map((n) => `
    <form class="ea-row flex flex-wrap items-center gap-2 p-2.5 rounded-xl border border-white/5 bg-slate-900/40 ${n.magic_number === focusMagic ? 'row-focus' : ''}" data-magic="${n.magic_number}" data-testid="ea-name-row-${n.magic_number}">
      <span class="font-mono text-xs text-slate-400 w-24 shrink-0">#${n.magic_number}</span>
      <input name="name" class="field flex-1 min-w-[160px] h-9" list="eaNameOptions" placeholder="EA #${n.magic_number}" value="${n.is_default ? '' : esc(n.ea_name)}" data-testid="ea-name-input-${n.magic_number}" />
      <input name="color" type="color" value="${esc(n.color)}" class="h-9 w-10 rounded-lg bg-transparent border border-white/10 cursor-pointer" title="EA colour" data-testid="ea-color-input-${n.magic_number}" />
      <button class="btn-ghost" type="submit" data-testid="ea-name-save-${n.magic_number}"><i data-lucide="check" class="w-3.5 h-3.5"></i>Save</button>
    </form>`).join('');
  const body = openModal('Name your EAs', `
    <p class="text-xs text-slate-400 mb-4">Set a name for each magic number. <span class="text-cyan-300">Give several magic numbers the exact same name to merge them into one EA</span> — their trades, P&amp;L and positions are combined everywhere. Leave empty to reset to the magic number.</p>
    <div class="ea-name-tools" data-testid="ea-name-search-tools">
      <div class="flex items-center gap-2">
        <div class="relative flex-1 min-w-0">
          <i data-lucide="search" class="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"></i>
          <input id="eaNameSearch" class="field ea-name-search w-full" type="search" inputmode="search" autocomplete="off" spellcheck="false" placeholder="Search magic number or current name…" aria-label="Search magic numbers by number or current EA name" data-testid="ea-name-search-input" />
        </div>
        <button type="button" id="eaNameSearchClear" class="btn-ghost shrink-0" style="display:none" title="Clear search" data-testid="ea-name-search-clear"><i data-lucide="x" class="w-3.5 h-3.5"></i>Clear</button>
      </div>
      <div id="eaNameSearchMeta" class="text-[11px] text-slate-500 mt-1.5" role="status" aria-live="polite" data-testid="ea-name-search-meta">${total} magic number${total === 1 ? '' : 's'}</div>
    </div>
    <div id="eaNameList" class="space-y-2">${rows || '<p class="text-sm text-slate-500">No magic numbers seen yet.</p>'}</div>
    <p id="eaNameSearchEmpty" class="text-center text-sm text-slate-500 py-6" style="display:none" role="status" data-testid="ea-name-search-empty"></p>`);
  const search = body.querySelector('#eaNameSearch');
  const clear = body.querySelector('#eaNameSearchClear');
  const meta = body.querySelector('#eaNameSearchMeta');
  const empty = body.querySelector('#eaNameSearchEmpty');
  const forms = [...body.querySelectorAll('form.ea-row')];
  const applySearch = () => {
    const raw = search.value.trim();
    const query = raw.toLowerCase().replace(/^#+/, '');
    let visible = 0;
    forms.forEach((f) => {
      const magic = String(f.dataset.magic || '').toLowerCase();
      const current = String(f.querySelector('input[name=name]').value || '').toLowerCase();
      const match = !query || magic.includes(query) || current.includes(query);
      f.style.display = match ? '' : 'none';
      if (match) visible++;
    });
    clear.style.display = raw ? 'inline-flex' : 'none';
    meta.textContent = raw
      ? `${visible} of ${total} magic number${total === 1 ? '' : 's'} shown`
      : `${total} magic number${total === 1 ? '' : 's'}`;
    empty.style.display = raw && visible === 0 && total > 0 ? 'block' : 'none';
    if (raw && visible === 0 && total > 0) empty.textContent = `No magic numbers match “${raw}”. Try part of the number or current EA name.`;
  };
  search.addEventListener('input', applySearch);
  search.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    const first = forms.find((f) => f.style.display !== 'none');
    if (!first) return;
    e.preventDefault();
    const input = first.querySelector('input[name=name]');
    input.focus();
    input.select();
  });
  clear.addEventListener('click', () => { search.value = ''; applySearch(); search.focus(); });
  forms.forEach((f) => f.querySelector('input[name=name]').addEventListener('input', () => { if (search.value.trim()) applySearch(); }));
  if (focusMagic) search.value = String(focusMagic);
  applySearch();
  body.querySelectorAll('form.ea-row').forEach((f) => f.addEventListener('submit', async (e) => {
    e.preventDefault();
    const magic = f.dataset.magic;
    try {
      const r = await request(`/ea-names/${magic}`, { method: 'PUT', body: { ea_name: f.name.value, color: f.color.value } });
      f.name.value = r.ea_name === `EA #${magic}` ? '' : r.ea_name;
      toast(`Magic #${magic} → ${r.ea_name}`);
      if (search.value.trim()) applySearch();
      refreshDashboard();
    } catch (err) { if (!(err instanceof AuthError)) toast(err.message, 'error'); }
  }));
  const focused = body.querySelector('.row-focus');
  if (focused) { focused.scrollIntoView({ block: 'center' }); focused.querySelector('input[name=name]').focus(); }
  else if (total > 0) search.focus();
}

// ─── PROFILES ───
async function openProfiles() {
  let known;
  try { [known] = await Promise.all([request('/known-accounts'), loadProfiles()]); } catch (e) { if (!(e instanceof AuthError)) toast(e.message, 'error'); return; }
  const accs = known.accounts;
  const accLabel = (a) => `#${esc(a.account_number)}${a.account_name ? ' • ' + esc(a.account_name) : ''}${a.broker ? ' <span class="text-slate-500">(' + esc(a.broker) + ')</span>' : ''}`;
  const card = (p) => `
    <form class="profile-card p-4 rounded-xl border border-white/5 bg-slate-900/40 space-y-3" data-id="${p.id}" data-testid="profile-card-${p.id}">
      <div class="flex items-center gap-2"><input name="pname" class="field flex-1 h-9" value="${esc(p.name)}" data-testid="profile-name-input-${p.id}" />
        <button type="submit" class="btn-ghost" data-testid="profile-save-${p.id}"><i data-lucide="check" class="w-3.5 h-3.5"></i>Save</button>
        <button type="button" class="btn-ghost btn-danger" data-del="${p.id}" data-testid="profile-delete-${p.id}"><i data-lucide="trash-2" class="w-3.5 h-3.5"></i></button></div>
      <div class="grid sm:grid-cols-2 gap-1.5">${accs.map((a) => `
        <label class="flex items-center gap-2 text-xs text-slate-300 px-2 py-1.5 rounded-lg hover:bg-white/5 cursor-pointer">
          <input type="checkbox" value="${esc(a.account_number)}" ${p.accounts.includes(String(a.account_number)) ? 'checked' : ''} class="accent-cyan-400" data-testid="profile-${p.id}-account-${esc(a.account_number)}" />
          <span class="w-1.5 h-1.5 rounded-full ${a.online ? 'bg-emerald-400' : 'bg-slate-600'}"></span>${accLabel(a)}</label>`).join('') || '<p class="text-xs text-slate-500">No accounts have connected yet.</p>'}</div>
    </form>`;
  const body = openModal('Profiles', `
    <p class="text-xs text-slate-400 mb-4">Group your MT5 accounts into profiles (e.g. <em>Main</em> for your 5 live accounts, <em>Testing</em> for the test account). Switch profiles from the header. Share links are always locked to a single profile.</p>
    <form id="newProfileForm" class="flex gap-2 mb-5"><input id="newProfileName" class="field flex-1" placeholder="New profile name" data-testid="new-profile-name-input" /><button class="btn-primary" type="submit" data-testid="create-profile-button"><i data-lucide="plus" class="w-4 h-4"></i>Create</button></form>
    <div class="space-y-3">${profiles.map(card).join('') || '<p class="text-sm text-slate-500">No profiles yet.</p>'}</div>`);

  body.querySelector('#newProfileForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try { await request('/profiles', { method: 'POST', body: { name: $('newProfileName').value } }); toast('Profile created'); openProfiles(); }
    catch (err) { if (!(err instanceof AuthError)) toast(err.message, 'error'); }
  });
  body.querySelectorAll('form.profile-card').forEach((f) => {
    f.addEventListener('submit', async (e) => {
      e.preventDefault();
      const accounts = [...f.querySelectorAll('input[type=checkbox]:checked')].map((c) => c.value);
      try { await request(`/profiles/${f.dataset.id}`, { method: 'PUT', body: { name: f.pname.value, accounts } }); toast('Profile saved'); await loadProfiles(); refreshDashboard(); }
      catch (err) { if (!(err instanceof AuthError)) toast(err.message, 'error'); }
    });
    f.querySelector('[data-del]').addEventListener('click', async () => {
      if (!confirm('Delete this profile? All its share links will stop working.')) return;
      try { await request(`/profiles/${f.dataset.id}`, { method: 'DELETE' }); toast('Profile deleted'); await loadProfiles(); openProfiles(); refreshDashboard(); }
      catch (err) { if (!(err instanceof AuthError)) toast(err.message, 'error'); }
    });
  });
}

// ─── SHARE LINKS ───
const shareUrl = (token) => `${location.origin}/?share=${encodeURIComponent(token)}`;
async function copyText(text) {
  try { await navigator.clipboard.writeText(text); }
  catch (e) { const t = document.createElement('textarea'); t.value = text; document.body.appendChild(t); t.select(); document.execCommand('copy'); t.remove(); }
  toast('Link copied to clipboard');
}

async function openShare() {
  let shares;
  try { [shares] = await Promise.all([request('/shares'), loadProfiles()]); } catch (e) { if (!(e instanceof AuthError)) toast(e.message, 'error'); return; }
  const preselect = currentProfile !== 'all' ? String(currentProfile) : '';
  const body = openModal('Share a profile', `
    ${profiles.length ? `
    <form id="shareForm" class="space-y-4">
      <div><label class="kpi-label block mb-1.5">Profile to share</label>
        <select id="shareProfile" class="field w-full" data-testid="share-profile-select">${profiles.map((p) => `<option value="${p.id}" ${String(p.id) === preselect ? 'selected' : ''}>${esc(p.name)} (${p.accounts.length} account${p.accounts.length === 1 ? '' : 's'})</option>`).join('')}</select></div>
      <div><label class="kpi-label block mb-1.5">Data visible to your friend</label>
        <div class="grid sm:grid-cols-2 gap-2">
          <label class="flex items-center gap-2 p-3 rounded-xl border border-white/10 bg-slate-900/40 cursor-pointer text-sm"><input type="radio" name="scope" value="all" checked class="accent-cyan-400" data-testid="share-scope-all" />All past data</label>
          <label class="flex items-center gap-2 p-3 rounded-xl border border-white/10 bg-slate-900/40 cursor-pointer text-sm"><input type="radio" name="scope" value="from" class="accent-cyan-400" data-testid="share-scope-from" />Only from a date</label>
        </div>
        <input type="date" id="shareFrom" class="field w-full mt-2 hidden" value="${toYMD(new Date())}" data-testid="share-from-date" /></div>
      <div><label class="kpi-label block mb-1.5">Label (optional)</label><input id="shareLabel" class="field w-full" placeholder="e.g. For Rahul" data-testid="share-label-input" /></div>
      <button class="btn-primary w-full" type="submit" data-testid="generate-share-link-button"><i data-lucide="link" class="w-4 h-4"></i>Generate share link</button>
    </form>
    <div id="shareResult" class="hidden mt-4 p-3 rounded-xl border border-cyan-400/30 bg-cyan-400/5">
      <div class="kpi-label mb-1.5 text-cyan-300">Your read-only link</div>
      <div class="flex gap-2"><input id="shareLinkOutput" readonly class="field flex-1 font-mono text-xs" data-testid="share-link-output" /><button class="btn-primary" id="copyNewLink" type="button" data-testid="copy-share-link-button"><i data-lucide="copy" class="w-4 h-4"></i>Copy</button></div>
      <p class="text-[11px] text-slate-400 mt-2">Your friend only sees this profile's accounts${'<span id="shareResultDate"></span>'}. Removing the token from the URL shows the passcode lock screen.</p>
    </div>` : '<p class="text-sm text-slate-400">Create a profile first (Profiles button in the header), then share it.</p>'}
    <div class="mt-6 pt-5 border-t border-white/5" id="shareList">${shareListHtml(shares.shares)}</div>`);

  const form = body.querySelector('#shareForm');
  if (form) {
    form.querySelectorAll('input[name=scope]').forEach((r) => r.addEventListener('change', () => $('shareFrom').classList.toggle('hidden', form.scope.value !== 'from')));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const from = form.scope.value === 'from' ? $('shareFrom').value : null;
      if (form.scope.value === 'from' && !from) return toast('Pick a start date', 'error');
      try {
        const r = await request('/shares', { method: 'POST', body: { profile_id: Number($('shareProfile').value), from_date: from, label: $('shareLabel').value } });
        const url = shareUrl(r.share.token);
        $('shareResult').classList.remove('hidden'); $('shareLinkOutput').value = url;
        $('shareResultDate').textContent = from ? `, starting ${from}` : ', including all past data';
        $('copyNewLink').onclick = () => copyText(url);
        copyText(url);
        reloadShareList();
      } catch (err) { if (!(err instanceof AuthError)) toast(err.message, 'error'); }
    });
  }
  bindShareList(body);
}

function shareListHtml(list) {
  const rows = list.map((s) => `
    <div class="flex flex-wrap items-center gap-2 p-3 rounded-xl border border-white/5 bg-slate-900/40" data-testid="share-row-${s.id}">
      <div class="flex-1 min-w-[180px]"><div class="text-sm font-semibold text-white">${esc(s.profile_name)}${s.label ? ` <span class="text-slate-400 font-normal">• ${esc(s.label)}</span>` : ''}</div>
        <div class="text-[11px] text-slate-500">${s.from_date ? 'Data from ' + esc(s.from_date) : 'All past data'} • created ${esc(String(s.created_at).slice(0, 10))}${s.last_accessed ? ' • last opened ' + esc(String(s.last_accessed).slice(0, 16)) : ' • never opened'}</div></div>
      <button class="btn-ghost" data-copy="${esc(s.token)}" data-testid="share-copy-${s.id}"><i data-lucide="copy" class="w-3.5 h-3.5"></i>Copy</button>
      <button class="btn-ghost btn-danger" data-revoke="${s.id}" data-testid="share-revoke-${s.id}"><i data-lucide="ban" class="w-3.5 h-3.5"></i>Revoke</button>
    </div>`).join('');
  return `<div class="flex items-center justify-between mb-3"><h4 class="font-display font-bold text-white text-sm">Active share links (${list.length})</h4>
      ${list.length ? '<button class="btn-ghost btn-danger" id="revokeAll" data-testid="revoke-all-shares-button"><i data-lucide="shield-off" class="w-3.5 h-3.5"></i>Revoke all</button>' : ''}</div>
    <div class="space-y-2">${rows || '<p class="text-xs text-slate-500">No active links.</p>'}</div>`;
}

async function reloadShareList() {
  const d = await api('/shares');
  const box = $('shareList');
  if (!d || !box) return;
  box.innerHTML = shareListHtml(d.shares);
  lucide.createIcons();
  bindShareList(box);
}

function bindShareList(body) {
  body.querySelectorAll('[data-copy]').forEach((b) => b.addEventListener('click', () => copyText(shareUrl(b.dataset.copy))));
  body.querySelectorAll('[data-revoke]').forEach((b) => b.addEventListener('click', async () => {
    if (!confirm('Revoke this link? Anyone using it will lose access immediately.')) return;
    try { await request(`/shares/${b.dataset.revoke}`, { method: 'DELETE' }); toast('Link revoked'); reloadShareList(); }
    catch (err) { if (!(err instanceof AuthError)) toast(err.message, 'error'); }
  }));
  const all = body.querySelector('#revokeAll');
  if (all) all.addEventListener('click', async () => {
    if (!confirm('Revoke ALL active share links?')) return;
    try { const r = await request('/shares/revoke-all', { method: 'POST', body: {} }); toast(`${r.revoked} link(s) revoked`); reloadShareList(); }
    catch (err) { if (!(err instanceof AuthError)) toast(err.message, 'error'); }
  });
}
