// MVU 变量库管理插件 · 同名检查（第 22c 条，规格书 §9.25.8「同名检查」、§9.25.17）
// 每轮回复结束、变量更新完后查一次：
// ① 变量里的对象跨版块两两比：名称相同，或一方的名称是另一方的公开名号，就算撞上；集合标了「同名看归属」（必装是地点）时，
//    同一个集合里还要归属一样才算（每家客栈都有「后院」）；
// ② 这一层新出现的对象还和存档里的比（抓「把离场的人又新建了一个」）；被删掉（removed）的存档不算；
// ③ 已经在「待处理」里的那几组，按此刻的资料重新核一遍：改了名不再撞的、对象没了的，自动去掉。
// 撞上的按名字连成一组放进 store.dupes.pending；玩家点过「忽略」的那一组（对象一个不多）不再提醒，多出一个同名的照样提醒。
// 处理（玩家在资料库「待处理」里点）：忽略、删除一方、合并（默认以老的为准，可选以新的为准、手写）、改名区分、加序号、以后再说。
// 纯逻辑：给出改过的变量和要记的节点，写回变量、记节点由外壳和 runtime 做。

import { fieldRuleAt, referenceAt } from './field-rules.mjs';
import { getPath, splitPath, latestOf, isStub } from './core.mjs';

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
const clone = v => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const textsOf = v => (typeof v === 'string' ? [v] : Array.isArray(v) ? v.filter(x => typeof x === 'string' && x) : []);
const idOf = (collection, key) => `${collection}\u0000${key}`;
const splitId = id => { const i = id.indexOf('\u0000'); return { collection: id.slice(0, i), key: id.slice(i + 1) }; };
const setKey = ids => [...ids].sort().join('\u0001');
const isEmpty = v => v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length) || (isObj(v) && !Object.keys(v).length);

/** 仓库里同名检查那一块：{ pending: [{ id, name, members: [{ collection, key }], floor, snoozed }], ignored: [组的对象集合] } */
export function dupesOf(store) {
  if (!isObj(store.dupes)) store.dupes = {};
  const d = store.dupes;
  if (!Array.isArray(d.pending)) d.pending = [];
  if (!Array.isArray(d.ignored)) d.ignored = [];
  return d;
}

/** 回退到 floor 之前：这一层及以后才查出来的待处理撤掉（玩家点过的忽略不撤）。core.rollback 里有一样的一行，这里给单独用 */
export function rollbackDupes(store, floor) {
  if (!isObj(store.dupes) || !Array.isArray(store.dupes.pending)) return;
  store.dupes.pending = store.dupes.pending.filter(p => !(Number.isInteger(p.floor) && p.floor >= floor));
}

const ownerFieldOf = (config, col) => col.ownerField || config.recall.ownerField || '归属';

/** 一个对象用来比的样子 */
function describe(config, col, key, data, inVars, entry) {
  const name = (col.nameField && isObj(data) && typeof data[col.nameField] === 'string' && data[col.nameField].trim()) || (entry && entry.name) || (col.nameField ? '' : key);
  const aliases = new Set();
  for (const f of col.aliasFields || []) for (const a of textsOf(isObj(data) ? data[f] : null)) if (a.trim()) aliases.add(a.trim());
  aliases.delete(name);
  const owners = textsOf(isObj(data) ? data[ownerFieldOf(config, col)] : null).slice().sort();
  return { id: idOf(col.id, key), col, key, name, aliases: [...aliases], owners, inVars, data };
}

/** 两个对象撞不撞：名称相同，或一方的名称是另一方的公开名号；同一个「同名看归属」的集合里还要归属一样 */
function collide(a, b) {
  if (a.id === b.id || !a.name || !b.name) return false;
  const hit = a.name === b.name || b.aliases.includes(a.name) || a.aliases.includes(b.name);
  if (!hit) return false;
  if (a.col.id === b.col.id && a.col.dupByOwner) return a.owners.join('\u0001') === b.owners.join('\u0001');
  return true;
}

