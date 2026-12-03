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
const haptic = kind => { try { tg?.HapticFeedback?.impactOccurred?.(kind || 'light'); } catch (_) { /* ok */ } };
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
const TONES = ['green', 'pink', 'blue', 'orange'];
const initial = name => [...(name || '؟').trim()][0] || '؟';
function avatarHtml(name, id, size = 44, extra = '') {
  const tone = TONES[Math.abs(Number(id) || 0) % TONES.length];
  const style = size ? ` style="--s:${size}px"` : '';
  return `<span class="avatar t-${tone} ${extra}"${style} aria-hidden="true">${e(initial(name))}</span>`;
}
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
  if (window.loadLeague) { await window.loadLeague(); if (state.screen === 'league') window.renderLeague?.(); else window.renderHomeLeague?.(); }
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
const TITLES = { home: 'خانه', cases: 'پرونده‌ها', league: 'لیگ', me: 'من', rankings: 'رتبه‌بندی', news: 'خبرها' };
function showScreen(name) {
  state.screen = TITLES[name] ? name : 'home';
  render();
  window.scrollTo({ top: 0, behavior: 'instant' });
  if (state.screen === 'league' && window.onLeagueShow) window.onLeagueShow();
}

function render() {
  renderStatus();
  const views = { home: homeView, cases: casesView, league: () => '<div id="leagueBox"></div>', me: meView, rankings: rankingsView, news: newsView };
  $('#content').innerHTML = views[state.screen]();
  const navName = { rankings: 'home', news: 'home' }[state.screen] || state.screen;
  $$('.nav-btn').forEach(b => b.toggleAttribute('aria-current', b.dataset.screen === navName));
  $('#caseBadge').hidden = !pendingCases().length;
  document.title = `${TITLES[state.screen]}، عزیزم`;
  if (state.screen === 'home') window.renderHomeLeague?.();
  if (state.screen === 'league') window.renderLeague?.();
  startCountdowns();
}

/* ---------------------------------------------------------- shared bits */
const heading = (title, sub = '', action = '') => `<div class="page-heading"><div><h1>${title}</h1>${sub ? `<p class="muted">${sub}</p>` : ''}</div>${action}</div>`;
const empty = (icon, title, text, action = '') => `<div class="empty">${i(icon)}<h3>${title}</h3><p>${text}</p>${action}</div>`;
const person = (m, sub) => `<div class="person">${avatarHtml(m?.name, m?.id)}<div class="person-text"><strong>${e(m?.name || 'عضو پیشین')}</strong>${sub ? `<small>${sub}</small>` : ''}</div></div>`;
const pendingCases = () => state.cases.filter(c => c.target_id !== ME_ID && !c.my_vote);
const nowServer = () => Date.now() + state.serverOffset;
const secondsLeft = c => Math.max(0, Math.round((new Date(c.closes_at) - nowServer()) / 1000));
const clock = s => `${toFa(Math.floor(s / 60))}:${toFa(String(s % 60).padStart(2, '0'))}`;

