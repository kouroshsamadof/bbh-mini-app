/* «کلکسیون کارت‌ها» — the جق‌شمار perks as collectible trading cards (data from /api/fap).
   Four rarities, each with its own finish: common is matte, rare gets a silver sweep, epic a
   rainbow holo foil, legendary gold foil with rainbow and sparkles. Tap a card to hold it: it tilts
   under your finger with the foil following, tap again to flip it. New cards are revealed with a
   flip. Uses app.js globals (state, e, i, toFa, heading, haptic, showToast, emojiRain) and
   fap.js (fap, loadFap). */
'use strict';
const RARITY = {
  common: { fa: 'Common', gem: '●', rain: ['💧'] },
  rare: { fa: 'Rare', gem: '◆', rain: ['💎', '💧'] },
  epic: { fa: 'Epic', gem: '✦', rain: ['🔮', '✨', '💜'] },
  legendary: { fa: 'Legendary', gem: '★', rain: ['👑', '🌟', '✨', '💛'] },
};
const RARITY_ORDER = ['legendary', 'epic', 'rare', 'common'];
/* Cards with their own artwork in assets/cards/<key>.jpg (the deck's illustrations); others show
   their emoji until art exists. */
const CARD_ART = new Set(['first', 'double', 'quick', 'hattrick', 'marathon', 'owl', 'breakfast', 'jar1', 'iron', 'monk', 'jar5', 'century', 'pentakill', 'iron30', 'jar10']);
const cardArt = (p, cls) => CARD_ART.has(p.key)
  ? `<img class="${cls}" src="assets/cards/${p.key}.jpg?v=1" alt="" loading="lazy" decoding="async" draggable="false">`
  : '';
const cards = { filter: 'all', open: null, flipped: false };

const cardNo = (p, total) => `${toFa(String(p.number).padStart(2, '0'))}/${toFa(total)}`;

/* One card. Locked cards lie face down (their back shows), with the rarity colour as a hint. */
function cardHtml(p, total, opts = {}) {
  const r = RARITY[p.rarity] || RARITY.common;
  const owners = p.owners || [];
  const front = `<div class="tc-face tc-front">
      <div class="tc-top"><b>${e(p.name)}</b><span class="tc-rarity"><bdi>${r.fa} ${r.gem}</bdi></span></div>
      <div class="tc-art">${cardArt(p, 'tc-img') || `<i class="tc-rays"></i><span class="tc-emoji">${p.emoji}</span>`}</div>
      <div class="tc-type"><span>نوع: جق 💦</span><span>#${toFa(String(p.number).padStart(2, '0'))}</span></div>
      <div class="tc-text"><b>${e(p.how)}</b><em>«${e(p.flavor || '')}»</em></div>
      <div class="tc-foot"><span>${owners.length ? `${toFa(owners.length)} نفر دارن` : 'هنوز کسی نداره'}</span><span>${cardNo(p, total)}</span></div>
      <i class="tc-holo"></i><i class="tc-glare"></i>${p.rarity === 'legendary' ? '<i class="tc-sparkle"></i>' : ''}
    </div>`;
  const back = `<div class="tc-face tc-back">
      <div class="tc-back-ring"><span>💦</span></div>
      <b>جق‌شمار</b><small>BBH Brotherhood</small>
      ${opts.big && p.got ? `<div class="tc-back-info"><span><bdi>${r.fa}</bdi></span><span>${owners.length ? e(owners.join('، ')) : '—'}</span></div>` : ''}
      <i class="tc-glare"></i>
    </div>`;
  // a locked card shows a "who's that card?" face: its art as a silhouette, the name hidden
  const mystery = `<div class="tc-face tc-front tc-mystery">
      <div class="tc-top"><b>؟؟؟</b><span class="tc-rarity"><bdi>${r.fa} ${r.gem}</bdi></span></div>
      <div class="tc-art tc-silhouette">${cardArt(p, 'tc-img') || `<span class="tc-emoji">${p.emoji}</span>`}<span class="tc-q">?</span></div>
      <div class="tc-how">${i('lock')}<b>${e(p.how)}</b></div>
      <div class="tc-foot"><span>${owners.length ? `${toFa(owners.length)} نفر دارن` : 'هنوز کسی نداره'}</span><span>${cardNo(p, total)}</span></div>
    </div>`;
  return `<div class="tc r-${p.rarity} ${p.got ? 'got' : 'locked'} ${opts.big ? 'big' : ''}" data-card="${p.key}" ${opts.big ? '' : `role="button" tabindex="0" aria-label="${e(p.name)}، ${r.fa}${p.got ? '' : '، قفل'}"`}>
    <div class="tc-inner">${p.got ? front + back : mystery}</div>
  </div>`;
}

