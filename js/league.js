/* لیگ ماهانهٔ سلامتی — تب «لیگ» در Mini App.
   همهٔ داده‌ها از /api/league می‌آیند؛ این فایل بعد از app.js بارگذاری می‌شود
   و از ابزارهای آن (apiCall, showToast, haptic, escapeHtml, toFa, avatarHtml, ME_ID) استفاده می‌کند. */
'use strict';

const LEAGUE_INTRO_KEY = 'bbh_league_intro_v1';
const PHOTO_MAX_BYTES = 680 * 1024;

const league = {
  data: null,          // last /api/league payload
  available: null,     // null = unknown, false = server has no league yet
  busy: false,
  openMember: null,    // user id whose check-ins are expanded in the table
  photoUrls: {},       // checkinId -> blob URL
  feed: null,          // { days: [...], more } from /api/league/feed, newest day first
  panel: 'table',      // which of جدول / دفترچه is showing
  feedLoading: false,
  pendingPhoto: null,  // checkinId waiting for a picked file
  timer: null,
};

const lgEsc = s => escapeHtml(s == null ? '' : s);

/* Kickoff = 00:00 on the season's first day, in the league's time zone (from the server). */
function lgTzOffset(tz, date) {
  try {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(date);
    const g = t => Number(parts.find(x => x.type === t).value);
    return Date.UTC(g('year'), g('month') - 1, g('day'), g('hour'), g('minute'), g('second')) - date.getTime();
  } catch (e) { return 3 * 3600e3; }
}
function lgKickoff(d) {
  if (!d || !d.signup) return null;
  const [y, m, dd] = d.signup.startsOn.split('-').map(Number);
  const guess = Date.UTC(y, m - 1, dd);
  return guess - lgTzOffset(d.timezone || 'Europe/Istanbul', new Date(guess));
}
function lgCountdown(ms) {
  const left = Math.max(0, Math.round((ms - Date.now()) / 1000));
  if (!left) return 'در حال شروع…';
  const days = Math.floor(left / 86400), h = Math.floor(left % 86400 / 3600), mnt = Math.floor(left % 3600 / 60), sec = left % 60;
  if (days) return `${toFa(days)} روز و ${toFa(h)} ساعت`;
  return `${toFa(h)}:${toFa(String(mnt).padStart(2, '0'))}:${toFa(String(sec).padStart(2, '0'))}`;
}
/* Same order the server uses to pick the habits: most votes first, then pool order. */
function lgLeading(d) {
  const sg = d.signup, pool = d.habitPool.map(h => h.key);
  return new Set(pool.filter(k => (sg.tally[k] || 0) > 0)
    .sort((a, b) => (sg.tally[b] || 0) - (sg.tally[a] || 0) || pool.indexOf(a) - pool.indexOf(b)).slice(0, 5));
}
const lgSigned = v => '\u2066' + (v > 0 ? '+' : v < 0 ? '−' : '') + toFa(Math.abs(v)) + '\u2069';
const lgName = id => {
  const m = (MEMBERS || []).find(x => x.id === id);
  return m ? m.name : 'عضو پیشین';
};
const lgMeta = key => ((league.data && league.data.habitPool) || []).find(h => h.key === key) || { icon: 'check', color: 'green' };
const lgEmoji = key => { const m = lgMeta(key); return `<span class="habit-ico c-${m.color}">${i(m.icon)}</span>`; };

async function leagueRequest(path, opts = {}) {
  if (!SIGNED_IN) return { status: 0, body: null };
  try {
    const res = await fetch(API_BASE + path, {
      ...opts,
      headers: { ...authHeaders(), ...(opts.body && !(opts.body instanceof Blob) ? { 'Content-Type': 'application/json' } : {}), ...(opts.headers || {}) },
    });
    let body = null;
    const type = res.headers.get('Content-Type') || '';
    if (type.startsWith('application/json')) body = await res.json();
    else if (res.ok) body = await res.blob();
    return { status: res.status, body };
  } catch (e) {
    return { status: 0, body: null };
  }
}

async function loadLeague() {
  const { status, body } = await leagueRequest('/api/league');
  if (status === 404) { league.available = false; league.data = null; applyLeagueAvailability(); return false; }
  if (status !== 200 || !body) return false;
  league.available = true;
  // برچسب ماه از سرور با رقم انگلیسی می‌آید («آذر 1405»)
  for (const part of [body.season, body.recent, body.signup, ...(body.hall || [])]) {
    if (part && part.label) part.label = toFa(part.label);
  }
  league.data = body;
  applyLeagueAvailability();
  return true;
}

/* اگر سرور هنوز لیگ را ندارد (Pages زودتر از سرور منتشر شده)، دکمهٔ لیگ دوباره «آمار» می‌شود. */
function applyLeagueAvailability() {
  const btn = document.querySelector('.nav-btn[data-screen="league"]');
  const homeCard = document.getElementById('homeLeague');
  if (league.available === false) {
    if (btn) btn.hidden = true;
    if (homeCard) homeCard.hidden = true;
  }
}

async function leagueAction(path, payload, success) {
  if (league.busy) return false;
  league.busy = true;
  const { status, body } = await leagueRequest(path, { method: 'POST', body: JSON.stringify(payload || {}) });
  league.busy = false;
  if (status === 200 && body && body.ok) {
    if (success) showToast(success);
    haptic('light');
    await loadLeague();
    renderLeague();
    renderHomeLeague();
    if (league.feed) loadFeed(false);   // the log shows the tick right away
    return body;
  }
  showToast('' + leagueErrorText(body && body.error, status));
  return false;
}

