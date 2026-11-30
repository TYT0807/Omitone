/**
 * 弹窗视觉调试 API（仅 ?visualDebug=1 时加载）。
 * 用来看清「哪一层在重采样 / 滚动到底掉不掉帧」，不再每次临时拼 CDP 探针。
 * 生产模式不加载这个文件；接口全部只读或只改临时 style，不碰配置、不碰调度。
 */
(function () {
  'use strict';
  if (new URLSearchParams(location.search).get('visualDebug') !== '1') return;

  const styles = new Map();
  const highlights = new Map();
  const KEY_SELECTORS = ['.top', '.container', 'body', 'details.group', '.minor.sticky-logs', '#fxLayer', '#mascot'];

  function rectOf(el) {
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height), right: Math.round(r.right), bottom: Math.round(r.bottom) };
  }
  function styleOf(el) {
    const s = getComputedStyle(el);
    return {
      position: s.position, top: s.top, zIndex: s.zIndex,
      background: s.backgroundColor, backgroundImage: s.backgroundImage,
      backdrop: s.backdropFilter || s.webkitBackdropFilter || '',
      transform: s.transform, willChange: s.willChange, contain: s.contain,
      opacity: s.opacity, overflow: s.overflow, isolation: s.isolation
    };
  }
  function snapshot() {
    const de = document.documentElement;
    const elements = {};
    KEY_SELECTORS.forEach(function (sel) {
      const el = document.querySelector(sel);
      if (el) elements[sel] = { rect: rectOf(el), style: styleOf(el) };
    });
    return {
      href: String(location.href).slice(0, 160),
      viewport: { w: innerWidth, h: innerHeight, dpr: devicePixelRatio || 1 },
      scroll: { x: scrollX, y: scrollY, maxX: Math.max(0, de.scrollWidth - innerWidth), maxY: Math.max(0, de.scrollHeight - innerHeight) },
      elements: elements
    };
  }
  function percentile(sorted, p) {
    if (!sorted.length) return 0;
    return sorted[Math.min(sorted.length - 1, Math.max(0, Math.round(sorted.length * p) - 1))];
  }
  async function probeScroll(opts) {
    const o = opts || {};
    const durationMs = Math.max(200, Math.min(10000, Number(o.durationMs) || 1400));
    const de = document.documentElement;
    const from = Math.max(0, Math.min(Number(o.from) || 0, de.scrollHeight - innerHeight));
    const max = Math.max(0, de.scrollHeight - innerHeight);
    const to = o.to === 'top' ? 0 : Math.max(from, Math.min(Number(o.to) || max, max));
    const before = snapshot();
    const intervals = [];
    let last = performance.now();
    const start = last;
    await new Promise(function (resolve) {
      function step(now) {
        intervals.push(now - last); last = now;
        const p = Math.min(1, (now - start) / durationMs);
        const ease = p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2;
        scrollTo(0, from + (to - from) * ease);
        if (p < 1) requestAnimationFrame(step); else resolve();
      }
      requestAnimationFrame(step);
    });
    const sorted = intervals.slice().sort(function (a, b) { return a - b; });
    return {
      before: before, after: snapshot(), frames: intervals.length, durationMs: durationMs,
      minMs: sorted[0] || 0, medianMs: percentile(sorted, 0.5), p95Ms: percentile(sorted, 0.95), maxMs: sorted[sorted.length - 1] || 0,
      longFrames: intervals.filter(function (x) { return x > 50; }).length,
      intervals: intervals
    };
  }
  function setStyle(selector, cssText, id) {
    const key = String(id || selector);
    let style = styles.get(key);
    if (!style) {
      style = document.createElement('style');
      style.dataset.omitoneVisualDebug = key;
      document.head.appendChild(style);
      styles.set(key, style);
    }
    style.textContent = selector + '{' + String(cssText || '') + '}';
    return snapshot();
  }
  function clearStyle(id) {
    const key = String(id || '');
    const style = styles.get(key);
    if (style) { style.remove(); styles.delete(key); }
    return snapshot();
  }
  function highlight(selector) {
    const el = document.querySelector(selector);
    if (!el) return false;
    const prev = el.getAttribute('style') || '';
    highlights.set(el, prev);
    el.style.outline = '2px solid #ff2d55';
    el.style.outlineOffset = '-2px';
    return true;
  }
  function clearHighlights() {
    highlights.forEach(function (prev, el) { el.setAttribute('style', prev); });
    highlights.clear();
  }

  window.__omitoneVisualDebug = Object.freeze({ snapshot, probeScroll, setStyle, clearStyle, highlight, clearHighlights });
  console.info('[OmitoneVisualDebug] ready — snapshot() / probeScroll() / setStyle() / highlight()');
})();
