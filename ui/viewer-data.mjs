// MVU 变量库管理插件 · 查看页数据层（v0.5）
// 只读：只接收「仓库」和「适配配置」，不接收、不读取、不写入 MVU 变量。
// 这里的函数不会修改传进来的任何对象（测试里用冻结对象验证）。
// 存档是轨迹（core/history.mjs，纯函数）；旧仓库（每个对象几份整份快照）也认。

import { nodesOf, latestOf, stateAt, timelineOf } from '../core/history.mjs';

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
const clone = v => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const text = v => (typeof v === 'string' ? v : '');

const DEX_FIELDS = ['图鉴', '图鉴编号', 'dex'];
const WHERE_FIELDS = ['所在', '位置', '当前位置', '所在地'];
/** 查看页里「摘要」这一组的内部 id（不会和集合 id 撞） */
export const SUMMARY_GROUP = '$摘要';

/** 仓库里的摘要（只取形状对的；旧仓库没有编号的按楼层补一个，只用于显示） */
function summariesOf(store) {
  const raw = isObj(store) && isObj(store.notes) && Array.isArray(store.notes.summaries) ? store.notes.summaries : [];
  const out = [];
  const seen = new Set();
  for (const s of raw) {
    if (!isObj(s) || !Number.isInteger(s.floor) || typeof s.text !== 'string') continue;
    let id = text(s.id) || `f${String(s.floor).padStart(5, '0')}`;
    for (let n = 2; seen.has(id); n++) id = `${text(s.id) || `f${String(s.floor).padStart(5, '0')}`}-${n}`;
    seen.add(id);
    out.push({ id, floor: s.floor, text: s.text, uids: Array.isArray(s.uids) ? s.uids.filter(u => typeof u === 'string') : [], gone: s.gone === true });
  }
  return out;
}

export const REASON_LABELS = Object.freeze({
  removed: '被删除时存档',
  renamed: '改了名（键换成新名字，见新的那一份）',
  manual: '比对补记（来源未确认）',
  correct: '校正写入',
  repair: '补写中间楼层后重演写入',
  dupe: '同名处理（合并、改名）',
  absent: '离场时存档',
  overflow: '超出保留数量后存档',
  ondemand: '按需型：用不着时移出变量',
  live: '在变量里时的变化',
  inbox: '记事：写完即存档',
  note: '摘要',
});

/**
 * 把仓库整理成页面要用的清单。
 * @param store       仓库（core.createStore 的结构）
 * @param config      适配配置（normalizeConfig 之后的；可为空）
 * @param activeKeys  可选。{ 集合id: [键名…] }，由外壳告知哪些对象此刻在变量里；查看页自己不读变量
 * @param presetDex   可选。角色卡作者预置的图鉴条目 { 编号: { name, keywords, collection, data } }
 */