function cardsView() {
  const d = fap.data;
  if (!d || !d.me) return `${heading('دستاوردها')}<div class="card"><div class="empty-state">⏳ در حال باز کردن آلبوم…</div></div>`;
  const list = d.me.perkList || [];
  const total = list.length, got = list.filter(p => p.got);
  const counts = RARITY_ORDER.map(r => {
    const all = list.filter(p => p.rarity === r);
    return `<span class="tc-count r-${r}"><i>${RARITY[r].gem}</i><bdi>${RARITY[r].fa}</bdi><b>${toFa(all.filter(p => p.got).length)}/${toFa(all.length)}</b></span>`;
  }).join('');
  const shown = list.filter(p => cards.filter === 'all' || p.rarity === cards.filter);
  const tabs = segmented('data-tc-filter', [['all', 'All']].concat(RARITY_ORDER.map(r => [r, `<bdi>${RARITY[r].fa}</bdi>`])), cards.filter);
  return `${heading('دستاوردها', `${toFa(got.length)} از ${toFa(total)} کارت`)}
    <section class="tc-summary">
      <div class="tc-progress"><span style="width:${total ? got.length / total * 100 : 0}%"></span></div>
      <div class="tc-counts">${counts}</div>
    </section>
    ${tabs}
    <div class="tc-cat"><span>${i('droplets')}</span><b>جق‌شمار</b><small>${toFa(got.length)}/${toFa(total)}</small></div>
    <div class="tc-grid">${shown.map(p => cardHtml(p, total)).join('')}</div>`;
}

function renderCards() {
  const box = document.getElementById('cardsBox');
  if (box) box.innerHTML = cardsView();
}

/* ---------------------------------------------------------- holding a card */
let stage = null, pushedCard = false;
function openCard(key, reveal = false) {
  const p = (fap.data?.me?.perkList || []).find(x => x.key === key);
  if (!p) return;
  if (!stage) {
    stage = document.createElement('div');
    stage.className = 'tc-stage';
    stage.setAttribute('role', 'dialog');
    stage.setAttribute('aria-modal', 'true');
    document.body.appendChild(stage);
    stage.addEventListener('click', ev => { if (ev.target === stage || ev.target.closest('[data-tc=close]')) closeCard(); });
    bindTilt(stage);
    addEventListener('popstate', () => { if (stage.classList.contains('open') && !history.state?.card) { pushedCard = false; closeCard(); } });
  }
  cards.open = key;
  cards.flipped = false;    // locked cards have just their mystery face
  stage.innerHTML = `<button class="tc-close" data-tc="close" aria-label="بستن">${i('x')}</button>
    ${cardHtml(p, fap.data.me.perkList.length, { big: true })}
    <p class="tc-hint">${p.got ? 'تکونش بده، بزن روش تا برگرده' : `قفله: ${e(p.how)}`}</p>`;
  const card = stage.querySelector('.tc');
  card.classList.toggle('flipped', cards.flipped);
  stage.classList.add('open');
  document.body.style.overflow = 'hidden';
  document.body.classList.add('tc-holding');
  if (!history.state?.card) { history.pushState({ ...(history.state || {}), card: 1 }, ''); pushedCard = true; }
  if (reveal) {
    card.classList.add('flipped', 'revealing');
    setTimeout(() => {
      card.classList.remove('flipped');
      card.classList.add('flash');
      haptic('heavy');
      emojiRain((RARITY[p.rarity] || RARITY.common).rain, { count: p.rarity === 'legendary' ? 60 : 36 });
    }, 900);
    setTimeout(() => card.classList.remove('revealing', 'flash'), 2200);
  } else haptic('light');
}
function closeCard() {
  if (!stage || !stage.classList.contains('open')) return;
  stage.classList.remove('open');
  document.body.classList.remove('tc-holding');
  cards.open = null;
  if (!document.querySelector('dialog[open]') && !document.querySelector('.pv.open')) document.body.style.overflow = '';
  if (pushedCard && history.state?.card) { pushedCard = false; history.back(); }
  if (revealQueue.length) setTimeout(nextReveal, 350);
}

