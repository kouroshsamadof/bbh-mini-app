/* عزیزم — Mini App (bubbly redesign). Talks to the real bot API (js/config.js).
   league.js loads after this file and uses: MEMBERS, ME_ID, SIGNED_IN, authHeaders, tg, API_BASE,
   isAdmin, showToast, haptic, escapeHtml, toFa, avatarHtml, showScreen. */
'use strict';

/* ---------------------------------------------------------- basics */
const tg = window.Telegram?.WebApp || null;
const API_BASE = (window.BBH_API_BASE || '').replace(/\/+$/, '');
/* Two ways in: Telegram's initData inside the bot, or a session token from signing in with
   the bot on the home-screen app (see loginSheet and bot/web_auth.py). */
const TG_AUTH = !!(tg && tg.initData);
const BOT_NAME = String(window.BBH_BOT_USERNAME || 'azizmstrikebot').replace(/^@/, '');
const SESSION_KEY = 'azizam-session', PENDING_KEY = 'azizam-pending-login';
const STANDALONE = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const readStore = key => { try { return JSON.parse(localStorage.getItem(key) || 'null'); } catch (_) { return null; } };
const writeStore = (key, value) => { try { value == null ? localStorage.removeItem(key) : localStorage.setItem(key, JSON.stringify(value)); } catch (_) { /* private mode */ } };
const appSession = TG_AUTH ? null : (s => (s && typeof s.token === 'string' && s.user?.id ? s : null))(readStore(SESSION_KEY));
const tgUser = TG_AUTH ? (tg.initDataUnsafe?.user || null) : (appSession?.user || null);
const SIGNED_IN = !!(API_BASE && (TG_AUTH || appSession));
const ME_ID = SIGNED_IN ? (tgUser?.id || null) : null;
const authHeaders = () => TG_AUTH ? { 'X-Init-Data': tg.initData } : appSession ? { Authorization: 'Bearer ' + appSession.token } : {};
const MEMBERS = [];
let isAdmin = false;
let canCreateCase = false;

const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const i = name => (window.AZ_ICONS || {})[name] || '';
const toFa = v => String(v).replace(/\d/g, d => '۰۱۲۳۴۵۶۷۸۹'[d]);
const escapeHtml = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const e = escapeHtml;
const signed = v => '\u2066' + (v > 0 ? '+' : v < 0 ? '−' : '') + toFa(Math.abs(v)) + '\u2069';
const fmtDate = iso => { try { return new Date(iso).toLocaleDateString('fa-IR', { day: 'numeric', month: 'long' }); } catch (_) { return ''; } };
const fmtDateTime = iso => { try { return new Date(iso).toLocaleString('fa-IR', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }); } catch (_) { return ''; } };
const haptic = kind => {
  try { if (TG_AUTH) tg.HapticFeedback?.impactOccurred?.(kind || 'light'); else if (kind === 'medium' || kind === 'heavy') navigator.vibrate?.(12); } catch (_) { /* ok */ }
};
const reduceMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/* Same maths as bot/scoring.py: 5 pluses erase a strike, then 3 erase a warning. */
function summarize(m) {
  const warns = m?.warn || 0, strikes = m?.strike || 0, plus = m?.plus || 0;
  const strikesErased = Math.min(strikes, Math.floor(plus / 5));
  const left = plus - strikesErased * 5;
  const warnsErased = Math.min(warns, Math.floor(left / 3));
  return { strikesLeft: strikes - strikesErased, warnsLeft: warns - warnsErased, final: m?.final ?? 0, plus, warns, strikes };
}

const state = {
  mode: 'loading',        // live | snapshot | expired | offline | loading
  me: null,
  cases: [], history: [], news: [], ratings: { averages: {}, myRatings: {} },
  plus: { feed: [], givenToday: 0, dailyLimit: 1, sameTargetDays: 7 },
  screen: 'home', caseView: 'open', serverOffset: 0,
};

/* ---------------------------------------------------------- avatars */
/* Every person has one colour, used for their avatar everywhere and in the جق‌شمار calendar.
   Assigned in member order (by id) from 8 distinct colours, so in a crew of up to 8 nobody shares. */
const PERSON_COLORS = ['#a66bd3', '#1cb0f6', '#58cc02', '#ff9600', '#ff86d0', '#2ec5b6', '#e6b422', '#ff4b4b'];
function personColor(id) {
  const ids = MEMBERS.map(m => Number(m.id)).sort((a, b) => a - b);
  const k = ids.indexOf(Number(id));
  return PERSON_COLORS[(k >= 0 ? k : Math.abs(Number(id) || 0)) % PERSON_COLORS.length];
}
const initial = name => [...(name || '؟').trim()][0] || '؟';
/* Profile photos: fetched once per version (they need the auth header), kept as blob URLs, and put
   on every avatar of that person. Until it arrives the coloured initial shows. */
const photoUrls = {};          // "id:version" -> blob URL
const photoLoading = new Set();
function avatarHtml(name, id, size = 44, extra = '') {
  const v = memberById(id)?.photo, key = v ? `${Number(id)}:${v}` : '';
  const url = key && photoUrls[key];
  const style = ` style="--a:${personColor(id)};${size ? `--s:${size}px;` : ''}${url ? `background-image:url(${url});` : ''}"`;
  return `<span class="avatar ${extra} ${url ? 'has-photo' : ''}"${style} ${key && !url ? `data-photo="${key}"` : ''} aria-hidden="true">${e(initial(name))}</span>`;
}
async function loadAvatarPhotos(root = document) {
  for (const el of root.querySelectorAll('.avatar[data-photo]')) {
    const key = el.dataset.photo;
    if (photoUrls[key]) { showPhoto(key); continue; }
    if (photoLoading.has(key)) continue;
    photoLoading.add(key);
    const [id, v] = key.split(':');
    try {
      const res = await fetch(`${API_BASE}/api/avatar/${id}?v=${v}`, { headers: authHeaders() });
      if (res.ok) { photoUrls[key] = URL.createObjectURL(await res.blob()); showPhoto(key); }
    } catch (_) { /* the initial stays */ }
    photoLoading.delete(key);
  }
}
function showPhoto(key) {
  document.querySelectorAll(`.avatar[data-photo="${key}"]`).forEach(el => {
    el.style.backgroundImage = `url(${photoUrls[key]})`;
    el.classList.add('has-photo');
    el.removeAttribute('data-photo');
  });
}
// avatars are drawn by many screens (league, fap, cards…): pick up new ones wherever they appear
new MutationObserver(() => { if (document.querySelector('.avatar[data-photo]')) loadAvatarPhotos(); if (document.querySelector('.seg[data-seg]')) animateSegs(); })
  .observe(document.documentElement, { childList: true, subtree: true });
const memberById = id => MEMBERS.find(m => m.id === Number(id)) || null;
const nameOf = (id, fallback) => memberById(id)?.name || fallback || 'عضو پیشین';
const sortedByFinal = () => [...MEMBERS].sort((a, b) => (b.final - a.final) || a.name.localeCompare(b.name, 'fa'));
const rankOf = id => sortedByFinal().findIndex(m => m.id === id) + 1;

/* ---------------------------------------------------------- toast & confetti */
let toastTimer;
function showToast(text, mood = 'ok') {
  const el = $('#toast');
  el.dataset.mood = mood;
  el.innerHTML = `<i class="toast-icon">${i(mood === 'bad' ? 'x' : mood === 'warn' ? 'clock-3' : 'check')}</i><span>${e(text)}</span>`;
  el.classList.remove('show'); void el.offsetWidth; el.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove('show'), 3200);
}
function burst(el, colors) {
  if (reduceMotion()) return;
  const r = el ? el.getBoundingClientRect() : { left: innerWidth / 2 - 20, top: innerHeight * 0.42, width: 40, height: 40 };
  const cx = r.left + r.width / 2, cy = r.top + r.height / 2, shapes = ['dot', 'sq', 'star', 'bar'];
  for (let k = 0; k < 26; k++) {
    const s = document.createElement('span');
    s.className = 'burst ' + shapes[k % 4]; s.style.background = colors[k % colors.length];
    s.style.left = cx + 'px'; s.style.top = cy + 'px'; document.body.appendChild(s);
    const ang = (-90 + (Math.random() * 180 - 90)) * Math.PI / 180, dist = 70 + Math.random() * 120;
    const dx = Math.cos(ang) * dist, dy = Math.sin(ang) * dist, rot = Math.random() * 540 - 270;
    s.animate([
      { transform: 'translate(-50%,-50%) scale(.2)', opacity: 1 },
      { transform: `translate(calc(-50% + ${dx}px),calc(-50% + ${dy}px)) scale(1) rotate(${rot * .6}deg)`, opacity: 1, offset: .45 },
      { transform: `translate(calc(-50% + ${dx * 1.2}px),calc(-50% + ${dy + 140}px)) scale(.7) rotate(${rot}deg)`, opacity: 0 },
    ], { duration: 900 + Math.random() * 500, easing: 'cubic-bezier(.2,.8,.3,1)' }).finished.then(() => s.remove());
  }
}

/* ---------------------------------------------------------- API */
async function api(path, opts = {}) {
  if (!SIGNED_IN) return { status: 0, body: null };
  try {
    const res = await fetch(API_BASE + path, {
      ...opts,
      headers: { ...authHeaders(), ...(opts.body ? { 'Content-Type': 'application/json' } : {}), ...(opts.headers || {}) },
    });
    let body = null;
    if ((res.headers.get('Content-Type') || '').startsWith('application/json')) body = await res.json();
    if (res.status === 401) markExpired();
    return { status: res.status, body };
  } catch (_) {
    return { status: 0, body: null };
  }
}
const post = (path, payload) => api(path, { method: 'POST', body: JSON.stringify(payload || {}) });

function markExpired() {
  if (appSession) writeStore(SESSION_KEY, null);   // revoked or expired: sign in again
  state.mode = 'expired';
  renderStatus();
}

const ERRORS = {
  'open vote already exists': 'برای این عضو پرونده‌ی باز وجود دارد.',
  'case already appealed': 'این پرونده قبلاً تجدیدنظر شده.',
  'no strike to remove': 'استرایکی برای پاک کردن نمانده.',
  'only a case that gave a strike can be appealed': 'فقط پرونده‌ای که استرایک داده تجدیدنظر دارد.',
  'invalid duration': 'زمان رأی‌گیری نامعتبر است.',
  'cannot create a case about yourself': 'نمی‌توانی برای خودت پرونده باز کنی.',
  'cannot vote on own vote': 'پرونده درباره‌ی توست؛ نمی‌توانی رأی بدهی.',
  'voting has ended': 'زمان رأی‌گیری تمام شده.',
  'register before creating a case': 'اول در برادری ثبت‌نام کن.',
  'register before voting': 'اول در برادری ثبت‌نام کن.',
  'register before giving a plus': 'اول در برادری ثبت‌نام کن.',
  'you already gave a plus today': 'امتیاز مثبت امروزت را داده‌ای؛ فردا دوباره.',
  'you gave this member a plus in the last 7 days': 'این هفته به همین عضو امتیاز داده‌ای.',
  'you cannot give yourself a plus': 'به خودت نمی‌شود امتیاز داد!',
  'reason must be 2..300 characters': 'دلیل را بنویس (حداقل ۲ نویسه).',
  'only master admin': 'فقط ادمین اصلی.',
  'no strike to remove': 'استرایکی برای حذف نیست.',
};
const errText = (body, status) => ERRORS[body?.error] || (status === 0 ? 'اتصال برقرار نشد — دوباره تلاش کن.' : 'انجام نشد — دوباره تلاش کن.');

/* ---------------------------------------------------------- loading */
async function loadAll() {
  if (!SIGNED_IN) return loadSnapshot();
  const [me, st, sv, nw, rt, pf] = await Promise.all([
    api('/api/me'), api('/api/state'), api('/api/strike-votes'), api('/api/news'), api('/api/stat-ratings'), api('/api/plus-feed'),
  ]);
  if (state.mode === 'expired') return;
  if (st.status !== 200 || !Array.isArray(st.body?.members)) {
    state.mode = 'offline';
    if (!MEMBERS.length) await loadSnapshot(true);
    return;
  }
  state.mode = 'live';
  if (me.body) { isAdmin = !!me.body.isAdmin; canCreateCase = !!me.body.canCreateCase; }
  MEMBERS.length = 0;
  MEMBERS.push(...st.body.members);
  state.me = memberById(ME_ID);
  if (sv.body) {
    state.cases = sv.body.votes || [];
    state.history = sv.body.history || [];
    if (sv.body.serverTime) state.serverOffset = new Date(sv.body.serverTime) - Date.now();
  }
  if (Array.isArray(nw.body?.news)) state.news = nw.body.news;
  if (rt.body) state.ratings = { averages: rt.body.averages || {}, myRatings: rt.body.myRatings || {} };
  if (pf.body) state.plus = pf.body;
}