/** 此刻能比的对象：变量里的（不含桩、投递口）和存档里不在变量里的（不含被删的）。返回 Map id → 描述 */
function universe(store, config, stat) {
  const live = new Map();
  const archived = new Map();
  for (const col of config.collections) {
    if (col.inbox) continue;
    const items = getPath(stat, col.path);
    const entries = (store.objects && store.objects[col.id]) || {};
    if (isObj(items)) for (const [key, data] of Object.entries(items)) {
      if (isStub(store, col, key) || !isObj(data)) continue;
      live.set(idOf(col.id, key), describe(config, col, key, data, true, entries[key]));
    }
    for (const [key, entry] of Object.entries(entries)) {
      const id = idOf(col.id, key);
      if (live.has(id)) continue;
      const snap = latestOf(entry);
      if (!snap || snap.reason === 'removed' || !isObj(snap.data)) continue;
      archived.set(id, describe(config, col, key, snap.data, false, entry));
    }
  }
  return { live, archived };
}

/** 按名字建索引：名称、公开名号 → 对象 */
function indexOf(objs) {
  const byName = new Map();
  const add = (k, o) => { if (!byName.has(k)) byName.set(k, []); byName.get(k).push(o); };
  for (const o of objs) { if (o.name) add(o.name, o); for (const a of o.aliases) add(a, o); }
  return byName;
}

/**
 * 每轮回复结束、变量更新完后调用：更新 store.dupes.pending。
 * @param stat  这一层的变量（插件移出、读回做完的样子）
 * @returns {{ pending: object[], added: object[] }} added = 这一次新出现的组
 */
export function findDupes({ store, config, stat, floor }) {
  const d = dupesOf(store);
  if (!config || !isObj(stat)) return { pending: d.pending, added: [] };
  const { live, archived } = universe(store, config, stat);
  const all = new Map([...live, ...archived]);
  const parent = new Map();
  const find = x => { while (parent.get(x) !== x) { parent.set(x, parent.get(parent.get(x))); x = parent.get(x); } return x; };
  const join = (a, b) => { for (const x of [a, b]) if (!parent.has(x)) parent.set(x, x); const ra = find(a), rb = find(b); if (ra !== rb) parent.set(ra, rb); };
  const link = (a, cands) => { for (const b of cands || []) if (collide(a, b)) join(a.id, b.id); };

  // ① 变量里的两两比；② 这一层新出现的和存档比
  const liveIdx = indexOf(live.values());
  const archIdx = indexOf(archived.values());
  for (const o of live.values()) {
    for (const k of [o.name, ...o.aliases]) link(o, liveIdx.get(k));
    const seen = store.seen && store.seen[o.col.id] ? store.seen[o.col.id][o.key] : undefined;
    if (seen === floor) for (const k of [o.name, ...o.aliases]) link(o, archIdx.get(k));
  }
  // ③ 原来的待处理按此刻的资料重新核
  for (const p of d.pending) {
    const ms = p.members.map(m => all.get(idOf(m.collection, m.key))).filter(Boolean);
    for (let i = 0; i < ms.length; i++) for (let j = i + 1; j < ms.length; j++) if (collide(ms[i], ms[j])) join(ms[i].id, ms[j].id);
  }

  const groups = new Map();
  for (const id of parent.keys()) { const r = find(id); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(id); }
  const ignored = d.ignored.map(s => new Set(s.split('\u0001')));
  const old = d.pending;
  const next = [];
  const added = [];
  for (const ids of groups.values()) {
    if (ids.length < 2) continue;
    if (ignored.some(s => ids.every(id => s.has(id)))) continue; // 忽略过的那一组（没多出新的）
    const objs = ids.map(id => all.get(id)).filter(Boolean);
    objs.sort((a, b) => firstSeen(store, a) - firstSeen(store, b) || (a.key < b.key ? -1 : 1));
    const members = objs.map(o => ({ collection: o.col.id, key: o.key }));
    const prev = old.find(p => p.members.some(m => ids.includes(idOf(m.collection, m.key))));
    const names = objs.map(o => o.name);
    const name = names.find(n => names.filter(x => x === n).length > 1) || names[0];
    const item = { id: setKey(ids), name, members, floor: prev ? prev.floor : floor, snoozed: false };
    next.push(item);
    if (!prev || prev.members.length !== members.length) added.push(item);
  }
  d.pending = next;
  return { pending: next, added };
}

function firstSeen(store, o) {
  const s = store.seen && store.seen[o.col.id] ? store.seen[o.col.id][o.key] : undefined;
  if (Number.isInteger(s)) return s;
  const entry = store.objects && store.objects[o.col.id] && store.objects[o.col.id][o.key];
  return entry && Array.isArray(entry.nodes) && entry.nodes.length && Number.isInteger(entry.nodes[0].floor) ? entry.nodes[0].floor : Number.MAX_SAFE_INTEGER;
}