function leagueErrorText(error, status) {
  const map = {
    'sign-up is closed': 'ثبت‌نام این ماه بسته است.',
    'you are not in this season': 'این ماه عضو لیگ نیستی.',
    'this habit is not part of the season': 'این عادت جزو عادت‌های این ماه نیست.',
    'this check-in was voted cap today': 'بچه‌ها این تیک را کپ تشخیص دادند.',
    'a cap vote is open on this check-in': 'روی این تیک رأی‌گیری کپ باز است.',
    'no freezes left this season': 'فریزهای این ماهت تمام شده.',
    'you cannot cap yourself': 'نمی‌توانی خودت را کپ کنی!',
    'you can only cap today\'s check-ins': 'فقط تیک‌های امروز را می‌شود کپ گرفت.',
    'this check-in was already challenged': 'این تیک قبلاً به رأی گذاشته شده.',
    'this vote is closed': 'این رأی‌گیری تمام شده.',
    'only the tied players can flip': 'فقط دو نفرِ مساوی می‌توانند سکه بیندازند.',
    'pick up to 5 different habits': 'حداکثر ۵ عادت انتخاب کن.',
    'register before joining the league': 'اول در برادری ثبت‌نام کن.',
  };
  if (map[error]) return map[error];
  if (status === 0) return 'اتصال برقرار نشد — دوباره تلاش کن.';
  return 'انجام نشد — دوباره تلاش کن.';
}

/* ---------------------------------------------------------- نمایش */
function renderLeague() {
  renderHomeLeague();
  const box = document.getElementById('leagueBox');
  if (!box) return;
  if (!SIGNED_IN) {
    box.innerHTML = TG_AUTH
      ? `<div class="card"><div class="empty-state">لیگ فقط داخل تلگرام کار می‌کند.<br/>پنل را از داخل ربات باز کن.</div></div>`
      : `<div class="card"><div class="empty-state">برای دیدن لیگ، اول با تلگرام وارد شو.<br/><button class="btn primary" data-action="login">${i('send')}ورود با تلگرام</button></div></div>`;
    return;
  }
  const d = league.data;
  if (!d) {
    box.innerHTML = `<div class="card"><div class="empty-state">⏳ در حال بارگذاری لیگ…</div></div>`;
    return;
  }
  const s = d.season;
  const parts = [];
  const title = s ? `لیگ ${lgEsc(s.label)}` : d.signup ? `لیگ ${lgEsc(d.signup.label)}` : 'لیگ ماهانه';
  const sub = s && s.phase === 'active'
    ? `روز ${toFa(s.day)} از ${toFa(s.days)}${s.doublePoints ? '، امتیازها دو برابر ' : ''}`
    : s && s.phase === 'finished' ? 'فصل تمام شد' : d.signup ? `شروع فصل تا <span data-kickoff="${lgKickoff(d)}">${lgCountdown(lgKickoff(d))}</span>` : 'فصل بعدی به‌زودی';
  parts.push(`<div class="lg-hero">
    <div><div class="lg-hero-title">${i('flame')}${title}</div><div class="lg-hero-sub">${sub}</div></div>
    <button class="lg-help" data-lg="intro" aria-label="لیگ چطور کار می‌کند؟">؟</button>
  </div>`);

  if (d.recent) parts.push(resultCard(d.recent, true));
  if (d.signup) parts.push(signupCard(d));
  if (s && s.phase === 'active') {
    if (s.joined) parts.push(todayCard(s), duelCard(s));
    else parts.push(`<div class="card"><div class="empty-state">این ماه عضو لیگ نیستی.<br/>${nextSignupLine(d)}</div></div>`);
    parts.push(capsCard(s));
    parts.push(leaguePanels(s));
  } else if (s && s.phase === 'finished') {
    parts.push(resultCard(s, false), leaguePanels(s));
  }
  if (!s && !d.signup) {
    parts.push(nextSignupCard(d));
  }
  if (d.hall && d.hall.length) parts.push(`<button class="settings-row lg-hall-row-btn" data-lg="hall">${i('crown')}<span>تالار افتخار</span><small class="row-value">${toFa(d.hall.length)} فصل</small>${i('chevron-left')}</button>`);
  box.innerHTML = parts.join('');
  hydratePhotos(box);
  startLeagueTimer();
}