async function loadSnapshot(keepMode) {
  try {
    const snap = await fetch('js/snapshot.json', { cache: 'no-store' }).then(r => r.ok ? r.json() : null);
    if (snap && Array.isArray(snap.members)) { MEMBERS.length = 0; MEMBERS.push(...snap.members); }
  } catch (_) { /* nothing */ }
  if (!keepMode) state.mode = 'snapshot';
}

async function refresh() {
  await loadAll();
  render();
  if (window.loadLeague) { await window.loadLeague(); if (state.screen === 'league') { window.renderLeague?.(); window.loadLeagueFeed?.(); } else window.renderHomeLeague?.(); }
  // the fap tab's live state also drives the red dot on its tab and the banner on home
  if (window.loadFap) { const changed = await window.loadFap(); if (changed && state.screen === 'fap') window.renderFap?.(); else if (changed && state.screen === 'cards') window.renderCards?.(); else if (changed && (state.screen === 'home' || state.screen === 'news')) render(); }
}

function renderStatus() {
  const bar = $('#statusBar');
  const text = {
    snapshot: 'برای دیدن اطلاعات زنده و رأی دادن، با تلگرام وارد شو.',
    offline: 'اتصال به سرور ربات برقرار نشد — اطلاعات ممکن است قدیمی باشد.',
    expired: TG_AUTH ? 'نشست تلگرام منقضی شده — پنل را ببند و دوباره از ربات باز کن.' : 'ورودت منقضی شده — دوباره با تلگرام وارد شو.',
  }[state.mode];
  const canLogin = !TG_AUTH && (state.mode === 'snapshot' || state.mode === 'expired');
  bar.hidden = !text;
  if (text) bar.innerHTML = `${i(state.mode === 'offline' ? 'wifi-off' : 'circle-alert')}<span>${text}</span>${state.mode === 'offline' ? `<button class="link-btn" data-action="retry">${i('refresh-cw')}دوباره</button>` : ''}${canLogin ? `<button class="link-btn" data-action="login">${i('send')}ورود</button>` : ''}`;
}

/* ---------------------------------------------------------- navigation */
const TITLES = { home: 'خانه', cases: 'پرونده‌ها', league: 'لیگ', fap: 'جق‌شمار', me: 'من', rankings: 'رتبه‌بندی', news: 'خبرها', cards: 'کلکسیون کارت‌ها' };
const TABS = ['home', 'cases', 'league', 'fap', 'me'];
const PARENT = { rankings: 'home', news: 'home', cards: 'fap' };   // pushed pages, opened from home
const scrollMemory = {};
let pendingScreen = null, sheetPopping = false;   // sheetPopping: a back() for the sheet is already on its way
function popSheetEntry() { if (!sheetPopping) { sheetPopping = true; history.back(); } }

/* History mirrors the app: home is the root entry, any other screen sits one entry above it,
   and an open sheet adds one more. So the phone's back gesture (and Telegram's back button)
   closes the sheet, then returns home, then leaves the app, like a native app. */
function showScreen(name, opts = {}) {
  const next = TITLES[name] ? name : 'home', prev = state.screen;
  if (next === prev && !opts.fromHistory) {
    if (sheet().open) { closeSheet(); render(); return; }
    window.scrollTo({ top: 0, behavior: reduceMotion() ? 'auto' : 'smooth' });   // re-tap a tab: back to top
    return;
  }
  if (!opts.fromHistory) {
    if (history.state?.sheet) { pendingScreen = next; popSheetEntry(); return; }   // popstate closes the sheet, then comes back here
    // a page opened from a tab other than home (cards, from جق‌شمار) sits one entry above that tab;
    // leaving it for anywhere else first steps back onto the tab
    if (history.state?.child && next !== PARENT[prev]) { pendingScreen = next; history.back(); return; }
    if (PARENT[next] && PARENT[next] !== 'home' && PARENT[next] === prev) { history.pushState({ screen: next, child: 1 }, ''); }
    else {
    const atRoot = (history.state?.screen || 'home') === 'home';
    if (next === 'home') { if (!atRoot) { history.back(); return; } }
    else if (atRoot) history.pushState({ screen: next }, '');
    else history.replaceState({ screen: next }, '');
    }
  }
  scrollMemory[prev] = window.scrollY;
  state.screen = next;
  render();
  window.scrollTo({ top: PARENT[next] ? 0 : (scrollMemory[next] || 0), behavior: 'instant' });
  enterScreen(screenDirection(prev, next));
  syncBackButton();
  if (state.screen === 'league' && window.onLeagueShow) window.onLeagueShow();
  if (state.screen === 'fap' && window.onFapShow) window.onFapShow();
  if (state.screen === 'cards' && window.onCardsShow) window.onCardsShow();
}

function screenDirection(prev, next) {
  if (PARENT[next] === prev) return 'push';
  if (PARENT[prev] === next) return 'pop';
  return TABS.indexOf(PARENT[next] || next) > TABS.indexOf(PARENT[prev] || prev) ? 'tab-next' : 'tab-prev';
}

/* Enter-only motion: the old screen goes instantly, the new one settles in. In RTL "forward"
   arrives from the left. Pushed pages travel further than tab switches. */
function enterScreen(dir) {
  const el = $('#content');
  if (reduceMotion()) { el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 160, easing: 'ease' }); return; }
  const push = dir === 'push' || dir === 'pop';
  const dx = (push ? 32 : 14) * (dir === 'push' || dir === 'tab-next' ? -1 : 1);
  el.animate([{ opacity: 0, transform: `translateX(${dx}px)` }, { opacity: 1, transform: 'none' }],
    { duration: push ? 300 : 230, easing: 'cubic-bezier(.23,1,.32,1)' });
}

function syncBackButton() {
  if (!TG_AUTH) return;
  try { (sheet().open || (history.state?.screen || 'home') !== 'home') ? tg.BackButton.show() : tg.BackButton.hide(); } catch (_) { /* older clients */ }
  // While a sheet is open, a downward drag is for the sheet, not for minimising the Mini App.
  try { sheet().open ? tg.disableVerticalSwipes?.() : tg.enableVerticalSwipes?.(); } catch (_) { /* Bot API < 7.7 */ }
}

addEventListener('popstate', ev => {
  sheetPopping = false;
  const st = ev.state || {};
  if (sheet().open && !st.sheet) closeSheet({ fromHistory: true });
  const screen = st.screen || 'home';
  if (screen !== state.screen) showScreen(screen, { fromHistory: true });
  const target = pendingScreen;
  pendingScreen = null;
  if (target && target !== state.screen) showScreen(target);
  syncBackButton();
});

function render() {
  renderStatus();
  const views = { home: homeView, cases: casesView, league: () => '<div id="leagueBox"></div>', fap: () => '<div id="fapBox"></div>', cards: () => '<div id="cardsBox"></div>', me: meView, rankings: rankingsView, news: newsView };
  $('#content').innerHTML = state.mode === 'loading' ? skeletonView() : views[state.screen]();
  const navName = { rankings: 'home', news: 'home', cards: 'fap' }[state.screen] || state.screen;
  $$('.nav-btn').forEach(b => b.toggleAttribute('aria-current', b.dataset.screen === navName));
  $('#caseBadge').hidden = !pendingCases().length;
  document.title = `${TITLES[state.screen]}، عزیزم`;
  if (state.screen === 'home') window.renderHomeLeague?.();
  if (state.screen === 'league') window.renderLeague?.();
  if (state.screen === 'fap') window.renderFap?.();
  if (state.screen === 'cards') window.renderCards?.();
  startCountdowns();
  watchNewsRain();
}

/* ---------------------------------------------------------- reaction rain */
/* A post that got «به کیرم» (🍆), «تافهههه» (🗿) or «حلال اولسون» (📿) rains that emoji the first
   time each person actually has it in front of their eyes: most of the post on screen. Once per
   post and reaction per phone; whoever gave the reaction already saw their own rain. */
const RAIN_KEY = 'azizam-rain-seen';
function rainSeen() { try { return JSON.parse(localStorage.getItem(RAIN_KEY) || '{}'); } catch (_) { return {}; } }
function markRainSeen(newsId, key) {
  const seen = rainSeen();
  seen[newsId + ':' + key] = 1;
  const keys = Object.keys(seen);
  if (keys.length > 400) keys.slice(0, keys.length - 400).forEach(k => delete seen[k]);
  try { localStorage.setItem(RAIN_KEY, JSON.stringify(seen)); } catch (_) { /* ok */ }
}
let rainObserver = null;
function watchNewsRain() {
  if (!('IntersectionObserver' in window) || state.mode !== 'live') return;
  rainObserver?.disconnect();
  rainObserver = new IntersectionObserver(entries => {
    for (const en of entries) {
      if (!en.isIntersecting || en.intersectionRatio < 0.6 || sheet().open) continue;
      const n = state.news.find(x => x.id === Number(en.target.dataset.newsId));
      if (!n) continue;
      const seen = rainSeen(), mine = new Set(n.myReactions || []);
      const due = REACTIONS.filter(r => r.rain && (n.reactions || {})[r.k] && !mine.has(r.k) && !seen[n.id + ':' + r.k]);
      if (!due.length) continue;
      due.forEach(r => markRainSeen(n.id, r.k));
      rainObserver.unobserve(en.target);
      // a beat after it settles in view, so it lands while they're reading it
      setTimeout(() => emojiRain(due.map(r => r.rain)), 350);
    }
  }, { threshold: [0.6] });
  $$('[data-news-id]').forEach(el => rainObserver.observe(el));
}

/* Placeholder shaped like the home screen, so the first paint doesn't jump when data lands. */
function skeletonView() {
  const block = cls => `<span class="skel ${cls}"></span>`;
  return `<div class="skel-page" aria-busy="true"><span class="sr-only" role="status">در حال بارگذاری…</span>
    ${block('skel-card')}
    <div class="stack"><div>${block('skel-title')}${block('skel-block')}${block('skel-block short')}</div>
    <div class="skel-quick">${block('skel-sq')}${block('skel-sq')}${block('skel-sq')}${block('skel-sq')}</div>
    <div>${block('skel-title')}${block('skel-block')}</div></div></div>`;
}

/* ---------------------------------------------------------- shared bits */
const heading = (title, sub = '', action = '') => `<div class="page-heading">${PARENT[state.screen] ? `<button class="back-btn" data-action="back" aria-label="برگشت">${i('chevron-right')}</button>` : ''}<div class="page-title"><h1>${title}</h1>${sub ? `<p class="muted">${sub}</p>` : ''}</div>${action}</div>`;
/* A segmented switcher: secondary panels show one at a time instead of stacking up.
   opts: [[key, label], ...]; attr is the data-* attribute its buttons carry (handled by the caller). */
/* Built as two copies of the row: the plain one underneath, and a coloured copy on top that is
   clipped to the active tab. Switching slides the clip (Emil Kowalski's tab technique), so the
   colour moves as one shape instead of each tab fading on its own. */
const segPrev = {};
function segmented(attr, opts, current) {
  const idx = Math.max(0, opts.findIndex(([k]) => k === current));
  const row = active => opts.map(([k, label]) => active
    ? `<span class="seg-btn">${label}</span>`
    : `<button role="tab" aria-selected="${k === current}" class="seg-btn" ${attr}="${k}">${label}</button>`).join('');
  return `<div class="seg" data-seg="${attr}" style="--n:${opts.length};--i:${idx}" role="tablist">
    <div class="seg-row">${row(false)}</div><div class="seg-row seg-active" aria-hidden="true">${row(true)}</div></div>`;
}
/* After a re-render, start the clip at the old tab and let it slide to the new one. */
function animateSegs() {
  document.querySelectorAll('.seg[data-seg]').forEach(el => {
    const key = el.dataset.seg, now = el.style.getPropertyValue('--i');
    const before = segPrev[key];
    segPrev[key] = now;
    if (before === undefined || before === now || el.dataset.animated === now || reduceMotion()) return;
    el.dataset.animated = now;
    const layer = el.querySelector('.seg-active');
    el.style.setProperty('--i', before);
    layer.style.transition = 'none';
    layer.getBoundingClientRect();          // commit the old position before animating
    layer.style.transition = '';
    el.style.setProperty('--i', now);
  });
}
const empty = (icon, title, text, action = '') => `<div class="empty">${i(icon)}<h3>${title}</h3><p>${text}</p>${action}</div>`;
const person = (m, sub) => `<div class="person">${avatarHtml(m?.name, m?.id)}<div class="person-text"><strong>${e(m?.name || 'عضو پیشین')}</strong>${sub ? `<small>${sub}</small>` : ''}</div></div>`;
const pendingCases = () => state.cases.filter(c => c.target_id !== ME_ID && !c.my_vote);
const nowServer = () => Date.now() + state.serverOffset;
const secondsLeft = c => Math.max(0, Math.round((new Date(c.closes_at) - nowServer()) / 1000));
const pad2 = n => String(n).padStart(2, '0');
const clock = s => s >= 3600
  ? `${toFa(Math.floor(s / 3600))}:${toFa(pad2(Math.floor(s / 60) % 60))}:${toFa(pad2(s % 60))}`
  : `${toFa(Math.floor(s / 60))}:${toFa(pad2(s % 60))}`;