export function buildViewModel(input) {
  const { store, config, activeKeys, presetDex } = isObj(input) ? input : {};
  const objects = isObj(store) && isObj(store.objects) ? store.objects : {};
  const cols = config && Array.isArray(config.collections) ? config.collections : [];
  const labelOf = new Map(cols.map(c => [c.id, c.label || c.id]));
  const nameFields = new Map(cols.map(c => [c.id, c.nameField]));
  const previousNames = new Map();
  const order = [...cols.map(c => c.id), ...Object.keys(objects).filter(id => !labelOf.has(id))];

  const groups = [];
  // 主角只有一份资料。给经历提供入口，不伪造角色存档或楼层快照。
  if (input?.player && config?.notes?.experience) {
    const key = input.player.编号;
    groups.push({id:'主角',label:'主角',known:true,items:[{
      id:'主角\u0000'+key, collection:'主角', key, name:text(input.player.名称)||'主角',
      aliases:['主角'], player:true, floor:null, snapshots:[], reason:'player',
    }]});
  }
  for (const id of order) {
    const entries = objects[id];
    if (!isObj(entries)) continue;
    const active = new Set(isObj(activeKeys) && Array.isArray(activeKeys[id]) ? activeKeys[id].map(String) : []);
    const items = [];
    for (const [key, entry] of Object.entries(entries)) {
      const nodes = nodesOf(entry).filter(n => Number.isInteger(n.floor));
      if (!nodes.length) continue;
      const last = nodes[nodes.length - 1];
      const now = latestOf(entry);
      const lastData = now && isObj(now.data) ? now.data : {};
      // 只读取名称字段的完整值和补丁，不为每一层重建整份对象。
      const field = nameFields.get(id) || '名称';
      const prior = new Set();
      for (const node of nodes) {
        if (isObj(node.full)) prior.add(text(node.full[field]));
        else if (Array.isArray(node.patch)) for (const op of node.patch) {
          if (!Array.isArray(op?.p) || op.d) continue;
          if (!op.p.length) prior.add(text(op.v?.[field]));
          else if (op.p.length === 1 && op.p[0] === field) prior.add(text(op.v));
        }
      }
      prior.delete('');
      prior.delete(entry.name);
      if (prior.size) previousNames.set(`${id}\u0000${key}`, prior);
      items.push({
        id: `${id}\u0000${key}`, // 页面内部用的唯一标识
        dex: DEX_FIELDS.map(f => lastData[f]).find(v => typeof v === 'string' && v) || '', // 它用的图鉴编号（如果有）
        collection: id,
        key,
        name: text(entry.name) || key,
        aliases: Array.isArray(entry.aliases) ? entry.aliases.filter(a => typeof a === 'string' && a) : [],
        floor: last.floor,
        reason: last.reason,
        where: WHERE_FIELDS.map(f => lastData[f]).find(v => typeof v === 'string' && v) || '', // 在哪（重名时给人区分用）
        active: isObj(activeKeys) ? active.has(key) : null, // null = 外壳没告知
        // 时间线，新的在前；changed = 这一层改了哪几项（整份的节点为 null）
        snapshots: timelineOf(entry).filter(n => Number.isInteger(n.floor)).map(n => ({ floor: n.floor, reason: n.reason, changed: n.changed })).reverse(),
      });
    }
    const names = new Set(), repeated = new Set();
    for (const item of items) {
      if (names.has(item.name)) repeated.add(item.name);
      names.add(item.name);
    }
    for (const item of items) {
      item.listName = repeated.has(item.name) ? `${item.name} · ${item.key}` : item.name;
    }
    items.sort((a, b) => b.floor - a.floor || a.name.localeCompare(b.name, 'zh'));
    if (items.length) groups.push({ id, label: labelOf.get(id) || id, known: labelOf.has(id), items });
  }

  // 摘要：不在 objects 里（没有对象编号），按楼层编号列成单独一组；删掉的楼层上的摘要标出来
  const sums = summariesOf(store);
  if (sums.length) {
    const items = sums.map(s => ({
      id: `${SUMMARY_GROUP}\u0000${s.id}`, dex: '', collection: SUMMARY_GROUP, key: s.id,
      name: `${s.gone ? '（楼层已删除）' : ''}${s.text.length > 24 ? `${s.text.slice(0, 24)}…` : s.text}`,
      aliases: [], floor: s.floor, reason: 'note', active: null, gone: !!s.gone,
      snapshots: [{ floor: s.floor, reason: 'note', changed: null }],
    })).sort((a, b) => b.floor - a.floor || b.key.localeCompare(a.key));
    groups.push({ id: SUMMARY_GROUP, label: '摘要', known: true, items });
  }

  const dex = [];
  const addDex = (src, source) => {
    if (!isObj(src)) return;
    for (const [id, e] of Object.entries(src)) {
      if (!isObj(e)) continue;
      dex.push({
        id,
        name: text(e.name) || id,
        keywords: Array.isArray(e.keywords) ? e.keywords.filter(k => typeof k === 'string' && k) : [],
        collection: text(e.collection),
        category: labelOf.get(text(e.collection)) || text(e.collection) || '未分类',
        floor: Number.isInteger(e.floor) ? e.floor : null,
        source, // 'preset' = 作者预置；'store' = 游玩中记录
      });
    }
  };
  addDex(presetDex, 'preset');
  const presetIds = new Set(dex.map(d => d.id));
  addDex(isObj(store) ? store.dex : null, 'store');
  // 同一编号两边都有时，以游玩中记录的为准
  const storeIds = new Set(dex.filter(d => d.source === 'store').map(d => d.id));
  const dexItems = dex.filter(d => !(d.source === 'preset' && storeIds.has(d.id) && presetIds.has(d.id)));
  dexItems.sort((a, b) => a.category.localeCompare(b.category, 'zh') || a.name.localeCompare(b.name, 'zh'));

  const backups = (isObj(store) && Array.isArray(store.backups) ? store.backups : [])
    .filter(b => isObj(b) && Number.isInteger(b.floor))
    .map(b => ({ floor: b.floor, sections: isObj(b.data) ? Object.keys(b.data).length : 0 }))
    .sort((a, b) => b.floor - a.floor);

  // 跳转表：文字 → 目标条目。编号优先；名字、别名只有在不重名时才能跳（两个「守卫」就不按名字跳）
  const cand = new Map();
  const offer = (word, target, strong) => {
    if (typeof word !== 'string' || word.length < 2) return;
    const cur = cand.get(word);
    if (!cur) cand.set(word, { target, strong, clash: false });
    else if (cur.target.tab === target.tab && cur.target.id === target.id) cur.strong = cur.strong || strong;
    else if (strong && !cur.strong) cand.set(word, { target, strong, clash: false });
    else if (strong === cur.strong) cur.clash = true;
  };
  for (const g of groups) if (g.id !== SUMMARY_GROUP) for (const it of g.items) offer(it.key, { tab: 'archive', id: it.id, name: it.name }, true);
  for (const d of dexItems) offer(d.id, { tab: 'dex', id: d.id, name: d.name }, true);
  for (const g of groups) if (g.id !== SUMMARY_GROUP) for (const it of g.items) {
    for (const w of [it.name, ...it.aliases, ...(previousNames.get(it.id) || [])]) offer(w, { tab: 'archive', id: it.id, name: it.name }, false);
  }
  for (const d of dexItems) offer(d.name, { tab: 'dex', id: d.id, name: d.name }, false);
  const links = Object.create(null);
  for (const [word, c] of cand) if (!c.clash) links[word] = c.target;

  // 正文里点名字（第 18 条，§9.10 方案 B）：名字、别名 → 所有叫这个的对象（重名的都留着，点的时候让人选）；编号 → 唯一的那个
  const names = new Map();
  const ids = new Map();
  const put = (word, t) => {
    if (typeof word !== 'string' || word.trim().length < 2) return;
    const list = names.get(word) || [];
    if (!list.some(x => x.tab === t.tab && x.id === t.id)) list.push(t);
    names.set(word, list);
  };
  for (const g of groups) if (g.id !== SUMMARY_GROUP) for (const it of g.items) {
    const t = { tab: 'archive', id: it.id, name: it.name, key: it.key, category: g.label, floor: it.floor, aliases: it.aliases, where: it.where || '', reason: it.reason };
    ids.set(it.key, t);
    for (const w of [it.name, ...it.aliases, ...(previousNames.get(it.id) || [])]) put(w, t);
  }
  for (const d of dexItems) {
    const t = { tab: 'dex', id: d.id, name: d.name, key: d.id, category: `图鉴 · ${d.category}`, floor: d.floor, aliases: [], where: '', reason: 'dex' };
    if (!ids.has(d.id)) ids.set(d.id, t);
    // 存档里已经有叫这个的对象：点名字看存档就够了，图鉴不再列进候选（具名图鉴多半就是它）
    if ((names.get(d.name) || []).some(x => x.tab === 'archive')) continue;
    put(d.name, t);
  }

  return {
    links,
    names,
    ids,
    archive: { groups, total: groups.reduce((n, g) => n + g.items.length, 0) },
    dex: { items: dexItems, total: dexItems.length },
    backups,
    adapted: cols.length > 0,
    configName: config && typeof config.name === 'string' ? config.name : '',
  };
}