/**
 * 待处理列表给页面用：每组的每个对象带名字、版块、在变量里还是存档里、简要字段。
 * @returns {{ id, name, floor, snoozed, members: [{ collection, key, name, aliases, inVars, data, label }] }[]}
 */
export function listDupes({ store, config, stat }) {
  const d = dupesOf(store);
  if (!config) return [];
  const { live, archived } = universe(store, config, isObj(stat) ? stat : {});
  return d.pending.map(p => ({
    id: p.id, name: p.name, floor: p.floor, snoozed: !!p.snoozed,
    members: p.members.map(m => {
      const o = live.get(idOf(m.collection, m.key)) || archived.get(idOf(m.collection, m.key));
      return o ? { collection: m.collection, key: m.key, name: o.name, aliases: o.aliases, inVars: o.inVars, data: clone(o.data), label: o.inVars ? '在变量里' : '在存档里' } : null;
    }).filter(Boolean),
  }));
}

/** 待处理里的条数（以后再说的不算） */
export function dupeCount(store) {
  return isObj(store && store.dupes) && Array.isArray(store.dupes.pending) ? store.dupes.pending.filter(p => !p.snoozed).length : 0;
}

/** 合并两份资料：mode = 'old'（两边都写了的以 keep 为准）/ 'new'（以 drop 为准）。字符串列表取并集；小表逐项按同样规则 */
export function mergeData(keep, drop, mode = 'old') {
  const [first, second] = mode === 'new' ? [drop, keep] : [keep, drop];
  const walk = (a, b) => {
    if (Array.isArray(a) && Array.isArray(b) && [...a, ...b].every(x => typeof x === 'string')) return [...new Set([...a, ...b])].filter(Boolean);
    if (isObj(a) && isObj(b)) {
      const out = {};
      for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) out[k] = k in a ? (k in b ? walk(a[k], b[k]) : clone(a[k])) : clone(b[k]);
      return out;
    }
    return isEmpty(a) ? clone(b) : clone(a);
  };
  const merged = walk(isObj(first) ? first : {}, isObj(second) ? second : {});
  // 字段顺序照老的那一份
  if (!isObj(keep)) return merged;
  const ordered = {};
  for (const k of Object.keys(keep)) if (k in merged) ordered[k] = merged[k];
  for (const k of Object.keys(merged)) if (!(k in ordered)) ordered[k] = merged[k];
  return ordered;
}

/** 两份资料里都写了、而且不一样的字段（合并前给玩家看）。字符串列表合并时取并集，不算不一样；小表逐项比，写成「装扮.整体」 */
export function mergeConflicts(keep, drop, prefix = '') {
  const out = [];
  if (!isObj(keep) || !isObj(drop)) return out;
  const strList = v => Array.isArray(v) && v.every(x => typeof x === 'string');
  for (const k of Object.keys(drop)) {
    if (!(k in keep) || isEmpty(keep[k]) || isEmpty(drop[k])) continue;
    if (strList(keep[k]) && strList(drop[k])) continue;
    if (isObj(keep[k]) && isObj(drop[k])) { out.push(...mergeConflicts(keep[k], drop[k], `${prefix}${k}.`)); continue; }
    if (JSON.stringify(keep[k]) !== JSON.stringify(drop[k])) out.push({ field: `${prefix}${k}`, keep: clone(keep[k]), drop: clone(drop[k]) });
  }
  return out;
}