/* Voting lengths the proposer can pick (minutes); must match strike_cases.CASE_MINUTES. */
const CASE_LENGTHS = [[5, '۵ دقیقه'], [15, '۱۵ دقیقه'], [60, '۱ ساعت'], [180, '۳ ساعت'], [1440, '۱ روز']];

/* An appeal is a vote to remove the strike an earlier case gave: "clear" = remove it,
   "strike" = keep it. Removing needs more votes than keeping. */
const CHOICES = {
  case: { strike: ['استرایک', 'x'], clear: ['بخشش', 'sparkles'] },
  appeal: { strike: ['بماند', 'scale'], clear: ['پاک شود', 'sparkles'] },
};
function ballot(c, featured = false) {
  const own = c.target_id === ME_ID, voted = c.my_vote, total = c.strikes + c.clears;
  const kind = c.appeal_of ? 'appeal' : 'case', labels = CHOICES[kind];
  const target = memberById(c.target_id) || { id: c.target_id, name: c.target_name };
  const left = secondsLeft(c);
  const canClose = !left && (c.proposer_id === ME_ID || isAdmin);
  return `<article class="ballot ${featured ? 'featured' : ''}" data-voted="${voted || ''}">
    <div class="ballot-top"><span class="case-ref">${c.appeal_of ? `${i('refresh-cw')}تجدیدنظر پرونده‌ی ${toFa(c.appeal_of)}` : `پرونده‌ی ${toFa(c.id)}`}</span><span class="badge ${voted ? 'green' : ''}">${voted ? i('check') + 'رأی‌ات ثبت شده' : own ? 'درباره‌ی توست' : 'منتظر رأی تو'}</span></div>
    ${person(target, `${c.appeal_of ? 'درخواست از' : 'ثبت‌شده توسط'} ${e(c.proposer_name || nameOf(c.proposer_id))}`)}
    ${c.appeal_of ? appealedCase(c) : ''}
    ${c.reason ? `<p class="case-reason">${c.appeal_of ? '<small>دلیل تجدیدنظر</small>' : ''}${e(c.reason)}</p>` : ''}
    ${own ? `<div class="note blue">این ${c.appeal_of ? 'تجدیدنظر' : 'پرونده'} درباره‌ی توست؛ نمی‌توانی رأی بدهی.</div>` : `<div class="vote-options">
      ${['strike', 'clear'].map(ch => `<button class="vote-button" data-choice="${ch}" aria-pressed="${voted === ch}" data-action="vote" data-case="${c.id}" ${left ? '' : 'disabled'}>
        <span><i class="vote-ic">${i(voted === ch ? 'check' : labels[ch][1])}</i>${labels[ch][0]}</span><b>${toFa(ch === 'strike' ? c.strikes : c.clears)}</b></button>`).join('')}
    </div>`}
    <div class="vote-progress ${total ? '' : 'empty'}" role="img" aria-label="${toFa(c.strikes)} ${labels.strike[0]}، ${toFa(c.clears)} ${labels.clear[0]}"><span style="width:${total ? c.strikes / total * 100 : 0}%"></span></div>
    <div class="ballot-footer"><span>${i('users')}${total ? `${toFa(total)} نفر رأی داده` : 'هنوز کسی رأی نداده'}</span><span class="timer">${i('clock-3')}<span data-closes="${e(c.closes_at)}">${left ? clock(left) : 'تمام شد'}</span></span></div>
    ${canClose ? `<button class="btn soft wide" data-action="close-case" data-case="${c.id}">${i('check-check')}اعلام نتیجه</button>` : ''}
    ${voted && left ? `<p class="form-hint">${i('check-check')}تا پایان زمان می‌توانی رأیت را عوض کنی.</p>` : ''}
  </article>`;
}

/* ---------------------------------------------------------- home */
function homeView() {
  const me = state.me, s = summarize(me), pend = pendingCases();
  const featured = pend[0];
  const others = state.cases.filter(c => c.id !== featured?.id);
  const title = pend.length ? `${toFa(pend.length)} پرونده منتظر رأی توست` : state.cases.length ? 'همه‌ی رأی‌هایت ثبت شده' : 'امروز همه آدم خوبی بودن';
  const news = state.news[0];
  const todo = [];
  if (featured) todo.push(ballot(featured, true));
  todo.push('<div id="homeLeague" class="home-league"></div>');
  if (!featured) todo.push(`<${state.cases.length ? 'button data-go="cases"' : 'div'} class="todo-row calm"><span class="todo-ico green">${i('check-check')}</span><span class="todo-text"><strong>پرونده‌ای برای رأی نداری</strong><small>${state.cases.length ? `${toFa(state.cases.length)} پرونده‌ی باز دیگه هست` : 'دادگاه امروز آرام است'}</small></span>${state.cases.length ? i('chevron-left') : ''}</${state.cases.length ? 'button' : 'div'}>`);
  return `${window.fapHomeBanner?.() || ''}<section class="me-card ${pend.length ? 'is-pending' : ''}">
      <div class="me-top">${avatarHtml(me?.name || tgUser?.first_name, me?.id || ME_ID, 64, 'lg')}<div class="me-hello"><p class="greeting">${me ? `سلام ${e(me.name)}` : tgUser ? `سلام ${e(tgUser.first_name)}` : 'سلام!'}</p><h1>${title}</h1></div></div>
      ${me ? `<button class="me-stats" data-go="me" aria-label="امتیازهای من"><span><b>${signed(s.final)}</b><small>امتیاز</small></span><span><b>${toFa(rankOf(me.id))}</b><small>رتبه</small></span><span><b>${toFa(s.strikesLeft)}</b><small>استرایک</small></span></button>`
        : state.mode === 'live' ? `<button class="btn on-card wide" data-action="register">${i('plus')}عضویت در برادری</button>`
        : !TG_AUTH && state.mode !== 'loading' && state.mode !== 'offline' ? `<button class="btn on-card wide" data-action="login">${i('send')}ورود با تلگرام</button>` : ''}
    </section>
    <div class="stack">
      ${pushPrompt()}
      <section><div class="section-heading"><h2>امروز</h2>${state.cases.length ? `<button class="link-btn" data-go="cases">همه‌ی پرونده‌ها ${i('chevron-left')}</button>` : ''}</div>
        <div class="todo">${todo.join('')}</div>
        ${featured && others.length ? `<div class="surface compact-list">${others.slice(0, 2).map(c => `<button class="compact-row" data-go="cases">${person(memberById(c.target_id) || { id: c.target_id, name: c.target_name }, c.target_id === ME_ID ? 'درباره‌ی توست' : c.my_vote ? 'رأی‌ات ثبت شده' : 'منتظر رأی تو')}<span class="muted small">دیدن</span>${i('chevron-left')}</button>`).join('')}</div>` : ''}
      </section>
      <nav class="quick" aria-label="کارهای سریع">
      <button class="qa red" data-action="new-case"><span>${i('scale')}</span>پرونده</button>
      <button class="qa green" data-action="give-plus"><span>${i('sparkles')}</span>امتیاز مثبت</button>
      <button class="qa blue" data-action="write-news"><span>${i('newspaper')}</span>خبر</button>
      <button class="qa orange" data-go="league"><span>${i('flame')}</span>لیگ</button>
    </nav>
      ${window.cardDeck?.() || ''}
      <section><div class="section-heading"><h2>خبر تازه</h2><button class="link-btn" data-go="news">همه ${i('chevron-left')}</button></div>
        ${news ? `<button class="news-peek" data-go="news" data-news-id="${news.id}">${avatarHtml(news.author_name, news.author_id, 38)}<span><small>${e(news.author_name || 'ناشناس')}، ${fmtDate(news.created_at)}</small><strong>${e(news.content.length > 120 ? news.content.slice(0, 120) + '…' : news.content)}</strong>${reactSummary(news) ? `<em class="peek-reacts">${reactSummary(news)}</em>` : ''}</span></button>`
          : `<div class="todo-row calm"><span class="todo-text"><strong>هنوز خبری نیست</strong></span><button class="link-btn" data-action="write-news">نوشتن خبر</button></div>`}
      </section>

    </div>`;
}

/* ---------------------------------------------------------- cases */
function casesView() {
  const open = state.cases, hist = state.history;
  const list = state.caseView === 'open'
    ? (open.length ? `<div class="case-list">${open.map(c => ballot(c)).join('')}</div>` : empty('check-check', 'پرونده‌ی بازی نیست', 'موضوع تازه‌ای برای رأی‌گیری داری؟', canCreateCase ? `<button class="btn primary" data-action="new-case">${i('plus')}پرونده‌ی جدید</button>` : ''))
    : (hist.length ? `<div class="history">${hist.map(historyCard).join('')}</div>` : empty('clock-3', 'تاریخچه خالی است', 'پرونده‌های تمام‌شده این‌جا می‌آیند.'));
  return `${heading('پرونده‌ها', '', canCreateCase ? `<button class="btn primary" data-action="new-case">${i('plus')}جدید</button>` : '')}
    <div class="segmented"><button data-action="case-view" data-view="open" aria-pressed="${state.caseView === 'open'}">باز <span>${toFa(open.length)}</span></button><button data-action="case-view" data-view="history" aria-pressed="${state.caseView === 'history'}">${i('clock-3')}تاریخچه</button></div>
    ${list}
    <button class="link-btn rules-link" data-action="rules">${i('shield-check')}قانون دادگاه و امتیازها</button>
    ${isAdmin ? `<details class="admin-panel"><summary>${i('shield-check')}ابزار ادمین</summary>
      <div class="field"><label for="adminMember">عضو</label><select id="adminMember">${MEMBERS.map(m => `<option value="${m.id}">${e(m.name)}</option>`).join('')}</select></div>
      <div class="button-row"><button class="btn soft" data-action="admin-unstrike">حذف یک استرایک</button><button class="btn danger" data-action="admin-clear">پاک کردن همه</button></div></details>` : ''}`;
}

