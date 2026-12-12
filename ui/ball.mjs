// MVU 变量库管理插件 · 悬浮球入口（v0.5 第 5 步）
// 屏幕边上一个小圆球：点一下在球旁边弹出几个子入口（控制台、资料库……，驾驶员 12-12 定：只用一个球，以后拆出别的功能也在这里加）；
// 只给一个入口时点一下直接打开。按住能拖，松手自动贴到最近的左边或右边，平时缩进去一半、变淡，
// 鼠标移上去、手指按住或键盘选中时整个露出来。位置（贴哪边、离顶部多远）交给 index.js 存进扩展设置。
// 这里不碰酒馆、不碰数据。

/** 一次拖动、点击之间的分界：移动不超过这么多像素算点击 */
export const DRAG_SLOP = 5;

/**
 * 松手时贴边：左半边贴左、右半边贴右；离顶部的距离按屏幕高度存成比例（换窗口大小、换设备也大致在原处），并夹在屏幕内。
 * @param p { x, y: 球心坐标, size: 球的直径, vw, vh: 窗口宽高 }
 * @returns {{ side: 'left'|'right', top: number }} top 是球顶到窗口顶的距离占（窗口高 − 球高）的比例，0～1
 */
export function snapBall(p) {
  const side = p.x < p.vw / 2 ? 'left' : 'right';
  const room = Math.max(1, p.vh - p.size);
  const top = Math.min(1, Math.max(0, (p.y - p.size / 2) / room));
  return { side, top: Math.round(top * 1000) / 1000 };
}

/** 存下来的位置不对（没存过、被改坏）时给默认：右边、靠下三分之二 */
export function normalizeBallPos(pos) {
  const side = pos && pos.side === 'left' ? 'left' : 'right';
  const n = pos && pos.top !== null && pos.top !== '' ? Number(pos.top) : NaN;
  return { side, top: Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0.66 };
}

/**
 * @param opts { document, window, pos: { side, top }, title, items?: [{ label, icon?, onClick() }], onOpen?(), onMove(pos) }
 *   给了 items（两个以上）时，点一下弹出子入口菜单；点子入口、点菜单外面、按 Esc、开始拖动都会收起。
 * @returns {{ el, menu, setPos(pos), setHidden(bool), isMenuOpen(), closeMenu(), destroy() }}
 */