/* When sign-up for the next season opens: a real date and a countdown instead of "the last 3 days". */
function nextSignupLine(d) {
  const n = d.nextSignup;
  if (!n) return 'ثبت‌نام ۳ روز آخر هر ماه برای ماه بعد باز می‌شود.';
  const when = n.daysLeft <= 0 ? 'امروز' : n.daysLeft === 1 ? 'فردا' : `${toFa(n.daysLeft)} روز دیگر`;
  return `ثبت‌نام لیگ ${lgEsc(n.label)} از <b>${fmtDate(n.opensOn + 'T12:00:00')}</b> باز می‌شود (${when}).`;
}
function nextSignupCard(d) {
  const n = d.nextSignup;
  if (!n) return `<div class="card"><div class="empty-state">هنوز فصلی شروع نشده.<br/>ثبت‌نام لیگ ۳ روز آخر هر ماه باز می‌شود.</div></div>`;
  const days = Math.max(0, n.daysLeft);
  return `<div class="card lg-next">
    <div class="lg-next-count"><b>${days ? toFa(days) : '🔥'}</b><small>${days ? 'روز تا ثبت‌نام' : 'امروز باز می‌شود'}</small></div>
    <div class="lg-next-text"><strong>لیگ ${lgEsc(n.label)}</strong><span>${nextSignupLine(d)}</span><small>حداقل ${toFa(d.rules.minPlayers)} نفر لازم است. ثبت‌نام ۳ روز طول می‌کشد.</small></div>
  </div>`;
}
function signupCard(d) {
  const sg = d.signup;
  const mine = new Set(sg.myVotes || []);
  const leading = lgLeading(d);
  const kickoff = lgKickoff(d);
  const need = Math.max(0, sg.minPlayers - sg.participants.length);
  const people = sg.participants.map(p => avatarHtml(p.name || '؟', p.userId, 34)).join('');
  const names = d.habitPool.filter(h => mine.has(h.key)).map(h => h.name);
  const habits = d.habitPool.map(h => {
    const on = mine.has(h.key), lead = leading.has(h.key);
    const count = sg.tally[h.key] || 0;
    return `<button class="lg-vote ${on ? 'on' : ''} ${lead ? 'lead' : ''}" data-lg="vote" data-habit="${h.key}" aria-pressed="${on}">
      ${lgEmoji(h.key)}
      <span class="lg-vote-text"><b>${lgEsc(h.name)}</b><small>${on ? `${i('check')}رأی تو ثبت شده` : lgEsc(h.hint || '')}</small></span>
      <span class="lg-count">${lead ? `<i>${i('trophy')}</i>` : ''}${toFa(count)} رأی</span>
    </button>`;
  }).join('');
  return `<div class="card lg-signup">
    <div class="lg-kickoff">
      <span class="lg-kick-ic">${i('clock-3')}</span>
      <span class="lg-kick-text"><small>شروع فصل ${lgEsc(sg.label)}</small><b data-kickoff="${kickoff}">${lgCountdown(kickoff)}</b></span>
      <span class="lg-ready ${need ? '' : 'ok'}">${need ? `${toFa(need)} نفر دیگر لازم است` : `${i('check')}آماده‌ی شروع`}</span>
    </div>
    <p class="hint">ساعت ۰۰:۰۰ همان روز، ۵ عادتِ پررأی قفل می‌شوند، دوئل‌های هفته‌ی اول چیده می‌شود و تیک‌زدن شروع می‌شود.</p>
    <div class="card-head"><h2>بازیکن‌ها</h2><span class="chip">${toFa(sg.participants.length)} نفر</span></div>
    <div class="lg-people">${people || '<span class="hint">هنوز کسی ثبت‌نام نکرده.</span>'}</div>
    ${sg.joined
      ? `<div class="lg-saved">${i('check-check')}<span><b>ثبت‌نام کرده‌ای و رأی‌هایت ذخیره شده</b><small>${names.length ? 'رأی‌های تو: ' + lgEsc(names.join('، ')) : 'هنوز عادتی انتخاب نکرده‌ای — پایین انتخاب کن.'}</small></span></div>
         <button class="link-btn lg-leave" data-lg="leave">انصراف از لیگ این ماه</button>`
      : `<button class="btn primary lg-wide" data-lg="join">من هستم، ثبت‌نامم کن</button>`}
    <div class="card-head lg-sub-head"><h2>عادت‌های این ماه</h2><span class="chip">${toFa(mine.size)} از ۵ انتخاب تو</span></div>
    <p class="hint">تا ۵ عادت انتخاب کن؛ هر انتخاب همان لحظه ذخیره می‌شود. ${i('trophy')} یعنی الان جزو ۵ تای برنده است.</p>
    <div class="lg-votes">${habits}</div>
  </div>`;
}

function todayCard(s) {
  const mine = s.me || { today: [], freezesLeft: 0, frozenToday: false };
  const done = new Map(mine.today.map(t => [t.habit, t]));
  const myRow = s.standings.find(r => r.userId === ME_ID);
  const tiles = s.habits.map(h => {
    const t = done.get(h.key);
    const photo = t ? (t.hasPhoto
      ? `<button class="lg-photo has" data-lg="view-one" data-checkin="${t.checkinId}" data-owner="${ME_ID}" data-habit="${h.key}"><img data-photo="${t.checkinId}" alt="" draggable="false" />عکس</button>`
      : `<button class="lg-photo" data-lg="photo" data-checkin="${t.checkinId}">${i('camera')}عکس</button>`) : '';
    return `<div class="lg-habit ${t ? 'done' : ''}">
      <button class="lg-habit-hit" data-lg="${t ? 'uncheck' : 'check'}" data-habit="${h.key}" aria-pressed="${!!t}">
        ${lgEmoji(h.key)}
        <b>${lgEsc(h.name)}</b><small>${lgEsc(h.hint || '')}</small>
        <span class="lg-tick">${t ? i('check') : ''}</span>
      </button>${photo}
    </div>`;
  }).join('');
  const pct = s.habits.length ? Math.round(done.size / s.habits.length * 100) : 0;
  return `<div class="card lg-today">
    <div class="card-head"><h2>امروز</h2><span class="chip">${myRow ? `${i('flame')}${toFa(myRow.streak)}، ${lgSigned(myRow.points)}` : ''}</span></div>
    <div class="lg-bar"><span style="width:${pct}%"></span></div>
    <div class="lg-habits">${tiles}</div>
    <div class="lg-freeze">${mine.frozenToday
      ? 'امروز فریز شده؛ استریک‌هایت سالم می‌ماند.'
      : `<span>مریضی یا سفر؟ ${toFa(mine.freezesLeft)} فریز برای این ماه داری.</span>${mine.freezesLeft > 0 ? '<button class="link-btn" data-lg="freeze">فریز امروز</button>' : ''}`}</div>
  </div>`;
}

function duelCard(s) {
  const d = s.duel;
  if (!d) return '';
  if (d.bye) return `<div class="card lg-duel"><div class="card-head"><h2>دوئل هفتهٔ ${toFa(d.week)}</h2></div><p class="hint">این هفته حریف نداری؛ ۱۵ امتیاز استراحت می‌گیری.</p></div>`;
  const total = d.myPoints + d.theirPoints;
  const share = total ? Math.round(d.myPoints / total * 100) : 50;
  return `<div class="card lg-duel">
    <div class="card-head"><h2>دوئل هفتهٔ ${toFa(d.week)}</h2><span class="chip">${toFa(Math.max(0, d.daysLeft))} روز مانده، برنده +۳۰</span></div>
    <div class="lg-duel-body">
      <div class="lg-side ${d.myPoints > d.theirPoints ? 'lead' : ''}">${avatarHtml(lgName(ME_ID), ME_ID, 48)}<b>شما</b><strong>${toFa(d.myPoints)}</strong></div>
      <div class="lg-vs">${i('swords')}</div>
      <div class="lg-side ${d.theirPoints > d.myPoints ? 'lead' : ''}">${avatarHtml(d.opponentName || '؟', d.opponentId, 48)}<b>${lgEsc(d.opponentName || '')}</b><strong>${toFa(d.theirPoints)}</strong></div>
    </div>
    <div class="lg-duel-bar"><span style="width:${share}%"></span></div>
  </div>`;
}