/* The case an appeal is about, quoted inside the appeal's ballot so voters know which strike it is. */
function appealedCase(c) {
  const o = c.original || [...state.history, ...state.cases].find(x => x.id === c.appeal_of) || { id: c.appeal_of };
  const tally = (o.strikes || o.clears) ? `${toFa(o.strikes || 0)} استرایک، ${toFa(o.clears || 0)} بخشش` : '';
  return `<div class="appealed-case">
    <div class="appealed-head">${i('scale')}<span>پرونده‌ی ${toFa(o.id)}${o.closes_at ? `، ${fmtDate(o.closes_at)}` : ''}</span>${tally ? `<em>${tally}</em>` : ''}</div>
    ${o.reason ? `<p>«${e(o.reason)}»</p>` : ''}
    ${o.proposer_name ? `<small>شاکی: ${e(o.proposer_name)} — نتیجه: یک استرایک برای ${e(c.target_name || nameOf(c.target_id))}</small>` : ''}
    <strong class="appeal-ask">این استرایک پاک شود؟</strong>
    <small class="appeal-rule">«پاک شود» باید بیشتر از «بماند» باشد؛ مساوی یعنی استرایک می‌ماند.</small>
  </div>`;
}
function historyCard(c) {
  const labels = CHOICES[c.appeal_of ? 'appeal' : 'case'];
  const result = c.appeal_of
    ? (c.winner === 'clear' ? ['green', 'check', 'استرایک پاک شد'] : c.winner === 'strike' ? ['red', 'scale', 'استرایک ماند'] : ['', 'clock-3', 'بدون رأی؛ استرایک ماند'])
    : (c.winner === 'strike' ? ['red', 'scale', 'استرایک ثبت شد'] : c.winner === 'clear' ? ['green', 'check', 'بخشیده شد'] : ['', 'clock-3', 'بدون رأی']);
  // An appeal of this case, open or finished, if there is one.
  const appeal = !c.appeal_of && [...state.cases, ...state.history].find(x => x.appeal_of === c.id);
  const appealLine = appeal
    ? `<p class="appeal-status">${i('refresh-cw')}${appeal.status === 'open' ? 'تجدیدنظر در حال رأی‌گیری است' : appeal.winner === 'clear' ? 'با تجدیدنظر، این استرایک پاک شد' : 'تجدیدنظر شد؛ استرایک ماند'}</p>`
    : c.winner === 'strike' && !c.appeal_of && c.strike_live === false
      ? `<p class="appeal-status">${i('check')}این استرایک بعداً پاک شده</p>`
    : c.winner === 'strike' && !c.appeal_of && state.mode === 'live'
      ? `<button class="btn soft wide appeal-btn" data-action="appeal" data-case="${c.id}">${i('refresh-cw')}درخواست تجدیدنظر</button>` : '';
  return `<article class="history-card ${c.appeal_of ? 'is-appeal' : ''}">
    <div class="history-meta"><span>${c.appeal_of ? `تجدیدنظر پرونده‌ی ${toFa(c.appeal_of)}` : `پرونده‌ی ${toFa(c.id)}`}</span><span>${fmtDate(c.closes_at)}</span></div>
    ${person(memberById(c.target_id) || { id: c.target_id, name: c.target_name }, `${c.appeal_of ? 'درخواست از' : 'ثبت‌شده توسط'} ${e(c.proposer_name || '')}`)}
    ${c.reason ? `<p class="case-reason">${e(c.reason)}</p>` : ''}
    <div class="history-result"><span class="badge ${result[0]}">${i(result[1])}${result[2]}</span>${c.strikes + c.clears ? `<span class="tally">${toFa(c.strikes)} ${labels.strike[0]}، ${toFa(c.clears)} ${labels.clear[0]}</span>` : ''}${c.my_vote ? `<span class="muted small">رأی تو: ${labels[c.my_vote]?.[0] || ''}</span>` : ''}</div>
    ${appealLine}
  </article>`;
}

function appealSheet(caseId) {
  requireMember(() => {
    const c = state.history.find(x => x.id === caseId);
    if (!c) return;
    openSheet('درخواست تجدیدنظر', `استرایک پرونده‌ی ${toFa(c.id)} برای ${e(c.target_name || nameOf(c.target_id))}`, `<form id="appealForm" data-case="${c.id}">
      <div class="note blue">جمع دوباره رأی می‌دهد: اگر «پاک شود» بیشتر از «بماند» شود، همین استرایک برداشته می‌شود. مساوی یعنی می‌ماند. هر پرونده فقط یک بار تجدیدنظر دارد.</div>
      <div class="field"><label for="appealReason">چرا باید پاک شود؟ <span class="optional">اختیاری</span></label><textarea id="appealReason" name="reason" maxlength="500" rows="3" placeholder="مثلاً: اشتباه شد، یا جبران کرده."></textarea></div>
      <fieldset class="field length-field"><legend>رأی‌گیری چقدر باز باشد؟</legend><div class="length-chips">${CASE_LENGTHS.map(([m, label], k) => `<label class="length-chip"><input type="radio" name="minutes" value="${m}" ${k === 0 ? 'checked' : ''}><span>${label}</span></label>`).join('')}</div></fieldset>
      <button class="btn primary wide" type="submit">${i('refresh-cw')}شروع رأی‌گیری تجدیدنظر</button></form>`);
  });
}

/* ---------------------------------------------------------- me / profile */
function meView() {
  const me = state.me;
  if (!me) {
    const live = state.mode === 'live', login = !live && !TG_AUTH;
    return `${heading('من')}${empty('user-round', live ? 'هنوز عضو برادری نیستی' : login ? 'با تلگرام وارد شو' : 'پنل را از داخل تلگرام باز کن', live ? 'با عضویت می‌توانی رأی بدهی، پرونده ثبت کنی و در لیگ باشی.' : login ? 'یک بار در ربات تأیید کن؛ این گوشی وارد می‌ماند.' : 'پروفایل فقط داخل تلگرام دیده می‌شود.', live ? `<button class="btn primary" data-action="register">عضویت در برادری</button>` : login ? `<button class="btn primary" data-action="login">${i('send')}ورود با تلگرام</button>` : '')}${settingsList()}`;
  }
  const s = summarize(me), rank = rankOf(me.id);
  const toNext = s.strikesLeft ? 5 - (s.plus % 5) : 0;
  return `${heading('پروفایل من')}
  <div class="stack">
    <section class="identity">
      <div class="identity-top"><button class="avatar-edit" data-action="photo" aria-label="عکس پروفایل">${avatarHtml(me.name, me.id, 76, 'lg')}<span class="avatar-cam">${i('camera')}</span></button><div><h2>${e(me.name)}</h2><p class="muted">${me.username ? `<bdi>@${e(me.username)}</bdi>` : 'عضو برادری'}</p></div></div>
      <div class="identity-details"><div class="k-yellow"><strong>${signed(s.final)}</strong><small>امتیاز</small></div><div class="k-blue"><strong>${toFa(rank)}</strong><small>رتبه</small></div><div class="k-red"><strong>${toFa(s.strikesLeft)}</strong><small>استرایک</small></div></div>
      <button class="settings-row ability-row" data-action="edit-ability"><span><small>توانایی شخصی</small><strong>${e(me.ability || 'یک ویژگی برای خودت بنویس')}</strong></span>${i('chevron-left')}</button>
    </section>
    <section>
      ${segmented('data-me-panel', [['stats', 'آمار'], ['plus', `امتیاز مثبت ${signed(s.plus)}`]], state.mePanel || 'stats')}
      ${(state.mePanel || 'stats') === 'plus' ? `<div class="surface">
        <div class="plus-row"><span><b>${toFa(s.warns)}</b><small>اخطار (${toFa(s.warnsLeft)} مانده)</small></span><span><b>${toFa(s.strikes)}</b><small>استرایک (${toFa(s.strikesLeft)} مانده)</small></span></div>
        <p class="form-help">${s.strikesLeft ? `${toFa(toNext)} امتیاز مثبت دیگه تا پاک شدن یه استرایک.` : 'استرایکی نداری 🎉'}</p>
      </div>` : statBars(me)}
    </section>
    ${settingsList()}
  </div>`;
}

/* Stats: the bar and number are the members' average rating. No ratings yet shows "—",
   not a lone "۰" that reads like a stray dot. */
const STAT_DEFS = [['iq', 'هوش', 'blue'], ['comedy', 'طنز', 'orange'], ['simp', 'سیمپ', 'pink'], ['retardness', 'ریتاردنس', 'teal']];
function statBars(m) {
  const live = state.ratings.averages?.[m.id] || {}, own = m.id === ME_ID;
  const rows = STAT_DEFS.map(([k, label, tone]) => {
    const count = Number(live[k]?.count) || 0;
    const avg = Number(live[k]?.avg ?? m.ratingAvg?.[k]) || 0;
    const has = count > 0 || avg > 0;
    return { k, label, tone, count, avg: Math.min(100, avg), has };
  });
  const raters = Math.max(0, ...rows.map(r => r.count)), any = rows.some(r => r.has);
  const note = any
    ? `میانگین نظر ${raters ? toFa(raters) + ' نفر از ' : ''}اعضا.`
    : own ? 'هنوز کسی به تو نمره نداده. بقیه از رتبه‌بندی، روی اسمت می‌زنند و نظر می‌دهند.' : 'هنوز کسی نمره نداده؛ اولین نفر باش.';
  return `<div class="surface stat-group">${rows.map(r => `<div class="stat-line k-${r.tone} ${r.has ? '' : 'is-empty'}"><span>${r.label}</span><div class="track" role="img" aria-label="${r.label}: ${r.has ? toFa(Math.round(r.avg)) + ' از ۱۰۰' : 'بدون نظر'}"><span style="width:${r.avg}%"></span></div><strong>${r.has ? toFa(Math.round(r.avg)) : '—'}</strong></div>`).join('')}
    <p class="form-help">${note}</p></div>`;
}

function settingsList() {
  return `<div class="settings-group"><p class="group-label">برادری</p>
  <section class="surface grouped settings">
    <button class="settings-row" data-go="rankings">${i('trophy')}<span>رتبه‌بندی</span>${i('chevron-left')}</button>
    <button class="settings-row" data-go="cards">${i('layers')}<span>کلکسیون کارت‌ها</span>${i('chevron-left')}</button>
    <button class="settings-row" data-action="history">${i('clock-3')}<span>تاریخچه‌ی پرونده‌ها</span>${i('chevron-left')}</button>
    <button class="settings-row" data-action="rules">${i('shield-check')}<span>قانون دادگاه و امتیازها</span>${i('chevron-left')}</button>
  </section></div>
  <div class="settings-group"><p class="group-label">تنظیمات</p>
  <section class="surface grouped settings">
    <button class="settings-row" data-action="theme">${i(theme() === 'dark' ? 'sun' : 'moon')}<span>${theme() === 'dark' ? 'حالت روشن' : 'حالت تیره'}</span>${i('chevron-left')}</button>
    ${pushRow()}
    ${STANDALONE ? '' : `<button class="settings-row" data-action="install">${i('arrow-down-to-line')}<span>نصب روی صفحه‌ی گوشی</span>${i('chevron-left')}</button>`}
    ${appSession ? `<button class="settings-row" data-action="logout">${i('log-out')}<span>خروج از حساب در این گوشی</span>${i('chevron-left')}</button>` : ''}
  </section></div>`;
}

/* ---------------------------------------------------------- rankings & news */
function rankingsView() {
  const rows = sortedByFinal();
  if (!rows.length) return `${heading('رتبه‌بندی')}${empty('trophy', 'هنوز عضوی نیست', 'با عضویت، اولین نفر جدول باش!')}`;
  const champ = rows[0];
  return `${heading('رتبه‌بندی', 'کی بالاست، کی پایین؟')}
    <button class="champ" data-action="member" data-id="${champ.id}"><span class="champ-crown">${i('crown')}</span>${avatarHtml(champ.name, champ.id, 64, 'lg')}<span class="champ-text"><small>قهرمان جمع</small><strong>${e(champ.name)}</strong></span><span class="champ-score">${signed(champ.final)}</span></button>
    <div class="ranking"><div class="rank-head" aria-hidden="true"><span>رتبه</span><span>عضو</span><span>امتیاز</span><span>استرایک</span></div>
    ${rows.map((m, k) => `<button class="rank-row ${m.id === ME_ID ? 'is-me' : ''}" data-action="member" data-id="${m.id}"><span class="rank">${k < 3 ? `<i class="medal m${k + 1}">${toFa(k + 1)}</i>` : toFa(k + 1)}</span>${person(m, m.id === ME_ID ? 'تو' : m.ability ? e(m.ability) : m.username ? `<bdi>@${e(m.username)}</bdi>` : 'عضو برادری')}<strong class="rank-number">${signed(m.final)}</strong><span class="strike-number">${toFa(summarize(m).strikesLeft)}</span></button>`).join('')}</div>`;
}

// rain: the emoji that falls over the screen when someone gives it, and for everyone else the
// first time that post is in front of their eyes (see newsRain)
const REACTIONS = [
  { k: 'fire', e: '🔥' }, { k: 'laugh', e: '😂' }, { k: 'heart', e: '❤️' }, { k: 'like', e: '👍' }, { k: 'dislike', e: '👎' },
  { k: 'clap', e: '👏' }, { k: 'skull', e: '💀' },
  { k: 'lame', t: 'تافهههه', rain: '🗿' }, { k: 'halal', t: 'حلال اولسون', rain: '📿' }, { k: 'dgaf', t: 'به کیرم', rain: '🍆' },
];
const reactLabel = r => r.t ? `<span class="react-word">${r.t}</span>` : `<span class="react-emoji">${r.e}</span>`;
function reactBar(n) {
  const counts = n.reactions || {}, mine = new Set(n.myReactions || []);
  const chips = REACTIONS.filter(r => counts[r.k] || mine.has(r.k)).map(r =>
    `<button class="react ${mine.has(r.k) ? 'on' : ''} ${r.t ? 'word ' + r.k : ''}" data-action="react" data-news="${n.id}" data-r="${r.k}" aria-pressed="${mine.has(r.k)}">${reactLabel(r)}<b>${toFa(counts[r.k] || 0)}</b></button>`).join('');
  const open = state.picker === n.id;
  return `<div class="reacts">${chips}${state.mode === 'live' ? `<button class="react add ${open ? 'on' : ''}" data-action="react-picker" data-news="${n.id}" aria-expanded="${open}" aria-label="واکنش">${i(open ? 'x' : 'plus')}</button>` : ''}</div>
    ${open ? `<div class="react-picker">${REACTIONS.map(r => `<button class="pick ${mine.has(r.k) ? 'on' : ''} ${r.t ? 'word ' + r.k : ''}" data-action="react" data-news="${n.id}" data-r="${r.k}">${reactLabel(r)}</button>`).join('')}</div>` : ''}`;
}
const reactSummary = n => REACTIONS.filter(r => (n.reactions || {})[r.k]).slice(0, 3).map(r => `<span>${r.e || r.t} ${toFa(n.reactions[r.k])}</span>`).join('');

