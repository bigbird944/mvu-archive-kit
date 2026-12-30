// MVU 变量库管理插件 · 读取口与三层读取（第 22 条，规格书 §9.25.8「跳转」、§9.25.14）
// 两件事：
// ① 读取口：按编号取一个对象现在的样子（变量 → 存档 → 图鉴），可以指定档位（anchor 锚点 / brief 简要 / full 完整）；
//    顺着「归属」往上拼一条链（世界 → 洲际 → 疆域 → 城市）、列下级、按名字查编号、排成文字。给 EJS 和世界书用（外壳挂到 globalThis.MvuArchive）。
// ② 三层读取：生成前，最近几条消息点了名的存档对象是第 1 层，顺着关联（归属、内容里写到的编号、下级）往外走：
//    前 depthFull 层给完整、再 depthBrief 层给简要、更远只给名称和编号；每档按条数限制，多出来的只记总数，不截断内容。
// 全部只读：不改变量、不改存档。纯逻辑，不碰酒馆。

import { getPath, latestOf, isStub, scanTriggers, makeMatcher, shapeData, visibleNames, formatObjectLine, UID_LIKE, PLAYER_ID, presetPlayer } from './core.mjs';
import { allTemplates } from './dex.mjs';
import {pageRows, retrievalOptions} from './retrieval.mjs';

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
const clone = v => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

export const TIERS = Object.freeze(['anchor', 'brief', 'full']);
/** 顺着归属往上最多走几层（防止配置写错时走不完） */
export const CHAIN_MAX = 8;
/** 三层读取最多往外走几层（更远的本来也只给名称和编号） */
const SPREAD_MAX = 6;

const tierOf = t => (TIERS.includes(t) ? t : 'full');
const textsOf = v => (typeof v === 'string' ? [v] : Array.isArray(v) ? v.filter(x => typeof x === 'string') : []);

/** 一个集合的对象的名称和公开名号（别名字段里写的，加上仓库记下的别名） */
function namesOf(col, data, entry, key) {
  const current = col.nameField && isObj(data) && data[col.nameField];
  const name = typeof current === 'string' && current.trim() ? current : entry?.name || key;
  const aliases = new Set(entry && Array.isArray(entry.aliases) ? entry.aliases : []);
  if (entry?.name && entry.name !== name) aliases.add(entry.name);
  for (const f of col.aliasFields || []) for (const a of textsOf(isObj(data) ? data[f] : null)) if (a) aliases.add(a);
  aliases.delete(name);
  return visibleNames(col,key,name,[...aliases]);
}

/**
 * 准备一次读取用的东西。variables = 此刻的变量（stat_data）；card = 「这张卡通用」的图鉴（可以不给）
 * 同一次读取里查到的对象会记住，不重复去找
 */
export function readContext({ store, config, variables, card = null }) {
  return { store: store || { objects: {} }, config, vars: isObj(variables) ? variables : {}, card, cache: new Map(), templates: null, all: null };
}

const templatesOf = ctx => {
  if (!ctx.templates) { try { ctx.templates = allTemplates({ store: ctx.store, config: ctx.config, card: ctx.card }); } catch { ctx.templates = {}; } }
  return ctx.templates;
};

/**
 * 按编号找一个对象现在的样子：先看变量（只剩桩的拿存档补上缺的字段），再看存档最后一个节点，再看图鉴模板。
 * @returns {{ collection, key, name, aliases, source: 'variables'|'archive'|'dex', floor: number|null, data } | null}
 *   data 是原始内容（没去 `$` 字段、没按档位取），只给内部用；对外用 view()
 */