/** 只改完整编号。旧卡未声明的引用沿用原行为，明确为文字的值或键保留。 */
export function replaceRefs(config, stat, from, to) {
  const touched = [], writes = [];
  const swap = (v, path, parent = null) => {
    const active = referenceAt(config, path, parent, {temporary:true});
    if (typeof v === 'string') return active !== false && v === from ? to : v;
    if (Array.isArray(v)) {
      const next = v.map((x,i) => swap(x,[...path,String(i)],active));
      if (next.every((x,i) => x === v[i])) return v;
      // 只消除本次替换引入的重复，保留其余列表的顺序和次数。
      if (!next.some((x,i) => x === to && v[i] === from)) return next;
      return next.filter((x,i) => x !== to || next.indexOf(to) === i);
    }
    if (!isObj(v)) return v;
    const keys = fieldRuleAt(config,path)?.referenceKeys ?? (active !== false);
    if (keys && Object.hasOwn(v,from) && Object.hasOwn(v,to))
      throw new Error(`「${path.join('.')}」同时含有 ${from} 和 ${to}，合并会覆盖其中一项，请先核对两份资料`);
    let changed = false;
    const rows = Object.entries(v).map(([k,x]) => {
      const y = swap(x,[...path,k],active);
      const key = keys && k === from ? to : k;
      changed ||= key !== k || x !== y;
      return [key,y];
    });
    return changed ? Object.fromEntries(rows) : v;
  };
  const plan = (items,key,collection,path) => {
    const data = swap(items[key],path);
    if (data === items[key]) return;
    writes.push(() => { items[key] = data; });
    touched.push({collection,key});
  };
  for (const col of config.collections) {
    const items = getPath(stat,col.path);
    if (isObj(items)) for (const key of Object.keys(items)) plan(items,key,col.id,[...splitPath(col.path),key]);
  }
  const top = splitTop(config);
  for (const k of Object.keys(stat)) if (!top.has(k)) plan(stat,k,'',[k]);
  for (const write of writes) write();
  return touched;
}
const splitTop = config => new Set(config.collections.map(c => String(c.path).split(/[./]/)[0]));

/**
 * 处理一组待处理。stat = 最新一层变量的副本（会修改）；返回要写回的变量和要记的节点，仓库里的待处理、忽略这里就改好。
 * action：
 *   ignore                              忽略这一组
 *   later                               以后再说（这一轮不算条数，下一轮查的时候还会提醒）
 *   delete { target }                   删除 target（{ collection, key }）
 *   merge  { keep, drop, mode, data }   把 drop 并进 keep；mode = old / new / manual（manual 用 data）
 *   rename { target, name }             target 改叫 name，旧名进公开名号；这一组记成忽略
 *   number {}                           组里和组名同名的按先后改成「名字1」「名字2」……
 * @returns {{ ok, reason?, statChanged, removed: [{ collection, key, data }], changed: [{ collection, key }], archiveWrites: [{ collection, key, data }] }}
 *   removed = 要在存档里记「被删除」的（data 是删之前的样子）；changed = 变量里改到的对象（记「同名处理」）；archiveWrites = 不在变量里、直接改存档的
 */