function newsView() {
  // posts and the crew's جق‌شمار announcements (jars, cards, finishes), newest first
  const posts = state.news.map(n => ({ at: n.created_at, html: `<article class="news-item" data-news-id="${n.id}">${person({ id: n.author_id, name: n.author_name || 'ناشناس' }, fmtDateTime(n.created_at))}<p class="news-body">${e(n.content)}</p>${reactBar(n)}</article>` }));
  const feed = posts.concat(window.fapAnnouncements?.() || []).sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  return `${heading('خبرها', '', state.mode === 'live' ? `<button class="btn primary" data-action="write-news">${i('plus')}نوشتن</button>` : '')}
    ${feed.length ? `<div class="news-feed">${feed.map(x => x.html).join('')}</div>`
      : empty('newspaper', 'هنوز خبری نیست', 'قرار بعدی یا خبر تازه‌ای داری؟', state.mode === 'live' ? `<button class="btn primary" data-action="write-news">نوشتن خبر</button>` : '')}
    ${state.plus.feed?.length ? `<section class="plus-feed"><div class="section-heading"><h2>امتیازهای مثبت اخیر</h2></div><div class="surface grouped">${state.plus.feed.slice(0, 10).map(p => `<div class="plus-item">${avatarHtml(p.targetName, p.targetId, 36)}<span><strong>${e(p.targetName || '')}</strong><small>${e(p.giverName || 'ادمین')}${p.reason ? '، «' + e(p.reason) + '»' : ''}</small></span><b>${signed(1)}</b></div>`).join('')}</div></section>` : ''}`;
}

/* ---------------------------------------------------------- sheets */
const sheet = () => $('#sheet');
function openSheet(title, sub, body) {
  if (sheet().dataset.closing) { sheet().getAnimations().forEach(an => an.cancel()); sheet()._finishClose?.(); }   // reopening mid-close
  const wasOpen = sheet().open;
  $('#sheetBody').innerHTML = `<div class="sheet-content"><div class="sheet-grab" aria-hidden="true"></div><div class="sheet-heading"><div><h2 id="sheetTitle">${title}</h2>${sub ? `<p>${sub}</p>` : ''}</div><button class="icon-btn" data-action="close-sheet" aria-label="بستن">${i('x')}</button></div>${body}</div>`;
  if (!wasOpen) {
    sheet().showModal();
    document.body.style.overflow = 'hidden';
    if (!history.state?.sheet) history.pushState({ ...(history.state || {}), sheet: 1 }, '');
    syncBackButton();
  }
}
function closeSheet(opts = {}) {
  const el = sheet();
  if (!el.open || el.dataset.closing) return;
  if (!opts.fromHistory && history.state?.sheet) { popSheetEntry(); return; }   // popstate calls back in
  el.dataset.closing = '1';
  el.classList.add('closing');
  const from = Number(el.dataset.dragY || 0);
  const done = () => { if (!el.dataset.closing) return; el.close(); el.classList.remove('closing'); delete el.dataset.closing; delete el.dataset.dragY; el.style.transform = ''; };
  el._finishClose = done;
  if (reduceMotion()) { done(); return; }
  el.animate([{ transform: `translateY(${from}px)` }, { transform: 'translateY(100%)' }], { duration: from ? 200 : 240, easing: 'cubic-bezier(.32,.72,0,1)' }).finished.then(done, done);
}

function requireMember(fn) {
  if (state.mode === 'loading') { showToast('یک لحظه، دارد بارگذاری می‌شود…', 'warn'); return; }
  if (state.mode !== 'live') {
    if (state.mode === 'offline') showToast('اتصال برقرار نشد — دوباره تلاش کن.', 'warn');
    else if (!TG_AUTH) loginSheet();
    else showToast(state.mode === 'expired' ? 'پنل را دوباره از ربات باز کن.' : 'این کار فقط داخل تلگرام شدنی است.', 'warn');
    return;
  }
  if (!state.me) { registerSheet(fn); return; }
  fn();
}

let afterRegister = null;
function registerSheet(next) {
  afterRegister = next || null;
  openSheet('عضویت در برادری', 'همین نام در جمع دیده می‌شود.', `<form id="registerForm">
    <div class="field"><label for="regName">نام تو</label><input id="regName" name="name" type="text" minlength="2" maxlength="60" value="${e([tgUser?.first_name, tgUser?.last_name].filter(Boolean).join(' '))}" required></div>
    <button class="btn primary wide" type="submit">عضویت</button></form>`);
}

/* ---------------------------------------------------------- sign in & install (home-screen app) */
/* Outside Telegram: get a code from the API, confirm it in the bot, then poll for a session.
   The pending code is kept in localStorage because iOS may reload the app while the user is
   in Telegram; init() resumes it. */
let loginTimer = null, loginBusy = false;
const loginLink = code => `https://t.me/${BOT_NAME}?start=login_${code}`;
async function loginSheet() {
  if (TG_AUTH) return;
  if (!API_BASE) { showToast('آدرس سرور تنظیم نشده.', 'bad'); return; }
  let pend = readStore(PENDING_KEY);
  if (!pend?.code || !(pend.expires > Date.now())) {
    renderLogin(null, 'در حال آماده‌سازی…');
    const res = await fetch(API_BASE + '/api/auth/start', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
      .then(r => (r.ok ? r.json() : null)).catch(() => null);
    if (!res?.code) { renderLogin(null, 'اتصال به سرور برقرار نشد.', true); return; }
    pend = { code: res.code, secret: res.secret, expires: Date.now() + (res.expiresIn || 300) * 1000 };
    writeStore(PENDING_KEY, pend);
  }
  renderLogin(pend, 'منتظر تأیید در تلگرام…');
  pollLogin();
}
function renderLogin(pend, status, failed) {
  openSheet('ورود با تلگرام', 'یک بار تأیید کن؛ این گوشی وارد می‌ماند.', `
    <ol class="login-steps"><li>دکمه‌ی زیر را بزن تا ربات عزیزم در تلگرام باز شود.</li><li>در ربات <b>Start</b> و بعد «آره، خودم بودم» را بزن.</li><li>برگرد همین‌جا؛ خودت وارد می‌شوی.</li></ol>
    ${pend ? `<a class="btn primary wide" href="${loginLink(pend.code)}" target="_blank" rel="noopener">${i('send')}باز کردن تلگرام</a>
      <p class="sheet-foot">باز نشد؟ <a href="tg://resolve?domain=${BOT_NAME}&amp;start=login_${pend.code}">این لینک</a> را امتحان کن.</p>` : ''}
    <p class="login-status ${failed ? 'bad' : ''}" id="loginStatus" role="status" aria-live="polite">${status}</p>
    ${failed ? `<button class="btn soft wide" data-action="login-restart">${i('refresh-cw')}دوباره</button>` : ''}`);
}
function loginFailed(text) {
  clearTimeout(loginTimer);
  writeStore(PENDING_KEY, null);
  if (sheet().open) renderLogin(null, text + ' دوباره امتحان کن.', true);
}
async function pollLogin() {
  clearTimeout(loginTimer);
  const pend = readStore(PENDING_KEY);
  if (!pend || loginBusy) return;
  if (!(pend.expires > Date.now())) { loginFailed('مهلت ورود تمام شد.'); return; }
  if (document.visibilityState === 'visible') {
    loginBusy = true;
    const res = await fetch(API_BASE + '/api/auth/poll', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: pend.code, secret: pend.secret }) }).catch(() => null);
    const body = res ? await res.json().catch(() => null) : null;
    loginBusy = false;
    if (res?.ok && body?.status === 'approved' && body.token) {
      writeStore(SESSION_KEY, { token: body.token, user: body.user });
      writeStore(PENDING_KEY, null);
      const st = $('#loginStatus');
      if (st) st.textContent = 'وارد شدی!';
      location.reload();
      return;
    }
    if (res && [403, 404, 410].includes(res.status)) { loginFailed(res.status === 403 ? 'ورود در ربات رد شد.' : 'مهلت ورود تمام شد.'); return; }
  }
  loginTimer = setTimeout(pollLogin, 2000);
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && !appSession && readStore(PENDING_KEY)) pollLogin(); });

let installEvent = null;
addEventListener('beforeinstallprompt', ev => { ev.preventDefault(); installEvent = ev; });
addEventListener('appinstalled', () => { installEvent = null; });
const IOS = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const appUrl = () => location.origin + location.pathname.replace(/index\.html$/, '');
function installSheet() {
  if (TG_AUTH) {
    openSheet('نصب روی صفحه‌ی گوشی', 'BBH Brotherhood بدون باز کردن تلگرام هم باز می‌شود.', `
      <p class="form-help">از داخل تلگرام نمی‌شود نصبش کرد. صفحه را در ${IOS ? 'Safari' : 'مرورگر'} باز کن و از آن‌جا نصبش کن.</p>
      <button class="btn primary wide" data-action="open-browser">${i('arrow-up-right')}باز کردن در مرورگر</button>
      <p class="sheet-foot"><bdi dir="ltr">${e(appUrl())}</bdi></p>`);
    return;
  }
  const steps = IOS
    ? [`در Safari دکمه‌ی اشتراک‌گذاری ${i('share')} را بزن.`, `«Add to Home Screen» ${i('square-plus')} را انتخاب کن.`, '«Add» را بزن. حالا BBH Brotherhood روی صفحه‌ی گوشی است.']
    : [`منوی مرورگر ${i('ellipsis-vertical')} را باز کن.`, '«Install app» یا «Add to Home screen» را بزن.', 'تأیید کن. حالا BBH Brotherhood روی صفحه‌ی گوشی است.'];
  openSheet('نصب روی صفحه‌ی گوشی', 'مثل یک اپ واقعی، با یک لمس.', `
    ${installEvent ? `<button class="btn primary wide" data-action="install-now">${i('arrow-down-to-line')}نصب BBH Brotherhood</button><p class="sheet-foot">یا دستی:</p>` : ''}
    <ol class="login-steps">${steps.map(t => `<li>${t}</li>`).join('')}</ol>
    ${IOS ? '<p class="sheet-foot">در iPhone نصب فقط از Safari شدنی است.</p>' : ''}
    ${SIGNED_IN ? '' : '<p class="form-help">بعد از نصب، اپ را باز کن و یک بار با تلگرام وارد شو.</p>'}`);
}
async function promptInstall() {
  if (!installEvent) return;
  installEvent.prompt();
  const choice = await installEvent.userChoice.catch(() => null);
  installEvent = null;
  if (choice?.outcome === 'accepted') { closeSheet(); showToast('BBH Brotherhood نصب شد.'); }
}
/* ---------------------------------------------------------- notifications (home-screen app) */
/* Web Push: the phone gives us a subscription, the server (bot/push.py) sends to it. iPhones
   only allow this for the installed app (iOS 16.4+), so Safari tabs are asked to install first.
   Inside Telegram the bot already messages people, so this stays off there. */