function capsCard(s) {
  if (!s.caps || !s.caps.length) return '';
  const rows = s.caps.map(c => {
    const own = c.ownerId === ME_ID;
    const can = s.joined && !own;
    const votes = can ? `<div class="lg-cap-vote">
        <button class="btn ${c.myVote === 'real' ? 'primary' : ''}" data-lg="capvote" data-cap="${c.id}" data-vote="real">واقعیه، ${toFa(c.real)}</button>
        <button class="btn lg-danger ${c.myVote === 'cap' ? 'on' : ''}" data-lg="capvote" data-cap="${c.id}" data-vote="cap">کپه، ${toFa(c.cap)}</button>
      </div>` : `<p class="hint">${own ? 'دربارهٔ توست؛ رأی نمی‌دهی. ' : ''}${toFa(c.real)} واقعی، ${toFa(c.cap)} کپ</p>`;
    return `<div class="lg-cap">
      <div class="lg-cap-head">${avatarHtml(c.ownerName || '؟', c.ownerId, 38)}<div><b>${lgEsc(c.ownerName || '')}</b><small>${lgEsc(c.raisedByName || '')} می‌گوید «${lgEmoji(c.habit)} ${lgEsc(habitName(s, c.habit))}» کپه</small></div></div>
      ${c.hasPhoto ? `<button class="lg-cap-photo-btn" data-lg="view-one" data-checkin="${c.checkinId}" data-owner="${c.ownerId}" data-habit="${lgEsc(c.habit || '')}" aria-label="دیدن عکس اثبات"><img class="lg-cap-photo" data-photo="${c.checkinId}" alt="عکس اثبات" draggable="false" /></button>` : `<p class="hint">${i('camera')}بدون عکس</p>`}
      ${votes}
      <div class="lg-cap-foot">مساوی = تیک می‌ماند، <span data-closes="${lgEsc(c.closesAt)}">—</span></div>
    </div>`;
  }).join('');
  return `<div class="card lg-caps"><div class="card-head"><h2>${i('circle-alert')}کپه یا واقعی؟</h2></div>${rows}</div>`;
}

const habitName = (s, key) => (s.habits.find(h => h.key === key) || {}).name || key;

function tableCard(s) {
  const n = s.standings.length;
  const bottom = n > 1 ? s.standings.filter(r => r.points === s.standings[n - 1].points).map(r => r.userId) : [];
  const beer = s.result && s.result.beerIds && s.result.beerIds.length ? s.result.beerIds : bottom;
  const medals = ['', '', ''];
  const rows = s.standings.map((r, idx) => {
    const isBeer = beer.includes(r.userId);
    const open = league.openMember === r.userId && s.phase === 'active';
    return `<div class="lg-row-wrap ${open ? 'open' : ''}">
      <button class="lg-row ${r.userId === ME_ID ? 'you' : ''} ${isBeer ? 'beer' : ''}" data-lg="member" data-id="${r.userId}">
        <span class="lg-pos">${idx < 3 ? `<i class="medal m${idx + 1}">${toFa(idx + 1)}</i>` : toFa(idx + 1)}</span>
        ${avatarHtml(r.name, r.userId, 36)}
        <span class="lg-row-body"><b>${lgEsc(r.name)}</b><small>${isBeer ? 'منطقه‌ی آبجو' : s.phase === 'active' ? `امروز ${toFa(r.today)} از ${toFa(s.habits.length)}` : ''}</small></span>
        ${r.streak > 1 ? `<span class="lg-streak">${i('flame')}${toFa(r.streak)}</span>` : ''}
        <span class="lg-pts">${toFa(r.points)}</span>
      </button>
      ${open ? memberToday(s, r.userId) : ''}
    </div>`;
  }).join('');
  return `<div class="card lg-table"><div class="card-head"><h2>${i('trophy')}جدول لیگ</h2><span class="chip">${toFa(n)} بازیکن</span></div>${rows || '<div class="empty-state">هنوز بازیکنی نیست.</div>'}</div>`;
}

/* ---------------------------------------------------------- دفترچه‌ی لیگ (activity log) */
/* Everyone's ticks, day by day: who did what, with the proof photos as a strip. Tap a photo for
   the full-screen viewer, which swipes through that day's photos. */