export function resolve(ctx, id, collection = null) {
  if (typeof id !== 'string' || !id) return null;
  // 旧调用可能显式传入 undefined。它和不指定集合相同，不能变成“查一个叫 undefined 的集合”。
  if (collection === undefined) collection = null;
  // 同名的原生对象可以分属不同集合。没有集合的旧调用仍按原来的顺序查找。
  const cacheKey = JSON.stringify([collection, id]);
  if (ctx.cache.has(cacheKey)) return ctx.cache.get(cacheKey);
  if (id === PLAYER_ID && ctx.vars.主角?.编号 === id && (collection === null || collection === '主角')) {
    const player = presetPlayer(ctx.vars, ctx.config, ctx.store);
    if (!player) return null;
    const hero = { collection: '主角', key: id, name: player.名称 || '主角',
      aliases: [...new Set(['主角', ...textsOf(player.公开名号)])], source: 'variables', floor: null, data: clone(player) };
    ctx.cache.set(cacheKey, hero);
    return hero;
  }
  let found = null;
  for (const col of ctx.config.collections) {
    if (collection !== null && col.id !== collection) continue;
    if (col.inbox) continue; // 总结、大总结这类投递口不算对象
    const items = getPath(ctx.vars, col.path);
    const entry = ctx.store.objects && ctx.store.objects[col.id] && ctx.store.objects[col.id][id];
    const snap = entry ? latestOf(entry) : null;
    if (isObj(items) && Object.hasOwn(items, id)) {
      let data = clone(items[id]);
      const stub = isStub(ctx.store, col, id);
      if (stub && snap && isObj(snap.data) && isObj(data)) data = { ...clone(snap.data), ...data }; // 桩里现有的值优先
      found = { collection: col.id, key: id, ...namesOf(col, data, entry, id), source: stub && snap ? 'archive' : 'variables', floor: stub && snap ? snap.floor : null, data:shapeData(col,data,'full',id) };
      break;
    }
    if (snap) { found = { collection: col.id, key: id, ...namesOf(col, snap.data, entry, id), source: 'archive', floor: snap.floor, data: shapeData(col,snap.data,'full',id) }; break; }
  }
  if (!found && collection === null) {
    const t = templatesOf(ctx)[id];
    if (isObj(t)) found = { collection: typeof t.collection === 'string' ? t.collection : '', key: id, name: (typeof t.name === 'string' && t.name) || id, aliases: textsOf(t.keywords), source: 'dex', floor: null, data: clone(t.data || {}) };
  }
  if (found && found.source !== 'dex') {
    const exact = JSON.stringify([found.collection, id]);
    found = ctx.cache.get(exact) || found;
    ctx.cache.set(exact, found);
  }
  ctx.cache.set(cacheKey, found);
  return found;
}

/** 变量和存档里的全部对象（不含图鉴），按集合顺序 */
export function allObjects(ctx) {
  if (ctx.all) return ctx.all;
  const out = [];
  if (ctx.vars.主角?.编号 === PLAYER_ID) {
    const hero = resolve(ctx, PLAYER_ID);
    if (hero) out.push(hero);
  }
  for (const col of ctx.config.collections) {
    if (col.inbox) continue;
    const keys = new Set();
    const items = getPath(ctx.vars, col.path);
    if (isObj(items)) Object.keys(items).forEach(k => keys.add(k));
    Object.keys((ctx.store.objects && ctx.store.objects[col.id]) || {}).forEach(k => keys.add(k));
    for (const k of keys) { const o = resolve(ctx, k, col.id); if (o) out.push(o); }
  }
  ctx.all = out;
  return out;
}

/** 名称或公开名号完全一样的对象（变量、存档、图鉴模板都找）。同名的全部返回 */
export function findByName(ctx, name) {
  if (typeof name !== 'string' || !name) return [];
  const out = allObjects(ctx).filter(o => o.name === name || o.aliases.includes(name));
  for (const id of Object.keys(templatesOf(ctx))) { const o = resolve(ctx, id); if (o && (o.name === name || o.aliases.includes(name)) && !out.includes(o)) out.push(o); }
  return out;
}

/** 一个值指的是哪个对象：是编号就用编号；是名字且只有一个对象叫这个名字就用它；认不出返回 null */
function refTo(ctx, v) {
  if (typeof v !== 'string' || !v) return null;
  const o = resolve(ctx, v);
  if (o) return o;
  const named = findByName(ctx, v);
  return named.length === 1 ? named[0] : null;
}

const colOf = (ctx, id) => ctx.config.collections.find(c => c.id === id) || null;

// 与关键词筛选保持一致。重新核对最新档案，排除迟到的向量响应及旧编号。
export function superseded(ctx,o) {
  if (o.source !== 'archive') return false;
  const entry = ctx.store.objects?.[o.collection]?.[o.key];
  const reason = latestOf(entry)?.reason;
  if (reason === 'renamed') return true;
  if (reason !== 'removed') return false;
  const col = colOf(ctx,o.collection);
  const values = col && getPath(ctx.vars,col.path);
  return !!(col?.nameField && entry.name && values &&
    Object.values(values).some(item=>item?.[col.nameField] === entry.name));
}
/** 这个对象的归属字段名：集合自己写了 ownerField（旧写法，持有者）就用它，否则用 recall.ownerField（默认「归属」） */
const ownerFieldOf = (ctx, o) => { const col = colOf(ctx, o.collection); return (col && col.ownerField) || ctx.config.recall.ownerField || '归属'; };
/** 归属：一个或一列，认得出的对象 */
export function ownersOf(ctx, o) {
  if (!o || !isObj(o.data)) return [];
  return textsOf(o.data[ownerFieldOf(ctx, o)]).map(v => refTo(ctx, v)).filter(x => x && x.key !== o.key);
}