const PUSH_DISMISS_KEY = 'azizam-push-dismissed';
const PUSH_OK = !TG_AUTH && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
let pushState = 'unknown';   // on | off | denied | needs-install | unsupported
const b64ToBytes = str => Uint8Array.from(atob((str + '='.repeat((4 - str.length % 4) % 4)).replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
async function pushSubscription() {
  const reg = await navigator.serviceWorker.getRegistration();
  return reg ? reg.pushManager.getSubscription() : null;
}
async function readPushState() {
  if (TG_AUTH) pushState = 'unsupported';
  else if (!PUSH_OK) pushState = IOS && !STANDALONE ? 'needs-install' : 'unsupported';
  else if (Notification.permission === 'denied') pushState = 'denied';
  else {
    const sub = await pushSubscription().catch(() => null);
    pushState = sub && Notification.permission === 'granted' ? 'on' : 'off';
    if (sub && SIGNED_IN) post('/api/push/subscribe', { subscription: sub.toJSON() });   // keep it filed under this account
  }
  return pushState;
}
async function enablePush() {
  if (!SIGNED_IN) { loginSheet(); return; }
  if (pushState === 'needs-install') { installSheet(); return; }
  if (!PUSH_OK) { showToast('این مرورگر اعلان را پشتیبانی نمی‌کند.', 'warn'); return; }
  const perm = await Notification.requestPermission();   // first thing in the tap, as browsers require
  if (perm !== 'granted') {
    pushState = perm === 'denied' ? 'denied' : 'off';
    showToast(perm === 'denied' ? 'اعلان‌ها در تنظیمات گوشی بسته است.' : 'اعلان روشن نشد.', 'warn');
    render();
    return;
  }
  try {
    const reg = await navigator.serviceWorker.ready;
    const key = await fetch(API_BASE + '/api/push/key').then(r => r.json());
    const serverKey = b64ToBytes(key.publicKey);
    let sub = await reg.pushManager.getSubscription();
    // A subscription made for an older server key can never receive anything: replace it.
    const oldKey = sub?.options?.applicationServerKey && new Uint8Array(sub.options.applicationServerKey);
    if (sub && oldKey && (oldKey.length !== serverKey.length || oldKey.some((b, n) => b !== serverKey[n]))) {
      await sub.unsubscribe().catch(() => null);
      sub = null;
    }
    sub = sub || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: serverKey });
    const { status } = await post('/api/push/subscribe', { subscription: sub.toJSON() });
    if (status !== 200) throw new Error('not saved');
    pushState = 'on';
    haptic('medium');
    render();
    await testPush();
    return;
  } catch (_) {
    showToast('اعلان روشن نشد — دوباره امتحان کن.', 'bad');
  }
  render();
}
/* Sends one alert to this phone and says whether Apple/Google took it, so "on" means it works. */
async function testPush() {
  showToast('یک اعلان آزمایشی فرستادیم…');
  const { status, body } = await post('/api/push/test');
  if (status === 200 && body?.sent > 0) showToast('اعلان آزمایشی رفت — باید همین الان روی گوشی بیاید.');
  // the push service's own answer (e.g. "apple 403 BadJwtToken") so a screenshot says what went wrong
  else if (status === 200 && body?.failed?.length) showToast(`سرور اپل/گوگل اعلان را قبول نکرد (${String(body.failed[0]).replace(/[<>&"]/g, '').slice(0, 80)}). اعلان را خاموش و دوباره روشن کن.`, 'bad');
  else if (status === 200) showToast('این گوشی روی سرور ثبت نشده — اعلان را خاموش و دوباره روشن کن.', 'warn');
  else showToast('اعلان آزمایشی نرفت — اینترنت را چک کن و دوباره بزن.', 'warn');
}
function pushOnSheet() {
  openSheet('اعلان‌ها', 'روی این گوشی روشن است', `<p class="form-help">اگر اعلانی نمی‌آید، یک اعلان آزمایشی بفرست. اگر نیامد، از تنظیمات گوشی اعلان‌های BBH Brotherhood و حالت تمرکز (Focus) را چک کن.</p><div class="button-row"><button class="btn primary" data-action="push-test">فرستادن اعلان آزمایشی</button><button class="btn danger" data-action="push-off-ask">خاموش کن</button></div>`);
}
async function disablePush() {
  const sub = await pushSubscription().catch(() => null);
  if (sub) {
    await post('/api/push/unsubscribe', { endpoint: sub.endpoint });
    await sub.unsubscribe().catch(() => null);
  }
  pushState = 'off';
  showToast('اعلان‌ها خاموش شد.');
  render();
}
function pushRow() {
  if (TG_AUTH || !SIGNED_IN && pushState !== 'needs-install' || pushState === 'unsupported' || pushState === 'unknown') return '';
  const value = { on: 'روشن', off: 'خاموش', denied: 'در تنظیمات گوشی بسته است', 'needs-install': 'اول نصبش کن' }[pushState];
  return `<button class="settings-row" data-action="push-toggle">${i('bell')}<span>اعلان‌ها</span><small class="row-value ${pushState === 'on' ? 'on' : ''}">${value}</small>${i('chevron-left')}</button>`;
}
function pushPrompt() {
  if (TG_AUTH || !SIGNED_IN || state.mode !== 'live' || (pushState !== 'off' && pushState !== 'needs-install')) return '';
  try { if (localStorage.getItem(PUSH_DISMISS_KEY)) return ''; } catch (_) { /* ok */ }
  const install = pushState === 'needs-install';
  return `<div class="push-prompt"><span class="todo-ico blue">${i('bell')}</span><span class="todo-text"><strong>خبردار شو</strong><small>${install ? 'برای اعلان پرونده و خبر تازه، اول اپ را روی صفحه‌ی گوشی نصب کن.' : 'پرونده یا خبر تازه آمد، همان لحظه می‌فهمی.'}</small></span><button class="btn primary push-go" data-action="push-toggle">${install ? 'نصب' : 'روشن کن'}</button><button class="icon-btn push-later" data-action="push-dismiss" aria-label="بعداً">${i('x')}</button></div>`;
}

function registerWorker() {
  // Offline shell for the installed app. Not inside Telegram, where the Mini App stays as it was.
  if (TG_AUTH || !('serviceWorker' in navigator)) return;
  navigator.serviceWorker.register('sw.js').catch(() => { /* offline support is optional */ });
}

function newCaseSheet() {
  requireMember(() => {
    const busy = new Set(state.cases.map(c => c.target_id));
    const options = MEMBERS.filter(m => m.id !== ME_ID && !busy.has(m.id));
    openSheet('پرونده‌ی جدید', 'جمع تصمیم می‌گیرد؛ زمانش با تو.', `<form id="caseForm">
      <div class="field"><label for="caseTarget">پرونده درباره‌ی کیست؟</label><select id="caseTarget" name="target" required><option value="">یک عضو انتخاب کن</option>${options.map(m => `<option value="${m.id}">${e(m.name)}</option>`).join('')}</select></div>
      <div class="field"><label for="caseReason">چه اتفاقی افتاده؟ <span class="optional">اختیاری</span></label><textarea id="caseReason" name="reason" maxlength="500" rows="4" placeholder="دلیل را بنویس تا بقیه تصمیم بگیرند."></textarea></div>
      <fieldset class="field length-field"><legend>رأی‌گیری چقدر باز باشد؟</legend><div class="length-chips">${CASE_LENGTHS.map(([m, label], k) => `<label class="length-chip"><input type="radio" name="minutes" value="${m}" ${k === 0 ? 'checked' : ''}><span>${label}</span></label>`).join('')}</div></fieldset>
      <button class="btn primary wide" type="submit">${i('scale')}ثبت و شروع رأی‌گیری</button>
      <p class="sheet-foot">رأی بیشتر یا مساوی برای استرایک = ۳ امتیاز منفی. بخشش = یک استرایک قبلی پاک می‌شود. بدون رأی = بدون تغییر.</p></form>`);
  });
}

function plusSheet(targetId) {
  requireMember(() => {
    const p = state.plus;
    const doneToday = (p.givenToday || 0) >= (p.dailyLimit || 1);
    const options = MEMBERS.filter(m => m.id !== ME_ID);
    openSheet('یک کار خوب، یک امتیاز', 'هر ۵ امتیاز مثبت یک استرایک را پاک می‌کند.', doneToday
      ? `<div class="note blue">امتیاز مثبت امروزت را داده‌ای. فردا دوباره می‌توانی.</div>`
      : `<form id="plusForm">
      <div class="field"><label for="plusTarget">برای چه کسی؟</label><select id="plusTarget" name="target" required><option value="">یک عضو انتخاب کن</option>${options.map(m => `<option value="${m.id}" ${m.id === targetId ? 'selected' : ''}>${e(m.name)}</option>`).join('')}</select></div>
      <div class="field"><label for="plusReason">چه کار خوبی کرده؟</label><textarea id="plusReason" name="reason" minlength="2" maxlength="300" rows="3" required placeholder="مثلاً: وقتی ماشینم خراب شد آمد کمک."></textarea></div>
      <button class="btn primary wide" type="submit">${i('sparkles')}ثبت امتیاز مثبت</button>
      <p class="sheet-foot">روزی یک امتیاز مثبت می‌توانی بدهی، و به هر نفر هفته‌ای یک بار. دلیلش در گروه اعلام می‌شود.</p></form>`);
  });
}

function newsSheet() {
  requireMember(() => openSheet('برای جمع بنویس', 'خبر تازه یا قرار بعدی.', `<form id="newsForm">
    <div class="field"><label for="newsText">چه خبر؟</label><textarea id="newsText" name="content" minlength="2" maxlength="500" rows="5" required placeholder="زمان، مکان و چیزی که بقیه باید بدانند…"></textarea></div>
    <button class="btn primary wide" type="submit">${i('send')}انتشار خبر</button></form>`));
}

function abilitySheet() {
  requireMember(() => openSheet('توانایی شخصی', 'با چه ویژگی‌ای می‌شناسندت؟', `<form id="abilityForm">
    <div class="field"><label class="sr-only" for="abilityText">توانایی شخصی</label><input id="abilityText" name="ability" type="text" minlength="2" maxlength="48" required value="${e(state.me?.ability || '')}"></div>
    <button class="btn primary wide" type="submit">ذخیره</button></form>`));
}

function memberSheet(id) {
  const m = memberById(id);
  if (!m) return;
  const own = m.id === ME_ID, s = summarize(m);
  const mine = state.ratings.myRatings?.[m.id] || {}, avg = state.ratings.averages?.[m.id] || {};
  const STATS = STAT_DEFS;
  openSheet('کارت عضو', '', `<div class="member-summary">${avatarHtml(m.name, m.id, 64, 'lg')}<div><h3>${e(m.name)}</h3>${m.username ? `<p><bdi>@${e(m.username)}</bdi></p>` : ''}</div></div>
    ${m.ability ? `<p class="form-help">${e(m.ability)}</p>` : ''}
    <div class="member-metrics"><div><strong>${signed(s.final)}</strong><small>امتیاز</small></div><div><strong>${signed(s.plus)}</strong><small>امتیاز مثبت</small></div><div><strong>${toFa(s.strikesLeft)}</strong><small>استرایک</small></div></div>
    ${statBars(m)}
    ${own ? `<button class="btn soft wide" data-go="me">پروفایل من</button>` : state.mode === 'live' ? `<button class="btn primary wide" data-action="give-plus" data-id="${m.id}">${i('sparkles')}امتیاز برای کار خوب</button>` : ''}
    ${!own && state.mode === 'live' && state.me ? `<details class="rating-details"><summary>نظرت درباره‌ی آمار ${i('chevron-down')}</summary><form id="ratingForm" data-member="${m.id}">
      ${STATS.map(([k, label]) => `<div class="rate-row"><label for="rate-${k}">${label}</label><input type="range" id="rate-${k}" name="${k}" min="0" max="100" value="${mine[k] ?? Math.round(avg[k]?.avg ?? m.ratingAvg?.[k] ?? 50)}"><output id="out-${k}">${toFa(mine[k] ?? Math.round(avg[k]?.avg ?? m.ratingAvg?.[k] ?? 50))}</output></div>`).join('')}
      <button class="btn soft wide" type="submit">ذخیره‌ی نظر</button></form></details>` : ''}
    ${isAdmin && !own ? `<button class="btn danger wide gap" data-action="delete-member" data-id="${m.id}">حذف عضو</button>` : ''}`);
}

/* ---------------------------------------------------------- profile photo */
function photoSheet() {
  const me = state.me, has = !!memberById(me.id)?.photo;
  openSheet('عکس پروفایل', 'همه‌ی بچه‌ها همین رو کنار اسمت می‌بینن', `
    <div class="photo-preview">${avatarHtml(me.name, me.id, 120, 'lg')}</div>
    <div class="button-row"><button class="btn primary" data-action="photo-pick">${i('camera')}${has ? 'عوض کردن عکس' : 'انتخاب عکس'}</button>
    ${has ? '<button class="btn danger" data-action="photo-remove">حذف عکس</button>' : ''}</div>
    <p class="form-help">وسط عکس به شکل مربع بریده می‌شه.</p>`);
}
function pickProfilePhoto() {
  let input = document.getElementById('profilePhotoInput');
  if (!input) {
    input = document.createElement('input');
    input.type = 'file'; input.accept = 'image/*'; input.id = 'profilePhotoInput'; input.hidden = true;
    document.body.appendChild(input);
    input.addEventListener('change', () => { const f = input.files && input.files[0]; input.value = ''; if (f) uploadProfilePhoto(f); });
  }
  input.click();
}
/* Centre-crop to a square and shrink to 320px, so the upload is a few dozen KB. */
function squarePhoto(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file), img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      const side = Math.min(img.width, img.height), out = 320;
      const c = document.createElement('canvas');
      c.width = c.height = out;
      c.getContext('2d').drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, out, out);
      c.toBlob(b => (b ? resolve(b) : reject(new Error('encode'))), 'image/jpeg', 0.85);
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('not an image')); };
    img.src = url;
  });
}
async function uploadProfilePhoto(file) {
  let blob;
  try { blob = await squarePhoto(file); } catch (_) { showToast('این فایل عکس نیست.', 'bad'); return; }
  showToast('در حال آپلود عکس…');
  const res = await fetch(API_BASE + '/api/avatar', { method: 'POST', headers: { ...authHeaders(), 'Content-Type': 'image/jpeg' }, body: blob }).catch(() => null);
  const body = res ? await res.json().catch(() => null) : null;
  if (!res || res.status !== 200 || !body?.photo) { showToast('عکس ذخیره نشد، دوباره امتحان کن.', 'bad'); return; }
  const m = memberById(state.me.id);
  if (m) m.photo = body.photo;
  photoUrls[`${state.me.id}:${body.photo}`] = URL.createObjectURL(blob);   // show it right away
  haptic('medium');
  closeSheet();
  render();
  showToast('عکس پروفایلت عوض شد 📸');
}

