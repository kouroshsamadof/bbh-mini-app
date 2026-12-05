/* Full-screen photo viewer for league proof photos.
   openPhotoViewer(items, start): items = [{ checkinId, title, sub, actions: [{ label, lg, cls }] }].
   Tap a thumbnail to open; swipe sideways for the next photo, swipe down (or back) to close,
   double-tap to zoom. Uses app.js (i, toFa, haptic) and league.js (league, leagueRequest) globals at call time. */
'use strict';
(() => {
  let box = null, items = [], index = 0, zoomed = false, touch = null, pushed = false;

  function build() {
    box = document.createElement('div');
    box.className = 'pv';
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-modal', 'true');
    box.innerHTML = `<div class="pv-top"><button class="pv-close" data-pv="close" aria-label="بستن">${i('x')}</button><span class="pv-count"></span></div>
      <div class="pv-stage"><img class="pv-img" alt="" draggable="false"><div class="pv-spin"></div></div>
      <button class="pv-nav prev" data-pv="prev" aria-label="عکس قبلی">›</button><button class="pv-nav next" data-pv="next" aria-label="عکس بعدی">‹</button>
      <div class="pv-foot"><div class="pv-caption"><strong></strong><small></small></div><div class="pv-actions"></div></div>`;
    document.body.appendChild(box);
    box.addEventListener('click', ev => {
      const b = ev.target.closest('[data-pv]');
      if (b) { ev.stopPropagation(); const a = b.dataset.pv; if (a === 'close') close(); else go(a === 'next' ? 1 : -1); return; }
      if (ev.target.closest('[data-lg]')) { setTimeout(close, 0); return; }   // league action (cap, retake): league.js handles it
      if (ev.target === box || ev.target.classList.contains('pv-stage')) close();
    });
    box.addEventListener('dblclick', ev => { if (ev.target.classList.contains('pv-img')) toggleZoom(); });
    box.addEventListener('touchstart', onStart, { passive: true });
    box.addEventListener('touchmove', onMove, { passive: false });
    box.addEventListener('touchend', onEnd);
    document.addEventListener('keydown', ev => {
      if (!box.classList.contains('open')) return;
      if (ev.key === 'Escape') close();
      if (ev.key === 'ArrowLeft') go(1);
      if (ev.key === 'ArrowRight') go(-1);
    });
    addEventListener('popstate', () => { if (box.classList.contains('open') && !history.state?.viewer) { pushed = false; close(); } });
  }

  async function src(id) {
    const cache = league.photoUrls;
    if (cache[id]) return cache[id];
    const { status, body } = await leagueRequest('/api/league/photo/' + id);
    if (status === 200 && body instanceof Blob) { cache[id] = URL.createObjectURL(body); return cache[id]; }
    return null;
  }

  async function show() {
    const it = items[index], img = box.querySelector('.pv-img');
    zoomed = false;
    img.style.transform = '';
    box.classList.add('loading');
    box.querySelector('.pv-count').textContent = items.length > 1 ? `${toFa(index + 1)} از ${toFa(items.length)}` : '';
    box.querySelector('.pv-caption strong').textContent = it.title || '';
    box.querySelector('.pv-caption small').textContent = it.sub || '';
    box.querySelector('.pv-actions').innerHTML = (it.actions || []).map(a =>
      `<button class="btn ${a.cls || 'soft'}" data-lg="${a.lg}" data-checkin="${it.checkinId}">${a.label}</button>`).join('');
    box.querySelector('.pv-nav.prev').hidden = index === 0;
    box.querySelector('.pv-nav.next').hidden = index >= items.length - 1;
    const want = it.checkinId;
    const url = await src(want);
    if (items[index]?.checkinId !== want) return;   // moved on while loading
    box.classList.remove('loading');
    if (url) img.src = url; else { img.removeAttribute('src'); box.querySelector('.pv-caption small').textContent = 'عکس باز نشد'; }
    // warm the neighbours so swiping feels instant
    [index + 1, index - 1].forEach(n => items[n] && src(items[n].checkinId));
  }

  function go(step) {
    const next = index + step;
    if (next < 0 || next >= items.length) { nudge(step); return; }
    index = next;
    const img = box.querySelector('.pv-img');
    img.animate([{ opacity: 0.2, transform: `translateX(${step * 40}px)` }, { opacity: 1, transform: 'none' }],
      { duration: 220, easing: 'cubic-bezier(.23,1,.32,1)' });
    haptic('light');
    show();
  }
  function nudge(step) {
    box.querySelector('.pv-img').animate([{ transform: 'none' }, { transform: `translateX(${step * 14}px)` }, { transform: 'none' }], { duration: 240 });
  }
  function toggleZoom() {
    zoomed = !zoomed;
    box.querySelector('.pv-img').style.transform = zoomed ? 'scale(2.2)' : '';
  }

  function onStart(ev) {
    if (ev.touches.length !== 1) { touch = null; return; }
    const t = ev.touches[0], now = Date.now();
    if (touch && touch.wasTap && now - touch.tapAt < 280 && ev.target.classList.contains('pv-img')) { toggleZoom(); touch = null; return; }
    touch = { x: t.clientX, y: t.clientY, dx: 0, dy: 0, tapAt: now };
  }
  function onMove(ev) {
    if (!touch || zoomed) return;
    const t = ev.touches[0];
    touch.dx = t.clientX - touch.x; touch.dy = t.clientY - touch.y;
    const img = box.querySelector('.pv-img');
    if (Math.abs(touch.dy) > Math.abs(touch.dx) && touch.dy > 0) {
      ev.preventDefault();
      img.style.transform = `translateY(${touch.dy}px) scale(${Math.max(0.85, 1 - touch.dy / 1200)})`;
      box.style.setProperty('--pv-fade', String(Math.max(0.3, 1 - touch.dy / 500)));
    } else if (Math.abs(touch.dx) > 8) {
      ev.preventDefault();
      img.style.transform = `translateX(${touch.dx}px)`;
    }
  }
  function onEnd() {
    if (!touch) return;
    if (zoomed) { touch.tapAt = Date.now(); touch.wasTap = Math.abs(touch.dx) < 10 && Math.abs(touch.dy) < 10; return; }
    const { dx, dy } = touch, img = box.querySelector('.pv-img');
    touch.tapAt = Date.now();
    touch.wasTap = Math.abs(dx) < 10 && Math.abs(dy) < 10;
    box.style.removeProperty('--pv-fade');
    if (dy > 110 && dy > Math.abs(dx)) { close(); return; }
    img.style.transform = '';
    // RTL: the next photo sits to the left, so dragging right brings it in
    if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy)) go(dx > 0 ? 1 : -1);
  }

  function open(list, start = 0) {
    if (!list || !list.length) return;
    if (!box) build();
    items = list; index = Math.max(0, Math.min(start, list.length - 1));
    box.classList.add('open');
    document.body.style.overflow = 'hidden';
    if (!history.state?.viewer) { history.pushState({ ...(history.state || {}), viewer: 1 }, ''); pushed = true; }
    haptic('light');
    show();
    box.querySelector('.pv-close').focus({ preventScroll: true });
  }
  function close() {
    if (!box || !box.classList.contains('open')) return;
    box.classList.remove('open');
    if (!document.querySelector('dialog[open]')) document.body.style.overflow = '';
    if (pushed && history.state?.viewer) { pushed = false; history.back(); }
  }

  window.openPhotoViewer = open;
  window.closePhotoViewer = close;
})();