/** 按名字、别称、键名、关键词筛选（不区分大小写） */
export function filterItems(items, query) {
  const q = String(query ?? '').trim().toLowerCase();
  if (!q) return items;
  return items.filter(it => [it.name, it.key, it.id, ...(it.aliases || []), ...(it.keywords || [])]
    .some(s => typeof s === 'string' && s.toLowerCase().includes(q)));
}

/** 取某个对象在某一层的样子（副本）；floor 省略取最新。给的楼层不是它的节点时返回 null */
export function getSnapshot(store, collection, key, floor) {
  if (collection === SUMMARY_GROUP) {
    const s = summariesOf(store).find(x => x.id === key);
    if (!s || (floor !== undefined && floor !== null && floor !== s.floor)) return null;
    const data = { 内容: s.text, 编号: s.id, 现在的楼层: s.floor };
    if (s.uids.length) data.涉及对象 = s.uids.slice();
    if (s.gone) data.说明 = '写这条摘要的那一层后来被删除了（删的是中间楼层）。摘要和那一层的存档变化都保留着。';
    return { floor: s.floor, reason: 'note', data };
  }
  const entry = isObj(store) && isObj(store.objects) && isObj(store.objects[collection]) ? store.objects[collection][key] : null;
  if (!isObj(entry)) return null;
  if (floor !== undefined && floor !== null && !nodesOf(entry).some(n => n.floor === floor)) return null;
  const snap = floor === undefined || floor === null ? latestOf(entry) : stateAt(entry, floor);
  return snap ? { floor: snap.floor, reason: snap.reason, data: clone(snap.data) } : null;
}