export function resolveDupe({ store, config, stat, id, action, target, keep, drop, mode = 'old', data, name }) {
  const d = dupesOf(store);
  const res = { ok: false, statChanged: false, removed: [], changed: [], archiveWrites: [] };
  const item = d.pending.find(p => p.id === id);
  if (!item) return { ...res, reason: '这一组已经不在待处理里了（可能已经处理过）' };
  const { live, archived } = universe(store, config, isObj(stat) ? stat : {});
  const get = m => (m ? live.get(idOf(m.collection, m.key)) || archived.get(idOf(m.collection, m.key)) : null);
  const inGroup = m => !!m && item.members.some(x => x.collection === m.collection && x.key === m.key);
  const drop1 = () => { d.pending = d.pending.filter(p => p !== item); };
  const put = (o, value) => { // 改一个对象：在变量里就改变量，不在就改存档
    if (o.inVars) { getPath(stat, o.col.path)[o.key] = value; res.statChanged = true; res.changed.push({ collection: o.col.id, key: o.key }); }
    else res.archiveWrites.push({ collection: o.col.id, key: o.key, data: value });
  };
  const remove = o => {
    res.removed.push({ collection: o.col.id, key: o.key, data: clone(o.data) });
    if (o.inVars) { delete getPath(stat, o.col.path)[o.key]; res.statChanged = true; }
  };

  if (action === 'ignore') {
    d.ignored.push(setKey(item.members.map(m => idOf(m.collection, m.key))));
    drop1();
    return { ...res, ok: true };
  }
  if (action === 'later') { item.snoozed = true; return { ...res, ok: true }; }
  const player = m => config.player && m?.collection === config.player.collection && m.key === config.player.key;
  if ((action === 'delete' && player(target)) || (action === 'merge' && (player(keep) || player(drop))))
    return { ...res, reason:'玩家档案不能删除或合并' };
  if (action === 'delete') {
    const o = inGroup(target) && get(target);
    if (!o) return { ...res, reason: '要删的对象不在这一组里' };
    remove(o);
    item.members = item.members.filter(m => !(m.collection === o.col.id && m.key === o.key));
    if (item.members.length < 2) drop1();
    return { ...res, ok: true };
  }
  if (action === 'merge') {
    const k = inGroup(keep) && get(keep);
    const x = inGroup(drop) && get(drop);
    if (!k || !x || k.id === x.id) return { ...res, reason: '要选组里两个不同的对象：留哪个、并掉哪个' };
    if (k.col.id !== x.col.id) return { ...res, reason: '不在同一个版块的两个对象不能合并（类型写错了的，删掉写错的那个）' };
    let merged;
    if (mode === 'manual') {
      if (!isObj(data)) return { ...res, reason: '手写的合并结果要是「字段: 值」的一份资料' };
      merged = clone(data);
    } else merged = mergeData(k.data, x.data, mode === 'new' ? 'new' : 'old');
    // 留下的在存档里、并掉的在变量里：在不在场照变量里的（存档里那份多半是离场时的「不活跃」，照它会下一轮又被移出去）
    const pf = k.col.presence && k.col.presence.field;
    if (mode !== 'manual' && pf && !k.inVars && x.inVars && isObj(x.data) && pf in x.data) merged[pf] = clone(x.data[pf]);
    // 名字不一样（靠公开名号撞上的）：并掉那个的名字进公开名号
    const af = k.col.aliasFields && k.col.aliasFields[0];
    if (af && x.name && x.name !== merged[k.col.nameField]) {
      const list = textsOf(merged[af]);
      if (!list.includes(x.name)) merged[af] = [...list, x.name];
    }
    // 在副本中检查合并后的所有引用。任何一个字典撞键，原变量和待处理都不动。
    const draft = clone(stat);
    const group = getPath(draft,k.col.path);
    if (x.inVars) delete group[x.key];
    if (isObj(group)) group[k.key] = merged;
    let changed;
    try { changed = replaceRefs(config,draft,x.key,k.key); }
    catch (error) { return {...res,reason:error.message}; }
    if (isObj(group)) merged = group[k.key];
    remove(x);
    put(k, merged);
    if (!k.inVars) { // 老的在存档里：调回变量，再并
      const items = getPath(stat, k.col.path);
      if (isObj(items)) { items[k.key] = merged; res.archiveWrites = res.archiveWrites.filter(w => w.key !== k.key); res.statChanged = true; res.changed.push({ collection: k.col.id, key: k.key }); }
    }
    for (const t of changed) {
      const col = config.collections.find(c => c.id === t.collection);
      const dest = col ? getPath(stat,col.path) : stat;
      dest[t.key] = (col ? getPath(draft,col.path) : draft)[t.key];
      res.statChanged = true;
      if (!res.changed.some(c => c.collection === t.collection && c.key === t.key)) res.changed.push(t);
    }
    item.members = item.members.filter(m => !(m.collection === x.col.id && m.key === x.key));
    if (item.members.length < 2) drop1();
    return { ...res, ok: true };
  }
  if (action === 'rename') {
    const o = inGroup(target) && get(target);
    const nn = typeof name === 'string' ? name.trim() : '';
    if (!o) return { ...res, reason: '要改名的对象不在这一组里' };
    if (!nn || nn === o.name) return { ...res, reason: '新名字要写，而且要和原来的不一样' };
    if (!o.col.nameField) return { ...res, reason: '这个版块的对象用键当名字，改不了名' };
    const value = clone(o.data);
    value[o.col.nameField] = nn;
    const af = o.col.aliasFields && o.col.aliasFields[0];
    if (af && o.name) { const list = textsOf(value[af]).filter(a => a !== nn); if (!list.includes(o.name)) list.push(o.name); value[af] = list; }
    put(o, value);
    d.ignored.push(setKey(item.members.map(m => idOf(m.collection, m.key)))); // 旧名进了公开名号，还会撞上：这一组记成忽略
    drop1();
    return { ...res, ok: true };
  }
  if (action === 'number') {
    const objs = item.members.map(get).filter(o => o && o.name === item.name && o.col.nameField);
    if (objs.length < 2) return { ...res, reason: '组里和组名同名的不到两个，不用加序号' };
    objs.forEach((o, i) => { const value = clone(o.data); value[o.col.nameField] = `${item.name}${i + 1}`; put(o, value); });
    drop1();
    return { ...res, ok: true };
  }
  return { ...res, reason: `不认识的处理方式：${action}` };
}