/* Tilt under the finger (or mouse): rotate up to 16°, move the foil and the glare with it. A tap
   without dragging flips the card. Lets go with a spring back to flat. */
function bindTilt(root) {
  let start = null;
  const card = () => root.querySelector('.tc.big');
  const move = (x, y) => {
    const c = card(); if (!c) return;
    const r = c.getBoundingClientRect();
    const px = Math.min(1, Math.max(0, (x - r.left) / r.width)), py = Math.min(1, Math.max(0, (y - r.top) / r.height));
    c.style.setProperty('--rx', `${(0.5 - py) * 22}deg`);
    c.style.setProperty('--ry', `${(px - 0.5) * 26}deg`);
    c.style.setProperty('--mx', `${px * 100}%`);
    c.style.setProperty('--my', `${py * 100}%`);
    c.classList.add('active');
  };
  const reset = () => {
    const c = card(); if (!c) return;
    c.classList.remove('active');
    ['--rx', '--ry', '--mx', '--my'].forEach(v => c.style.removeProperty(v));
  };
  root.addEventListener('pointerdown', ev => { if (ev.target.closest('.tc.big')) { start = { x: ev.clientX, y: ev.clientY, moved: false }; move(ev.clientX, ev.clientY); } });
  root.addEventListener('pointermove', ev => {
    if (ev.pointerType === 'mouse' && !start && ev.target.closest('.tc.big')) { move(ev.clientX, ev.clientY); return; }
    if (!start) return;
    if (Math.abs(ev.clientX - start.x) + Math.abs(ev.clientY - start.y) > 8) start.moved = true;
    move(ev.clientX, ev.clientY);
  });
  const end = ev => {
    if (start && !start.moved && ev.type === 'pointerup' && ev.target.closest('.tc.big')) {
      const p = (fap.data?.me?.perkList || []).find(x => x.key === cards.open);
      if (p && p.got) { cards.flipped = !cards.flipped; card().classList.toggle('flipped', cards.flipped); haptic('light'); }
    }
    start = null;
    reset();
  };
  root.addEventListener('pointerup', end);
  root.addEventListener('pointercancel', end);
  root.addEventListener('pointerleave', ev => { if (ev.pointerType === 'mouse') reset(); });
}

/* New cards from a finished session: shown one after another. */
const revealQueue = [];
function nextReveal() { const k = revealQueue.shift(); if (k) openCard(k, true); }
window.revealCards = keys => {
  revealQueue.push(...keys);
  if (!stage || !stage.classList.contains('open')) nextReveal();
};

/* The fap tab's preview: the latest three cards fanned out, and the way in. */
window.cardsPreview = d => {
  const list = d.me.perkList || [];
  const got = list.filter(p => p.got);
  const best = got.slice().sort((a, b) => RARITY_ORDER.indexOf(a.rarity) - RARITY_ORDER.indexOf(b.rarity) || b.number - a.number).slice(0, 3);
  const fan = best.length === 3 ? [best[1], best[2], best[0]] : best.slice().reverse();   // the best one on top, in the middle
  return `<button class="card tc-preview" data-go="cards">
    <div class="tc-fan">${fan.length ? fan.map((p, k) => `<span class="tc-fan-card" style="--k:${fan.length === 3 ? [-1, 1, 0][k] : k - (fan.length - 1) / 2}">${cardHtml(p, list.length)}</span>`).join('') : '<span class="tc-fan-card" style="--k:0"><div class="tc locked r-common"><div class="tc-inner"><div class="tc-face tc-back"><div class="tc-back-ring"><span>💦</span></div></div></div></div></span>'}</div>
    <span class="tc-preview-text"><b>کلکسیون کارت‌ها 🃏</b><small>${toFa(got.length)} از ${toFa(list.length)} کارت${got.some(p => p.rarity === 'legendary') ? '، با Legendary!' : ''}</small></span>
    ${i('chevron-left')}
  </button>`;
};