/** 下级：归属里写着它（编号或名字）的对象 */
export function childrenOf(ctx, o) {
  if (!o) return [];
  const candidates = new Set([o.key, o.name, ...o.aliases]);
  const resolved = new Map();
  return allObjects(ctx).filter(c => c.key !== o.key && isObj(c.data) && textsOf(c.data[ownerFieldOf(ctx, c)]).some(v => {
    if (!candidates.has(v)) return false;
    if (!resolved.has(v)) resolved.set(v, refTo(ctx, v));
    const parent = resolved.get(v);
    return parent?.key === o.key && parent.collection === o.collection;
  }));
}

/** 内容里写到的其他对象的编号（任何一层、任何字段，形如 char00057 且查得到的） */
function mentionedIds(ctx, o) {
  const out = [];
  const walk = v => {
    if (typeof v === 'string') { if (v !== o.key && UID_LIKE.test(v)) { const r = resolve(ctx, v); if (r && !out.includes(r)) out.push(r); } return; }
    if (Array.isArray(v)) { v.forEach(walk); return; }
    if (isObj(v)) for (const [k, x] of Object.entries(v)) { if (!k.startsWith('$')) { if (UID_LIKE.test(k) && k !== o.key) walk(k); walk(x); } }
  };
  walk(o.data);
  return out;
}

/** 和它直接关联的对象：归属在前，再是内容里写到的编号，最后是下级。不含它自己，不重复 */
export function relatedOf(ctx, o) {
  const out = [];
  for (const r of [...ownersOf(ctx, o), ...mentionedIds(ctx, o), ...childrenOf(ctx, o)]) if (r.key !== o.key && !out.includes(r)) out.push(r);
  return out;
}

/** 对外给的样子：按档位取过内容、去掉 `$` 字段 */
export function view(ctx, o, tier = 'full') {
  if (!o) return null;
  const t = tierOf(tier);
  const v = { collection: o.collection, key: o.key, ...visibleNames(colOf(ctx,o.collection),o.key,o.name,o.aliases.slice()), source: o.source, floor: o.floor, tier: t };
  if (t !== 'anchor') v.data = shapeData(colOf(ctx, o.collection), o.data, t, o.key);
  return v;
}

// 镜像和补漏必须对同一批公开行分页，包含档位等元数据的字符开销。
export function publicPage(ctx, rows, options) {
  const matched = rows.filter(row => options.matches(view(ctx,row))).map(row => view(ctx,row,options.tier));
  return pageRows(matched,options);
}

/** 顺着归属往上，从最上面排到它自己（世界 → 洲际 → 疆域 → 城市）。每层只取第一个归属；绕回来或走满 CHAIN_MAX 层就停 */
export function chainOf(ctx, o) {
  const out = [];
  const seen = new Set();
  let cur = o;
  while (cur && !seen.has(cur.key) && out.length < CHAIN_MAX) {
    seen.add(cur.key);
    out.unshift(cur);
    cur = ownersOf(ctx, cur)[0] || null;
  }
  return out;
}

/** 沿原有的第一条可解析归属返回结果。标记先前跳过的父项，避免将断链误作根。 */
function chainInfo(ctx, id, tier) {
  const result = { status: 'unavailable', items: [], incomplete: false };
  if (typeof id !== 'string' || !id.trim()) return {...result, status:'invalid', incomplete:true};
  if (!ctx) return { ...result, incomplete: true };
  const start = resolve(ctx, id);
  if (!start) return { ...result, status: 'missing', incomplete: true };
  const path = chainOf(ctx, start);
  const visited = new Set(path.map(o => o.key));
  result.items = path.map(o => view(ctx, o, tier));
  for (const [index, o] of path.entries()) {
    const refs = textsOf(o.data?.[ownerFieldOf(ctx, o)]).filter(Boolean);
    if (o !== path[0]) {
      // 原接口会跳过无效对象和自引用，继续寻找下一项。
      if (refs.length && refTo(ctx, refs[0])?.key !== path[index-1].key) result.incomplete = true;
      continue;
    }
    const parent = ownersOf(ctx, o)[0];
    if (parent) result.status = visited.has(parent.key) ? 'cycle' : 'limit';
    else if (!refs.length) result.status = 'root';
    else if (refs.some(v => refTo(ctx, v)?.key === o.key)) result.status = 'cycle';
    else if (refs.some(v => findByName(ctx, v).length > 1)) result.status = 'ambiguous';
    else result.status = 'unresolved';
  }
  result.incomplete ||= result.status !== 'root';
  return result;
}