const feedDayLabel = day => {
  const today = league.data && league.data.today;
  if (day === today) return 'امروز';
  const y = new Date(today + 'T12:00:00'); y.setDate(y.getDate() - 1);
  if (day === y.toISOString().slice(0, 10)) return 'دیروز';
  return new Date(day + 'T12:00:00').toLocaleDateString('fa-IR', { weekday: 'long', day: 'numeric', month: 'long' });
};
const feedTime = iso => { try { return new Date(iso).toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' }); } catch (e) { return ''; } };

function feedCard(s) {
  const f = league.feed;
  if (!f) return `<div class="card lg-feed"><div class="card-head"><h2>${i('book-open')}دفترچه‌ی لیگ</h2></div><div class="empty-state">⏳ در حال بارگذاری…</div></div>`;
  const total = s.habits.length;
  const days = f.days.map(d => {
    const photos = d.entries.flatMap(e => e.items.filter(t => t.hasPhoto && t.status === 'active'));
    const rows = d.entries.map(e => {
      const active = e.items.filter(t => t.status === 'active');
      const byHabit = new Map(e.items.map(t => [t.habit, t]));
      const shots = active.filter(t => t.hasPhoto);
      const full = active.length === total;
      // every season habit as a small icon: lit = done, dim = not done, struck = capped
      const icons = s.habits.map(h => {
        const t = byHabit.get(h.key);
        return `<span class="lf-ico ${t ? t.status : 'none'}" title="${lgEsc(h.name)}">${lgEmoji(h.key)}</span>`;
      }).join('');
      const stack = shots.slice(0, 3).map(t => `<button class="lf-thumb" data-lg="view" data-day="${d.day}" data-checkin="${t.checkinId}" aria-label="عکس ${lgEsc(habitName(s, t.habit))}"><img data-photo="${t.checkinId}" alt="" draggable="false" /></button>`).join('');
      return `<div class="lf-row">
        ${avatarHtml(e.name, e.userId, 30)}
        <span class="lf-name">${lgEsc(e.name)}${full ? ' 🔥' : ''}</span>
        <span class="lf-icos">${icons}</span>
        <span class="lf-stack">${stack}${shots.length > 3 ? `<b>+${toFa(shots.length - 3)}</b>` : ''}</span>
      </div>`;
    }).join('');
    return `<section class="lf-day">
      <div class="lf-day-head"><b>${feedDayLabel(d.day)}</b><span>${d.entries.length ? `${toFa(d.entries.length)} نفر${photos.length ? `، ${toFa(photos.length)} عکس` : ''}` : 'کسی تیک نزده 😴'}</span></div>
      ${rows}
    </section>`;
  }).join('');
  return `<div class="card lg-feed">
    <div class="card-head"><h2>${i('book-open')}دفترچه‌ی لیگ</h2></div>
    ${days || '<div class="empty-state">هنوز کسی تیک نزده.</div>'}
    ${f.more ? `<button class="btn soft lg-wide" data-lg="feed-more" ${league.feedLoading ? 'disabled' : ''}>${league.feedLoading ? 'در حال بارگذاری…' : 'روزهای قبل'}</button>` : ''}
  </div>`;
}

async function loadFeed(older) {
  if (league.feedLoading) return;
  const before = older && league.feed && league.feed.days.length ? league.feed.days[league.feed.days.length - 1].day : '';
  league.feedLoading = true;
  const { status, body } = await leagueRequest('/api/league/feed' + (before ? '?before=' + before : ''));
  league.feedLoading = false;
  if (status === 200 && body) {
    if (older && league.feed) league.feed = { ...body, days: [...league.feed.days, ...body.days] };
    else if (league.feed && league.feed.seasonId === body.seasonId && body.days.length) {
      // a refresh of the newest days: keep the older pages already loaded
      const oldest = body.days[body.days.length - 1].day;
      league.feed = { ...body, more: league.feed.more, days: [...body.days, ...league.feed.days.filter(d => d.day < oldest)] };
    } else league.feed = body;
  }
  if (state.screen === 'league') renderLeague();
}

/* The viewer's list: every photo of that day in feed order, or just the one tapped elsewhere. */
function viewerItems(s, day) {
  const d = league.feed && league.feed.days.find(x => x.day === day);
  if (!d) return [];
  return d.entries.flatMap(e => e.items.filter(t => t.hasPhoto && t.status === 'active').map(t => viewerItem(s, t.checkinId, e.userId, e.name, t.habit, `${feedDayLabel(day)}، ${feedTime(t.time)}`)));
}
function viewerItem(s, checkinId, ownerId, name, habit, when) {
  const capped = new Set(((s && s.caps) || []).map(c => c.checkinId));
  const today = league.data && league.data.today;
  const actions = [];
  if (ownerId === ME_ID) actions.push({ label: 'عکس جدید', lg: 'retake', cls: 'soft' });
  else if (s && s.joined && s.phase === 'active' && when.startsWith('امروز') && !capped.has(checkinId)) actions.push({ label: 'کپه!', lg: 'cap', cls: 'lg-danger' });
  return { checkinId, title: `${name} — ${habitName(s, habit)}`, sub: when || today || '' , actions };
}

function memberToday(s, userId) {
  const list = (s.todayCheckins || {})[userId] || [];
  const done = new Map(list.map(t => [t.habit, t]));
  const canCap = s.joined && userId !== ME_ID;
  const capped = new Set((s.caps || []).map(c => c.checkinId));
  return `<div class="lg-member-today">${s.habits.map(h => {
    const t = done.get(h.key);
    return `<div class="lg-mt ${t ? 'on' : ''}">
      ${lgEmoji(h.key)}<span class="lg-mt-name">${lgEsc(h.name)}</span>
      ${t && t.hasPhoto ? `<button class="lg-thumb-btn" data-lg="view-one" data-checkin="${t.checkinId}" data-owner="${userId}" data-habit="${h.key}" aria-label="دیدن عکس"><img class="lg-thumb" data-photo="${t.checkinId}" alt="" draggable="false" /></button>` : ''}
      ${t ? (canCap ? (capped.has(t.checkinId) ? '<span class="chip">در حال رأی</span>' : `<button class="btn lg-danger small" data-lg="cap" data-checkin="${t.checkinId}">کپه!</button>`) : `<span class="lg-ok">${i('check')}</span>`) : '<span class="hint">هنوز نه</span>'}
    </div>`;
  }).join('')}</div>`;
}

function resultCard(s, compact) {
  const r = s.result || {};
  const champs = (r.champions || []).map(lgName);
  let beer = '';
  if (r.beerKind === 'single' && r.beerIds.length) beer = `<b>${lgEsc(lgName(r.beerIds[0]))}</b> آبجوی همه را می‌خرد!`;
  else if (r.beerKind === 'split') beer = `<b>${lgEsc(r.beerIds.map(lgName).join('، '))}</b> مساوی ته جدول‌اند و پول آبجو را تقسیم می‌کنند.`;
  else if (r.beerKind === 'coin' && r.beerIds.length) beer = `سکه انتخاب کرد: <b>${lgEsc(lgName(r.beerIds[0]))}</b> آبجو می‌خرد!`;
  else if (r.beerKind === 'coin') {
    const pool = r.coinPool || [];
    const canFlip = pool.includes(ME_ID) || (typeof isAdmin !== 'undefined' && isAdmin);
    const deadline = r.coinDeadline ? new Date(r.coinDeadline).toLocaleString('fa-IR', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }) : '';
    beer = `<div class="lg-coin">
      <div class="lg-coin-stage">${avatarHtml(lgName(pool[0]), pool[0], 48)}<div class="lg-coin-face" id="lgCoin">${i('coins')}</div>${avatarHtml(lgName(pool[1]), pool[1], 48)}</div>
      <p>${lgEsc(lgName(pool[0]))} و ${lgEsc(lgName(pool[1]))} مساوی ته جدول‌اند. سکه تعیین می‌کند کی آبجو می‌خرد.${deadline ? ` اگر تا ${deadline} نزنند، ربات خودش می‌اندازد.` : ''}</p>
      ${canFlip ? `<button class="btn primary lg-wide" data-lg="coin" data-season="${s.id}">پرتاب سکه</button>` : ''}
    </div>`;
  }
  return `<div class="card lg-result ${compact ? 'compact' : ''}">
    <div class="lg-champ">${i('crown')}<span>${compact ? `قهرمان ${lgEsc(s.label)}` : 'قهرمان این فصل'}</span><b>${lgEsc(champs.join(' و ') || '—')}</b></div>
    ${beer ? `<div class="lg-beer">${beer}</div>` : ''}
  </div>`;
}

/* The table and the log share one spot; a switcher picks which one shows. */
function leaguePanels(s) {
  return `${segmented('data-lg-panel', [['table', 'جدول'], ['log', 'دفترچه']], league.panel)}
    ${league.panel === 'log' ? feedCard(s) : tableCard(s)}`;
}

function hallCard(d) {
  if (!d.hall || !d.hall.length) return '';
  return `<div class="card lg-hall"><div class="card-head"><h2>${i('crown')}تالار افتخار</h2></div>${d.hall.map(h => `<div class="lg-hall-row">
    <span class="lg-hall-month">${lgEsc(h.label)}</span>
    <span>${i('trophy')}${lgEsc((h.champions || []).join('، ') || '—')}</span>
    <span>${i('beer')}${lgEsc((h.beer || []).join('، ') || '—')}</span>
  </div>`).join('')}</div>`;
}

function renderHomeLeague() {
  const el = document.getElementById('homeLeague');
  if (!el) return;
  const d = league.data;
  if (!SIGNED_IN || league.available === false || !d || (!d.season && !d.signup)) { el.hidden = true; el.innerHTML = ''; return; }
  el.hidden = false;
  const s = d.season;
  let line = '', habits = '', ring = '';
  if (s && s.phase === 'active' && s.joined) {
    const pos = s.standings.findIndex(r => r.userId === ME_ID) + 1;
    const today = (s.me && s.me.today) || [];
    const done = new Set(today.map(t => t.habit));
    const pct = s.habits.length ? done.size / s.habits.length : 0;
    line = `رتبه‌ی ${toFa(pos)} از ${toFa(s.standings.length)}، امروز ${toFa(done.size)} از ${toFa(s.habits.length)}`;
    ring = `<span class="lt-ring" style="--p:${pct}"><b>${toFa(done.size)}/${toFa(s.habits.length)}</b></span>`;
    habits = `<div class="lt-habits">${s.habits.map(h => `<button class="hh ${done.has(h.key) ? 'on' : ''}" data-lg="${done.has(h.key) ? 'uncheck' : 'check'}" data-habit="${h.key}" aria-pressed="${done.has(h.key)}">${lgEmoji(h.key)}<small>${lgEsc(h.name)}</small></button>`).join('')}</div>`;
  } else if (d.signup && !d.signup.joined) line = `ثبت‌نام باز است، شروع تا <span data-kickoff="${lgKickoff(d)}">${lgCountdown(lgKickoff(d))}</span>`;
  else if (d.signup) line = `ثبت‌نامت ثبت شده، شروع تا <span data-kickoff="${lgKickoff(d)}">${lgCountdown(lgKickoff(d))}</span>`;
  else if (s && s.phase === 'finished') line = 'فصل تمام شد — ببین کی آبجو می‌خرد';
  else line = 'این ماه عضو لیگ نیستی';
  setTimeout(startLeagueTimer, 0);
  el.innerHTML = `<section class="lt-card"><button class="lt-head" data-lg="open">${ring || `<span class="lt-flame">${i('flame')}</span>`}<span class="lt-title"><small>لیگ ${lgEsc((s || d.signup).label)}</small><strong>${line}</strong></span>${i('chevron-left')}</button>${habits}</section>`;
}

/* ---------------------------------------------------------- عکس‌ها */
async function hydratePhotos(root) {
  for (const img of root.querySelectorAll('img[data-photo]')) {
    const id = img.dataset.photo;
    if (league.photoUrls[id]) { img.src = league.photoUrls[id]; continue; }
    const { status, body } = await leagueRequest('/api/league/photo/' + id);
    if (status === 200 && body instanceof Blob) {
      league.photoUrls[id] = URL.createObjectURL(body);
      img.src = league.photoUrls[id];
    }
  }
}

function pickPhoto(checkinId) {
  league.pendingPhoto = checkinId;
  let input = document.getElementById('lgPhotoInput');
  if (!input) {
    input = document.createElement('input');
    input.type = 'file'; input.accept = 'image/*'; input.id = 'lgPhotoInput'; input.hidden = true;
    document.body.appendChild(input);
    input.addEventListener('change', () => {
      const file = input.files && input.files[0];
      input.value = '';
      if (file && league.pendingPhoto) uploadPhoto(league.pendingPhoto, file);
    });
  }
  input.click();
}

/* عکس با canvas کوچک و دوباره JPEG می‌شود؛ این کار اطلاعات مکان (EXIF/GPS) را هم پاک می‌کند. */
function shrinkPhoto(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      const encode = (side, quality) => {
        const scale = Math.min(1, side / Math.max(img.width, img.height));
        const c = document.createElement('canvas');
        c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        return new Promise(r => c.toBlob(r, 'image/jpeg', quality));
      };
      (async () => {
        for (const [side, q] of [[1280, .82], [1080, .72], [900, .62], [720, .55]]) {
          const blob = await encode(side, q);
          if (blob && blob.size <= PHOTO_MAX_BYTES) return resolve(blob);
        }
        reject(new Error('too big'));
      })();
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('not an image')); };
    img.src = url;
  });
}