function rulesSheet() {
  openSheet('قانون دادگاه و امتیازها', 'همان قانون ربات.', `<ul class="rules-list">
    <li>اخطار ۱ امتیاز منفی، استرایک ۳ امتیاز منفی، امتیاز مثبت ۱ امتیاز.</li>
    <li>هر ۵ امتیاز مثبت یک استرایک را پاک می‌کند؛ بعد هر ۳ امتیاز مثبت یک اخطار.</li>
    <li>با ۳ استرایک باقی‌مانده: یک روز میوت. با ۵ استرایک: اخراج از گروه.</li>
    <li>هر عضو می‌تواند پرونده باز کند و زمان رأی‌گیری را انتخاب کند (۵ دقیقه تا ۱ روز)؛ تا پایانش می‌شود رأی را عوض کرد.</li>
    <li>از تاریخچه می‌شود برای هر استرایک «درخواست تجدیدنظر» داد؛ اگر «پاک شود» بیشتر از «بماند» شود، همان استرایک برداشته می‌شود. هر پرونده یک بار.</li>
    <li>کسی که پرونده درباره‌ی اوست رأی نمی‌دهد. استرایک بیشتر یا مساوی = استرایک؛ بخشش بیشتر = یک استرایک قبلی پاک می‌شود؛ بدون رأی = بدون تغییر.</li>
    <li>هر عضو روزی یک امتیاز مثبت با دلیل می‌تواند بدهد، و به هر نفر هفته‌ای یک بار.</li>
    <li>امتیاز لیگ ماهانه جداست و روی این امتیازها اثری ندارد.</li></ul>`);
}

function menuSheet() {
  const row = (attr, icon, title, tone) => `<button class="menu-row" ${attr}><span class="menu-ic ${tone}">${i(icon)}</span><span class="menu-text">${title}</span>${i('chevron-left')}</button>`;
  openSheet('منو', '', `${state.me ? `<button class="menu-person" data-go="me">${avatarHtml(state.me.name, state.me.id, 46)}<span><strong>${e(state.me.name)}</strong><small>پروفایل و امتیازها</small></span>${i('chevron-left')}</button>` : ''}
    <div class="menu-list">${row('data-action="new-case"', 'scale', 'پرونده‌ی جدید', 'red')}${row('data-action="give-plus"', 'sparkles', 'امتیاز مثبت', 'green')}${row('data-action="write-news"', 'newspaper', 'نوشتن خبر', 'blue')}
    <hr>${row('data-go="rankings"', 'trophy', 'رتبه‌بندی', 'yellow')}${row('data-go="news"', 'newspaper', 'خبرها', 'blue')}${row('data-action="history"', 'clock-3', 'تاریخچه‌ی پرونده‌ها', 'orange')}${row('data-action="rules"', 'shield-check', 'قانون‌ها', 'teal')}${row('data-action="theme"', theme() === 'dark' ? 'sun' : 'moon', theme() === 'dark' ? 'حالت روشن' : 'حالت تیره', 'pink')}${STANDALONE ? '' : row('data-action="install"', 'arrow-down-to-line', 'نصب روی صفحه‌ی گوشی', 'green')}</div>`);
}

function confirmSheet(title, text, action, id, label) {
  openSheet(title, '', `<p class="form-help">${text}</p><div class="button-row"><button class="btn danger" data-action="${action}" data-id="${id}">${label}</button><button class="btn soft" data-action="close-sheet">انصراف</button></div>`);
}

/* ---------------------------------------------------------- theme */
const THEME_KEY = 'azizam-theme';
function theme() { try { return localStorage.getItem(THEME_KEY) || 'dark'; } catch (_) { return 'dark'; } }
function applyTheme() {
  const t = theme();
  document.documentElement.dataset.theme = t;
  const bg = t === 'dark' ? '#131f24' : '#f7f7f5';
  document.querySelector('meta[name="theme-color"]').content = bg;
  try { tg?.setHeaderColor?.(bg); tg?.setBackgroundColor?.(bg); } catch (_) { /* older clients */ }
}

/* ---------------------------------------------------------- countdowns */
let countdownTimer;
function startCountdowns() {
  clearInterval(countdownTimer);
  const els = () => $$('#content [data-closes]');
  if (!els().length) return;
  countdownTimer = setInterval(() => {
    let ended = false;
    els().forEach(el => {
      const left = Math.max(0, Math.round((new Date(el.dataset.closes) - nowServer()) / 1000));
      el.textContent = left ? clock(left) : 'تمام شد';
      if (!left && !el.dataset.done) { el.dataset.done = '1'; ended = true; }
    });
    if (ended) setTimeout(refresh, 1500);
  }, 1000);
}

/* ---------------------------------------------------------- actions */
async function act(path, payload, okText, after) {
  const { status, body } = await post(path, payload);
  if (status === 200 && body?.ok !== false) {
    if (okText) showToast(okText);
    haptic('light');
    if (after) after(body);
    await refresh();
    return body || {};
  }
  showToast(errText(body, status), 'bad');
  return null;
}

document.addEventListener('click', ev => {
  const p = ev.target.closest('[data-me-panel]');
  if (p) { state.mePanel = p.dataset.mePanel; haptic('light'); render(); }
});
document.addEventListener('click', async ev => {
  const go = ev.target.closest('[data-go]');
  if (go) { haptic('light'); showScreen(go.dataset.go); return; }
  const nav = ev.target.closest('.nav-btn');
  if (nav) { haptic('light'); showScreen(nav.dataset.screen); return; }
  const el = ev.target.closest('[data-action]');
  if (!el) return;
  const a = el.dataset.action;
  if (a === 'close-sheet') closeSheet();
  if (a === 'menu') menuSheet();
  if (a === 'retry') refresh();
  if (a === 'register') registerSheet();
  if (a === 'login') loginSheet();
  if (a === 'login-restart') { writeStore(PENDING_KEY, null); loginSheet(); }
  if (a === 'install') installSheet();
  if (a === 'install-now') promptInstall();
  if (a === 'open-browser') { try { tg.openLink(appUrl()); } catch (_) { location.href = appUrl(); } }
  if (a === 'logout') confirmSheet('خروج از حساب', 'از حساب تلگرامت در این گوشی خارج شوی؟ برای ورود دوباره باید در ربات تأیید کنی.', 'confirm-logout', '', 'خروج');
  if (a === 'confirm-logout') { await fetch(API_BASE + '/api/auth/logout', { method: 'POST', headers: authHeaders() }).catch(() => null); writeStore(SESSION_KEY, null); location.reload(); }
  if (a === 'new-case') newCaseSheet();
  if (a === 'give-plus') plusSheet(Number(el.dataset.id) || null);
  if (a === 'write-news') newsSheet();
  if (a === 'edit-ability') abilitySheet();
  if (a === 'rules') rulesSheet();
  if (a === 'photo') requireMember(photoSheet);
  if (a === 'photo-pick') pickProfilePhoto();
  if (a === 'photo-remove') {
    const r = await post('/api/avatar/remove');
    if (r.status === 200) { const m = memberById(state.me.id); if (m) m.photo = null; closeSheet(); render(); showToast('عکس حذف شد.'); }
    else showToast('حذف نشد.', 'bad');
  }
  if (a === 'member') memberSheet(Number(el.dataset.id));
  if (a === 'history') { state.caseView = 'history'; showScreen('cases'); }
  if (a === 'back') history.back();
  if (a === 'appeal') appealSheet(Number(el.dataset.case));
  if (a === 'push-toggle') {
    if (pushState === 'on') pushOnSheet();
    else if (pushState === 'denied') showToast('از تنظیمات گوشی، اعلان‌های این اپ را باز کن.', 'warn');
    else enablePush();
  }
  if (a === 'push-test') { closeSheet(); testPush(); }
  if (a === 'push-off-ask') confirmSheet('خاموش کردن اعلان‌ها', 'دیگر خبر پرونده‌ها و خبرهای تازه روی این گوشی نمی‌آید.', 'push-off', '', 'خاموش کن');
  if (a === 'push-off') { closeSheet(); disablePush(); }
  if (a === 'push-dismiss') { try { localStorage.setItem(PUSH_DISMISS_KEY, '1'); } catch (_) { /* ok */ } render(); }
  if (a === 'case-view') { state.caseView = el.dataset.view; render(); }
  if (a === 'react-picker') { const id = Number(el.dataset.news); state.picker = state.picker === id ? null : id; render(); }
  if (a === 'react') {
    requireMember(async () => {
      const id = Number(el.dataset.news), key = el.dataset.r;
      const n = state.news.find(x => x.id === id);
      if (!n) return;
      const before = { reactions: { ...(n.reactions || {}) }, myReactions: [...(n.myReactions || [])] };
      const had = before.myReactions.includes(key);
      n.reactions = { ...before.reactions, [key]: Math.max(0, (before.reactions[key] || 0) + (had ? -1 : 1)) };
      if (!n.reactions[key]) delete n.reactions[key];
      n.myReactions = had ? before.myReactions.filter(k => k !== key) : [...before.myReactions, key];
      state.picker = null;
      render();
      haptic(had ? 'light' : 'medium');
      if (!had) {
        const chip = $(`.react[data-news="${id}"][data-r="${key}"]`);
        chip?.classList.add(key === 'lame' ? 'wobble' : 'popped');
        if (key === 'lame') showToast('تافهههه!', 'warn');
        if (key === 'halal') { showToast('حلال اولسون!'); burst(chip, ['#58cc02', '#ffc800', '#1cb0f6']); }
        if (key === 'dgaf') showToast('به کیرم!');
        const r = REACTIONS.find(x => x.k === key);
        if (r?.rain) { markRainSeen(id, key); emojiRain(r.rain); }
        else if (r?.e) emojiPop(chip, r.e, 8);
      }
      const { status, body } = await post('/api/news/react', { news_id: id, reaction: key });
      if (status === 200 && body?.ok) { n.reactions = body.reactions; n.myReactions = body.myReactions; }
      else { Object.assign(n, before); render(); showToast(errText(body, status), 'bad'); }
    });
  }
  if (a === 'theme') { try { localStorage.setItem(THEME_KEY, theme() === 'dark' ? 'light' : 'dark'); } catch (_) { /* ok */ } applyTheme(); closeSheet(); render(); }
  if (a === 'vote') {
    requireMember(async () => {
      const choice = el.closest('[data-choice]').dataset.choice;
      const res = await act('/api/strike-vote-vote', { vid: Number(el.dataset.case), vote: choice }, choice === 'strike' ? 'استرایک ثبت شد؛ تا پایان زمان می‌توانی عوضش کنی.' : 'بخشش ثبت شد؛ تا پایان زمان می‌توانی عوضش کنی.');
      if (res) {
        const btn = $(`[data-action="vote"][data-case="${el.dataset.case}"][data-choice="${choice}"]`);
        btn?.querySelector('b')?.classList.add('count-pop');
        burst(btn, choice === 'strike' ? ['#ff4b4b', '#ff9600', '#ffc800'] : ['#58cc02', '#1cb0f6', '#2ec5b6']);
      }
    });
  }
  if (a === 'close-case') await act('/api/strike-vote-close', { vid: Number(el.dataset.case) }, 'نتیجه اعلام شد.');
  if (a === 'admin-unstrike') { const id = Number($('#adminMember').value); confirmSheet('حذف یک استرایک', `یک استرایک از «${e(nameOf(id))}» حذف شود؟`, 'confirm-unstrike', id, 'حذف یک استرایک'); }
  if (a === 'admin-clear') { const id = Number($('#adminMember').value); confirmSheet('پاک کردن همه', `همه‌ی استرایک‌های «${e(nameOf(id))}» پاک شوند؟`, 'confirm-clear', id, 'پاک کردن همه'); }
  if (a === 'confirm-unstrike') { closeSheet(); await act('/api/unstrike', { target_id: Number(el.dataset.id) }, 'یک استرایک حذف شد.'); }
  if (a === 'confirm-clear') { closeSheet(); await act('/api/clearstrikes', { target_id: Number(el.dataset.id) }, 'استرایک‌ها پاک شد.'); }
  if (a === 'delete-member') confirmSheet('حذف عضو', `«${e(nameOf(el.dataset.id))}» و همه‌ی امتیازهایش از دیتابیس حذف شود؟ این کار برگشت ندارد.`, 'confirm-delete', el.dataset.id, 'حذف عضو');
  if (a === 'confirm-delete') { closeSheet(); await act('/api/delmember', { target_id: Number(el.dataset.id) }, 'عضو حذف شد.'); }
});