/** 取图鉴条目内容（副本）；游玩中记录的优先于预置的 */
export function getDexEntry(store, presetDex, id) {
  const fromStore = isObj(store) && isObj(store.dex) ? store.dex[id] : null;
  const e = isObj(fromStore) ? fromStore : (isObj(presetDex) ? presetDex[id] : null);
  return isObj(e) ? clone(e) : null;
}

/** 取某一层的备份（副本）：{ 集合id: { 编号: 最新的一份 } } */
export function getBackupData(store, floor) {
  const b = (isObj(store) && Array.isArray(store.backups) ? store.backups : []).find(x => x && x.floor === floor);
  return b ? clone(b.data) : null;
}

const METER_CUR = ['当前', '当前值', 'current', 'value'];
const METER_MAX = ['上限', '最大', '最大值', 'max'];

/**
 * 键名开头的特殊写法（12-11 查过源码，NEXT 第 5 组「字段层级怎么设」）：
 * `$` 开头：酒馆助手的变量宏（format_message_variable 等）不会把它发给模型 → 'hidden'
 * `_` 开头：用 MVU Zod 的卡里，模型的更新指令改不了它 → 'readonly'
 * 只做标记，照常显示。
 */
export function keyMark(key) {
  const k = String(key);
  if (k.startsWith('$')) return 'hidden';
  if (k.startsWith('_')) return 'readonly';
  return '';
}

/**
 * 把任意数据变成页面能画的「节点」。不认识具体字段，只看形状：
 * empty 空 / text 文字 / number 数字 / bool 是否 / tags 短词列表 / meter 进度条 / list 列表 / group 分组
 */
export function describeValue(value, depth = 0) {
  if (value === null || value === undefined || value === '') return { kind: 'empty' };
  if (typeof value === 'boolean') return { kind: 'bool', value };
  if (typeof value === 'number') return { kind: 'number', value };
  if (typeof value === 'string') return { kind: 'text', text: value };
  if (depth >= 8) return { kind: 'text', text: JSON.stringify(value) };
  if (Array.isArray(value)) {
    if (!value.length) return { kind: 'empty' };
    if (value.every(v => (typeof v === 'string' && v.length <= 16) || typeof v === 'number')) {
      return { kind: 'tags', items: value.map(String) };
    }
    return { kind: 'list', items: value.map(v => describeValue(v, depth + 1)) };
  }
  if (isObj(value)) {
    const keys = Object.keys(value);
    if (!keys.length) return { kind: 'empty' };
    const curKey = METER_CUR.find(k => typeof value[k] === 'number');
    const maxKey = METER_MAX.find(k => typeof value[k] === 'number');
    if (curKey && maxKey && value[maxKey] > 0 && keys.length <= 4 && keys.every(k => typeof value[k] === 'number')) {
      const rest = keys.filter(k => k !== curKey && k !== maxKey).map(k => ({ label: k, value: value[k] }));
      return { kind: 'meter', current: value[curKey], max: value[maxKey], rest };
    }
    return { kind: 'group', entries: keys.map(k => ({ label: k, mark: keyMark(k), node: describeValue(value[k], depth + 1) })) };
  }
  return { kind: 'text', text: String(value) };
}