async function uploadPhoto(checkinId, file) {
  showToast('⏳ در حال آپلود عکس…');
  let blob;
  try { blob = await shrinkPhoto(file); } catch (e) { showToast('این فایل عکس نیست یا خیلی بزرگ است.'); return; }
  const { status, body } = await leagueRequest('/api/league/photo?checkin=' + checkinId, {
    method: 'POST', body: blob, headers: { 'Content-Type': 'image/jpeg' },
  });
  league.pendingPhoto = null;
  if (status === 200 && body && body.ok) {
    delete league.photoUrls[checkinId];
    showToast('عکس ثبت شد؛ اگر کسی کپ بگیرد، اول عکست را می‌بیند.');
    if (league.feed) loadFeed(false);
    haptic('light');
    await loadLeague();
    renderLeague();
  } else {
    showToast('' + (status === 413 ? 'عکس خیلی بزرگ است.' : leagueErrorText(body && body.error, status)));
  }
}

/* ---------------------------------------------------------- شمارش معکوس کپ‌ها */
function startLeagueTimer() {
  clearInterval(league.timer);
  const tick = () => {
    const caps = document.querySelectorAll('#leagueBox [data-closes]');
    const kicks = document.querySelectorAll('[data-kickoff]');
    if (!caps.length && !kicks.length) { clearInterval(league.timer); return; }
    let reload = false;
    caps.forEach(el => {
      const left = Math.max(0, Math.round((new Date(el.dataset.closes) - Date.now()) / 1000));
      el.textContent = left ? `${toFa(Math.floor(left / 60))}:${toFa(String(left % 60).padStart(2, '0'))} مانده` : 'تمام شد';
      if (!left) reload = true;
    });
    kicks.forEach(el => {
      const ms = Number(el.dataset.kickoff);
      el.textContent = lgCountdown(ms);
      if (ms && Date.now() > ms + 5000) reload = true;
    });
    if (reload && !league.busy) {
      clearInterval(league.timer);
      setTimeout(async () => { await loadLeague(); renderLeague(); startLeagueTimer(); }, 2500);
    }
  };
  tick();
  league.timer = setInterval(tick, 1000);
}

