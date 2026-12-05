/* «جق‌شمار» — the crew's fap counter (bot/faps.py).
   A stopwatch times each session; every session drips into your jar and every JAR_SIZE fills one.
   Shows your jar (with all the gross details), the crew's "stain map" calendar and leaderboards.
   Uses app.js globals: state, ME_ID, SIGNED_IN, e, i, toFa, avatarHtml, haptic, showToast,
   openSheet, closeSheet, requireMember, post, api, emojiRain, emojiPop. */
'use strict';
const fap = { data: null, loading: false, board: 'jars', who: 'all', tick: null, busy: false };

const fpDur = sec => {
  if (sec == null) return '—';
  sec = Math.round(sec);
  const h = Math.floor(sec / 3600), m = Math.floor(sec % 3600 / 60), s = sec % 60;
  return toFa(h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`);
};
const fpWords = sec => {
  if (sec == null) return '—';
  if (sec < 60) return `${toFa(Math.round(sec))} ثانیه`;
  if (sec < 3600) return `${toFa(Math.round(sec / 60))} دقیقه`;
  return `${toFa(Math.floor(sec / 3600))} ساعت و ${toFa(Math.round(sec % 3600 / 60))} دقیقه`;
};
const fpDay = iso => new Date(iso + 'T12:00:00').toLocaleDateString('fa-IR', { weekday: 'short', day: 'numeric', month: 'long' });

async function loadFap() {
  if (!SIGNED_IN || fap.loading) return;
  fap.loading = true;
  const { status, body } = await api('/api/fap');
  fap.loading = false;
  if (status === 200 && body) fap.data = body;
  else if (status === 403) fap.data = { forbidden: true };
}

/* ---------------------------------------------------------- the jar */
/* An SVG jar filled to `fill` (0..1) with something milky and lumpy. Past 70% it starts dripping
   down the side, past 85% flies show up and stink lines rise. `big` adds the animated details. */
function jarSvg(fill, opts = {}) {
  const f = Math.max(0, Math.min(1, fill));
  const y = (1 - f) * 112;              // liquid group offset: 0 = full
  const big = !!opts.big, full = f >= 1;
  const id = 'j' + Math.random().toString(36).slice(2, 7);
  const lumps = big ? [[38, 128, 3.2], [70, 138, 2.4], [86, 118, 2.8], [52, 108, 2], [78, 96, 1.8]] : [];
  const bubbles = big && f > 0.05 ? [30, 48, 64, 80, 92].map((x, k) => `<circle class="jar-bubble" cx="${x}" cy="148" r="${1.6 + (k % 3)}" style="animation-delay:${k * 0.7}s"/>`).join('') : '';
  return `<svg class="jar ${big ? 'big' : ''} ${full ? 'full' : ''} ${f >= 0.7 ? 'oozing' : ''}" viewBox="0 0 120 170" role="img" aria-label="شیشه ${toFa(Math.round(f * 100))}٪ پر">
    <defs>
      <clipPath id="${id}"><path d="M18 40 Q14 40 14 52 L14 146 Q14 160 30 160 L90 160 Q106 160 106 146 L106 52 Q106 40 102 40 Z"/></clipPath>
      <linearGradient id="${id}g" x1="0" x2="1"><stop offset="0" stop-color="#f6f1df"/><stop offset=".55" stop-color="#ebe2c2"/><stop offset="1" stop-color="#d9cc9f"/></linearGradient>
    </defs>
    <g clip-path="url(#${id})">
      <rect x="10" y="36" width="100" height="130" class="jar-glass-in"/>
      <g class="jar-liquid" style="transform:translateY(${y}px)">
        <path class="jar-wave" d="M-120 48 q15 -7 30 0 t30 0 t30 0 t30 0 t30 0 t30 0 t30 0 t30 0 t30 0 t30 0 t30 0 V200 H-120 Z" fill="url(#${id}g)"/>
        ${lumps.map(([x, yy, r]) => `<ellipse cx="${x}" cy="${yy}" rx="${r * 1.6}" ry="${r}" class="jar-lump"/>`).join('')}
        ${bubbles}
      </g>
    </g>
    <path class="jar-glass" d="M18 40 Q14 40 14 52 L14 146 Q14 160 30 160 L90 160 Q106 160 106 146 L106 52 Q106 40 102 40 Z"/>
    <path class="jar-shine" d="M24 58 Q22 100 26 140"/>
    <rect x="20" y="26" width="80" height="16" rx="5" class="jar-neck"/>
    <rect x="16" y="${full ? 10 : 12}" width="88" height="16" rx="6" class="jar-lid ${full ? 'shut' : ''}"/>
    ${f >= 0.7 ? `<path class="jar-drip" d="M100 44 q4 10 2 22 q-1 6 -4 6 q-3 0 -3 -6 q0 -10 5 -22z"/><path class="jar-drip d2" d="M22 44 q-3 8 -1 15 q1 4 3 4 q2 0 2 -4 q0 -7 -4 -15z"/>` : ''}
    ${f >= 0.85 && big ? '<path class="jar-stink" d="M40 4 q-6 -8 0 -16 q6 -8 0 -16"/><path class="jar-stink s2" d="M62 2 q-6 -8 0 -16 q6 -8 0 -16"/><path class="jar-stink s3" d="M84 4 q-6 -8 0 -16 q6 -8 0 -16"/>' : ''}
  </svg>${f >= 0.85 && big ? '<span class="jar-fly f1">🪰</span><span class="jar-fly f2">🪰</span>' : ''}`;
}

function jarCard(d) {
  const me = d.me, size = d.jarSize;
  const fill = me.jarFill / size;
  const shelf = me.jars
    ? `<div class="fp-shelf" aria-label="${toFa(me.jars)} شیشه‌ی پر">${Array.from({ length: Math.min(me.jars, 8) }, (_, k) => `<span class="fp-mini" style="--k:${k}">${jarSvg(1)}</span>`).join('')}${me.jars > 8 ? `<b class="fp-more">×${toFa(me.jars)}</b>` : ''}</div>`
    : '<p class="fp-shelf-empty">قفسه هنوز خالیه. اولین شیشه رو پر کن 🫙</p>';
  return `<section class="card fp-jar-card">
    <div class="fp-jar-wrap ${fill >= 0.85 ? 'stinky' : ''}">${jarSvg(fill, { big: true })}</div>
    <div class="fp-jar-text">
      <small>شیشه‌ی شماره‌ی ${toFa(me.jars + 1)}</small>
      <strong>${toFa(me.jarFill)} از ${toFa(size)}</strong>
      <span>${me.jarFill === size - 1 ? 'فقط یکی دیگه تا سر رفتن! 🤢' : me.jarFill === 0 ? 'شیشه‌ی تازه، تمیز و براق ✨' : `${toFa(size - me.jarFill)} بار دیگه تا پر شدن`}</span>
    </div>
    <div class="fp-shelf-wrap"><div class="fp-shelf-head"><b>قفسه‌ی شیشه‌های پر</b><span>${toFa(me.jars)}</span></div>${shelf}</div>
  </section>`;
}

/* ---------------------------------------------------------- stopwatch */
function stopwatchCard(d) {
  const run = d.me.runningSince;
  return `<section class="card fp-watch ${run ? 'running' : ''}">
    <button class="fp-big" data-fp="${run ? 'stop' : 'start'}" aria-label="${run ? 'تمام شد' : 'شروع'}">
      <span class="fp-ring"></span>
      <span class="fp-big-in">
        ${run ? `<b id="fpClock">${fpDur((Date.now() - Date.parse(run)) / 1000)}</b><small>تمام شد 💦</small>` : '<b class="fp-go">🍆</b><small>شروع</small>'}
      </span>
    </button>
    <div class="fp-watch-side">
      ${run ? `<p class="fp-hint">تایمر روشنه. وقتی تموم شد بزن «تمام شد».</p><button class="link-btn fp-cancel" data-fp="cancel">لغو، اشتباهی زدم</button>`
        : `<p class="fp-hint">بزن روی 🍆 تا تایمر شروع شه؛ آخرش بزن «تمام شد». هر بار یه قطره تو شیشه‌ت.</p><button class="link-btn" data-fp="log">یادم رفت تایمر بزنم</button>`}
    </div>
  </section>`;
}

function statsCard(me) {
  const tile = (label, value, tone) => `<div class="fp-stat ${tone || ''}"><b>${value}</b><small>${label}</small></div>`;
  const since = me.daysSince == null ? '—' : me.daysSince === 0 ? 'امروز' : me.daysSince === 1 ? 'دیروز' : `${toFa(me.daysSince)} روز پیش`;
  return `<section class="card fp-stats">
    <div class="card-head"><h2>آمار من</h2><span class="chip">${toFa(me.count)} بار تا حالا</span></div>
    <div class="fp-stat-grid">
      ${tile('این ماه', toFa(me.month), 'pink')}
      ${tile('پشت‌سرهم 🔥', `${toFa(me.streak)} روز`, 'orange')}
      ${tile('میانگین', fpDur(me.avgSeconds), 'blue')}
      ${tile('سریع‌ترین ⚡', fpDur(me.fastestSeconds), 'yellow')}
      ${tile('ماراتن 🏃', fpDur(me.longestSeconds), 'green')}
      ${tile('آخرین بار', since, '')}
    </div>
    ${me.recent.length ? `<details class="fp-recent"><summary>دفعه‌های اخیر</summary>${me.recent.map(r => `<div class="fp-rec"><span>${fpDay(r.day)}</span><b>${r.logged ? `${fpWords(r.seconds)} (دستی)` : fpDur(r.seconds)}</b><button class="icon-btn fp-del" data-fp="del" data-id="${r.id}" aria-label="پاک کردن">${i('x')}</button></div>`).join('')}</details>` : ''}
  </section>`;
}

/* ---------------------------------------------------------- the crew's stain map */
/* A contribution calendar, but every day is a splat: bigger and creamier the more the crew (or the
   chosen person) did that day. Weeks run right to left, newest on the left, Saturday on top. */
function stainMap(d) {
  const who = fap.who;
  const people = d.board.filter(c => c.count > 0);
  const val = c => who === 'all' ? c.count : (c.users[who] || 0);
  const max = Math.max(1, ...d.calendar.map(val));
  const weeks = [];
  for (let k = 0; k < d.calendar.length; k += 7) weeks.push(d.calendar.slice(k, k + 7));
  const cell = c => {
    const v = val(c), lvl = v ? Math.min(4, Math.ceil(v / max * 4)) : 0;
    const today = c.day === d.today;
    return `<button class="fp-cell l${lvl} ${today ? 'today' : ''}" data-fp="day" data-day="${c.day}" aria-label="${fpDay(c.day)}: ${toFa(v)}">${lvl ? `<i style="--r:${(lvl * 17 + c.day.charCodeAt(9) * 7) % 360}deg"></i>` : ''}</button>`;
  };
  const chips = [`<button class="fp-who ${who === 'all' ? 'on' : ''}" data-fp="who" data-id="all">همه</button>`]
    .concat(people.map(c => `<button class="fp-who ${String(who) === String(c.userId) ? 'on' : ''}" data-fp="who" data-id="${c.userId}">${e(c.name)}</button>`)).join('');
  const total = d.calendar.reduce((n, c) => n + val(c), 0);
  return `<section class="card fp-map">
    <div class="card-head"><h2>نقشه‌ی لکه‌ها</h2><span class="chip">${toFa(total)} لکه در ${toFa(weeks.length)} هفته</span></div>
    <div class="fp-whos">${chips}</div>
    <div class="fp-grid" style="--weeks:${weeks.length}">${weeks.map(w => `<div class="fp-week">${w.map(cell).join('')}</div>`).join('')}</div>
    <div class="fp-legend"><span>کم</span>${[0, 1, 2, 3, 4].map(l => `<span class="fp-cell l${l}">${l ? '<i></i>' : ''}</span>`).join('')}<span>زیاد</span></div>
  </section>`;
}

/* ---------------------------------------------------------- leaderboards */
const BOARDS = {
  jars: { label: 'شیشه‌ها', sort: (a, b) => b.jars - a.jars || b.jarFill - a.jarFill, show: c => `${toFa(c.jars)} شیشه${c.jarFill ? ` و ${toFa(c.jarFill)} قطره` : ''}` },
  month: { label: 'این ماه', sort: (a, b) => b.month - a.month, show: c => `${toFa(c.month)} بار`, keep: c => c.month > 0 },
  fast: { label: 'سریع‌ترین ⚡', sort: (a, b) => a.avgSeconds - b.avgSeconds, show: c => `میانگین ${fpDur(c.avgSeconds)}`, keep: c => c.avgSeconds != null },
  long: { label: 'ماراتن 🏃', sort: (a, b) => b.longestSeconds - a.longestSeconds, show: c => fpDur(c.longestSeconds), keep: c => c.longestSeconds != null },
  streak: { label: 'پشت‌سرهم 🔥', sort: (a, b) => b.streak - a.streak || b.bestStreak - a.bestStreak, show: c => `${toFa(c.streak)} روز (رکورد ${toFa(c.bestStreak)})`, keep: c => c.bestStreak > 0 },
};
function boardCard(d) {
  const b = BOARDS[fap.board];
  const rows = d.board.filter(b.keep || (() => true)).slice().sort(b.sort);
  const tabs = Object.entries(BOARDS).map(([k, v]) => `<button class="fp-tab ${k === fap.board ? 'on' : ''}" data-fp="board" data-k="${k}">${v.label}</button>`).join('');
  return `<section class="card fp-board">
    <div class="card-head"><h2>جدول جق</h2>${d.crew.running ? `<span class="fp-live">🔴 ${toFa(d.crew.running)} نفر الان مشغوله</span>` : ''}</div>
    <div class="fp-tabs">${tabs}</div>
    ${rows.length ? rows.map((c, k) => `<div class="fp-row ${c.userId === ME_ID ? 'you' : ''}">
      <span class="fp-pos">${k < 3 ? ['🥇', '🥈', '🥉'][k] : toFa(k + 1)}</span>
      ${avatarHtml(c.name, c.userId, 38)}
      <span class="fp-row-body"><b>${e(c.name)}${c.running ? ' <em class="fp-live-dot" title="الان مشغوله">🔴</em>' : ''}</b><small>${b.show(c)}</small></span>
      <span class="fp-row-jar">${jarSvg(c.jarFill / d.jarSize)}</span>
    </div>`).join('') : '<div class="empty-state">هنوز کسی تو این جدول نیست.</div>'}
  </section>`;
}

/* ---------------------------------------------------------- screen */
function renderFap() {
  const box = document.getElementById('fapBox');
  if (!box) return;
  if (!SIGNED_IN) { box.innerHTML = `<div class="card"><div class="empty-state">برای جق‌شمار اول با تلگرام وارد شو.<br/><button class="btn primary" data-action="login">${i('send')}ورود با تلگرام</button></div></div>`; return; }
  const d = fap.data;
  if (!d) { box.innerHTML = '<div class="card"><div class="empty-state">⏳ در حال شمردن…</div></div>'; return; }
  if (d.forbidden) { box.innerHTML = '<div class="card"><div class="empty-state">جق‌شمار فقط برای اعضای ثبت‌نام‌شده‌ست.</div></div>'; return; }
  const c = d.crew;
  box.innerHTML = `<div class="fp-hero">
      <div><div class="fp-hero-title">💦 جق‌شمار</div><div class="fp-hero-sub">امروز ${toFa(c.today)} بار در جمع، این ماه ${toFa(c.month)} بار، ${toFa(c.jars)} شیشه‌ی پر</div></div>
      <span class="fp-hero-jar">${jarSvg(0.65)}</span>
    </div>
    ${stopwatchCard(d)}
    ${jarCard(d)}
    ${statsCard(d.me)}
    ${boardCard(d)}
    ${stainMap(d)}`;
  syncClock();
}

function syncClock() {
  clearInterval(fap.tick);
  const since = fap.data && fap.data.me && fap.data.me.runningSince;
  if (!since) return;
  fap.tick = setInterval(() => {
    const el = document.getElementById('fpClock');
    if (!el) { clearInterval(fap.tick); return; }
    el.textContent = fpDur((Date.now() - Date.parse(since)) / 1000);
  }, 250);
}

/* The new drop going into the jar: animate from the old level to the new one, and if the jar
   just filled up, slam the lid and make it rain. */
function celebrate(res, before) {
  document.querySelector('.fp-jar-wrap')?.scrollIntoView({ block: 'center', behavior: reduceMotion() ? 'auto' : 'smooth' });
  const svg = document.querySelector('.fp-jar-wrap .jar');
  if (svg && before != null) {
    const liquid = svg.querySelector('.jar-liquid');
    const target = liquid.style.transform;
    liquid.style.transition = 'none';
    liquid.style.transform = `translateY(${(1 - before) * 112}px)`;
    requestAnimationFrame(() => requestAnimationFrame(() => { liquid.style.transition = ''; liquid.style.transform = target; }));
  }
  emojiPop(document.querySelector('.fp-jar-wrap'), '💦', 12);
  if (res.jarFilled) {
    setTimeout(() => emojiRain(['💦', '🫙', '🥛', '🍆']), 500);
    showToast(`شیشه‌ی شماره‌ی ${toFa(res.jars)} پر شد! 🫙🤢`);
    haptic('heavy');
  }
}

async function fapAction(path, payload) {
  if (fap.busy) return null;
  fap.busy = true;
  const res = await post(path, payload);
  fap.busy = false;
  return res;
}

const FP_ERRORS = { 'too short': 'کمتر از ۱۰ ثانیه بود؛ حساب نشد 😅', 'no stopwatch running': 'تایمری روشن نیست.' };

document.addEventListener('click', async ev => {
  const el = ev.target.closest('[data-fp]');
  if (!el) return;
  const a = el.dataset.fp, d = fap.data;
  if (a === 'start') requireMember(async () => {
    haptic('medium');
    const { status, body } = await fapAction('/api/fap/start');
    if (status === 200) { d.me.runningSince = body.startedAt; renderFap(); emojiPop(document.querySelector('.fp-big'), '🍆', 8); }
    else showToast('تایمر شروع نشد.', 'bad');
  });
  if (a === 'stop') {
    const before = d.me.jarFill / d.jarSize;
    const { status, body } = await fapAction('/api/fap/stop');
    if (status === 200) {
      const best = d.me.longestSeconds;
      await loadFap(); renderFap();
      showToast(`${fpDur(body.seconds)} — ${body.seconds > (best || 0) ? 'رکورد ماراتن جدید! 🏃' : 'ثبت شد 💦'}`);
      celebrate(body, body.jarFilled ? 0 : before);
    } else {
      showToast(FP_ERRORS[body?.error] || 'ثبت نشد، دوباره بزن.', 'warn');
      await loadFap(); renderFap();
    }
  }
  if (a === 'cancel') { await fapAction('/api/fap/cancel'); await loadFap(); renderFap(); showToast('لغو شد.'); }
  if (a === 'log') logSheet();
  if (a === 'log-save') {
    const minutes = Number(document.getElementById('fpMin')?.value), days = Number(document.querySelector('input[name=fpDay]:checked')?.value || 0);
    if (!(minutes >= 1 && minutes <= 180)) { showToast('بین ۱ تا ۱۸۰ دقیقه.', 'warn'); return; }
    const before = d.me.jarFill / d.jarSize;
    const { status, body } = await fapAction('/api/fap/log', { minutes: Math.round(minutes), days_ago: days });
    closeSheet();
    if (status === 200) { await loadFap(); renderFap(); showToast('ثبت شد 💦'); celebrate(body, body.jarFilled ? 0 : before); }
    else showToast('ثبت نشد.', 'bad');
  }
  if (a === 'min') { const inp = document.getElementById('fpMin'); if (inp) inp.value = el.dataset.v; document.querySelectorAll('.fp-min').forEach(b => b.classList.toggle('on', b === el)); }
  if (a === 'del') {
    const { status } = await fapAction('/api/fap/delete', { id: Number(el.dataset.id) });
    if (status === 200) { await loadFap(); renderFap(); showToast('پاک شد.'); }
  }
  if (a === 'board') { fap.board = el.dataset.k; haptic('light'); renderFap(); }
  if (a === 'who') { fap.who = el.dataset.id === 'all' ? 'all' : Number(el.dataset.id); haptic('light'); renderFap(); }
  if (a === 'day') {
    const c = d.calendar.find(x => x.day === el.dataset.day);
    const names = Object.entries(c.users).map(([id, n]) => `${d.board.find(b => b.userId === Number(id))?.name || 'یکی'} ${toFa(n)}`);
    showToast(`${fpDay(c.day)}: ${names.length ? names.join('، ') : 'تمیز، هیچ لکه‌ای 🧼'}`);
  }
});

function logSheet() {
  const minutes = [2, 5, 10, 15, 30];
  const days = [[0, 'امروز'], [1, 'دیروز'], [2, 'پریروز']];
  openSheet('یادم رفت تایمر بزنم', 'حدودی بگو چقدر طول کشید', `
    <div class="fp-mins">${minutes.map(m => `<button class="fp-min ${m === 5 ? 'on' : ''}" data-fp="min" data-v="${m}">${toFa(m)} دقیقه</button>`).join('')}</div>
    <div class="field"><label for="fpMin">یا دقیق (دقیقه)</label><input id="fpMin" type="number" inputmode="numeric" min="1" max="180" value="5"></div>
    <div class="length-chips">${days.map(([v, l]) => `<label class="length-chip"><input type="radio" name="fpDay" value="${v}" ${v === 0 ? 'checked' : ''}><span>${l}</span></label>`).join('')}</div>
    <p class="form-help">دفعه‌های دستی تو شیشه حساب می‌شن ولی نه تو سریع‌ترین و ماراتن.</p>
    <div class="button-row"><button class="btn primary" data-fp="log-save">ثبت 💦</button><button class="btn soft" data-action="close-sheet">انصراف</button></div>`);
}

async function onFapShow() {
  renderFap();
  await loadFap();
  if (state.screen === 'fap') renderFap();
}
window.onFapShow = onFapShow;
window.renderFap = renderFap;
window.loadFap = loadFap;