document.addEventListener('input', ev => {
  if (ev.target.id?.startsWith('rate-')) $('#out-' + ev.target.name).textContent = toFa(ev.target.value);
});

document.addEventListener('submit', async ev => {
  const form = ev.target;
  if (!form.id) return;
  ev.preventDefault();
  const v = Object.fromEntries(new FormData(form));
  const button = form.querySelector('[type="submit"]');
  if (button) button.disabled = true;
  try {
    if (form.id === 'registerForm') {
      const name = (v.name || '').trim();
      if (name.length < 2) { showToast('نام را با حداقل دو نویسه بنویس.', 'bad'); return; }
      const res = await act('/api/register', { name }, 'به برادری خوش آمدی!');
      if (res) { closeSheet(); burst(null, ['#58cc02', '#1cb0f6', '#ffc800']); const next = afterRegister; afterRegister = null; if (next) setTimeout(next, 300); }
    }
    if (form.id === 'caseForm') {
      const target = Number(v.target);
      if (!target) { showToast('یک عضو انتخاب کن.', 'bad'); return; }
      const minutes = Number(v.minutes) || 5;
      const lengthLabel = (CASE_LENGTHS.find(([m]) => m === minutes) || CASE_LENGTHS[0])[1];
      const res = await act('/api/strike-vote-start', { target_id: target, reason: (v.reason || '').trim(), minutes }, `پرونده ثبت شد؛ رأی‌گیری ${lengthLabel} باز است.`);
      if (res) { closeSheet(); state.caseView = 'open'; showScreen('cases'); burst(null, ['#ff9600', '#ff4b4b', '#ffc800']); }
    }
    if (form.id === 'appealForm') {
      const minutes = Number(v.minutes) || 5;
      const lengthLabel = (CASE_LENGTHS.find(([m]) => m === minutes) || CASE_LENGTHS[0])[1];
      const res = await act('/api/strike-appeal', { case_id: Number(form.dataset.case), reason: (v.reason || '').trim(), minutes }, `تجدیدنظر شروع شد؛ رأی‌گیری ${lengthLabel} باز است.`);
      if (res) { closeSheet(); state.caseView = 'open'; showScreen('cases'); }
    }
    if (form.id === 'plusForm') {
      const target = Number(v.target);
      if (!target) { showToast('یک عضو انتخاب کن.', 'bad'); return; }
      const res = await act('/api/plus', { target_id: target, reason: (v.reason || '').trim() }, `یک امتیاز مثبت برای ${nameOf(target)} ثبت شد.`);
      if (res) { closeSheet(); burst(null, ['#ffc800', '#58cc02', '#ff86d0', '#1cb0f6']); }
    }
    if (form.id === 'newsForm') {
      const res = await act('/api/news', { content: (v.content || '').trim() }, 'خبرت منتشر شد.');
      if (res) { closeSheet(); showScreen('news'); }
    }
    if (form.id === 'abilityForm') {
      const res = await act('/api/ability', { ability: (v.ability || '').trim().replace(/\s+/g, ' ') }, 'توانایی‌ات ذخیره شد.');
      if (res) closeSheet();
    }
    if (form.id === 'ratingForm') {
      const target = Number(form.dataset.member), mine = state.ratings.myRatings?.[target] || {};
      let ok = true;
      for (const [k, val] of Object.entries(v)) {
        const value = Number(val);
        if (mine[k] === value) continue;
        const { status } = await post('/api/rate-stat', { target_id: target, stat: k, value });
        ok = ok && status === 200;
      }
      showToast(ok ? 'نظرت ذخیره شد.' : 'بخشی از نظرت ذخیره نشد.', ok ? 'ok' : 'bad');
      if (ok) { closeSheet(); await refresh(); }
    }
  } finally {
    if (button) button.disabled = false;
  }
});

sheet().addEventListener('close', () => {
  document.body.style.overflow = '';
  if (!sheet().open && history.state?.sheet) popSheetEntry();   // closed without us: drop its history entry
  syncBackButton();
});
sheet().addEventListener('cancel', ev => { ev.preventDefault(); closeSheet(); });   // Esc: animate like a swipe
sheet().addEventListener('click', ev => {
  if (ev.target !== sheet()) return;
  const r = sheet().getBoundingClientRect();
  if (ev.clientX < r.left || ev.clientX > r.right || ev.clientY < r.top || ev.clientY > r.bottom) closeSheet();
});

/* ---------------------------------------------------------- app shell gestures */
function setupShell() {
  // Header hairline only once content scrolls under it.
  const header = $('.app-header');
  let ticking = false;
  addEventListener('scroll', () => {
    if (ticking) return;
    ticking = true;
    requestAnimationFrame(() => { header.classList.toggle('scrolled', window.scrollY > 4); ticking = false; });
  }, { passive: true });

  if (!TG_AUTH) setupPullToRefresh();   // inside Telegram, swiping down belongs to Telegram
  setupSheetDrag();
}

/* Pull down at the top of a screen to refresh. The indicator follows the finger with friction,
   turns blue when letting go will refresh, and spins fast while loading. */
function setupPullToRefresh() {
  const ptr = document.createElement('div');
  ptr.className = 'ptr';
  ptr.setAttribute('aria-hidden', 'true');
  ptr.innerHTML = i('refresh-cw');
  document.body.append(ptr);
  const MAX = 96, TRIGGER = 62;
  let start = null, pull = 0, busy = false;
  const place = (y, spin = 0) => { ptr.style.transform = `translate(-50%, ${y - 56}px) rotate(${spin}deg)`; };
  addEventListener('touchstart', ev => {
    if (busy || window.scrollY > 0 || sheet().open || ev.touches.length > 1 || document.querySelector('.lg-intro')) return;
    start = { x: ev.touches[0].clientX, y: ev.touches[0].clientY, decided: false };
    pull = 0;
  }, { passive: true });
  addEventListener('touchmove', ev => {
    if (!start) return;
    const dx = ev.touches[0].clientX - start.x, dy = ev.touches[0].clientY - start.y;
    if (!start.decided) {
      if (Math.abs(dx) < 6 && Math.abs(dy) < 6) return;
      if (dy <= 0 || Math.abs(dx) > dy || window.scrollY > 0) { start = null; return; }   // a scroll or a sideways swipe
      start.decided = true;
      ptr.classList.add('pulling');
    }
    pull = MAX * (1 - Math.exp(-Math.max(0, dy) / 170));   // friction: never a hard stop
    place(pull, pull * 3.2);
    ptr.style.opacity = String(Math.min(1, pull / TRIGGER));
    ptr.classList.toggle('ready', pull >= TRIGGER);
  }, { passive: true });
  const end = async () => {
    if (!start) return;
    const go = start.decided && pull >= TRIGGER;
    start = null;
    ptr.classList.remove('pulling', 'ready');
    if (!go) { place(0); ptr.style.opacity = '0'; return; }
    busy = true;
    haptic('medium');
    place(TRIGGER);
    ptr.classList.add('spinning');
    await Promise.all([refresh(), new Promise(r => setTimeout(r, 450))]);   // long enough to read as "done"
    ptr.classList.remove('spinning');
    place(0);
    ptr.style.opacity = '0';
    busy = false;
  };
  addEventListener('touchend', end, { passive: true });
  addEventListener('touchcancel', end, { passive: true });
}

/* Drag a sheet down by its handle or title. It follows the finger, resists being pulled up,
   and closes on a long drag or a quick flick; otherwise it springs back. */
function setupSheetDrag() {
  const el = sheet();
  let drag = null;
  el.addEventListener('pointerdown', ev => {
    if (!ev.target.closest('.sheet-grab, .sheet-heading') || ev.target.closest('button, a, input, select, textarea')) return;
    if (el.scrollTop > 0 || el.dataset.closing || ev.button > 0) return;
    drag = { id: ev.pointerId, y: ev.clientY, t: performance.now(), dy: 0, last: [] };
    el.setPointerCapture(ev.pointerId);
  });
  el.addEventListener('pointermove', ev => {
    if (!drag || ev.pointerId !== drag.id) return;
    const raw = ev.clientY - drag.y;
    drag.dy = raw >= 0 ? raw : -Math.sqrt(-raw) * 2;
    drag.last.push([performance.now(), raw]);
    if (drag.last.length > 5) drag.last.shift();
    el.style.transform = `translateY(${drag.dy}px)`;
  });
  const release = ev => {
    if (!drag || ev.pointerId !== drag.id) return;
    const { dy, last } = drag;
    drag = null;
    const [t0, y0] = last[0] || [0, 0], [t1, y1] = last[last.length - 1] || [1, 0];
    const velocity = (y1 - y0) / Math.max(1, t1 - t0);   // px/ms over the last few moves
    if (dy > 120 || (dy > 24 && velocity > 0.45)) { el.dataset.dragY = String(dy); haptic('light'); closeSheet(); return; }
    el.style.transform = '';
    if (dy) el.animate([{ transform: `translateY(${dy}px)` }, { transform: 'translateY(0)' }], { duration: 320, easing: 'cubic-bezier(.32,.72,0,1)' });
  };
  el.addEventListener('pointerup', release);
  el.addEventListener('pointercancel', release);
}

/* ---------------------------------------------------------- start */
async function init() {
  try { tg?.ready?.(); tg?.expand?.(); } catch (_) { /* ok */ }
  applyTheme();
  $('#brandIcon').innerHTML = '<img src="assets/app-icons/logo-96.png" alt="" width="42" height="42" decoding="async">';
  $('#menuChevron').innerHTML = i('chevron-down');
  $$('[data-icon]').forEach(el => { el.innerHTML = i(el.dataset.icon); });
  history.replaceState({ screen: 'home' }, '');
  try { tg?.BackButton?.onClick?.(() => history.back()); } catch (_) { /* ok */ }
  render();
  setupShell();
  registerWorker();
  if (!TG_AUTH && !appSession && readStore(PENDING_KEY)) loginSheet();   // came back from Telegram
  navigator.serviceWorker?.addEventListener('message', ev => { if (ev.data?.type === 'open-screen') showScreen(ev.data.screen); });
  await loadAll();
  render();
  $('#content').animate([{ opacity: 0 }, { opacity: 1 }], { duration: 220, easing: 'ease-out' });
  // opened from a notification (?screen=) or a group post's t.me/<bot>?startapp=<screen> button
  const fromUrl = new URLSearchParams(location.search).get('screen');
  const wanted = fromUrl || tg?.initDataUnsafe?.start_param;
  if (fromUrl) history.replaceState({ screen: 'home' }, '', location.pathname);
  if (wanted && TITLES[wanted] && wanted !== 'home') showScreen(wanted);
  readPushState().then(() => { if (state.screen === 'home' || state.screen === 'me') render(); });
  window.loadFap?.().then(() => { if (state.screen === 'home' || state.screen === 'news') render(); });   // live banner, tab dot, news announcements
  // Live counts: every 15s while a case is open (others' votes show up quickly), otherwise every
  // minute, and right away when the app comes back from the background (phones pause timers there).
  let lastRefresh = Date.now();
  const quietRefresh = () => { lastRefresh = Date.now(); refresh(); };
  setInterval(() => {
    if (document.visibilityState !== 'visible' || state.mode !== 'live' || sheet().open) return;
    const every = window.fapIsLive?.() ? 10000 : state.cases.length ? 15000 : 60000;   // someone going: near-live
    if (Date.now() - lastRefresh >= every) quietRefresh();
  }, 5000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && state.mode === 'live' && Date.now() - lastRefresh > 5000) quietRefresh();
  });
}
document.addEventListener('DOMContentLoaded', init);
