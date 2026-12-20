// MVU 变量库管理插件 · 查看页界面（v0.4）
// 只读页面：给玩家看存档、图鉴、备份。不接收 MVU 变量，页面上没有任何会改数据的按钮。
// 所有数据都用 textContent 写进页面，不拼 HTML（存档内容来自模型输出，不能当代码执行）。
// v0.4 新增：跳转（点对象名字或编号直接打开对应条目）、弹窗（窄屏下条目以弹层打开；另可整页用弹窗打开）。

import { experiences } from '../core/experience.mjs';
import { buildEvolution, formatEvolution } from '../core/evolve.mjs';
import {
  buildViewModel, filterItems, getSnapshot, getDexEntry, getBackupData, describeValue, REASON_LABELS,
} from './viewer-data.mjs';

const ALL_TABS = [
  { id: 'archive', label: '存档' },
  { id: 'dex', label: '图鉴' },
  { id: 'backup', label: '备份' },
];

function el(tag, cls, txt) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (txt !== undefined && txt !== null) n.textContent = String(txt);
  return n;
}

/** 文字正好是某个存档对象或图鉴条目的编号 / 名字时，画成可以点的跳转链接 */
function linkOrText(text, cls, ctx) {
  const target = ctx && ctx.links[text];
  if (!target || (ctx.self && target.tab === ctx.self.tab && target.id === ctx.self.id)) return el('span', cls, text);
  const b = el('button', `${cls} mvk-link`, text);
  b.type = 'button';
  b.title = `查看「${target.name}」（${target.tab === 'dex' ? '图鉴' : '存档'}）`;
  b.addEventListener('click', () => ctx.go(target));
  return b;
}

const MARKS = {
  hidden: ['不发给模型', '$ 开头：酒馆助手的变量宏（format_message_variable 等）不会把它发给模型'],
  readonly: ['模型只读', '_ 开头：用 MVU Zod 的卡里，模型的更新指令改不了它（不用 Zod 的卡没有这条限制）'],
};
/** 键名开头是 $ 或 _ 时的小标记；没有就返回 null */
export function markBadge(mark) {
  if (!MARKS[mark]) return null;
  const b = el('span', `mvk-mark mvk-mark-${mark}`, MARKS[mark][0]);
  b.title = MARKS[mark][1];
  return b;
}
function keyLabel(tag, cls, label, mark) {
  const n = el(tag, cls, label);
  const b = markBadge(mark);
  if (b) n.append(b);
  return n;
}

export function renderNode(node, depth, ctx) {
  switch (node.kind) {
    case 'empty': return el('span', 'mvk-v mvk-v-empty', '（空）');
    case 'bool': return el('span', 'mvk-v mvk-v-bool', node.value ? '是' : '否');
    case 'number': return el('span', 'mvk-v mvk-v-num', node.value);
    case 'text': return linkOrText(node.text, 'mvk-v mvk-v-text', ctx);
    case 'tags': {
      const box = el('span', 'mvk-tags');
      for (const t of node.items) box.append(linkOrText(t, 'mvk-tag', ctx));
      return box;
    }
    case 'meter': {
      const box = el('span', 'mvk-meter');
      const pct = Math.max(0, Math.min(100, (node.current / node.max) * 100));
      const bar = el('span', 'mvk-meter-bar');
      bar.setAttribute('role', 'img');
      bar.setAttribute('aria-label', `${node.current}，上限 ${node.max}`);
      const fill = el('span', 'mvk-meter-fill');
      fill.style.width = pct + '%';
      bar.append(fill);
      box.append(bar, el('span', 'mvk-meter-num', `${node.current} / ${node.max}`));
      for (const r of node.rest) box.append(el('span', 'mvk-meter-rest', `${r.label} ${r.value}`));
      return box;
    }
    case 'list': {
      const ol = el('ol', 'mvk-list');
      for (const it of node.items) { const li = el('li'); li.append(renderNode(it, depth + 1, ctx)); ol.append(li); }
      return ol;
    }
    case 'group': {
      const dl = el('div', 'mvk-fields');
      for (const { label, mark, node: child } of node.entries) {
        if (child.kind === 'group' || child.kind === 'list') {
          const d = el('details', 'mvk-sub');
          d.open = depth < 1;
          d.append(keyLabel('summary', 'mvk-sub-title', label, mark), renderNode(child, depth + 1, ctx));
          dl.append(d);
        } else {
          const row = el('div', 'mvk-row');
          row.append(keyLabel('span', 'mvk-key', label, mark), renderNode(child, depth + 1, ctx));
          dl.append(row);
        }
      }
      return dl;
    }
    default: return el('span', 'mvk-v', '');
  }
}