/* ---------------------------------------------------------- معرفی بار اول */
const LEAGUE_SLIDES = [
  { art: ['flame'], tone: 'orange', title: 'لیگ ماهانه‌ی رفقا', text: 'یه رقابت سالم و باحال بین خودمون. هر ماه یه فصل جدید؛ ۳ روز آخر هر ماه، هر کی بخواد برای ماه بعد ثبت‌نام می‌کنه.' },
  { art: ['droplet', 'book-open', 'activity'], tone: 'blue', title: 'هر روز عادت‌هاتو تیک بزن', text: '۵ عادت ماه رو خودتون با رأی انتخاب می‌کنید. هر تیک ۱۰ امتیاز؛ همه‌ی عادت‌ها رو بزنی «روز کامل» و ۱۰ امتیاز جایزه.' },
  { art: ['flame'], tone: 'orange', streak: true, title: 'استریک رو نسوزون', text: 'هر روزی که پشت‌سرهم انجامش بدی تا ۵ امتیاز بیشتر می‌گیری. مریض یا مسافری؟ ماهی ۲ تا فریز داری.' },
  { art: ['swords'], tone: 'red', title: 'دوئل هفتگی', text: 'هر هفته با یکی از بچه‌ها رودررو می‌شی؛ برنده ۳۰ امتیاز. هفته‌ی آخر همه‌چی دو برابره.' },
  { art: ['camera'], tone: 'green', bubble: 'کپه!', title: 'عکس بذار، کپ نخور', text: 'برای هر تیک می‌تونی عکس بذاری. اگه کسی فکر کنه تیکت فیکه، می‌گه «کپه!» و بچه‌ها ۵ دقیقه رأی می‌دن. مساوی؟ تیک می‌مونه.' },
  { art: ['beer'], tone: 'yellow', title: 'آخر جدول آبجو می‌خره', text: 'نفر آخر آبجوی همه رو می‌خره. دو نفر مساوی؟ دوئل سکه. سه نفر یا بیشتر؟ پول رو تقسیم می‌کنن. قهرمان‌های مساوی هم عنوان رو شریک می‌شن.' },
];

function leagueIntroSeen() { try { return localStorage.getItem(LEAGUE_INTRO_KEY) === '1'; } catch (e) { return false; } }

function openLeagueIntro() {
  if (document.getElementById('lgIntro')) return;
  const last = LEAGUE_SLIDES.length - 1;
  const el = document.createElement('div');
  el.id = 'lgIntro'; el.className = 'lg-intro'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true');
  el.innerHTML = `<div class="lg-intro-top"><span class="lg-dots">${LEAGUE_SLIDES.map((_, k) => `<i class="${k ? '' : 'on'}"></i>`).join('')}</span><button class="lg-skip" data-intro="skip">رد شدن</button></div>
    <div class="lg-track">${LEAGUE_SLIDES.map((s, k) => `<section class="lg-slide ${k ? '' : 'seen'}"><div class="lg-art tone-${s.tone}">${s.art.map((n, k) => `<span class="lg-art-ic" style="--k:${k}">${i(n)}</span>`).join('')}${s.streak ? '<b>۷ روز</b>' : ''}${s.bubble ? `<em>${s.bubble}</em>` : ''}</div><h2>${s.title}</h2><p>${s.text}</p></section>`).join('')}</div>
    <div class="lg-intro-foot"><button class="btn primary lg-wide" data-intro="next">بعدی</button></div>`;
  document.body.appendChild(el);
  document.body.style.overflow = 'hidden';
  const track = el.querySelector('.lg-track'), dots = [...el.querySelectorAll('.lg-dots i')], next = el.querySelector('[data-intro="next"]');
  let idx = 0;
  const show = k => { idx = k; dots.forEach((d, j) => d.classList.toggle('on', j === k)); el.querySelectorAll('.lg-slide')[k].classList.add('seen'); next.textContent = k === last ? 'بزن بریم' : 'بعدی'; };
  track.addEventListener('scroll', () => { const k = Math.round(Math.abs(track.scrollLeft) / track.clientWidth); if (k !== idx && k >= 0 && k <= last) show(k); }, { passive: true });
  const close = () => { try { localStorage.setItem(LEAGUE_INTRO_KEY, '1'); } catch (e) { /* ok */ } el.classList.add('leaving'); document.body.style.overflow = ''; setTimeout(() => el.remove(), 220); };
  el.addEventListener('click', e => {
    const b = e.target.closest('[data-intro]'); if (!b) return;
    if (b.dataset.intro === 'skip') close();
    if (b.dataset.intro === 'next') { haptic('light'); if (idx === last) close(); else track.scrollTo({ left: -(idx + 1) * track.clientWidth, behavior: 'smooth' }); }
  });
}