function ballot(c, featured = false) {
  const own = c.target_id === ME_ID, voted = c.my_vote, total = c.strikes + c.clears;
  const target = memberById(c.target_id) || { id: c.target_id, name: c.target_name };
  const left = secondsLeft(c);
  const canClose = !left && (c.proposer_id === ME_ID || isAdmin);
  return `<article class="ballot ${featured ? 'featured' : ''}" data-voted="${voted || ''}">
    <div class="ballot-top"><span class="case-ref">پرونده‌ی ${toFa(c.id)}</span><span class="badge ${voted ? 'green' : ''}">${voted ? i('check') + 'رأی‌ات ثبت شده' : own ? 'درباره‌ی توست' : 'منتظر رأی تو'}</span></div>
    ${person(target, `ثبت‌شده توسط ${e(c.proposer_name || nameOf(c.proposer_id))}`)}
    ${c.reason ? `<p class="case-reason">${e(c.reason)}</p>` : ''}
    ${own ? '<div class="note blue">این پرونده درباره‌ی توست؛ نمی‌توانی رأی بدهی.</div>' : `<div class="vote-options">
      ${['strike', 'clear'].map(ch => `<button class="vote-button" data-choice="${ch}" aria-pressed="${voted === ch}" data-action="vote" data-case="${c.id}" ${left ? '' : 'disabled'}>
        <span><i class="vote-ic">${i(voted === ch ? 'check' : ch === 'strike' ? 'x' : 'sparkles')}</i>${ch === 'strike' ? 'استرایک' : 'بخشش'}</span><b>${toFa(ch === 'strike' ? c.strikes : c.clears)}</b></button>`).join('')}
    </div>`}
    <div class="vote-progress" role="img" aria-label="${toFa(c.strikes)} استرایک، ${toFa(c.clears)} بخشش"><span style="width:${total ? c.strikes / total * 100 : 0}%"></span></div>
    <div class="ballot-footer"><span>${i('users')}${toFa(total)} رأی</span><span class="timer">${i('clock-3')}<span data-closes="${e(c.closes_at)}">${left ? clock(left) : 'تمام شد'}</span></span></div>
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
  const top = sortedByFinal().slice(0, 3);
  const news = state.news[0];
  const todo = [];
  if (featured) todo.push(ballot(featured, true));
  todo.push('<div id="homeLeague" class="home-league"></div>');
  if (!featured) todo.push(`<div class="todo-row calm"><span class="todo-ico green">${i('check-check')}</span><span class="todo-text"><strong>پرونده‌ای برای رأی نداری</strong><small>${state.cases.length ? `${toFa(state.cases.length)} پرونده‌ی باز دیگر هست` : 'دادگاه امروز آرام است'}</small></span></div>`);
  return `<section class="me-card ${pend.length ? 'is-pending' : ''}">
      <div class="me-top">${avatarHtml(me?.name || tgUser?.first_name, me?.id || ME_ID, 64, 'lg')}<div class="me-hello"><p class="greeting">${me ? `سلام ${e(me.name)}` : tgUser ? `سلام ${e(tgUser.first_name)}` : 'سلام!'}</p><h1>${title}</h1></div></div>
      ${me ? `<button class="me-stats" data-go="me" aria-label="امتیازهای من"><span><b>${signed(s.final)}</b><small>امتیاز</small></span><span><b>${toFa(rankOf(me.id))}</b><small>رتبه</small></span><span><b>${toFa(s.strikesLeft)}</b><small>استرایک</small></span></button>`
        : state.mode === 'live' ? `<button class="btn on-card wide" data-action="register">${i('plus')}عضویت در برادری</button>`
        : !TG_AUTH && state.mode !== 'loading' && state.mode !== 'offline' ? `<button class="btn on-card wide" data-action="login">${i('send')}ورود با تلگرام</button>` : ''}
    </section>
    <nav class="quick" aria-label="کارهای سریع">
      <button class="qa red" data-action="new-case"><span>${i('scale')}</span>پرونده</button>
      <button class="qa green" data-action="give-plus"><span>${i('sparkles')}</span>امتیاز مثبت</button>
      <button class="qa blue" data-action="write-news"><span>${i('newspaper')}</span>خبر</button>
      <button class="qa orange" data-go="league"><span>${i('flame')}</span>لیگ</button>
    </nav>
    <div class="stack">
      <section><div class="section-heading"><h2>امروز</h2>${state.cases.length ? `<button class="link-btn" data-go="cases">همه‌ی پرونده‌ها ${i('chevron-left')}</button>` : ''}</div>
        <div class="todo">${todo.join('')}</div>
        ${others.length ? `<div class="surface compact-list">${others.slice(0, 3).map(c => `<button class="compact-row" data-go="cases">${person(memberById(c.target_id) || { id: c.target_id, name: c.target_name }, c.target_id === ME_ID ? 'درباره‌ی توست' : c.my_vote ? 'رأی‌ات ثبت شده' : 'منتظر رأی تو')}<span class="muted small">دیدن</span>${i('chevron-left')}</button>`).join('')}</div>` : ''}
      </section>
      ${top.length ? `<section><div class="section-heading"><h2>بالای جدول</h2><button class="link-btn" data-go="rankings">رتبه‌بندی ${i('chevron-left')}</button></div>
        <div class="top3">${top.map((m, k) => `<button class="top3-card t${k + 1}" data-action="member" data-id="${m.id}">${k === 0 ? `<span class="top3-crown">${i('crown')}</span>` : ''}${avatarHtml(m.name, m.id, 58, 'lg')}<i class="medal m${k + 1}">${toFa(k + 1)}</i><strong>${e(m.name)}</strong><span class="points">${signed(m.final)}</span></button>`).join('')}</div></section>` : ''}
      <section><div class="section-heading"><h2>خبر تازه</h2><button class="link-btn" data-go="news">همه ${i('chevron-left')}</button></div>
        ${news ? `<button class="news-peek" data-go="news">${avatarHtml(news.author_name, news.author_id, 38)}<span><small>${e(news.author_name || 'ناشناس')}، ${fmtDate(news.created_at)}</small><strong>${e(news.content.length > 120 ? news.content.slice(0, 120) + '…' : news.content)}</strong>${reactSummary(news) ? `<em class="peek-reacts">${reactSummary(news)}</em>` : ''}</span></button>`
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

function historyCard(c) {
  const result = c.winner === 'strike' ? ['red', 'scale', 'استرایک ثبت شد'] : c.winner === 'clear' ? ['green', 'check', 'بخشیده شد'] : ['', 'clock-3', 'بدون رأی'];
  return `<article class="history-card">
    <div class="history-meta"><span>پرونده‌ی ${toFa(c.id)}</span><span>${fmtDate(c.closes_at)}</span></div>
    ${person(memberById(c.target_id) || { id: c.target_id, name: c.target_name }, `ثبت‌شده توسط ${e(c.proposer_name || '')}`)}
    ${c.reason ? `<p class="case-reason">${e(c.reason)}</p>` : ''}
    <div class="history-result"><span class="badge ${result[0]}">${i(result[1])}${result[2]}</span><span>${toFa(c.strikes)} / ${toFa(c.clears)} رأی</span>${c.my_vote ? `<span class="muted small">رأی تو: ${c.my_vote === 'strike' ? 'استرایک' : 'بخشش'}</span>` : ''}</div>
  </article>`;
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
  const stats = me.stats || {}, avg = me.ratingAvg || {};
  const STATS = [['iq', 'هوش', 'blue'], ['comedy', 'طنز', 'orange'], ['simp', 'سیمپ', 'pink'], ['retardness', 'ریتاردنس', 'teal']];
  return `${heading('پروفایل من')}
  <div class="stack">
    <section class="identity">
      <div class="identity-top">${avatarHtml(me.name, me.id, 76, 'lg')}<div><h2>${e(me.name)}</h2><p class="muted">${me.username ? `<bdi>@${e(me.username)}</bdi>` : 'عضو برادری'}</p></div></div>
      <div class="identity-details"><div class="k-yellow"><strong>${signed(s.final)}</strong><small>امتیاز</small></div><div class="k-blue"><strong>${toFa(rank)}</strong><small>رتبه</small></div><div class="k-red"><strong>${toFa(s.strikesLeft)}</strong><small>استرایک</small></div></div>
      <button class="settings-row ability-row" data-action="edit-ability"><span><small>توانایی شخصی</small><strong>${e(me.ability || 'یک ویژگی برای خودت بنویس')}</strong></span>${i('chevron-left')}</button>
    </section>
    <section class="surface">
      <div class="section-heading"><h2>امتیازهای مثبت</h2><strong class="reward-total">${signed(s.plus)}</strong></div>
      <div class="plus-row"><span><b>${toFa(s.warns)}</b><small>اخطار (${toFa(s.warnsLeft)} مانده)</small></span><span><b>${toFa(s.strikes)}</b><small>استرایک (${toFa(s.strikesLeft)} مانده)</small></span></div>
      <p class="form-help">${s.strikesLeft ? `${toFa(toNext)} امتیاز مثبت دیگر تا پاک شدن یک استرایک.` : 'استرایکی نداری 🎉'} هر ۵ امتیاز مثبت یک استرایک، و بعد هر ۳ تا یک اخطار را پاک می‌کند.</p>
    </section>
    <section><div class="section-heading"><h2>آمار</h2><span class="muted small">از ۱۰۰، ادمین / نظر جمع</span></div>
      <div class="surface stat-group">${STATS.map(([k, label, tone]) => `<div class="stat-line k-${tone}"><span>${label}</span><div class="track" role="img" aria-label="${label}: ${toFa(stats[k] || 0)} (ادمین)، ${toFa(Math.round(avg[k] || 0))} (نظر جمع)"><span style="width:${Math.min(100, stats[k] || 0)}%"></span><i style="width:${Math.min(100, avg[k] || 0)}%"></i></div><strong>${toFa(stats[k] || 0)}</strong></div>`).join('')}
      <p class="form-help">نوار پررنگ: آمار ادمین، خط زیرش: میانگین نظر جمع.</p></div></section>
    ${settingsList()}
  </div>`;
}

function settingsList() {
  return `<section class="surface grouped settings">
    <button class="settings-row" data-go="rankings">${i('trophy')}<span>رتبه‌بندی</span>${i('chevron-left')}</button>
    <button class="settings-row" data-go="news">${i('newspaper')}<span>خبرها</span>${i('chevron-left')}</button>
    <button class="settings-row" data-action="history">${i('clock-3')}<span>تاریخچه‌ی پرونده‌ها</span>${i('chevron-left')}</button>
    <button class="settings-row" data-action="rules">${i('shield-check')}<span>قانون دادگاه و امتیازها</span>${i('chevron-left')}</button>
    <button class="settings-row" data-action="theme">${i(theme() === 'dark' ? 'sun' : 'moon')}<span>${theme() === 'dark' ? 'حالت روشن' : 'حالت تیره'}</span>${i('chevron-left')}</button>
    ${STANDALONE ? '' : `<button class="settings-row" data-action="install">${i('arrow-down-to-line')}<span>نصب روی صفحه‌ی گوشی</span>${i('chevron-left')}</button>`}
    ${appSession ? `<button class="settings-row" data-action="logout">${i('log-out')}<span>خروج از حساب در این گوشی</span>${i('chevron-left')}</button>` : ''}
  </section>`;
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

const REACTIONS = [
  { k: 'fire', e: '🔥' }, { k: 'laugh', e: '😂' }, { k: 'heart', e: '❤️' },
  { k: 'clap', e: '👏' }, { k: 'skull', e: '💀' }, { k: 'lame', t: 'تافهههه' },
];
const reactLabel = r => r.t ? `<span class="react-word">${r.t}</span>` : `<span class="react-emoji">${r.e}</span>`;
function reactBar(n) {
  const counts = n.reactions || {}, mine = new Set(n.myReactions || []);
  const chips = REACTIONS.filter(r => counts[r.k] || mine.has(r.k)).map(r =>
    `<button class="react ${mine.has(r.k) ? 'on' : ''} ${r.k === 'lame' ? 'lame' : ''}" data-action="react" data-news="${n.id}" data-r="${r.k}" aria-pressed="${mine.has(r.k)}">${reactLabel(r)}<b>${toFa(counts[r.k] || 0)}</b></button>`).join('');
  const open = state.picker === n.id;
  return `<div class="reacts">${chips}${state.mode === 'live' ? `<button class="react add ${open ? 'on' : ''}" data-action="react-picker" data-news="${n.id}" aria-expanded="${open}" aria-label="واکنش">${i(open ? 'x' : 'plus')}</button>` : ''}</div>
    ${open ? `<div class="react-picker">${REACTIONS.map(r => `<button class="pick ${mine.has(r.k) ? 'on' : ''} ${r.k === 'lame' ? 'lame' : ''}" data-action="react" data-news="${n.id}" data-r="${r.k}">${reactLabel(r)}</button>`).join('')}</div>` : ''}`;
}
const reactSummary = n => REACTIONS.filter(r => (n.reactions || {})[r.k]).slice(0, 3).map(r => `<span>${r.e || r.t} ${toFa(n.reactions[r.k])}</span>`).join('');

function newsView() {
  return `${heading('خبرها', '', state.mode === 'live' ? `<button class="btn primary" data-action="write-news">${i('plus')}نوشتن</button>` : '')}
    ${state.news.length ? `<div class="news-feed">${state.news.map(n => `<article class="news-item">${person({ id: n.author_id, name: n.author_name || 'ناشناس' }, fmtDateTime(n.created_at))}<p class="news-body">${e(n.content)}</p>${reactBar(n)}</article>`).join('')}</div>`
      : empty('newspaper', 'هنوز خبری نیست', 'قرار بعدی یا خبر تازه‌ای داری؟', state.mode === 'live' ? `<button class="btn primary" data-action="write-news">نوشتن خبر</button>` : '')}
    ${state.plus.feed?.length ? `<section class="plus-feed"><div class="section-heading"><h2>امتیازهای مثبت اخیر</h2></div><div class="surface grouped">${state.plus.feed.slice(0, 10).map(p => `<div class="plus-item">${avatarHtml(p.targetName, p.targetId, 36)}<span><strong>${e(p.targetName || '')}</strong><small>${e(p.giverName || 'ادمین')}${p.reason ? '، «' + e(p.reason) + '»' : ''}</small></span><b>${signed(1)}</b></div>`).join('')}</div></section>` : ''}`;
}

/* ---------------------------------------------------------- sheets */
const sheet = () => $('#sheet');
function openSheet(title, sub, body) {
  const wasOpen = sheet().open;
  $('#sheetBody').innerHTML = `<div class="sheet-content"><div class="sheet-heading"><div><h2 id="sheetTitle">${title}</h2>${sub ? `<p>${sub}</p>` : ''}</div><button class="icon-btn" data-action="close-sheet" aria-label="بستن">${i('x')}</button></div>${body}</div>`;
  if (!wasOpen) { sheet().showModal(); document.body.style.overflow = 'hidden'; }
}
function closeSheet() {
  const el = sheet();
  if (!el.open) return;
  if (reduceMotion()) { el.close(); return; }
  el.animate([{ transform: 'translateY(0)' }, { transform: 'translateY(100%)' }], { duration: 220, easing: 'cubic-bezier(.32,.72,0,1)' }).finished.then(() => el.close()).catch(() => el.close());
}

function requireMember(fn) {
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
function registerWorker() {
  // Offline shell for the installed app. Not inside Telegram, where the Mini App stays as it was.
  if (TG_AUTH || !('serviceWorker' in navigator)) return;
  navigator.serviceWorker.register('sw.js').catch(() => { /* offline support is optional */ });
}

function newCaseSheet() {
  requireMember(() => {
    const busy = new Set(state.cases.map(c => c.target_id));
    const options = MEMBERS.filter(m => m.id !== ME_ID && !busy.has(m.id));
    openSheet('پرونده‌ی جدید', 'پنج دقیقه برای تصمیم جمع.', `<form id="caseForm">
      <div class="field"><label for="caseTarget">پرونده درباره‌ی کیست؟</label><select id="caseTarget" name="target" required><option value="">یک عضو انتخاب کن</option>${options.map(m => `<option value="${m.id}">${e(m.name)}</option>`).join('')}</select></div>
      <div class="field"><label for="caseReason">چه اتفاقی افتاده؟ <span class="optional">اختیاری</span></label><textarea id="caseReason" name="reason" maxlength="500" rows="4" placeholder="دلیل را بنویس تا بقیه تصمیم بگیرند."></textarea></div>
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
  const STATS = [['iq', 'هوش'], ['comedy', 'طنز'], ['simp', 'سیمپ'], ['retardness', 'ریتاردنس']];
  openSheet('کارت عضو', '', `<div class="member-summary">${avatarHtml(m.name, m.id, 64, 'lg')}<div><h3>${e(m.name)}</h3>${m.username ? `<p><bdi>@${e(m.username)}</bdi></p>` : ''}</div></div>
    ${m.ability ? `<p class="form-help">${e(m.ability)}</p>` : ''}
    <div class="member-metrics"><div><strong>${signed(s.final)}</strong><small>امتیاز</small></div><div><strong>${signed(s.plus)}</strong><small>امتیاز مثبت</small></div><div><strong>${toFa(s.strikesLeft)}</strong><small>استرایک</small></div></div>
    ${own ? `<button class="btn soft wide" data-go="me">پروفایل من</button>` : state.mode === 'live' ? `<button class="btn primary wide" data-action="give-plus" data-id="${m.id}">${i('sparkles')}امتیاز برای کار خوب</button>` : ''}
    ${!own && state.mode === 'live' && state.me ? `<details class="rating-details"><summary>نظرت درباره‌ی آمار ${i('chevron-down')}</summary><form id="ratingForm" data-member="${m.id}">
      ${STATS.map(([k, label]) => `<div class="rate-row"><label for="rate-${k}">${label}</label><input type="range" id="rate-${k}" name="${k}" min="0" max="100" value="${mine[k] ?? Math.round(avg[k]?.avg ?? m.ratingAvg?.[k] ?? 50)}"><output id="out-${k}">${toFa(mine[k] ?? Math.round(avg[k]?.avg ?? m.ratingAvg?.[k] ?? 50))}</output></div>`).join('')}
      <button class="btn soft wide" type="submit">ذخیره‌ی نظر</button></form></details>` : ''}
    ${isAdmin && !own ? `<button class="btn danger wide gap" data-action="delete-member" data-id="${m.id}">حذف عضو</button>` : ''}`);
}

function rulesSheet() {
  openSheet('قانون دادگاه و امتیازها', 'همان قانون ربات.', `<ul class="rules-list">
    <li>اخطار ۱ امتیاز منفی، استرایک ۳ امتیاز منفی، امتیاز مثبت ۱ امتیاز.</li>
    <li>هر ۵ امتیاز مثبت یک استرایک را پاک می‌کند؛ بعد هر ۳ امتیاز مثبت یک اخطار.</li>
    <li>با ۳ استرایک باقی‌مانده: یک روز میوت. با ۵ استرایک: اخراج از گروه.</li>
    <li>هر عضو می‌تواند پرونده باز کند؛ رأی‌گیری ۵ دقیقه است و تا پایانش می‌شود رأی را عوض کرد.</li>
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

document.addEventListener('click', async ev => {
  const go = ev.target.closest('[data-go]');
  if (go) { if (sheet().open) sheet().close(); haptic('light'); showScreen(go.dataset.go); return; }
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
  if (a === 'member') memberSheet(Number(el.dataset.id));
  if (a === 'history') { if (sheet().open) sheet().close(); state.caseView = 'history'; showScreen('cases'); }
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
      }
      const { status, body } = await post('/api/news/react', { news_id: id, reaction: key });
      if (status === 200 && body?.ok) { n.reactions = body.reactions; n.myReactions = body.myReactions; }
      else { Object.assign(n, before); render(); showToast(errText(body, status), 'bad'); }
    });
  }
  if (a === 'theme') { try { localStorage.setItem(THEME_KEY, theme() === 'dark' ? 'light' : 'dark'); } catch (_) { /* ok */ } applyTheme(); if (sheet().open) sheet().close(); render(); }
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
      const res = await act('/api/strike-vote-start', { target_id: target, reason: (v.reason || '').trim() }, 'پرونده ثبت شد؛ رأی‌گیری ۵ دقیقه باز است.');
      if (res) { closeSheet(); state.caseView = 'open'; showScreen('cases'); burst(null, ['#ff9600', '#ff4b4b', '#ffc800']); }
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

sheet().addEventListener('close', () => { document.body.style.overflow = ''; });
sheet().addEventListener('click', ev => {
  if (ev.target !== sheet()) return;
  const r = sheet().getBoundingClientRect();
  if (ev.clientX < r.left || ev.clientX > r.right || ev.clientY < r.top || ev.clientY > r.bottom) closeSheet();
});

/* ---------------------------------------------------------- start */
async function init() {
  try { tg?.ready?.(); tg?.expand?.(); } catch (_) { /* ok */ }
  applyTheme();
  $('#brandIcon').innerHTML = i('can-bomb');
  $('#menuChevron').innerHTML = i('chevron-down');
  $$('[data-icon]').forEach(el => { el.innerHTML = i(el.dataset.icon); });
  render();
  registerWorker();
  if (!TG_AUTH && !appSession && readStore(PENDING_KEY)) loginSheet();   // came back from Telegram
  await loadAll();
  render();
  setInterval(() => { if (document.visibilityState === 'visible' && state.mode === 'live' && !sheet().open) refresh(); }, 60000);
}
document.addEventListener('DOMContentLoaded', init);