/**
 * 把查看页挂到 container 里。
 * @param opts { store, config, presetDex?, activeKeys? } —— 没有 MVU 变量这一项，也不需要
 *   5c 资料库用的几项：tabs（只要哪几个页签，如 ['archive', 'backup']）、showTabs（false：不画自己的页签行，由外面 setTab 切）、
 *   title、onOutside(target)（跳到不在 tabs 里的页签时交给外面，如存档里点图鉴编号 → 资料库的「图鉴」）
 * @returns {{ update(next): void, open(target): boolean, setTab(id): void, tab(): string, destroy(): void }}
 */
export function mountViewer(container, opts = {}) {
  const { tabs: only, showTabs = true, title: titleText = '存档与图鉴', onOutside, display, ...rest } = opts;
  const shown = value => display ? display.clean(value) : value;
  let data = { ...rest };
  const TABS = ALL_TABS.filter(x => !Array.isArray(only) || only.includes(x.id));
  const state = { tab: TABS[0].id, query: '', selected: { archive: null, dex: null, backup: null }, floor: null, history: [] };

  const root = el('section', 'mvk-root');
  root.setAttribute('aria-label', titleText);

  const head = el('header', 'mvk-head');
  const title = el('div', 'mvk-title');
  title.append(el('strong', 'mvk-title-main', titleText), el('span', 'mvk-readonly', '只读 · 不改动变量'));
  const tablist = el('div', 'mvk-tabs');
  tablist.setAttribute('role', 'tablist');
  const switchTab = id => { state.tab = id; state.floor = null; state.history = []; render(); };
  const tabBtns = TABS.map(t => {
    const b = el('button', 'mvk-tab');
    b.type = 'button';
    b.setAttribute('role', 'tab');
    b.append(el('span', '', t.label), el('span', 'mvk-count', ''));
    b.addEventListener('click', () => switchTab(t.id));
    return b;
  });
  tablist.addEventListener('keydown', ev => {
    if (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight') return;
    const i = TABS.findIndex(t => t.id === state.tab);
    const n = (i + (ev.key === 'ArrowRight' ? 1 : TABS.length - 1)) % TABS.length;
    switchTab(TABS[n].id); tabBtns[n].focus(); ev.preventDefault();
  });
  tablist.append(...tabBtns);
  tablist.hidden = !showTabs;
  const search = el('input', 'mvk-search');
  search.type = 'search';
  search.placeholder = '按名字或编号查找';
  search.setAttribute('aria-label', '按名字或编号查找');
  search.addEventListener('input', () => { state.query = search.value; render(); });
  head.append(title, tablist, search);

  const body = el('div', 'mvk-body');
  const listPane = el('nav', 'mvk-listpane');
  const detailPane = el('article', 'mvk-detail');
  detailPane.setAttribute('role', 'tabpanel');
  detailPane.tabIndex = -1;
  body.append(listPane, detailPane);
  root.append(head, body);
  container.replaceChildren(root);

  const current = () => ({ tab: state.tab, id: state.selected[state.tab] });

  function select(id) {
    state.selected[state.tab] = id; state.floor = null; state.history = []; render();
    detailPane.focus({ preventScroll: true });
  }
  /** 跳转：记下从哪来，方便「返回上一条」 */
  function go(target) {
    if (!TABS.some(x => x.id === target.tab)) { if (onOutside) onOutside(target); return; }
    const from = current();
    if (from.id !== null) state.history.push({ ...from, floor: state.floor });
    state.tab = target.tab; state.selected[target.tab] = target.id; state.floor = null; state.query = ''; search.value = '';
    render();
    detailPane.scrollTop = 0;
    detailPane.focus({ preventScroll: true });
  }
  function back() {
    const prev = state.history.pop();
    if (prev) { state.tab = prev.tab; state.selected[prev.tab] = prev.id; state.floor = prev.floor; }
    else state.selected[state.tab] = null;
    render();
  }
  // 窄屏下条目是盖在列表上的弹层：按 Esc 关掉
  root.addEventListener('keydown', ev => {
    if (ev.key !== 'Escape' || state.selected[state.tab] === null) return;
    if (getComputedStyle(detailPane).position !== 'absolute') return;
    ev.stopPropagation(); ev.preventDefault();
    state.history = []; state.selected[state.tab] = null; render();
  });

  function listButton(id, main, sub, badge) {
    const b = el('button', 'mvk-item');
    b.type = 'button';
    if (state.selected[state.tab] === id) b.setAttribute('aria-current', 'true');
    const line = el('span', 'mvk-item-main');
    line.append(el('span', 'mvk-item-name', main));
    if (badge) line.append(el('span', 'mvk-badge', badge));
    b.append(line);
    if (sub) b.append(el('span', 'mvk-item-sub', sub));
    b.addEventListener('click', () => select(id));
    return b;
  }

  function empty(pane, headline, more) {
    const box = el('div', 'mvk-empty');
    box.append(el('p', 'mvk-empty-head', headline));
    if (more) box.append(el('p', 'mvk-empty-more', more));
    pane.append(box);
  }

  function detailBar() {
    const bar = el('div', 'mvk-detail-bar');
    const b = el('button', 'mvk-back', state.history.length ? '← 返回上一条' : '← 返回列表');
    b.type = 'button';
    if (state.history.length) b.classList.add('mvk-back-always');
    b.addEventListener('click', back);
    const x = el('button', 'mvk-close', '收起');
    x.type = 'button';
    x.addEventListener('click', () => { state.history = []; state.selected[state.tab] = null; render(); });
    bar.append(b, x);
    return bar;
  }

  function renderArchive(vm, ctx) {
    const groups = vm.archive.groups.map(g => ({ ...g, items: filterItems(g.items, state.query) })).filter(g => g.items.length);
    if (!vm.archive.total) {
      empty(listPane, '还没有存档', vm.adapted
        ? '对象被删除、或离场一段时间后，会自动存到这里。'
        : '这张卡还没有适配，不会自动存档。');
    } else if (!groups.length) empty(listPane, '没有找到', `没有名字或编号里带「${state.query}」的存档。`);
    for (const g of groups) {
      const sec = el('div', 'mvk-group');
      sec.append(el('h3', 'mvk-group-title', `${g.label} · ${g.items.length}`));
      for (const it of g.items) {
        sec.append(listButton(it.id, display ? display.name(it.key) || shown(it.name) : it.listName || it.name,
          it.player ? '查看主角经历' : `第 ${it.floor} 层${it.snapshots.length > 1 ? ` · 记了 ${it.snapshots.length} 次` : ''}`,
          it.active === true ? '变量中有记录' : ''));
      }
      listPane.append(sec);
    }
    const sel = state.selected.archive;
    const item = sel && vm.archive.groups.flatMap(g => g.items).find(it => it.id === sel);
    if (!item) { if (vm.archive.total) empty(detailPane, '选一个对象查看', '在列表里点名字。'); return; }
    const floor = item.snapshots.some(s => s.floor === state.floor) ? state.floor : item.floor;
    const snap = getSnapshot(data.store, item.collection, item.key, floor);
    detailPane.append(detailBar());
    const h = el('header', 'mvk-detail-head');
    h.append(el('h2', 'mvk-detail-name', display?.name(item.key) || shown(item.name)));
    const parts = [vm.archive.groups.find(g => g.id === item.collection).label];
    if (!display && item.key !== item.name) parts.push(`编号 ${item.key}`);
    if (item.aliases.length) parts.push(`又名 ${shown(item.aliases.join('、'))}`);
    h.append(el('p', 'mvk-detail-meta', parts.join(' · ')));
    if (item.active === true) h.append(el('p', 'mvk-note', `当前变量里也有这个编号。下方显示第 ${floor} 层的存档，可能与当前值不同。`));
    detailPane.append(h);
    const column = data.config?.collections?.find(c=>c.id===item.collection);
    if ((item.player || (column && !column.inbox)) && data.config.notes?.experience) {
      const history = el('details','mvk-sub');
      const panel = el('div','mvk-history');
      history.append(el('summary','',item.player ? '主角经历' : '经历与演变史'),panel);
      history.addEventListener('toggle',()=>{
        if (!history.open || panel.children.length) return;
        const time = el('input','mvk-search'), event = el('input','mvk-search');
        time.placeholder = '发生时间（可填部分文字）';
        event.placeholder = '关联事件编号';
        for (const input of [time,event]) input.setAttribute('aria-label',input.placeholder);
        const results = el('div'), more = el('button','mvk-floor','更早的经历');
        more.type = 'button';
        let offset = 0;
        function show(reset) {
          if (reset) { offset=0; results.replaceChildren(); }
          const snapshot = data.player ? {...data,variables:{主角:data.player}} : data;
          const page = experiences(snapshot,item.key,{limit:20,offset,time:time.value.trim()||undefined,event:event.value.trim()||undefined});
          if (reset) results.append(el('p','mvk-note',page.matched ?
            '共 '+page.matched+' 条，按确认楼倒序，展开查看详情。' : '没有符合条件的可核对经历。'));
          if (reset && (page.deleted || page.unresolved)) results.append(el('p','mvk-note',
            '已删 '+page.deleted+' 条，无法核对 '+page.unresolved+' 处。'));
          for (const row of page.rows.slice().reverse()) {
            const d=shown(row.data), line=el('details','mvk-sub');
            line.append(el('summary','',[d.时间 || '时间未知',d.名称,'第 '+row.floor+' 层确认'].join(' · ')),
              renderNode(describeValue(d),0,ctx));
            results.append(line);
          }
          offset += page.rows.length;
          more.hidden = !(offset<page.matched);
        }
        for (const input of [time,event]) input.addEventListener('input',()=>show(true));
        more.addEventListener('click',()=>show(false));
        const full = el('details','mvk-sub');
        full.append(el('summary','','查看演变史'));
        full.addEventListener('toggle',()=>{
          if (!full.open || full.children.length>1) return;
          const evo = buildEvolution({...data,key:item.key,collection:item.collection});
          full.append(el('pre','mvk-dex-evo',shown(formatEvolution(evo,data.config).text)));
        });
        panel.append(time,event,results,more);
        if (!item.player) panel.append(full);
        show(true);
      });
      detailPane.append(history);
    }
    if (item.player) return;
    const chips = el('div', 'mvk-floors');
    chips.setAttribute('role', 'group');
    chips.setAttribute('aria-label', '选择哪一层的存档');
    for (const s of item.snapshots) {
      const c = el('button', 'mvk-floor', `第 ${s.floor} 层`);
      c.type = 'button';
      c.setAttribute('aria-pressed', String(s.floor === floor));
      c.addEventListener('click', () => { state.floor = s.floor; render(); });
      chips.append(c);
    }
    detailPane.append(chips);
    // 楼层按钮横着排、放不下时（手机上），把选中的那一层滚到看得见的地方
    const pressed = chips.children ? [...chips.children].find(c => c.getAttribute && c.getAttribute('aria-pressed') === 'true') : null;
    if (pressed && chips.scrollWidth > chips.clientWidth) chips.scrollLeft = Math.max(0, pressed.offsetLeft - chips.offsetLeft - 8);
    if (snap) {
      detailPane.append(el('p', 'mvk-reason', REASON_LABELS[snap.reason] || '存档'));
      detailPane.append(renderNode(describeValue(shown(snap.data)), 0, ctx));
    }
  }

  function renderDex(vm, ctx) {
    const items = filterItems(vm.dex.items, state.query);
    if (!vm.dex.total) {
      empty(listPane, '图鉴还是空的', '这里列出角色卡作者预置的、这张卡通用的模板。游玩中自动建的具名图鉴在资料库的「图鉴」页签里看、改。');
    } else if (!items.length) empty(listPane, '没有找到', `没有名字或编号里带「${state.query}」的图鉴。`);
    let cat = null, sec = null;
    for (const it of items) {
      if (it.category !== cat) {
        cat = it.category;
        sec = el('div', 'mvk-group');
        sec.append(el('h3', 'mvk-group-title', `${cat} · ${items.filter(x => x.category === cat).length}`));
        listPane.append(sec);
      }
      sec.append(listButton(it.id, it.name, it.floor === null ? '预置' : `第 ${it.floor} 层记录`, ''));
    }
    const item = vm.dex.items.find(it => it.id === state.selected.dex);
    if (!item) { if (vm.dex.total) empty(detailPane, '选一个条目查看', '在列表里点名字。'); return; }
    const entry = getDexEntry(data.store, data.presetDex, item.id);
    detailPane.append(detailBar());
    const h = el('header', 'mvk-detail-head');
    h.append(el('h2', 'mvk-detail-name', item.name));
    h.append(el('p', 'mvk-detail-meta', [item.category, `编号 ${item.id}`, item.source === 'preset' ? '作者预置' : '游玩中记录'].join(' · ')));
    detailPane.append(h);
    if (item.keywords.length) detailPane.append(renderNode({ kind: 'tags', items: item.keywords }, 0, null));
    detailPane.append(renderNode(describeValue(entry ? entry.data : null), 0, ctx));
    const users = vm.archive.groups.flatMap(g => g.items).filter(a => a.dex === item.id);
    if (users.length) {
      const box = el('div', 'mvk-related');
      box.append(el('h3', 'mvk-group-title', `用到这个图鉴的存档 · ${users.length}`));
      const tags = el('span', 'mvk-tags');
      for (const u of users) {
        const b = el('button', 'mvk-tag mvk-link', u.name === u.key ? u.name : `${u.name}（${u.key}）`);
        b.type = 'button';
        b.addEventListener('click', () => go({ tab: 'archive', id: u.id, name: u.name }));
        tags.append(b);
      }
      box.append(tags);
      detailPane.append(box);
    }
  }

  function renderBackup(vm, ctx) {
    if (!vm.backups.length) empty(listPane, '还没有备份', '每隔一段楼层会把所有存档对象的最新一份按编号合并备份一次，只留最近 3 份。');
    for (const b of vm.backups) listPane.append(listButton(b.floor, `第 ${b.floor} 层`, `${b.sections} 个分区`, ''));
    const sel = vm.backups.find(b => b.floor === state.selected.backup);
    if (!sel) { if (vm.backups.length) empty(detailPane, '选一份备份查看', '在列表里点楼层。'); return; }
    detailPane.append(detailBar());
    const h = el('header', 'mvk-detail-head');
    h.append(el('h2', 'mvk-detail-name', `第 ${sel.floor} 层的备份`));
    h.append(el('p', 'mvk-detail-meta', '按编号合并的对象快照和已收摘要。备份不包含整段聊天。'));
    if (data.backupTools) h.append(data.backupTools(sel.floor));
    detailPane.append(h, renderNode(describeValue(getBackupData(data.store, sel.floor)), 0, ctx));
  }

  function render() {
    const vm = buildViewModel(data);
    const counts = { archive: vm.archive.total, dex: vm.dex.total, backup: vm.backups.length };
    TABS.forEach((t, i) => {
      const on = t.id === state.tab;
      tabBtns[i].setAttribute('aria-selected', String(on));
      tabBtns[i].tabIndex = on ? 0 : -1;
      tabBtns[i].lastChild.textContent = counts[t.id];
    });
    detailPane.setAttribute('aria-label', TABS.find(t => t.id === state.tab).label);
    search.hidden = state.tab === 'backup';
    const keepScroll = listPane.scrollTop; // 重画列表后回到原来滚动的位置
    listPane.replaceChildren();
    detailPane.replaceChildren();
    const ctx = { links: vm.links, self: current(), go };
    if (state.tab === 'archive') renderArchive(vm, ctx);
    else if (state.tab === 'dex') renderDex(vm, ctx);
    else renderBackup(vm, ctx);
    listPane.scrollTop = keepScroll;
    root.classList.toggle('mvk-has-selection', detailPane.querySelector('.mvk-detail-head') !== null);
  }

  render();
  return {
    update(next) {
      const top = detailPane.scrollTop;
      data = { ...data, ...next };
      render();
      detailPane.scrollTop = top;
    },
    /** 从外面直接打开某个条目：open('char00057') 或 open({ tab: 'dex', id: 'dex00001' }) */
    open(target) {
      const t = typeof target === 'string' ? buildViewModel(data).links[target] : target;
      if (!t || (!TABS.some(x => x.id === t.tab) && !onOutside) || !ALL_TABS.some(x => x.id === t.tab)) return false;
      go(t);
      return true;
    },
    setTab(id) { if (TABS.some(x => x.id === id) && id !== state.tab) switchTab(id); },
    tab: () => state.tab,
    destroy() { if (root.parentNode === container) container.replaceChildren(); },
  };
}

/**
 * 用弹窗打开查看页（小屏幕上占满整个屏幕）。按 Esc 或点「关闭」关掉。
 * @param opts 同 mountViewer，另可带 open（打开后直接跳到某个条目）、parent（弹窗挂到哪，默认 document.body）
 * @returns {{ update(next): void, open(target): boolean, close(): void, dialog: HTMLDialogElement }}
 */
export function openViewerDialog(opts = {}) {
  const { parent, open, ...rest } = opts;
  const dlg = el('dialog', 'mvk-dialog');
  dlg.setAttribute('aria-label', '存档与图鉴');
  const closeBtn = el('button', 'mvk-dialog-close', '关闭');
  closeBtn.type = 'button';
  const mount = el('div', 'mvk-dialog-body');
  dlg.append(closeBtn, mount);
  (parent || document.body).append(dlg);
  const view = mountViewer(mount, rest);
  const close = () => { if (dlg.open) dlg.close(); };
  closeBtn.addEventListener('click', close);
  dlg.addEventListener('click', ev => { if (ev.target === dlg) close(); }); // 点弹窗外面的暗色区域
  dlg.addEventListener('close', () => { view.destroy(); dlg.remove(); });
  if (typeof dlg.showModal === 'function') dlg.showModal(); else dlg.setAttribute('open', '');
  if (open) view.open(open);
  return { update: view.update, open: view.open, close, dialog: dlg };
}