/**
 * 排成文字，一行一个对象。list 里可以是 view() 给的、resolve() 给的，或者编号；tier 不给就按每个对象自己的档位
 * （编号、resolve 给的没有档位，按完整）
 */
export function formatList(ctx, list, tier) {
  const arr = Array.isArray(list) ? list : [list];
  return arr.map(x => {
    const key = typeof x === 'string' ? x : x && x.key;
    const o = resolve(ctx, key, x?.source === 'dex' ? null : x?.collection); // view() 给的内容已经按档位取过了，回去拿原始的
    if (!o) return '';
    return formatObjectLine({ ...o, tier: tierOf(tier || (x && x.tier)), via: (x && x.via) || '' }, colOf(ctx, o.collection));
  }).filter(Boolean).join('\n');
}

/**
 * 三层读取（生成前放进 <存档资料> 的那部分）。
 * text = 要扫描的最近几条消息；latest = 最后一条（通常是玩家刚发的），这里面点了名的排前面。
 * 第 1 层 = 点了名、此刻不在变量里的存档对象；往外每层是上一层的关联对象（relatedOf）。
 * 已经在变量里的不放、也不从它往外走（模型本来就看得到）；图鉴模板不放（有 <图鉴> 那一段管）。
 * semantic = 向量化找回来的存档对象（[{ collection, key }]，最像的在前；§9.30）：关键词没点到名的，按简要一档补进第 1 层，
 *   占「简要」的名额（rc.brief），标 semantic: true；只给名称和编号的档位里按锚点补，占 rc.limit。不给就和以前一样
 * @returns {{ items: object[], omitted: { full, brief, anchor }, total: number, semantic: number }}
 *   items 每个 = resolve() 的结果加 tier、layer、via（从哪个对象关联过来的名字）
 */
export function buildRecall({ store, config, variables, card = null, text, latest = '', semantic = null, filter = null }) {
  const out = { items: [], omitted: { full: 0, brief: 0, anchor: 0 }, total: 0, semantic: 0 };
  const rc = config.recall;
  if (!text || rc.mode === 'off' || rc.limit === 0) return out;
  const ctx = readContext({ store, config, variables, card });
  const allowed = o => !!o && (!filter || filter(view(ctx,o,'full')));
  let hits = scanTriggers({ store: ctx.store, config, variables: ctx.vars, text, all: true }).filter(h => h.kind === 'archive');
  const lookup = h => resolve(ctx, h.key, h.collection);
  if (filter) hits = hits.filter(h => allowed(lookup(h)));
  if (latest) {
    const inLatest = makeMatcher(latest, config);
    hits = [...hits.filter(h => inLatest(h.matched)), ...hits.filter(h => !inLatest(h.matched))];
  }
  // 向量化找回来的：此刻不在变量里、关键词没点到名的存档对象
  const named = new Set(hits.map(lookup));
  const semObjs = (Array.isArray(semantic) ? semantic : []).filter(Boolean)
    .map(lookup).filter(o => !named.has(o) && allowed(o) && o.source === 'archive' && !superseded(ctx,o));
  if (rc.mode === 'index') { // 只给名称和编号：只列点了名的，按旧的条数；向量化的接着补
    out.items = hits.slice(0, rc.limit).map(lookup).filter(Boolean).map(o => ({ ...o, tier: 'anchor', layer: 1 }));
    for (const o of semObjs) {
      if (out.items.length >= rc.limit) break;
      out.items.push({ ...o, tier: 'anchor', layer: 1, via: '', semantic: true });
      out.semantic++;
    }
    out.total = hits.length + semObjs.length;
    return out;
  }
  const cap = { full: rc.full, brief: rc.brief, anchor: rc.anchor };
  const tierAt = layer => (layer <= rc.depthFull ? 'full' : layer <= rc.depthFull + rc.depthBrief ? 'brief' : 'anchor');
  const seen = new Set();
  let layer = hits.map(lookup).filter(o => o && o.source === 'archive').map(o => ({ o, via: '' }));
  layer.forEach(x => seen.add(x.o));
  for (let n = 1; layer.length && n <= SPREAD_MAX; n++) {
    const t = tierAt(n);
    const next = [];
    for (const { o, via } of layer) {
      out.total++;
      if (out.items.filter(it => it.tier === t).length < cap[t]) out.items.push({ ...o, tier: t, layer: n, via });
      else out.omitted[t]++;
      for (const r of relatedOf(ctx, o)) {
        if (seen.has(r)) continue;
        seen.add(r); // 已经在变量里的、图鉴模板：记下不再看，但不放、不往外走
        if (r.source === 'archive' && allowed(r)) next.push({ o: r, via: o.name });
      }
    }
    layer = next;
  }
  // 向量化的补在最后：用简要一档的剩余名额，不往外走关联
  for (const o of semObjs) {
    if (seen.has(o)) continue;
    seen.add(o);
    out.total++;
    if (out.items.filter(it => it.tier === 'brief').length < cap.brief) { out.items.push({ ...o, tier: 'brief', layer: 1, via: '', semantic: true }); out.semantic++; }
    else out.omitted.brief++;
  }
  return out;
}

