// MVU 变量库管理插件 · 楼层里的入口条（v0.4）
// 在聊天的回复楼层下面放一条：「变量面板」「存档」两个入口；最新一层带变量的回复下面，直接把变量面板展开显示（可以收起）。
// 只读：这里只画界面、调外面给的打开函数，不改变量、不改仓库。
//
// 哪些楼层放：不是玩家发的，并且（正文里带着 MVU 加的占位符 <StatusPlaceHolderImpl/>，或者这一层存着 MVU 变量）。
// 为什么不用卡里的正则把占位符换成网页：酒馆会清洗消息里的网页代码，换进去的东西带不了脚本，也拿不到变量；
// 由扩展直接往楼层上加，不用改卡、不用重装，已经装好的副本更新插件后就有。

import { mountStatusPanel } from './status.mjs';

/** MVU 在每层回复末尾加的占位符（MVU 设置里的「自动在末尾添加」） */
export const PLACEHOLDER = '<StatusPlaceHolderImpl/>';

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
const statOf = m => {
  const vars = isObj(m) && Array.isArray(m.variables) ? m.variables[m.swipe_id ?? 0] : null;
  return isObj(vars) && isObj(vars.stat_data) ? vars.stat_data : null;
};

/**
 * 算出哪些楼层要放入口条（纯计算，不碰页面）。
 * @param opts { panel: 变量面板开着吗, archive: 自动存档开着吗 }
 * @returns {{ floor: number, hasVars: boolean, inline: boolean }[]}  inline = 这一层直接展开变量面板（只有最新的那一层）
 */
export function planBars(chat, { panel = false, archive = false } = {}) {
  if (!Array.isArray(chat) || (!panel && !archive)) return [];
  const out = [];
  chat.forEach((m, floor) => {
    if (!isObj(m) || m.is_user || m.is_system) return;
    const hasVars = !!statOf(m);
    const marked = typeof m.mes === 'string' && m.mes.includes(PLACEHOLDER);
    if (!hasVars && !marked) return;
    if (!archive && !(panel && hasVars)) return; // 这一层一个按钮都没有，就不放空条
    out.push({ floor, hasVars, inline: false });
  });
  if (panel) {
    const last = [...out].reverse().find(b => b.hasVars);
    if (last) last.inline = true;
  }
  return out;
}

/**
 * @param host {
 *   document, getChat(), getOptions(): { panel, archive }, getStat(floor): object|null, getLayout(): object|null, nameOf?(编号): string|null,
 *   openPanel(floor), openViewer(), isCollapsed(): boolean, setCollapsed(boolean)
 * }
 * @returns {{ refresh(): void, destroy(): void }}
 */
export function createInlineBars(host) {
  const doc = host.document;
  const mounted = new Map(); // 楼层的页面节点 → { bar, sig, panel }

  function el(tag, cls, txt) {
    const n = doc.createElement(tag);
    if (cls) n.className = cls;
    if (txt !== undefined && txt !== null) n.textContent = String(txt);
    return n;
  }
  function button(label, title, onClick) {
    const b = el('button', 'mvk-bar-btn', label);
    b.type = 'button';
    b.title = title;
    b.addEventListener('click', e => { if (e && e.stopPropagation) e.stopPropagation(); onClick(); });
    return b;
  }
  function drop(node) {
    const m = mounted.get(node);
    if (!m) return;
    if (m.panel) m.panel.destroy();
    m.bar.remove();
    mounted.delete(node);
  }

  function build(want, opts) {
    const bar = el('div', 'mvk-bar');
    const row = el('div', 'mvk-bar-row');
    if (opts.panel && want.hasVars) row.append(button('变量面板', `看第 ${want.floor} 层的变量（只读）`, () => host.openPanel(want.floor)));
    if (opts.archive) row.append(button('存档', '打开存档查看页（只读）', () => host.openViewer()));
    bar.append(row);
    let panel = null;
    if (want.inline) {
      const box = el('details', 'mvk-bar-panel');
      box.open = !host.isCollapsed();
      box.append(el('summary', 'mvk-bar-sum', '当前变量'));
      const mount = el('div', 'mvk-bar-mount');
      box.append(mount);
      box.addEventListener('toggle', () => host.setCollapsed(!box.open));
      panel = mountStatusPanel(mount, { data: host.getStat(want.floor) || {}, layout: host.getLayout(), nameOf: host.nameOf });
      bar.append(box);
    }
    return { bar, panel };
  }

  function refresh() {
    if (!doc || typeof doc.querySelectorAll !== 'function') return;
    const opts = host.getOptions() || {};
    const plan = new Map(planBars(host.getChat(), opts).map(b => [b.floor, b]));
    const nodes = [...doc.querySelectorAll('#chat .mes')];
    for (const node of [...mounted.keys()]) if (!nodes.includes(node)) drop(node); // 楼层被酒馆重画或删掉了
    for (const node of nodes) {
      const floor = Number(node.getAttribute('mesid'));
      const want = Number.isInteger(floor) ? plan.get(floor) : null;
      if (!want) { drop(node); continue; }
      const sig = `${floor}|${want.hasVars}|${want.inline}|${!!opts.panel}|${!!opts.archive}`;
      const cur = mounted.get(node);
      if (cur && cur.sig === sig) {
        if (cur.panel) cur.panel.update({ data: host.getStat(floor) || {}, layout: host.getLayout(), nameOf: host.nameOf });
        continue;
      }
      drop(node);
      const made = build(want, opts);
      (node.querySelector('.mes_block') || node).append(made.bar);
      mounted.set(node, { ...made, sig });
    }
  }

  return {
    refresh,
    destroy() { for (const node of [...mounted.keys()]) drop(node); },
  };
}
