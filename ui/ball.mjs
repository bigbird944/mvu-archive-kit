// MVU 变量库管理插件 · 悬浮球入口（v0.5 第 5 步）
// 屏幕边上一个小圆球：点一下打开控制台；按住能拖，松手自动贴到最近的左边或右边，平时缩进去一半、变淡，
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
 * @param opts { document, window, pos: { side, top }, title, onOpen(), onMove(pos) }
 * @returns {{ el, setPos(pos), setHidden(bool), destroy() }}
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
  let pos = normalizeBallPos(opts.pos);
  let drag = null;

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
    if (!drag.moved) { drag.moved = true; ball.classList.add('mvk-ball-drag'); }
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
    if (!d.moved) { opts.onOpen(); return; }
    pos = snapBall({ x: ev.clientX, y: ev.clientY, size: ball.offsetWidth || 44, vw: win.innerWidth, vh: win.innerHeight });
    place();
    opts.onMove(pos);
  }
  function onCancel() { if (drag) { drag = null; ball.classList.remove('mvk-ball-drag'); place(); } }
  function onKey(ev) { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); opts.onOpen(); } }
  ball.addEventListener('pointerdown', onDown);
  ball.addEventListener('pointermove', onMove);
  ball.addEventListener('pointerup', onUp);
  ball.addEventListener('pointercancel', onCancel);
  ball.addEventListener('keydown', onKey);
  place();
  doc.body.append(ball);
  return {
    el: ball,
    setPos(next) { pos = normalizeBallPos(next); place(); },
    setHidden(h) { ball.hidden = !!h; },
    destroy() { ball.remove(); },
  };
}