/**
 * 读取口（挂到 globalThis.MvuArchive 给 EJS、世界书用）。getContext() 每次调用时现取 { store, config, variables, card }，
 * 取不到（没打开聊天、这张卡没有配置）时各个方法返回空的结果，不报错。
 */
export function createReadApi(getContext, getSnapshotContext = getContext) {
  const ctx = () => { try { const c = getContext(); return c && c.config ? readContext(c) : null; } catch { return null; } };
  return Object.freeze({
    query(options) {
      try {
        const o = retrievalOptions(options);
        if (!o) return {status:'invalid'};
        const input = getContext();
        if (!input) return {status:'not-ready'};
        if (!input.config) return {status:'unconfigured'};
        const c = readContext(input);
        const candidates = o.ids ? [...new Set(o.ids)].flatMap(id => {
          if (id === PLAYER_ID && c.vars.主角?.编号 === id) return [resolve(c,id)].filter(Boolean);
          return c.config.collections.filter(col => !col.inbox).map(col => resolve(c,id,col.id)).filter(Boolean);
        }) : allObjects(c);
        return publicPage(c,candidates,o);
      } catch { return {status:'error'}; }
    },
    /** 只查归档快照，不让实时变量或图鉴冒充存档。 */
    diagnose(id) {
      if (typeof id !== 'string' || !id.trim()) return { status: 'invalid' };
      try {
        const c = getSnapshotContext();
        if (!c) return { status: 'not-ready' };
        if (!c.config) return { status: 'unconfigured' };
        const objects = c.store?.objects;
        if (!isObj(objects)) return { status: 'error' };
        let any = false;
        for (const col of c.config.collections) {
          if (col.inbox || !Object.hasOwn(objects, col.id)) continue;
          const rows = objects[col.id];
          if (!isObj(rows)) return { status: 'error' };
          if (Object.hasOwn(rows, id)) {
            const snap = latestOf(rows[id]);
            if (!snap || !Number.isInteger(snap.floor) || snap.floor < 0 || snap.data == null) return { status: 'error' };
            return { status: 'hit', collection: col.id, floor: snap.floor };
          }
          any ||= Object.keys(rows).length > 0;
        }
        return { status: any ? 'miss' : 'empty' };
      } catch { return { status: 'error' }; }
    },
    /** 一个对象现在的样子。tier：'anchor' 锚点 / 'brief' 简要 / 'full' 完整（默认） */
    get(id, tier = 'full') { const c = ctx(); return c ? view(c, resolve(c, id), tier) : null; },
    /** 顺着归属往上的一条链，从最上面排到它自己，每级按 tier（默认简要） */
    chain(id, tier = 'brief') { const c = ctx(); return c ? chainOf(c, resolve(c, id)).map(o => view(c, o, tier)) : []; },
    chainInfo(id, tier = 'brief') { return chainInfo(ctx(), id, tier); },
    /** 下级（归属里写着它的对象），默认只给锚点 */
    children(id, tier = 'anchor') { const c = ctx(); return c ? childrenOf(c, resolve(c, id)).map(o => view(c, o, tier)) : []; },
    /** 按名称、公开名号查对象（同名的都给），只给锚点 */
    find(name) { const c = ctx(); return c ? findByName(c, name).map(o => view(c, o, 'anchor')) : []; },
    /** 排成文字：x 是编号、get/chain/children/find 给的一个或一列；tier 不给就按各自的档位 */
    format(x, tier) { const c = ctx(); return c ? formatList(c, x, tier) : ''; },
  });
}
