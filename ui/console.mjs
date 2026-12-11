// MVU 变量库管理插件 · 控制台页面的外壳（v0.5 第 5 步 5a）
// 一个弹窗：上面一排页签，下面是当前页签的内容。页签里放什么由 index.js 给，这里不碰酒馆、不碰数据。
// 弹窗第一次打开时挂到页面上，关掉以后留着（里面的开关、输入框不用重建）；卸载扩展时由 index.js 收走。

function el(tag, cls, txt) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (txt !== undefined && txt !== null) n.textContent = String(txt);
  return n;
}

/**
 * @param opts { title, tabs: [{ id, label, panel: 元素 }], onShow?(id): 切到某个页签、或打开弹窗时调用, parent? }
 * @returns {{ open(id?): void, close(): void, show(id): void, isOpen(): boolean, tab(): string, dialog }}
 */
export function createConsoleDialog(opts) {
  const { title, tabs, onShow } = opts;
  const dlg = el('dialog', 'mvk-con-dialog');
  dlg.setAttribute('aria-label', title);
  const root = el('section', 'mvk-console mvk-con-page');
  const head = el('header', 'mvk-con-pagehead');
  head.append(el('strong', 'mvk-con-pagetitle', title));
  const tablist = el('div', 'mvk-con-tabs');
  tablist.setAttribute('role', 'tablist');
  const body = el('div', 'mvk-con-pagebody');
  let current = tabs[0].id;
  const btns = [];
  const panes = [];
  for (const t of tabs) {
    const b = el('button', 'mvk-con-tab', t.label);
    b.type = 'button';
    b.setAttribute('role', 'tab');
    b.addEventListener('click', () => show(t.id));
    btns.push(b);
    const pane = el('div', `mvk-con-panel mvk-con-panel-${t.id}`);
    pane.setAttribute('role', 'tabpanel');
    pane.setAttribute('aria-label', t.label);
    pane.append(t.panel);
    panes.push(pane);
  }
  tablist.addEventListener('keydown', ev => {
    if (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight') return;
    const i = tabs.findIndex(t => t.id === current);
    const n = (i + (ev.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length;
    show(tabs[n].id);
    btns[n].focus();
    ev.preventDefault();
  });
  tablist.append(...btns);
  head.append(tablist);
  body.append(...panes);
  const closeBtn = el('button', 'mvk-dialog-close', '关闭');
  closeBtn.type = 'button';
  root.append(head, body);
  dlg.append(closeBtn, root);
  const close = () => { if (dlg.open) dlg.close(); };
  closeBtn.addEventListener('click', close);
  dlg.addEventListener('click', ev => { if (ev.target === dlg) close(); }); // 点弹窗外面的暗色区域

  function show(id) {
    if (!tabs.some(t => t.id === id)) return;
    current = id;
    tabs.forEach((t, i) => {
      const on = t.id === id;
      btns[i].setAttribute('aria-selected', String(on));
      btns[i].tabIndex = on ? 0 : -1;
      panes[i].hidden = !on;
    });
    if (onShow) onShow(id);
  }
  let mounted = false;
  return {
    open(id) {
      if (!mounted) { (opts.parent || document.body).append(dlg); mounted = true; }
      if (!dlg.open) { if (typeof dlg.showModal === 'function') dlg.showModal(); else dlg.setAttribute('open', ''); }
      show(id || current);
    },
    close,
    show,
    isOpen: () => !!dlg.open,
    tab: () => current,
    dialog: dlg,
  };
}