/* ---------------------------------------------------------- رویدادها */
async function onLeagueShow() {
  renderLeague();
  if (!leagueIntroSeen()) setTimeout(openLeagueIntro, 250);
  await loadLeague();
  renderLeague();
  if (league.data && league.data.season) loadFeed(false);
}
window.onLeagueShow = onLeagueShow;
window.loadLeagueFeed = () => (league.data && league.data.season ? loadFeed(false) : null);

document.addEventListener('click', e => {
  const p = e.target.closest('[data-lg-panel]');
  if (p) { league.panel = p.dataset.lgPanel; haptic('light'); renderLeague(); }
});
document.addEventListener('click', async e => {
  const el = e.target.closest('[data-lg]');
  if (!el) return;
  const a = el.dataset.lg;
  const s = league.data && league.data.season;
  if (a === 'open') { showScreen('league'); return; }
  if (a === 'intro') { openLeagueIntro(); return; }
  if (a === 'join') await leagueAction('/api/league/join', {}, 'به لیگ خوش آمدی!');
  if (a === 'leave') await leagueAction('/api/league/leave', {}, 'از لیگ این ماه بیرون آمدی.');
  if (a === 'vote') {
    const sg = league.data.signup;
    const mine = new Set(sg.myVotes || []);
    const key = el.dataset.habit;
    if (mine.has(key)) mine.delete(key);
    else if (mine.size >= 5) { showToast('حداکثر ۵ عادت؛ اول یکی را بردار.'); return; }
    else mine.add(key);
    const ok = await leagueAction('/api/league/vote-habits', { habits: [...mine] });
    if (ok) {
      showToast(mine.has(key) ? `رأی‌ات ذخیره شد، ${toFa(mine.size)} از ۵` : `رأی برداشته شد، ${toFa(mine.size)} از ۵`);
      if (mine.has(key) && window.burst) burst(document.querySelector(`[data-lg="vote"][data-habit="${key}"]`), ['#1cb0f6', '#58cc02', '#ffc800']);
    }
  }
  if (a === 'check') {
    const ok = await leagueAction('/api/league/checkin', { habit: el.dataset.habit });
    if (ok) {
      const today = (league.data.season.me || { today: [] }).today;
      const full = today.length === league.data.season.habits.length;
      showToast(full ? 'روز کامل! ۱۰ امتیاز جایزه' : 'ثبت شد! عکس بگذار که کپ نخوری.');
      if (window.burst) burst(document.querySelector(`[data-habit="${el.dataset.habit}"]`), full ? ['#58cc02', '#1cb0f6', '#ffc800', '#ff86d0', '#ff9600'] : ['#58cc02', '#ffc800', '#ffffff']);
      haptic(today.length === league.data.season.habits.length ? 'heavy' : 'medium');
    }
  }
  if (a === 'uncheck') await leagueAction('/api/league/uncheck', { habit: el.dataset.habit }, 'تیک برداشته شد.');
  if (a === 'photo' || a === 'retake') pickPhoto(Number(el.dataset.checkin));
  if (a === 'view') {
    const list = viewerItems(s, el.dataset.day);
    openPhotoViewer(list, Math.max(0, list.findIndex(x => x.checkinId === Number(el.dataset.checkin))));
  }
  if (a === 'view-one') {
    const owner = Number(el.dataset.owner);
    openPhotoViewer([viewerItem(s, Number(el.dataset.checkin), owner, owner === ME_ID ? 'تو' : lgName(owner), el.dataset.habit, 'امروز')]);
  }
  if (a === 'feed-more') loadFeed(true);
  if (a === 'hall') openSheet('تالار افتخار', 'قهرمان‌ها و آبجوخرهای هر فصل', hallCard(league.data).replace('<div class="card lg-hall"><div class="card-head"><h2>' + i('crown') + 'تالار افتخار</h2></div>', '<div class="lg-hall">'));
  if (a === 'freeze') await leagueAction('/api/league/freeze', {}, 'امروز فریز شد؛ استریک‌هایت سالم می‌ماند.');
  if (a === 'member' && s && s.phase === 'active') { league.openMember = league.openMember === Number(el.dataset.id) ? null : Number(el.dataset.id); renderLeague(); }
  if (a === 'cap') await leagueAction('/api/league/cap', { checkin_id: Number(el.dataset.checkin) }, 'کپ ثبت شد؛ بچه‌ها ۵ دقیقه وقت دارند رأی بدهند.');
  if (a === 'capvote') await leagueAction('/api/league/cap-vote', { cap_id: Number(el.dataset.cap), vote: el.dataset.vote }, 'رأی‌ات ثبت شد.');
  if (a === 'coin') {
    const coin = document.getElementById('lgCoin');
    if (coin) coin.classList.add('flipping');
    const res = await leagueAction('/api/league/coin-flip', { season_id: Number(el.dataset.season) });
    if (res) showToast(`${lgName(res.loserId)} آبجو می‌خرد!`);
  }
});

// کارت لیگ در خانه را هم پر کن (بدون باز کردن تب)
document.addEventListener('DOMContentLoaded', () => { setTimeout(async () => { if (await loadLeague()) renderHomeLeague(); }, 600); });
