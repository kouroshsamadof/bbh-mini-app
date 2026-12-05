/* «جق‌شمار» — the crew's fap counter (bot/faps.py).
   A stopwatch times each session; every session drips into your jar and every JAR_SIZE fills one.
   Shows your jar (with all the gross details), the crew's "stain map" calendar and leaderboards.
   Uses app.js globals: state, ME_ID, SIGNED_IN, e, i, toFa, avatarHtml, haptic, showToast,
   openSheet, closeSheet, requireMember, post, api, emojiRain, emojiPop. */
'use strict';
const fap = { data: null, loading: false, board: 'jars', who: 'all', sel: null, tick: null, busy: false };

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
  syncFapLive();
}

/* ---------------------------------------------------------- the jar */
/* The jar is never clean: smudged, fingerprinted glass, a crust at the bottom and old tide marks
   even when "empty", sticky strings hanging from a rusty lid. Then it fills with something milky
   and lumpy; past 50% mould grows on top, past 70% it oozes over the rim and down the glass,
   past 90% it pools under the jar, and past 85% the flies and the stink arrive.
   opts: big (animated details), age 0..1 (older jars go yellow), label, stickers (emoji). */
const JAR_TONES = [['#f7f3e3', '#ece4c6', '#dacd9f'], ['#f1e6bd', '#e2cf8c', '#c9ad5a'], ['#e9d58f', '#d3b55d', '#a98a2f']];
function jarSvg(fill, opts = {}) {
  const f = Math.max(0, Math.min(1, fill));
  const y = (1 - f) * 112;              // liquid offset: 0 = full
  const big = !!opts.big, full = f >= 1;
  const tone = JAR_TONES[Math.min(2, Math.floor((opts.age || 0) * 3))];
  const id = 'j' + Math.random().toString(36).slice(2, 7);
  const body = 'M18 40 Q14 40 14 52 L14 146 Q14 160 30 160 L90 160 Q106 160 106 146 L106 52 Q106 40 102 40 Z';
  const lumps = big ? [[38, 128, 3.4], [70, 140, 2.6], [86, 118, 3], [52, 106, 2.2], [78, 94, 2], [30, 98, 1.6], [62, 120, 1.8]] : [[40, 120, 3], [76, 132, 2.4]];
  const bubbles = big && f > 0.05 ? [30, 48, 64, 80, 92].map((x, k) => `<circle class="jar-bubble" cx="${x}" cy="150" r="${1.4 + (k % 3)}" style="animation-delay:${k * 0.7}s"/>`).join('') : '';
  const mould = f > 0.5 ? [[34, 47, 2.4], [41, 49, 1.6], [72, 46, 2], [79, 48, 1.2], [58, 50, 1.4]].map(([x, yy, r]) => `<circle cx="${x}" cy="${yy}" r="${r}" class="jar-mould"/>`).join('') : '';
  // strings of goo from the lid, swaying (always there: nobody ever washes this jar)
  const strings = [[34, 22], [55, 34], [80, 16], [92, 26]].slice(0, big ? 4 : 2).map(([x, len], k) =>
    `<path class="jar-string" style="animation-delay:${k * 0.6}s" d="M${x} 42 q${k % 2 ? 3 : -3} ${len / 2} 0 ${len}"/><circle class="jar-string-drop" cx="${x}" cy="${42 + len}" r="${big ? 2.2 : 1.6}"/>`).join('');
  const tides = [70, 96, 122].filter(t => t < 48 + y).map(t => `<path class="jar-tide" d="M15 ${t} q22 -3 45 0 t45 0"/>`).join('');
  const smudges = big ? '<g class="jar-smudge"><ellipse cx="84" cy="80" rx="7" ry="9"/><ellipse cx="84" cy="80" rx="4.5" ry="6"/><ellipse cx="84" cy="80" rx="2" ry="3"/><ellipse cx="32" cy="130" rx="6" ry="8" transform="rotate(-20 32 130)"/><ellipse cx="32" cy="130" rx="3.5" ry="5" transform="rotate(-20 32 130)"/><path d="M60 62 q14 6 30 2" /></g>' : '';
  const stickers = (opts.stickers || []).slice(0, 3).map((em, k) => {
    const [cx, cy, r] = [[36, 104, -14], [82, 118, 10], [56, 140, 6]][k];
    return `<g class="jar-sticker" transform="rotate(${r} ${cx} ${cy})"><circle cx="${cx}" cy="${cy}" r="11"/><text x="${cx}" y="${cy + 4.5}" text-anchor="middle" font-size="13">${em}</text></g>`;
  }).join('');
  return `<svg class="jar ${big ? 'big' : ''} ${full ? 'full' : ''}" viewBox="-6 0 132 186" role="img" aria-label="شیشه ${toFa(Math.round(f * 100))}٪ پر">
    <defs>
      <clipPath id="${id}"><path d="${body}"/></clipPath>
      <linearGradient id="${id}g" x1="0" x2="1"><stop offset="0" stop-color="${tone[0]}"/><stop offset=".55" stop-color="${tone[1]}"/><stop offset="1" stop-color="${tone[2]}"/></linearGradient>
    </defs>
    ${f >= 0.9 ? `<ellipse class="jar-puddle" cx="${f >= 1 ? 64 : 70}" cy="166" rx="${f >= 1 ? 50 : 30}" ry="${f >= 1 ? 8 : 5}" fill="url(#${id}g)"/>` : ''}
    <g clip-path="url(#${id})">
      <rect x="10" y="36" width="100" height="130" class="jar-glass-in"/>
      ${tides}
      <path class="jar-crust" d="M14 152 q8 -6 14 -2 t16 -3 t14 2 t16 -4 t14 3 t16 -2 V170 H14 Z"/>
      <g class="jar-liquid" style="transform:translateY(${y}px)">
        <path class="jar-wave" d="M-120 48 q15 -7 30 0 t30 0 t30 0 t30 0 t30 0 t30 0 t30 0 t30 0 t30 0 t30 0 t30 0 V200 H-120 Z" fill="url(#${id}g)"/>
        <path class="jar-skin" d="M14 50 q10 -3 20 0 t20 0 t20 0 t20 0 t20 0"/>
        ${lumps.map(([x, yy, r]) => `<ellipse cx="${x}" cy="${yy}" rx="${r * 1.6}" ry="${r}" class="jar-lump"/>`).join('')}
        ${mould}${bubbles}
      </g>
      ${strings}
      ${smudges}
    </g>
    <path class="jar-glass" d="${body}"/>
    <path class="jar-shine" d="M24 58 Q22 100 26 140"/>
    ${opts.label ? `<g class="jar-tape" transform="rotate(-4 60 70)"><rect x="27" y="60" width="66" height="18" rx="2"/><text x="60" y="73" text-anchor="middle">${e(opts.label)}</text></g>` : ''}
    ${stickers}
    <rect x="20" y="26" width="80" height="16" rx="5" class="jar-neck"/>
    <g class="jar-lid-g ${full ? 'shut' : ''}">
      <rect x="16" y="11" width="88" height="17" rx="6" class="jar-lid"/>
      <circle cx="30" cy="17" r="3" class="jar-rust"/><circle cx="74" cy="21" r="2.2" class="jar-rust"/><circle cx="92" cy="15" r="1.6" class="jar-rust"/>
      <path class="jar-crust-drip" d="M24 28 q1 6 3 6 q2 0 2 -6z M62 28 q0 4 2 4 q2 0 2 -4z M88 28 q1 8 3 8 q2 0 2 -8z"/>
    </g>
    ${f >= 0.7 ? `<path class="jar-drip" d="M100 44 q5 14 3 ${f >= 0.9 ? 52 : 26} q-1 6 -4 6 q-3 0 -3 -6 q0 -${f >= 0.9 ? 40 : 18} 4 -${f >= 0.9 ? 52 : 26}z" fill="url(#${id}g)"/><path class="jar-drip d2" d="M21 44 q-4 10 -2 ${f >= 0.9 ? 40 : 18} q1 5 3 5 q2 0 2 -5 q0 -${f >= 0.9 ? 30 : 12} -3 -${f >= 0.9 ? 40 : 18}z" fill="url(#${id}g)"/>` : ''}
    ${f >= 0.85 && big ? '<path class="jar-stink" d="M40 6 q-6 -8 0 -16 q6 -8 0 -16"/><path class="jar-stink s2" d="M62 4 q-6 -8 0 -16 q6 -8 0 -16"/><path class="jar-stink s3" d="M84 6 q-6 -8 0 -16 q6 -8 0 -16"/>' : ''}
  </svg>${f >= 0.85 && big ? '<span class="jar-fly f1">🪰</span><span class="jar-fly f2">🪰</span><span class="jar-fly f3">🪰</span>' : ''}`;
}