/* Home: your top three cards as a little deck (like the quick buttons, but cards), plus the way in. */
window.cardDeck = () => {
  const d = typeof fap !== 'undefined' && fap.data;
  if (!d || !d.me || !d.me.perkList) return '';
  const list = d.me.perkList, got = list.filter(p => p.got);
  const best = got.slice().sort((a, b) => RARITY_ORDER.indexOf(a.rarity) - RARITY_ORDER.indexOf(b.rarity) || b.number - a.number);
  // fewer than three? fill the row with the locked cards you're closest to: easiest rarity first,
  // then deck order (the deck runs roughly from easiest to hardest)
  const next = list.filter(p => !p.got).sort((a, b) => RARITY_ORDER.indexOf(b.rarity) - RARITY_ORDER.indexOf(a.rarity) || a.number - b.number);
  const top = best.slice(0, 3).concat(next.slice(0, Math.max(0, 3 - best.length)));
  // the real trading cards, in miniature (they scale with their width); locked ones show their mystery face
  const slot = p => `<button class="deck-mini" data-go="cards" aria-label="${p.got ? e(p.name) : 'کارت قفل'}، ${RARITY[p.rarity].fa}">${cardHtml(p, list.length)}</button>`;
  return `<section><div class="section-heading"><h2>${best.length ? 'کارت‌های برترت' : 'کارت‌های بعدیت'}</h2><button class="link-btn" data-go="cards">دستاوردها ${toFa(got.length)}/${toFa(list.length)} ${i('chevron-left')}</button></div>
    <nav class="deck deck-cards" aria-label="کارت‌های برتر">${top.map(slot).join('')}</nav></section>`;
};

/* Home: your best card on display (highest rarity, then the rarest number), and the way in. */
window.cardShowcase = () => {
  const d = typeof fap !== 'undefined' && fap.data;
  if (!d || !d.me || !d.me.perkList) return '';
  const list = d.me.perkList, got = list.filter(p => p.got);
  const best = got.slice().sort((a, b) => RARITY_ORDER.indexOf(a.rarity) - RARITY_ORDER.indexOf(b.rarity) || b.number - a.number)[0];
  const card = best ? cardHtml(best, list.length) : '<div class="tc locked r-common"><div class="tc-inner"><div class="tc-face tc-back"><div class="tc-back-ring"><span>💦</span></div></div></div></div>';
  return `<button class="tc-showcase ${best ? 'r-' + best.rarity : ''}" data-go="cards">
    <span class="tc-showcase-card">${card}</span>
    <span class="tc-showcase-text">
      <small>${best ? `بهترین کارتت، <bdi>${RARITY[best.rarity].fa}</bdi>` : 'کلکسیون کارت‌ها'}</small>
      <b>${best ? `${best.emoji} ${e(best.name)}` : 'هنوز کارتی نداری'}</b>
      <span class="tc-showcase-count">🃏 ${toFa(got.length)} از ${toFa(list.length)} کارت</span>
    </span>
    ${i('chevron-left')}
  </button>`;
};

document.addEventListener('click', ev => {
  const f = ev.target.closest('[data-tc-filter]');
  if (f) { cards.filter = f.dataset.tcFilter; haptic('light'); renderCards(); return; }
  const c = ev.target.closest('.tc-grid [data-card]');
  if (c) openCard(c.dataset.card);
});
document.addEventListener('keydown', ev => {
  if (ev.key === 'Escape' && stage?.classList.contains('open')) closeCard();
  const c = ev.target.closest?.('.tc-grid [data-card]');
  if (c && (ev.key === 'Enter' || ev.key === ' ')) { ev.preventDefault(); openCard(c.dataset.card); }
});

async function onCardsShow() {
  renderCards();
  if (window.loadFap) { await window.loadFap(); if (state.screen === 'cards') renderCards(); }
}
window.renderCards = renderCards;
window.onCardsShow = onCardsShow;
