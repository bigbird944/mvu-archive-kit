// MVU 变量库管理插件 · 变量面板界面（v0.4）
// 只读的展示页：把此刻的变量按预设的排版画出来。页面上没有任何会改数据的按钮，也不引用酒馆或 MVU 的接口；
// 变量由外壳取一份副本传进来，更新时外壳再调 update。
// 变量内容来自模型输出，一律用 textContent 写进页面，不当网页代码执行。

import { buildStatusModel } from './status-data.mjs';
import { renderNode, markBadge } from './viewer.mjs';

function el(tag, cls, txt) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (txt !== undefined && txt !== null) n.textContent = String(txt);
  return n;
}
const NO_LINKS = { links: {}, go() {} };
/** 键名是 $、_ 开头时，在后面挂一个小标记（只是标记，不改显示的内容） */
function withMark(node, mark) {
  const b = markBadge(mark);
  if (b) node.append(b);
  return node;
}

/**
 * 把变量面板挂到 container 里。
 * @param opts { data, layout?, nameOf? }  data 是当前变量（stat_data）的副本；layout 是预设的面板布局，不给就自动排；nameOf(编号) 从存档里查名字
 * @returns {{ update(next): void, destroy(): void }}
 */
export function mountStatusPanel(container, opts = {}) {
  let input = { ...opts };
  const state = { section: null, open: new Set() };

  const root = el('div', 'mvk-root mvk-status');
  const head = el('header', 'mvk-head mvk-st-head');
  const titleBox = el('div', 'mvk-title');
  const title = el('span', 'mvk-title-main');
  titleBox.append(title, el('span', 'mvk-readonly', '只读'));
  const strip = el('div', 'mvk-st-strip');
  head.append(titleBox, strip);
  const body = el('div', 'mvk-st-body');
  const nav = el('nav', 'mvk-st-nav');
  nav.setAttribute('aria-label', '变量分区');
  const pane = el('section', 'mvk-st-pane');
  pane.tabIndex = -1;
  body.append(nav, pane);
  root.append(head, body);
  container.append(root);

  function emptyBox(headText, more) {
    const box = el('div', 'mvk-empty');
    box.append(el('p', 'mvk-empty-head', headText));
    if (more) box.append(el('p', 'mvk-empty-more', more));
    return box;
  }

  function renderItem(sec, item) {
    const id = `${sec.id}\u0000${item.key}`;
    const d = el('details', `mvk-st-item${item.dim ? ' mvk-st-dim' : ''}`);
    d.open = state.open.has(id);
    d.addEventListener('toggle', () => { if (d.open) state.open.add(id); else state.open.delete(id); });
    const sum = el('summary', 'mvk-st-sum');
    const line = el('span', 'mvk-st-line');
    line.append(withMark(el('span', 'mvk-st-name', item.name), item.mark));
    if (item.badge) line.append(el('span', 'mvk-badge', item.badge));
    if (item.dimLabel) line.append(el('span', 'mvk-st-off', item.dimLabel));
    sum.append(line);
    const sub = [item.showKey ? item.key : '', item.sub].filter(Boolean).join(' · ');
    if (sub) sum.append(el('span', 'mvk-item-sub', sub));
    d.append(sum, renderNode(item.node, 0, NO_LINKS));
    return d;
  }

  function render() {
    const model = buildStatusModel(input.data, input.layout, { nameOf: input.nameOf });
    title.textContent = model.title;
    strip.replaceChildren(...model.header.map(h => {
      const s = el('span', 'mvk-st-chip');
      if (h.label) s.append(el('span', 'mvk-st-chip-k', h.label));
      s.append(el('span', '', h.text));
      return s;
    }));
    const ids = model.sections.map(s => s.id);
    if (!ids.includes(state.section)) state.section = (model.sections.find(s => !s.empty) || model.sections[0] || {}).id || null;

    nav.replaceChildren(...model.sections.map(sec => {
      const b = el('button', `mvk-st-tab${sec.empty ? ' mvk-st-tab-empty' : ''}`);
      b.type = 'button';
      b.setAttribute('aria-current', String(sec.id === state.section));
      b.append(el('span', '', sec.label));
      if (sec.count) b.append(el('span', 'mvk-count', sec.count));
      withMark(b, sec.mark);
      b.addEventListener('click', () => { state.section = sec.id; render(); pane.scrollTop = 0; pane.focus({ preventScroll: true }); });
      return b;
    }));

    const sec = model.sections.find(s => s.id === state.section);
    if (!sec) { pane.replaceChildren(emptyBox('还没有变量', '开一个新聊天、模型输出第一次变量更新之后，这里才有内容。')); return; }
    const parts = [withMark(el('h2', 'mvk-st-h', sec.label), sec.mark)];
    if (sec.note) parts.push(el('p', 'mvk-note', sec.note));
    if (sec.empty) parts.push(emptyBox(`「${sec.label}」现在是空的`, '剧情里出现相关内容后，模型会在回复末尾把它记进来。'));
    else if (sec.kind === 'collection') {
      const list = el('div', 'mvk-st-list');
      for (const item of sec.items) list.append(renderItem(sec, item));
      parts.push(list);
    } else parts.push(renderNode(sec.node, 0, NO_LINKS));
    pane.replaceChildren(...parts);
  }

  render();
  return {
    update(next = {}) { input = { ...input, ...next }; render(); },
    destroy() { root.remove(); },
  };
}

/** 用弹窗打开变量面板：大屏居中，小屏占满。返回 { update, close } */
export function openStatusDialog(opts = {}) {
  const dlg = el('dialog', 'mvk-dialog');
  const close = el('button', 'mvk-dialog-close', '关闭');
  close.type = 'button';
  const bodyEl = el('div', 'mvk-dialog-body');
  dlg.append(close, bodyEl);
  document.body.append(dlg);
  const panel = mountStatusPanel(bodyEl, opts);
  const done = () => { panel.destroy(); dlg.remove(); };
  close.addEventListener('click', () => dlg.close());
  dlg.addEventListener('close', done);
  dlg.addEventListener('click', e => { if (e.target === dlg) dlg.close(); });
  dlg.showModal();
  return { update: panel.update, close: () => dlg.close() };
}