export function createFloatBall(opts) {
  const doc = opts.document;
  const win = opts.window;
  const ball = doc.createElement('div');
  ball.className = 'mvk-ball';
  ball.setAttribute('role', 'button');
  ball.setAttribute('aria-label', opts.title);
  ball.title = `${opts.title}（按住可以拖动）`;
  ball.tabIndex = 0;
  const icon = doc.createElement('span');
  icon.className = 'fa-solid fa-box-archive mvk-ball-icon';
  icon.setAttribute('aria-hidden', 'true');
  ball.append(icon);
  // 红点（第 22c 条：资料库有待处理时亮，数字是条数）
  const badge = doc.createElement('span');
  badge.className = 'mvk-ball-badge';
  badge.hidden = true;
  ball.append(badge);
  let pos = normalizeBallPos(opts.pos);
  let drag = null;
  const items = Array.isArray(opts.items) ? opts.items.filter(x => x && typeof x.onClick === 'function') : [];
  // 子入口菜单：挂在 body 上，打开时按球现在的位置摆在球朝里的那一边
  let menu = null;
  if (items.length > 1) {
    menu = doc.createElement('div');
    menu.className = 'mvk-ball-menu';
    menu.setAttribute('role', 'menu');
    menu.setAttribute('aria-label', opts.title);
    menu.hidden = true;
    for (const it of items) {
      const b = doc.createElement('button');
      b.type = 'button';
      b.className = 'mvk-ball-item';
      b.setAttribute('role', 'menuitem');
      if (it.icon) { const i = doc.createElement('span'); i.className = `fa-solid ${it.icon}`; i.setAttribute('aria-hidden', 'true'); b.append(i); }
      const s = doc.createElement('span');
      s.textContent = it.label;
      b.append(s);
      b.addEventListener('click', () => { closeMenu(); it.onClick(); });
      menu.append(b);
    }
  }
  function openMenu() {
    if (!menu) return;
    const r = ball.getBoundingClientRect ? ball.getBoundingClientRect() : { top: 0, height: 44 };
    menu.classList.toggle('mvk-ball-menu-left', pos.side === 'left');
    menu.classList.toggle('mvk-ball-menu-right', pos.side === 'right');
    menu.hidden = false;
    // 竖直方向和球对齐，夹在屏幕里
    const h = menu.offsetHeight || 0;
    const top = Math.min(Math.max(8, r.top + (r.height - h) / 2), Math.max(8, win.innerHeight - h - 8));
    menu.style.top = `${Math.round(top)}px`;
    ball.classList.add('mvk-ball-open');
    ball.setAttribute('aria-expanded', 'true');
    const first = menu.querySelector && menu.querySelector('button');
    if (first && opts.focusMenu !== false) first.focus({ preventScroll: true });
  }
  function closeMenu() {
    if (!menu || menu.hidden) return;
    menu.hidden = true;
    ball.classList.remove('mvk-ball-open');
    ball.setAttribute('aria-expanded', 'false');
  }
  /** 点一下：有菜单就开 / 关菜单，只有一个入口就直接打开 */
  function activate() {
    if (menu) { if (menu.hidden) openMenu(); else closeMenu(); return; }
    if (items.length === 1) items[0].onClick(); else if (opts.onOpen) opts.onOpen();
  }
  function onDocDown(ev) { if (menu && !menu.hidden && !menu.contains(ev.target) && ev.target !== ball && !ball.contains(ev.target)) closeMenu(); }
  function onDocKey(ev) { if (ev.key === 'Escape' && menu && !menu.hidden) { closeMenu(); ball.focus && ball.focus(); } }

  function place() {
    ball.classList.toggle('mvk-ball-left', pos.side === 'left');
    ball.classList.toggle('mvk-ball-right', pos.side === 'right');
    ball.style.left = '';
    ball.style.right = '';
    // 用 100dvh、不用 100%：酒馆页面的 html 高度是 0，百分比会算成 0，球跑到最上面去（12-11 在酒馆里看到的）
    ball.style.top = `calc((100dvh - var(--mvk-ball-size)) * ${pos.top})`;
  }
  function onDown(ev) {
    if (ev.button !== undefined && ev.button !== 0) return;
    drag = { id: ev.pointerId, x0: ev.clientX, y0: ev.clientY, moved: false };
    if (ball.setPointerCapture && ev.pointerId !== undefined) { try { ball.setPointerCapture(ev.pointerId); } catch { /* 有的环境不支持 */ } }
  }
  function onMove(ev) {
    if (!drag) return;
    const dx = ev.clientX - drag.x0;
    const dy = ev.clientY - drag.y0;
    if (!drag.moved && Math.abs(dx) + Math.abs(dy) <= DRAG_SLOP) return;
    if (!drag.moved) { drag.moved = true; ball.classList.add('mvk-ball-drag'); closeMenu(); }
    const size = ball.offsetWidth || 44;
    // 拖的时候跟着手指走（不贴边、整个露出来）
    ball.style.right = '';
    ball.style.left = `${Math.min(win.innerWidth - size, Math.max(0, ev.clientX - size / 2))}px`;
    ball.style.top = `${Math.min(win.innerHeight - size, Math.max(0, ev.clientY - size / 2))}px`;
    ev.preventDefault();
  }
  function onUp(ev) {
    if (!drag) return;
    const d = drag;
    drag = null;
    ball.classList.remove('mvk-ball-drag');
    if (!d.moved) { activate(); return; }
    pos = snapBall({ x: ev.clientX, y: ev.clientY, size: ball.offsetWidth || 44, vw: win.innerWidth, vh: win.innerHeight });
    place();
    opts.onMove(pos);
  }
  function onCancel() { if (drag) { drag = null; ball.classList.remove('mvk-ball-drag'); place(); } }
  function onKey(ev) { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); activate(); } }
  ball.addEventListener('pointerdown', onDown);
  ball.addEventListener('pointermove', onMove);
  ball.addEventListener('pointerup', onUp);
  ball.addEventListener('pointercancel', onCancel);
  ball.addEventListener('keydown', onKey);
  place();
  doc.body.append(ball);
  if (menu) {
    ball.setAttribute('aria-haspopup', 'menu');
    ball.setAttribute('aria-expanded', 'false');
    doc.body.append(menu);
    doc.addEventListener('pointerdown', onDocDown, true);
    doc.addEventListener('keydown', onDocKey);
  }
  return {
    el: ball,
    menu,
    setPos(next) { pos = normalizeBallPos(next); closeMenu(); place(); },
    setHidden(h) { ball.hidden = !!h; if (h) closeMenu(); },
    /** 红点：n > 0 时亮，显示条数（超过 9 写 9+） */
    setBadge(n) {
      const k = Number.isInteger(n) && n > 0 ? n : 0;
      badge.hidden = !k;
      badge.textContent = k > 9 ? '9+' : String(k || '');
      ball.title = `${opts.title}${k ? `（资料库有 ${k} 条待处理）` : ''}（按住可以拖动）`;
    },
    isMenuOpen: () => !!(menu && !menu.hidden),
    closeMenu,
    destroy() {
      ball.remove();
      if (menu) { menu.remove(); doc.removeEventListener('pointerdown', onDocDown, true); doc.removeEventListener('keydown', onDocKey); }
    },
  };
}