function jarCard(d) {
  const me = d.me, size = d.jarSize;
  const fill = me.jarFill / size;
  const shelf = me.jars
    ? `<div class="fp-shelf" aria-label="${toFa(me.jars)} شیشه‌ی پر">${Array.from({ length: Math.min(me.jars, 8) }, (_, k) => `<span class="fp-mini" style="--k:${k}">${jarSvg(1, { age: 1 - k / Math.max(1, Math.min(me.jars, 8) - 1) })}</span>`).join('')}${me.jars > 8 ? `<b class="fp-more">×${toFa(me.jars)}</b>` : ''}</div>`
    : '<p class="fp-shelf-empty">قفسه هنوز خالیه. اولین شیشه رو پر کن 🫙</p>';
  return `<section class="card fp-jar-card">
    <div class="fp-jar-wrap ${fill >= 0.85 ? 'stinky' : ''}">${jarSvg(fill, { big: true, label: `شیشه‌ی ${toFa(me.jars + 1)}`, stickers: (me.perks || []).slice(-3) })}</div>
    <div class="fp-jar-text">
      <small>شیشه‌ی شماره‌ی ${toFa(me.jars + 1)}</small>
      <strong>${toFa(me.jarFill)} از ${toFa(size)}</strong>
      <span>${me.jarFill === size - 1 ? 'فقط یکی دیگه تا سر رفتن! 🤢' : me.jarFill === 0 ? 'شیشه‌ی «تازه». کسی نشستش 🤢' : `${toFa(size - me.jarFill)} بار دیگه تا پر شدن`}</span>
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

/* ---------------------------------------------------------- the bedsheet (crew calendar) */
/* A contribution calendar drawn as a stained bedsheet: every day is a spot on the fabric, and the
   more the crew (or the chosen person) did that day, the bigger, yellower and crustier the stain,
   with coffee-ring edges and splatter. Weeks run right to left (newest on the left), Saturday on
   top. Levels come from quartiles of the active days, so quiet and busy people both get a range. */
const FP_WEEKDAYS = ['ش', 'ی', 'د', 'س', 'چ', 'پ', 'ج'];
const fpSeed = day => { let h = 7; for (const ch of day) h = (h * 31 + ch.charCodeAt(0)) % 9973; return h; };
const fpMonth = day => new Date(day + 'T12:00:00').toLocaleDateString('fa-IR', { month: 'long' });

function sheetStats(cal, val) {
  const wk = [0, 0, 0, 0, 0, 0, 0];
  let best = null, dry = 0, run = 0, active = 0;
  cal.forEach((c, k) => {
    const v = val(c);
    wk[k % 7] += v;
    if (v) { active++; run = 0; if (!best || v > best.v) best = { v, day: c.day }; } else { run++; dry = Math.max(dry, run); }
  });
  const top = wk.indexOf(Math.max(...wk));
  return { active, best, dry, topDay: wk[top] ? ['شنبه', 'یکشنبه', 'دوشنبه', 'سه‌شنبه', 'چهارشنبه', 'پنجشنبه', 'جمعه'][top] : null };
}

function stainMap(d) {
  const who = fap.who;
  const people = d.board.filter(c => c.count > 0);
  const val = c => who === 'all' ? c.count : (c.users[who] || 0);
  // pad the current week with future days so every column is a full week
  const cal = d.calendar.slice();
  while (cal.length % 7) cal.push({ day: null, count: 0, users: {} });
  const vals = cal.filter(c => c.day).map(val).filter(Boolean).sort((a, b) => a - b);
  const q = f => vals.length ? vals[Math.min(vals.length - 1, Math.floor(vals.length * f))] : 1;
  const cuts = [q(0.25), q(0.5), q(0.8)];
  const level = v => !v ? 0 : v <= cuts[0] ? 1 : v <= cuts[1] ? 2 : v <= cuts[2] ? 3 : 4;
  const weeks = [];
  for (let k = 0; k < cal.length; k += 7) weeks.push(cal.slice(k, k + 7));
  // a month name over the week where that month starts
  let lastMonth = null;
  const heads = weeks.map(w => { const m = fpMonth(w[0].day); const show = m !== lastMonth; lastMonth = m; return show ? m : ''; });
  heads[0] = '';   // first column is usually a partial month: no label
  const cell = c => {
    if (!c.day) return '<span class="fs-day future"></span>';
    const v = val(c), lvl = level(v), seed = fpSeed(c.day);
    const stain = lvl ? `<i class="fs-stain" style="--rot:${seed % 360}deg;--a:${42 + seed % 17}%;--b:${55 + seed % 13}%;--c:${48 + seed % 19}%;--d:${51 + seed % 11}%"></i>${lvl >= 3 ? `<i class="fs-splat" style="--sx:${seed % 2 ? 1 : -1};--sy:${seed % 3 ? -1 : 1}"></i>` : ''}` : '';
    return `<button class="fs-day l${lvl} ${c.day === d.today ? 'today' : ''} ${c.day === fap.sel ? 'sel' : ''}" data-fp="day" data-day="${c.day}" aria-label="${fpDay(c.day)}: ${toFa(v)}">${stain}</button>`;
  };
  const chips = [`<button class="fp-who ${who === 'all' ? 'on' : ''}" data-fp="who" data-id="all">همه</button>`]
    .concat(people.map(c => `<button class="fp-who ${String(who) === String(c.userId) ? 'on' : ''}" data-fp="who" data-id="${c.userId}">${avatarHtml(c.name, c.userId, 22)}${e(c.name)}</button>`)).join('');
  const st = sheetStats(d.calendar, val);
  const sel = fap.sel && d.calendar.find(c => c.day === fap.sel);
  const selLine = sel
    ? (() => {
        const names = Object.entries(sel.users).sort((a, b) => b[1] - a[1]).map(([id, n]) => `<b>${e(d.board.find(x => x.userId === Number(id))?.name || 'یکی')}</b> ${toFa(n)}`);
        return `<div class="fs-detail"><span>${fpDay(sel.day)}</span>${names.length ? names.join('، ') : 'تمیز تمیز، بدون لکه 🧼'}</div>`;
      })()
    : '<div class="fs-detail hint">روی هر لکه بزن ببین کار کی بوده 🔍</div>';
  return `<section class="card fp-map">
    <div class="card-head"><h2>ملافه‌ی جمع</h2><span class="chip">${toFa(vals.reduce((a, b) => a + b, 0))} لکه</span></div>
    <div class="fp-whos">${chips}</div>
    <div class="fs-sheet">
      <div class="fs-months" style="--weeks:${weeks.length}">${heads.map(h => `<span>${h}</span>`).join('')}</div>
      <div class="fs-body">
        <div class="fs-weekdays">${FP_WEEKDAYS.map((w, k) => `<span>${k % 2 ? '' : w}</span>`).join('')}</div>
        <div class="fs-grid" style="--weeks:${weeks.length}">${weeks.map(w => `<div class="fs-week">${w.map(cell).join('')}</div>`).join('')}</div>
      </div>
    </div>
    ${selLine}
    <div class="fs-facts">
      <span><b>${toFa(st.active)}</b><small>روز با لکه</small></span>
      <span><b>${st.best ? toFa(st.best.v) : '—'}</b><small>رکورد یک روز</small></span>
      <span><b>${st.topDay || '—'}</b><small>شلوغ‌ترین روز هفته</small></span>
      <span><b>${toFa(st.dry)} روز</b><small>طولانی‌ترین خشکسالی</small></span>
    </div>
    <div class="fs-legend"><span>تمیز</span>${[0, 1, 2, 3, 4].map(l => `<span class="fs-day l${l} demo">${l ? '<i class="fs-stain"></i>' : ''}</span>`).join('')}<span>فاجعه</span></div>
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

/* ---------------------------------------------------------- perks */
function perksCard(me) {
  const list = me.perkList || [];
  const got = list.filter(p => p.got).length;
  return `<section class="card fp-perks">
    <div class="card-head"><h2>نشان‌ها</h2><span class="chip">${toFa(got)} از ${toFa(list.length)}</span></div>
    <div class="fp-perk-grid">${list.map(p => `<button class="fp-perk ${p.got ? 'got' : ''}" data-fp="perk" data-k="${p.key}" aria-label="${e(p.name)}">
      <span class="fp-perk-ic">${p.got ? p.emoji : '🔒'}</span><b>${e(p.name)}</b><small>${e(p.how)}</small></button>`).join('')}</div>
    <p class="fp-perk-note">سه نشان آخرت روی شیشه‌ت چسبیده.</p>
  </section>`;
}

/* ---------------------------------------------------------- live */
/* Who has a stopwatch running right now, each with a live timer and a cheer button that buzzes
   their phone mid-session. */
function liveCard(d) {
  const others = (d.live || []).filter(l => l.userId !== ME_ID);
  if (!others.length) return '';
  return `<section class="card fp-live-card">
    <div class="card-head"><h2><span class="fp-rec-dot"></span>الان مشغول</h2><span class="chip">${toFa(others.length)} نفر</span></div>
    ${others.map(l => `<div class="fp-live-row">
      <span class="fp-live-av">${avatarHtml(l.name, l.userId, 46)}</span>
      <span class="fp-live-body"><b>${e(l.name)}</b><small><span class="fp-live-clock" data-since="${e(l.startedAt)}">${fpDur((Date.now() - Date.parse(l.startedAt)) / 1000)}</span>${l.cheers ? ` — ${toFa(l.cheers)} 👏` : ''}</small></span>
      <button class="btn fp-cheer" data-fp="cheer" data-id="${l.userId}">👏 تشویق</button>
    </div>`).join('')}
  </section>`;
}

const FP_EVENT = {
  start: ev => ['🔴', `<b>${e(ev.name)}</b> شروع کرد`],
  finish: ev => ['💦', `<b>${e(ev.name)}</b> تموم کرد، ${fpDur(ev.detail.seconds)}`],
  log: ev => ['✍️', `<b>${e(ev.name)}</b> یه دفعه دستی ثبت کرد`],
  cancel: ev => ['😶', `<b>${e(ev.name)}</b> نصفه ول کرد`],
  jar: ev => ['🫙', `<b>${e(ev.name)}</b> شیشه‌ی شماره‌ی ${toFa(ev.detail.jars)} رو پر کرد 🤢`],
  perk: ev => [ev.detail.emoji || '🏅', `<b>${e(ev.name)}</b> نشان «${e(ev.detail.name || '')}» گرفت`],
};
const fpAgo = iso => {
  const s = (Date.now() - Date.parse(iso)) / 1000;
  if (s < 60) return 'همین الان';
  if (s < 3600) return `${toFa(Math.floor(s / 60))} دقیقه پیش`;
  if (s < 86400) return `${toFa(Math.floor(s / 3600))} ساعت پیش`;
  return `${toFa(Math.floor(s / 86400))} روز پیش`;
};
function eventsCard(d) {
  const evs = (d.events || []).filter(ev => FP_EVENT[ev.kind]).slice(0, 12);
  return `<section class="card fp-events">
    <div class="card-head"><h2>اتفاقات</h2><button class="fp-mute ${d.muted ? '' : 'on'}" data-fp="mute" aria-pressed="${!d.muted}">${d.muted ? '🔕 اعلان خاموش' : '🔔 اعلان روشن'}</button></div>
    ${evs.length ? `<ol class="fp-ev-list">${evs.map(ev => { const [ic, text] = FP_EVENT[ev.kind](ev); return `<li class="fp-ev ${ev.kind}"><span class="fp-ev-ic">${ic}</span><span class="fp-ev-text">${text}</span><time>${fpAgo(ev.at)}</time></li>`; }).join('')}</ol>`
      : '<div class="empty-state">هنوز خبری نیست. یکی شروع کنه 🍆</div>'}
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
    ${liveCard(d)}
    ${stopwatchCard(d)}
    ${jarCard(d)}
    ${eventsCard(d)}
    ${statsCard(d.me)}
    ${perksCard(d.me)}
    ${boardCard(d)}
    ${stainMap(d)}`;
  syncClock();
  syncFapLive();
}

function syncClock() {
  clearInterval(fap.tick);
  const since = fap.data && fap.data.me && fap.data.me.runningSince;
  if (!since && !document.querySelector('.fp-live-clock')) return;
  fap.tick = setInterval(() => {
    const mine = document.getElementById('fpClock'), live = document.querySelectorAll('.fp-live-clock');
    if (!mine && !live.length) { clearInterval(fap.tick); return; }
    if (mine && since) mine.textContent = fpDur((Date.now() - Date.parse(since)) / 1000);
    live.forEach(el => { el.textContent = fpDur((Date.now() - Date.parse(el.dataset.since)) / 1000); });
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
  (res.newPerks || []).forEach((p, k) => setTimeout(() => {
    showToast(`نشان جدید: ${p.emoji} «${p.name}»`);
    emojiRain([p.emoji], { count: 22 });
  }, 1400 + k * 1600));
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
  if (a === 'cheer') {
    const { status, body } = await fapAction('/api/fap/cheer', { user_id: Number(el.dataset.id) });
    if (status === 200 && body.sent) { haptic('medium'); emojiPop(el, '👏', 10); showToast('تشویقت رسید 👏'); }
    else if (status === 200) showToast('همین الان تشویقش کردی، یه کم صبر کن.', 'warn');
    else { showToast('دیگه تموم کرده 😅', 'warn'); }
    await loadFap(); renderFap();
  }
  if (a === 'mute') {
    const { status } = await fapAction('/api/fap/mute', { muted: !d.muted });
    if (status === 200) { d.muted = !d.muted; renderFap(); showToast(d.muted ? 'اعلان‌های جق خاموش شد 🔕' : 'اعلان‌های جق روشن شد 🔔'); }
  }
  if (a === 'perk') {
    const p = (d.me.perkList || []).find(x => x.key === el.dataset.k);
    if (p) { showToast(`${p.got ? p.emoji : '🔒'} ${p.name}: ${p.how}`); if (p.got) emojiPop(el, p.emoji, 8); }
  }
  if (a === 'board') { fap.board = el.dataset.k; haptic('light'); renderFap(); }
  if (a === 'who') { fap.who = el.dataset.id === 'all' ? 'all' : Number(el.dataset.id); haptic('light'); renderFap(); }
  if (a === 'day') { fap.sel = fap.sel === el.dataset.day ? null : el.dataset.day; haptic('light'); renderFap(); }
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
/* Someone else going right now: a red dot on the tab and a banner on home. */
function fapLiveOthers() { return ((fap.data && fap.data.live) || []).filter(l => l.userId !== ME_ID); }
function syncFapLive() {
  const btn = document.querySelector('.nav-btn[data-screen="fap"]');
  if (btn) btn.classList.toggle('is-live', fapLiveOthers().length > 0);
}
window.fapHomeBanner = () => {
  const live = fapLiveOthers();
  if (!live.length) return '';
  const names = live.map(l => e(l.name)).join('، ');
  return `<button class="fp-home-live" data-go="fap"><span class="fp-rec-dot"></span><span><b>${names}</b> الان مشغول${live.length > 1 ? 'ن' : 'ه'} 🍆</span><span class="fp-live-clock" data-since="${e(live[0].startedAt)}">${fpDur((Date.now() - Date.parse(live[0].startedAt)) / 1000)}</span></button>`;
};
window.syncFapLive = syncFapLive;
window.fapIsLive = () => fapLiveOthers().length > 0;
// live timers anywhere on the page (home banner, live card) tick every second
setInterval(() => document.querySelectorAll('.fp-live-clock').forEach(el => { el.textContent = fpDur((Date.now() - Date.parse(el.dataset.since)) / 1000); }), 1000);
window.onFapShow = onFapShow;
window.renderFap = renderFap;
window.loadFap = loadFap;
