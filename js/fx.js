/* Screen effects shared by the app.
   emojiRain(emojis, opts): a shower of emoji falling over the whole screen, tumbling and
   wobbling, then piling briefly at the bottom before fading. Pointer-events pass through, so
   the app stays usable while it rains. Reduced motion: a short, small burst instead. */
'use strict';
(() => {
  let layer = null, raining = 0;
  const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

  function ensureLayer() {
    if (layer && layer.isConnected) return layer;
    layer = document.createElement('div');
    layer.className = 'fx-layer';
    layer.setAttribute('aria-hidden', 'true');
    document.body.appendChild(layer);
    return layer;
  }

  function emojiRain(emojis, opts = {}) {
    const list = [].concat(emojis).filter(Boolean);
    if (!list.length || raining > 2) return;     // never stack more than a few showers
    const root = ensureLayer();
    const W = innerWidth, H = innerHeight;
    const count = reduced() ? 8 : opts.count || Math.round(Math.min(64, Math.max(34, W / 9)));
    const spread = opts.duration || 2600;
    raining++;
    let left = count;
    for (let n = 0; n < count; n++) {
      const el = document.createElement('span');
      el.className = 'fx-drop';
      el.textContent = list[n % list.length];
      const size = 26 + Math.random() * 30;
      const x = Math.random() * (W - size);
      const delay = Math.random() * (reduced() ? 200 : spread * 0.55);
      const fall = (reduced() ? 900 : 1700 + Math.random() * 1500);
      const drift = (Math.random() - 0.5) * 120;
      const spin = (Math.random() - 0.5) * 720;
      const rest = H - size - Math.random() * 40;     // where it lands and piles for a moment
      el.style.cssText = `left:${x}px;font-size:${size}px`;
      root.appendChild(el);
      const anim = el.animate([
        { transform: `translate(0, ${-size - 40}px) rotate(0deg)`, opacity: 1 },
        { transform: `translate(${drift * 0.6}px, ${rest * 0.55}px) rotate(${spin * 0.5}deg)`, opacity: 1, offset: 0.55 },
        { transform: `translate(${drift}px, ${rest}px) rotate(${spin}deg)`, opacity: 1, offset: 0.82 },
        { transform: `translate(${drift}px, ${rest - 14}px) rotate(${spin + 12}deg)`, opacity: 1, offset: 0.88 },   // little bounce
        { transform: `translate(${drift}px, ${rest}px) rotate(${spin}deg)`, opacity: 1, offset: 0.93 },
        { transform: `translate(${drift}px, ${rest}px) rotate(${spin}deg)`, opacity: 0 },
      ], { duration: fall + 700, delay, easing: 'cubic-bezier(.45,.05,.55,.95)', fill: 'backwards' });
      anim.onfinish = anim.oncancel = () => {
        el.remove();
        if (--left === 0) raining--;
      };
    }
    if (typeof haptic === 'function') { haptic('medium'); setTimeout(() => haptic('light'), 450); }
  }

  /* A quick pop of emoji from one point (e.g. a button): small, for local feedback. */
  function emojiPop(el, emoji, n = 10) {
    if (!el) return;
    const r = el.getBoundingClientRect(), root = ensureLayer();
    for (let k = 0; k < (reduced() ? 3 : n); k++) {
      const s = document.createElement('span');
      s.className = 'fx-drop';
      s.textContent = emoji;
      s.style.cssText = `left:${r.left + r.width / 2 - 12}px;top:${r.top + r.height / 2 - 12}px;font-size:${18 + Math.random() * 12}px`;
      root.appendChild(s);
      const a = (Math.PI * 2 * k) / n + Math.random() * 0.5, d = 40 + Math.random() * 50;
      s.animate([
        { transform: 'translate(0,0) scale(.4)', opacity: 1 },
        { transform: `translate(${Math.cos(a) * d}px, ${Math.sin(a) * d - 30}px) scale(1)`, opacity: 1, offset: 0.6 },
        { transform: `translate(${Math.cos(a) * d * 1.2}px, ${Math.sin(a) * d + 40}px) scale(.8)`, opacity: 0 },
      ], { duration: 700 + Math.random() * 300, easing: 'cubic-bezier(.23,1,.32,1)' }).onfinish = () => s.remove();
    }
  }

  window.emojiRain = emojiRain;
  window.emojiPop = emojiPop;
})();
