// MVU 变量库管理插件 · 查看页数据层（v0.3）
// 只读：只接收「仓库」和「适配配置」，不接收、不读取、不写入 MVU 变量。
// 这里的函数不会修改传进来的任何对象（测试里用冻结对象验证）。

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
const clone = v => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const text = v => (typeof v === 'string' ? v : '');

const DEX_FIELDS = ['图鉴', '图鉴编号', 'dex'];

export const REASON_LABELS = Object.freeze({
  removed: '被删除时存档',
  absent: '离场后存档',
  overflow: '超出保留数量后存档',
  live: '还在变量里，这是最新的一份',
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
  const order = [...cols.map(c => c.id), ...Object.keys(objects).filter(id => !labelOf.has(id))];

  const groups = [];
  for (const id of order) {
    const entries = objects[id];
    if (!isObj(entries)) continue;
    const active = new Set(isObj(activeKeys) && Array.isArray(activeKeys[id]) ? activeKeys[id].map(String) : []);
    const items = [];
    for (const [key, entry] of Object.entries(entries)) {
      const snaps = isObj(entry) && Array.isArray(entry.snapshots) ? entry.snapshots.filter(isObj) : [];
      if (!snaps.length) continue;
      const last = snaps[snaps.length - 1];
      const lastData = isObj(last.data) ? last.data : {};
      items.push({
        id: `${id}\u0000${key}`, // 页面内部用的唯一标识
        dex: DEX_FIELDS.map(f => lastData[f]).find(v => typeof v === 'string' && v) || '', // 它用的图鉴编号（如果有）
        collection: id,
        key,
        name: text(entry.name) || key,
        aliases: Array.isArray(entry.aliases) ? entry.aliases.filter(a => typeof a === 'string' && a) : [],
        floor: last.floor,
        reason: last.reason,
        active: isObj(activeKeys) ? active.has(key) : null, // null = 外壳没告知
        snapshots: snaps.map(s => ({ floor: s.floor, reason: s.reason })).reverse(),
      });
    }
    items.sort((a, b) => b.floor - a.floor || a.name.localeCompare(b.name, 'zh'));
    if (items.length) groups.push({ id, label: labelOf.get(id) || id, known: labelOf.has(id), items });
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
  for (const g of groups) for (const it of g.items) offer(it.key, { tab: 'archive', id: it.id, name: it.name }, true);
  for (const d of dexItems) offer(d.id, { tab: 'dex', id: d.id, name: d.name }, true);
  for (const g of groups) for (const it of g.items) {
    for (const w of [it.name, ...it.aliases]) offer(w, { tab: 'archive', id: it.id, name: it.name }, false);
  }
  for (const d of dexItems) offer(d.name, { tab: 'dex', id: d.id, name: d.name }, false);
  const links = Object.create(null);
  for (const [word, c] of cand) if (!c.clash) links[word] = c.target;

  return {
    links,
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

/** 取某个对象的一份存档（副本）；floor 省略取最新 */
export function getSnapshot(store, collection, key, floor) {
  const entry = isObj(store) && isObj(store.objects) && isObj(store.objects[collection]) ? store.objects[collection][key] : null;
  const snaps = isObj(entry) && Array.isArray(entry.snapshots) ? entry.snapshots : [];
  const snap = floor === undefined || floor === null ? snaps[snaps.length - 1] : snaps.find(s => s && s.floor === floor);
  return snap ? { floor: snap.floor, reason: snap.reason, data: clone(snap.data) } : null;
}

/** 取图鉴条目内容（副本）；游玩中记录的优先于预置的 */
export function getDexEntry(store, presetDex, id) {
  const fromStore = isObj(store) && isObj(store.dex) ? store.dex[id] : null;
  const e = isObj(fromStore) ? fromStore : (isObj(presetDex) ? presetDex[id] : null);
  return isObj(e) ? clone(e) : null;
}

/** 取某一层的整库备份（副本） */
export function getBackupData(store, floor) {
  const b = (isObj(store) && Array.isArray(store.backups) ? store.backups : []).find(x => x && x.floor === floor);
  return b ? clone(b.data) : null;
}

const METER_CUR = ['当前', '当前值', 'current', 'value'];
const METER_MAX = ['上限', '最大', '最大值', 'max'];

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
    return { kind: 'group', entries: keys.map(k => ({ label: k, node: describeValue(value[k], depth + 1) })) };
  }
  return { kind: 'text', text: String(value) };
}
