// MVU 变量库管理插件 · 图鉴（v0.5，插件规格书 §9.28）
// 纯逻辑：不碰酒馆、不调用模型。图鉴分两类：
//   模板  一类对象的通用参考（如「守卫」）：每个字段的典型值 data + 每个字段的填写建议 hints。编号 dex00001 这样。
//         来源：卡作者预置（适配配置的 dex.templates）、手动添加、把具名「模板化」。
//   具名  一个对象第一次登场时的样子（如「城门守卫·约翰」）。对象第一次出现时自动建，记它参考的模板编号。
// 存在哪（§9.28.1 第 2 条）：
//   随聊天     模板在 store.dex；具名在 store.named 记 { floor, template, original, edited }：original 是建具名时备份的原样
//              （第一次登场时的样子；老数据没有就用存档的第一个节点），edited 是玩家改过、刷新过的现在的内容（和原样一样时为 null）。
//   这张卡通用  card = { templates: {...}, named: { 集合id: { 名字: { name, aliases, data, template, from, original } } } }，由外壳存进扩展设置。
//              跨聊天时编号会撞（每段聊天自己发编号），所以按名字认。
// 玩家改具名、刷新具名不限次数（驾驶员 12-12 定）；不记改了什么、改了几次，只机械地比「现在的内容和原样的备份哪几个字段不一样」，标出来，能还原。
// 插件不拿图鉴去改变量：图鉴只放进提示词（§9.28.2 最后一条）。

import { getPath, splitPath, makeMatcher, latestOf, stateAt, stripPrivate, stripHidden, visibleNames, compactEmpty } from './core.mjs';
import { nodesOf } from './history.mjs';

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
const clone = v => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const isNonNegInt = v => Number.isInteger(v) && v >= 0;
const DEX_ID = /^dex(\d{5})$/;

/** 「这张卡通用」那一份的空样子；外壳读出来的东西先过一遍这个 */
export function repairCardDex(card) {
  const c = isObj(card) ? card : {};
  if (!isObj(c.templates)) c.templates = {};
  if (!isObj(c.named)) c.named = {};
  return c;
}

const colOf = (config, id) => (config && Array.isArray(config.collections) ? config.collections.find(c => c.id === id) : null) || null;

/** 一个值的「类型」：string / number / boolean / array / object / null */
export function kindOf(v) {
  if (v === null || v === undefined) return 'null';
  if (Array.isArray(v)) return 'array';
  return typeof v === 'object' ? 'object' : typeof v;
}

// ───────── 模板：合在一起看、发编号 ─────────

/**
 * 全部模板：这段聊天的 > 这张卡通用的 > 卡作者预置的（同一个编号以前面的为准）。
 * @returns {{ [id]: { name, keywords, collection, data, hints, source, scope } }}  scope = chat / card / preset
 */
export function allTemplates({ store, config, card }) {
  const out = {};
  const add = (src, scope) => {
    if (!isObj(src)) return;
    for (const [id, t] of Object.entries(src)) {
      if (id in out || !isObj(t) || typeof t.name !== 'string' || !t.name) continue;
      out[id] = {
        name: t.name, keywords: Array.isArray(t.keywords) ? t.keywords.filter(k => typeof k === 'string' && k) : [],
        collection: typeof t.collection === 'string' ? t.collection : '',
        data: isObj(t.data) ? t.data : {}, hints: isObj(t.hints) ? t.hints : {},
        source: typeof t.source === 'string' ? t.source : scope, from: Array.isArray(t.from) ? t.from : [], scope,
      };
    }
  };
  add(store && store.dex, 'chat');
  add(card && card.templates, 'card');
  add(config && config.dex && config.dex.templates, 'preset');
  return out;
}

/** 下一个模板编号：各处已用过的最大序号 + 1 */
export function nextTemplateId({ store, config, card }) {
  let max = 0;
  for (const src of [store && store.dex, card && card.templates, config && config.dex && config.dex.templates]) {
    if (isObj(src)) for (const id of Object.keys(src)) { const m = DEX_ID.exec(id); if (m) max = Math.max(max, Number(m[1])); }
  }
  return `dex${String(max + 1).padStart(5, '0')}`;
}

const textsOf = v => (typeof v === 'string' ? [v] : Array.isArray(v) ? v.filter(x => typeof x === 'string') : []);

/**
 * 新对象参考哪个模板（§9.28.3「新对象记下参考的模板」）：拿它的 dexMatch 字段（名称、身份、类别……）去比模板的名字和关键词，
 * 不拿正文比。几个都比中时用最具体的（比中的词最长，「城门守卫」优先于「守卫」）。只比同一个集合的模板和没指定集合的模板。
 * @returns {string} 模板编号，没比中返回 ''
 */
export function matchTemplate({ col, item, templates }) {
  if (!col || !isObj(item) || !isObj(templates)) return '';
  const hay = (col.dexMatch || []).flatMap(f => textsOf(item[f])).join('\n');
  if (!hay) return '';
  let best = '';
  let bestLen = 0;
  for (const [id, t] of Object.entries(templates)) {
    if (t.collection && t.collection !== col.id) continue;
    for (const w of [t.name, ...(t.keywords || [])]) {
      if (typeof w === 'string' && w && w.length > bestLen && hay.includes(w)) { best = id; bestLen = w.length; }
    }
  }
  return best;
}

// ───────── 具名 ─────────

const nameOf = (col, data, fallback) => {
  const n = col && col.nameField && isObj(data) ? data[col.nameField] : undefined;
  return typeof n === 'string' && n ? n : fallback;
};
const aliasesOf = (col, data) => {
  if (!col || !isObj(data)) return [];
  const all = [];
  for (const f of col.aliasFields || []) {
    const v = data[f];
    if (Array.isArray(v)) all.push(...v.filter(a => typeof a === 'string' && a));
    else if (typeof v === 'string' && v) all.push(...v.split(/[,，、]/).map(s => s.trim()).filter(Boolean));
  }
  return Array.from(new Set(all));
};

/**
 * 变量更新结束后（存档之后）：这一层第一次出现的对象，建具名图鉴（§9.28.2「对象第一次出现时插件自动建」）。
 * 「第一次出现」看存档的 seen（第一次见到它的楼层 = 这一层）。内容不另存（就是存档的第一个节点），只记楼层和参考的模板。
 * 存放范围是「这张卡通用」时，再按名字复制一份完整内容到 card（同名的已经有了就不动：那是它更早登场时的样子）。
 * 同一层重新处理时（core 的 rollback 先撤掉这一层），玩家改过、刷新过的具名从 store.namedStash 按名字接回，不算新建。
 * @returns {{ created: { collection, key, template }[], restored?: { collection, key }[], cardChanged: boolean }}
 */
export function dexOnUpdate({ store, config, stat, floor, card }) {
  const out = { created: [], cardChanged: false };
  if (!config || !config.dex || !config.dex.enabled || !isObj(stat) || !isNonNegInt(floor)) return out;
  if (!isObj(store.named)) store.named = {};
  const templates = allTemplates({ store, config, card });
  for (const col of config.collections) {
    if (!col.dexNamed) continue;
    const items = getPath(stat, col.path);
    if (!isObj(items)) continue;
    const seen = (store.seen && store.seen[col.id]) || {};
    for (const [key, item] of Object.entries(items)) {
      if (seen[key] !== floor) continue;
      const metas = (store.named[col.id] ||= {});
      if (metas[key]) continue;
      // 同一层重新处理：撤销前玩家改过、刷新过的具名在 namedStash 里，同名的接回去（先认同一个编号，再认同名）
      const stash = isObj(store.namedStash) && isObj(store.namedStash[col.id]) ? store.namedStash[col.id] : null;
      const name = nameOf(col, item, key);
      if (stash) {
        const fits = k => isObj(stash[k]) && stash[k].floor === floor && stash[k].name === name;
        const sk = fits(key) ? key : Object.keys(stash).find(fits);
        if (sk) {
          const { name: _n, ...kept } = stash[sk];
          metas[key] = kept;
          delete stash[sk];
          out.restored = (out.restored || []).concat({ collection: col.id, key });
          continue;
        }
      }
      const template = matchTemplate({ col, item, templates });
      metas[key] = { floor, template, original: clone(item), edited: null };
      out.created.push({ collection: col.id, key, template });
      if (config.dex.scope === 'card' && card) {
        repairCardDex(card);
        const bag = (card.named[col.id] ||= {});
        if (!bag[name]) {
          bag[name] = { name, aliases: aliasesOf(col, item), data: clone(item), template, from: { key, floor }, original: clone(item) };
          out.cardChanged = true;
        }
      }
    }
  }
  // 这一层及更早的暂存没被接回去（重新处理后这个对象没再出现或改了名），就不要了
  if (isObj(store.namedStash)) {
    for (const [colId, bag] of Object.entries(store.namedStash)) {
      if (!isObj(bag)) { delete store.namedStash[colId]; continue; }
      for (const [k, m] of Object.entries(bag)) if (!isObj(m) || !isNonNegInt(m.floor) || m.floor <= floor) delete bag[k];
      if (!Object.keys(bag).length) delete store.namedStash[colId];
    }
  }
  return out;
}

/**
 * 第一层字段里，现在的内容和原样不一样的那几个（机械比对：值的 JSON 不同就算；原样有、现在没有的也算）。
 * 不记改了什么、改了几次。原样或现在的内容不是对象时返回空。
 */
export function changedFields(current, original) {
  if (!isObj(current) || !isObj(original)) return [];
  const keys = [...Object.keys(current), ...Object.keys(original).filter(k => !(k in current))];
  return keys.filter(k => JSON.stringify(current[k]) !== JSON.stringify(original[k]));
}

/** 存档的第一个节点（第一次登场时的样子）；没有返回 null */
function firstData(entry) {
  const nodes = nodesOf(entry);
  const first = nodes.length ? stateAt(entry, nodes[0].floor) : null;
  return first && first.data !== undefined ? clone(first.data) : null;
}

/** 具名的原样：建具名时备份的那份；老数据没有备份，就用存档的第一个节点 */
function namedOriginal(meta, entry) {
  return isObj(meta.original) ? clone(meta.original) : firstData(entry);
}

/**
 * 一个具名现在的内容：玩家改过、刷新过的（edited；旧版「刷新一次」存的 refreshed 也认）> 原样。
 * changed = 和原样不一样的第一层字段；source：有不一样的字段就是 'edited'，否则 'first'。
 * @returns {{ collection, key, name, aliases, floor, template, data, original, changed: string[], source: 'edited'|'first' } | null}
 */
export function getNamed(store, config, collection, key) {
  const meta = store && store.named && store.named[collection] && store.named[collection][key];
  const entry = store && store.objects && store.objects[collection] && store.objects[collection][key];
  if (!isObj(meta)) return null;
  const col = colOf(config, collection);
  const original = namedOriginal(meta, entry);
  let data = original;
  if (isObj(meta.edited)) data = clone(meta.edited);
  else if (isObj(meta.refreshed) && isObj(meta.refreshed.data)) data = clone(meta.refreshed.data);
  if (data === null || data === undefined) return null;
  const changed = changedFields(data, original);
  return {
    collection, key, name: nameOf(col, data, (entry && entry.name) || key), aliases: aliasesOf(col, data),
    floor: meta.floor, template: typeof meta.template === 'string' ? meta.template : '', data, original, changed, source: changed.length ? 'edited' : 'first',
  };
}

/** 把具名现在的内容换成 data：先确保原样有备份；和原样一样就不另存（edited = null）。旧版的 refreshed 并进来、清掉 */
function setNamedData(meta, entry, data) {
  if (!isObj(meta.original)) { const o = firstData(entry); if (isObj(o)) meta.original = o; }
  meta.refreshed = null;
  meta.edited = isObj(meta.original) && JSON.stringify(data) === JSON.stringify(meta.original) ? null : clone(data);
}

/** 这段聊天的全部具名（给图鉴页面用） */
export function listNamed(store, config) {
  const out = [];
  for (const [collection, metas] of Object.entries((store && store.named) || {})) {
    if (!isObj(metas)) continue;
    for (const key of Object.keys(metas)) { const n = getNamed(store, config, collection, key); if (n) out.push(n); }
  }
  return out;
}

/**
 * 手动刷新（§9.20 第四条：第一次登场常常写不全，可以之后取现在的样子）：data 由外壳给（变量里或存档最新的样子）。
 * 不限次数（驾驶员 12-12 定）；原样有备份，刷新只换现在的内容，标出和原样不一样的字段，能还原。
 * 「这张卡通用」里从这个对象复制来的那份，内容和这条具名刷新前一样（没被分开改过）就跟着换。
 * @returns {{ ok: boolean, reason?: string, cardChanged?: boolean }}
 */
export function refreshNamed({ store, config, collection, key, data, card }) {
  const meta = store && store.named && store.named[collection] && store.named[collection][key];
  if (!isObj(meta)) return { ok: false, reason: '这个对象没有具名图鉴' };
  if (!isObj(data)) return { ok: false, reason: '没有可以用来刷新的内容' };
  const before = getNamed(store, config, collection, key);
  setNamedData(meta, store.objects && store.objects[collection] && store.objects[collection][key], data);
  let cardChanged = false;
  if (card && config && config.dex && config.dex.scope === 'card' && before) {
    repairCardDex(card);
    const col = colOf(config, collection);
    const was = JSON.stringify(before.data);
    for (const e of Object.values(card.named[collection] || {})) {
      if (isObj(e) && isObj(e.from) && e.from.key === key && JSON.stringify(e.data) === was) {
        if (!isObj(e.original)) e.original = clone(e.data);
        e.data = clone(data); e.aliases = aliasesOf(col, data); e.edited = changedFields(e.data, e.original).length > 0; cardChanged = true;
      }
    }
  }
  return { ok: true, cardChanged };
}

/** 具名还原成原样（这段聊天的）。@returns {{ ok, reason? }} */
export function restoreNamed({ store, collection, key }) {
  const meta = store && store.named && store.named[collection] && store.named[collection][key];
  if (!isObj(meta)) return { ok: false, reason: '这个对象没有具名图鉴' };
  const entry = store.objects && store.objects[collection] && store.objects[collection][key];
  const original = namedOriginal(meta, entry);
  if (!isObj(original)) return { ok: false, reason: '找不到这条具名的原样' };
  meta.original = original;
  meta.edited = null;
  meta.refreshed = null;
  return { ok: true };
}

/**
 * 「这张卡通用」的具名和原样比：changed = 不一样的第一层字段；known = 有没有原样的备份
 * （旧版改过的没留原样：known 为 false，标不出哪几项、也不能还原，edited 照旧版的标记）。
 */
export function cardNamedChanges(e) {
  if (!isObj(e)) return { changed: [], known: false, edited: false };
  if (!isObj(e.original)) return { changed: [], known: false, edited: !!e.edited };
  const changed = changedFields(e.data, e.original);
  return { changed, known: true, edited: changed.length > 0 };
}

/** 「这张卡通用」的具名还原成原样。@returns {{ ok, reason?, cardChanged? }} */
export function restoreCardNamed({ card, config, collection, name }) {
  const e = card && card.named && card.named[collection] && card.named[collection][name];
  if (!isObj(e)) return { ok: false, reason: '这张卡的图鉴里没有这个对象' };
  if (!isObj(e.original)) return { ok: false, reason: '这条是旧版改过的，当时没留原样，没法还原' };
  e.data = clone(e.original);
  e.aliases = aliasesOf(colOf(config, collection), e.data);
  e.edited = false;
  return { ok: true, cardChanged: true };
}

// ───────── 改图鉴：能改什么、不能改什么（§9.28.2b） ─────────

/**
 * 在 MVU 的变量结构里找一个集合对象的结构（MagVarUpdate@571f5d6：{ type:'object', properties, extensible }、
 * { type:'array', elementType, extensible }、{ type:'string'|'number'|'boolean'|'any' }，每个属性带 required）。
 * 对象不在变量里（已经存档移出）时，用同一集合里任意一个对象的结构代替。找不到返回 null。
 * 变量结构不是对象（比如卡用 MVU 的「随便写」标记，schema 是一段文字「没有用别管这个」）就当这张卡没有变量结构，返回 null，不去解析文字。
 */
export function schemaFor(schema, config, collection, key) {
  const col = colOf(config, collection);
  if (!col || !isObj(schema)) return null;
  let cur = schema;
  for (const seg of splitPath(col.path)) {
    if (!isObj(cur) || cur.type !== 'object' || !isObj(cur.properties) || !isObj(cur.properties[seg])) return null;
    cur = cur.properties[seg];
  }
  if (!isObj(cur) || cur.type !== 'object' || !isObj(cur.properties)) return null;
  if (isObj(cur.properties[key])) return cur.properties[key];
  return Object.values(cur.properties).find(isObj) || null;
}

const sub = (schema, k) => (isObj(schema) && schema.type === 'object' && isObj(schema.properties) && isObj(schema.properties[k]) ? schema.properties[k] : null);
const elem = schema => (isObj(schema) && schema.type === 'array' && isObj(schema.elementType) ? schema.elementType : null);
const p2s = p => (p.length ? p.join('.') : '（整条）');
const KIND_LABEL = { string: '文字', number: '数字', boolean: '是／否', array: '列表', object: '对象', null: '空' };
const isEmpty = v => v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length) || (isObj(v) && !Object.keys(v).length);

/** 一组值共同的类型；不一样或没有时返回 '' */
const commonKind = values => {
  const kinds = new Set(values.map(kindOf).filter(k => k !== 'null'));
  return kinds.size === 1 ? [...kinds][0] : '';
};

/**
 * 核对改过的图鉴内容（§9.28.2b）。只出问题清单，不改东西。
 * - error：字段名、集合规定的字段（第一层）不能加删；类型不能变（数字不能填文字……）；卡的变量结构标了不能扩展的数组、对象不能加东西，必需的键不能删。
 * - warn：模板里的字段留空（mode 'template' 时；能存，但生成时少了参考）。
 * 数组、对象类型的字段里面可以加、删项：新加的项要和同一层原有的项同一类型；卡没有变量结构可查时默认可以加。
 * @param original  原来的内容（类型、字段以它为准）
 * @param edited    改过的内容
 * @param schema    这个对象在 MVU 变量结构里的那一段（schemaFor 给的），没有就是 null
 * @returns {{ path: string, level: 'error'|'warn', message: string }[]}
 */
export function checkDexEdit({ original, edited, schema = null, mode = 'named' }) {
  const issues = [];
  const err = (p, m) => issues.push({ path: p2s(p), level: 'error', message: m });
  const warn = (p, m) => issues.push({ path: p2s(p), level: 'warn', message: m });
  if (!isObj(edited)) { err([], '内容必须是一个对象（一组字段）'); return issues; }
  if (!isObj(original)) return issues;

  const walk = (o, e, s, path) => {
    const ko = kindOf(o);
    const ke = kindOf(e);
    if (ke === 'number' && !Number.isFinite(e)) { err(path, '数字不对（不是有限的数）'); return; }
    if (ko === 'null') return; // 原来是空的：填什么都行
    if (ke === 'null') { if (mode === 'template' && path.length) warn(path, '留空了：生成时少了这一项参考，建议填一个典型值'); return; }
    if (ko !== ke) { err(path, `类型不能改：原来是${KIND_LABEL[ko]}，现在是${KIND_LABEL[ke]}`); return; }
    if (mode === 'template' && path.length && isEmpty(e)) warn(path, '留空了：生成时少了这一项参考，建议填一个典型值');
    if (ko === 'object') {
      const top = path.length === 0;
      const canAdd = !(isObj(s) && s.type === 'object' && s.extensible === false);
      const siblings = commonKind(Object.values(o));
      for (const k of Object.keys(o)) {
        if (k in e) continue;
        if (top) err([...path, k], '少了这个字段：集合规定的字段不能删');
        else if (isObj(sub(s, k)) && sub(s, k).required === true) err([...path, k], '这是卡的变量结构里必需的键，不能删');
      }
      for (const k of Object.keys(e)) {
        if (k in o) { walk(o[k], e[k], sub(s, k), [...path, k]); continue; }
        if (top) { err([...path, k], '多了这个字段：集合规定的字段不能加'); continue; }
        if (!canAdd) { err([...path, k], '卡的变量结构标了这里不能扩展，不能加新的键'); continue; }
        if (siblings && kindOf(e[k]) !== siblings) err([...path, k], `新加的项要和同一层原有的项同一类型（${KIND_LABEL[siblings]}）`);
      }
      return;
    }
    if (ko === 'array') {
      const fixed = isObj(s) && s.type === 'array' && s.extensible === false;
      if (fixed && e.length !== o.length) err(path, '卡的变量结构标了这个列表不能扩展，不能加、删项');
      const want = commonKind(o) || (elem(s) && ['string', 'number', 'boolean', 'array', 'object'].includes(elem(s).type) ? elem(s).type : '');
      e.forEach((x, i) => {
        if (i < o.length) walk(o[i], x, elem(s), [...path, String(i)]);
        else if (want && kindOf(x) !== want) err([...path, String(i)], `新加的项要和原有的项同一类型（${KIND_LABEL[want]}）`);
      });
    }
  };
  walk(original, edited, schema, []);
  return issues;
}

const errorsOf = issues => issues.filter(i => i.level === 'error');

/** 玩家改具名（这段聊天的）：核对通过就存成现在的内容（存档不动，原样有备份，§9.28.2b）。不限次数。 */
export function editNamed({ store, config, collection, key, data, schema = null }) {
  const now = getNamed(store, config, collection, key);
  if (!now) return { ok: false, issues: [{ path: '（整条）', level: 'error', message: '这个对象没有具名图鉴' }] };
  const issues = checkDexEdit({ original: now.data, edited: data, schema });
  if (errorsOf(issues).length) return { ok: false, issues };
  setNamedData(store.named[collection][key], store.objects && store.objects[collection] && store.objects[collection][key], data);
  return { ok: true, issues };
}

/** 玩家改「这张卡通用」的具名（按名字认）。第一次改时把改之前的样子备份成原样（旧版已经改过、没留原样的就备份不了） */
export function editCardNamed({ card, collection, name, data, schema = null }) {
  const e = card && card.named && card.named[collection] && card.named[collection][name];
  if (!isObj(e)) return { ok: false, issues: [{ path: '（整条）', level: 'error', message: '这张卡的图鉴里没有这个对象' }] };
  const issues = checkDexEdit({ original: e.data, edited: data, schema });
  if (errorsOf(issues).length) return { ok: false, issues };
  if (!isObj(e.original) && !e.edited) e.original = clone(e.data);
  e.data = clone(data);
  e.edited = isObj(e.original) ? changedFields(e.data, e.original).length > 0 : true;
  return { ok: true, issues };
}

// ───────── 模板化（§9.28.2a） ─────────

/**
 * 手动模板化的草稿：选中的一条或几条具名（同一个集合），拿第一条的内容当草稿，其余的并排给玩家对照。
 * 填写建议先空着，每个第一层字段一栏。
 * @param items [{ collection, key }]
 * @returns {{ ok: boolean, reason?: string, draft?: { name, collection, data, hints, keywords, from }, others?: object[] }}
 */
export function templatizeDraft({ store, config, items, name = '' }) {
  const list = (Array.isArray(items) ? items : []).map(it => (isObj(it) ? getNamed(store, config, it.collection, it.key) : null));
  if (!list.length || list.some(x => !x)) return { ok: false, reason: '选中的对象里有没有具名图鉴的' };
  const collection = list[0].collection;
  if (list.some(x => x.collection !== collection)) return { ok: false, reason: '一起模板化的对象要在同一个集合里（字段一样）' };
  const data = clone(list[0].data);
  return {
    ok: true,
    draft: { name, collection, data, hints: Object.fromEntries(Object.keys(data).map(k => [k, ''])), keywords: [], from: list.map(x => x.key) },
    others: list.slice(1).map(x => ({ key: x.key, name: x.name, data: x.data })),
  };
}

/**
 * 核对一份模板草稿：字段、类型按 9.28.2b（以参考内容 original 为准）；留空、没有填写建议只提醒（warn），不拦着。
 * @param original  拿来比的内容（模板化时是第一条具名；改已有模板时是它原来的 data）
 */
export function checkTemplate({ draft, original, schema = null }) {
  const issues = [];
  if (!isObj(draft)) return [{ path: '（整条）', level: 'error', message: '草稿不是一个对象' }];
  if (typeof draft.name !== 'string' || !draft.name.trim()) issues.push({ path: '名字', level: 'error', message: '模板要有名字（如「守卫」）' });
  issues.push(...checkDexEdit({ original, edited: draft.data, schema, mode: 'template' }));
  const hints = isObj(draft.hints) ? draft.hints : {};
  if (isObj(draft.data)) for (const k of Object.keys(draft.data)) {
    if (typeof hints[k] !== 'string' || !hints[k].trim()) issues.push({ path: k, level: 'warn', message: '没有填写建议：建议写上这个字段怎么写、有没有格式约束、取值范围' });
  }
  return issues;
}

/**
 * 保存模板（新建或改已有的）。核对有 error 就不存；warn 照存。
 * 存到哪：scope 'card' 存进 card.templates，否则存进这段聊天的 store.dex。
 * 新建时，draft.from 里那几个具名（这段聊天的）的「参考模板」写成新模板的编号；具名本身不改。
 * @returns {{ ok: boolean, id?: string, issues: object[] }}
 */
export function saveTemplate({ store, config, card, draft, original, schema = null, id = '', scope = 'chat', source = 'manual' }) {
  const issues = checkTemplate({ draft, original: original !== undefined ? original : (draft && draft.data), schema });
  if (errorsOf(issues).length) return { ok: false, issues };
  const bag = scope === 'card' ? repairCardDex(card).templates : store.dex;
  const tid = id || nextTemplateId({ store, config, card });
  const old = isObj(bag[tid]) ? bag[tid] : null;
  bag[tid] = {
    name: draft.name.trim(),
    keywords: Array.isArray(draft.keywords) ? draft.keywords.filter(k => typeof k === 'string' && k) : [],
    collection: typeof draft.collection === 'string' ? draft.collection : '',
    data: clone(draft.data),
    hints: Object.fromEntries(Object.entries(isObj(draft.hints) ? draft.hints : {}).filter(([, v]) => typeof v === 'string')),
    source: old && old.source ? old.source : source,
    from: Array.isArray(draft.from) ? draft.from.slice() : (old && old.from) || [],
  };
  if (!old && Array.isArray(draft.from)) {
    const metas = store.named && store.named[draft.collection];
    for (const k of draft.from) if (metas && isObj(metas[k])) metas[k].template = tid;
  }
  return { ok: true, id: tid, issues };
}

// ───────── 放进提示词（§9.28.3） ─────────

/** 粗估 token：中日韩文字一个字算一个，其余大约四个字符一个 */
export function estimateTokens(text) {
  const s = String(text || '');
  const cjk = (s.match(/[　-鿿가-힯豈-﫿＀-￯]/g) || []).length;
  return cjk + Math.ceil((s.length - cjk) / 4);
}

const refsOf = v => (typeof v === 'string' ? v.split(/[,，、\s]+/).map(s => s.trim()).filter(Boolean) : textsOf(v));

/**
 * 挑这一轮要放进提示词的图鉴：
 * - 具名：最近几条消息（text）提到了「这张卡通用」里的具名（名字、别名），而这段聊天里还没有同名的对象（变量里、存档里都没有）。
 *   这段聊天里已经有了，就照旧用存档的最新状态（<存档资料>），不放具名。
 * - 模板：跟着地点、情报这类带「常见对象」栏（commonField）的对象带出来：这个对象是当前所在（dex.herePaths 指向它），
 *   或者在 text 里被提到；它那一栏写的模板编号或模板名字，都放进去。
 * 只限条数（dex.limit，具名、模板各算各的），排不上的记总数，不截断内容。
 * @returns {{ named: object[], templates: object[], namedTotal: number, templatesTotal: number }}
 */
export function pickDex({ store, config, card, variables, text }) {
  const out = { named: [], templates: [], namedTotal: 0, templatesTotal: 0 };
  if (!config || !config.dex || !config.dex.enabled || config.dex.limit === 0) return out;
  const raw = String(text || '');
  const hit = raw ? makeMatcher(raw, config) : () => false;
  const min = config.recall.minNameLength;
  const say = w => typeof w === 'string' && w.length >= min && hit(w);
  const vars = isObj(variables) ? variables : {};
  const templatesAll = allTemplates({ store, config, card });

  // 具名：只看「这张卡通用」的
  if (card && isObj(card.named)) {
    const named = [];
    for (const [colId, bag] of Object.entries(card.named)) {
      const col = colOf(config, colId);
      if (!col || !isObj(bag)) continue;
      const here = new Set();
      const items = getPath(vars, col.path);
      if (isObj(items)) for (const [k, it] of Object.entries(items)) { here.add(nameOf(col, it, k)); aliasesOf(col, it).forEach(a => here.add(a)); }
      for (const e of Object.values((store && store.objects && store.objects[colId]) || {})) if (isObj(e)) { if (e.name) here.add(e.name); (e.aliases || []).forEach(a => here.add(a)); }
      for (const e of Object.values(bag)) {
        if (!isObj(e) || here.has(e.name)) continue;
        const words = [e.name, ...(Array.isArray(e.aliases) ? e.aliases : [])];
        const matched = words.filter(say).sort((a, b) => b.length - a.length)[0];
        if (matched) named.push({ collection: colId, name: e.name, data: e.data, template: e.template || '', templateName: (e.template && templatesAll[e.template] && templatesAll[e.template].name) || '', changed: cardNamedChanges(e).changed, matched });
      }
    }
    named.sort((a, b) => b.matched.length - a.matched.length);
    out.namedTotal = named.length;
    out.named = named.slice(0, config.dex.limit);
  }

  // 模板：跟着带「常见对象」栏的对象带出来
  const templates = templatesAll;
  const byName = new Map();
  for (const [id, t] of Object.entries(templates)) if (!byName.has(t.name)) byName.set(t.name, id);
  const wanted = [];
  const want = id => { if (id && templates[id] && !wanted.includes(id)) wanted.push(id); };
  const hereRefs = new Set(config.dex.herePaths.flatMap(p => textsOf(getPath(vars, p))));
  for (const col of config.collections) {
    if (!col.commonField) continue;
    const pool = [];
    const items = getPath(vars, col.path);
    if (isObj(items)) for (const [k, it] of Object.entries(items)) pool.push([k, it]);
    for (const [k, e] of Object.entries((store && store.objects && store.objects[col.id]) || {})) {
      if (isObj(items) && k in items) continue;
      const now = latestOf(e);
      if (now) pool.push([k, now.data]);
    }
    for (const [k, it] of pool) {
      if (!isObj(it)) continue;
      const nm = nameOf(col, it, k);
      const relevant = hereRefs.has(k) || hereRefs.has(nm) || say(nm) || hit(k) || aliasesOf(col, it).some(say);
      if (!relevant) continue;
      for (const ref of refsOf(it[col.commonField])) want(templates[ref] ? ref : byName.get(ref));
    }
  }
  out.templatesTotal = wanted.length;
  out.templates = wanted.slice(0, config.dex.limit).map(id => ({ id, ...templates[id] }));
  return out;
}

/**
 * 额外模型那次请求：在这轮回复的文字里找模板的名字、关键词（§9.28.3 模板的第二个时机）。
 * 是在正文里找字，会误中（「守卫森严」里的「守卫」），只当参考，后果是多放一条模板。比中的词长的排前面。
 */
export function templatesInText({ store, config, card, text }) {
  const out = { templates: [], templatesTotal: 0 };
  if (!config || !config.dex || !config.dex.enabled || config.dex.limit === 0 || !text) return out;
  const hit = makeMatcher(String(text), config);
  const min = config.recall.minNameLength;
  const found = [];
  for (const [id, t] of Object.entries(allTemplates({ store, config, card }))) {
    const m = [t.name, ...t.keywords].filter(w => typeof w === 'string' && w.length >= min && hit(w)).sort((a, b) => b.length - a.length)[0];
    if (m) found.push({ id, ...t, matched: m });
  }
  found.sort((a, b) => b.matched.length - a.matched.length);
  out.templatesTotal = found.length;
  out.templates = found.slice(0, config.dex.limit).map(({ matched, ...t }) => t);
  return out;
}

/** 具名后面的「｜参考模板：守卫（dex00001）」：有名字写名字带编号，查不到名字只写编号 */
function templateLabel(n, templates) {
  if (!n.template) return '';
  const name = n.templateName || (isObj(templates) && isObj(templates[n.template]) && templates[n.template].name) || '';
  return `｜参考模板：${name ? `${name}（${n.template}）` : n.template}`;
}

/** 具名内容前面的说明：「第一次登场时」，玩家改过的字段写出来（「第一次登场时（玩家改过：好感、描述）」） */
function firstLabel(n) {
  return Array.isArray(n.changed) && n.changed.length ? `第一次登场时（玩家改过：${n.changed.join('、')}）` : '第一次登场时';
}

/** 插件放进提示词的 <图鉴> 段的开头一句（换掉、找它时靠这一句认） */
export const DEX_HEAD = '下面是插件整理的图鉴资料';

/**
 * 排成放进提示词的 <图鉴> 段。没有东西返回空字符串。
 * @returns {{ text: string, tokens: number, over: boolean }}  over = 估算超过 dex.warnTokens（只提醒，不截断）
 */
export function formatDex(picked, config) {
  const p = isObj(picked) ? picked : {};
  const named = Array.isArray(p.named) ? p.named : [];
  const templates = Array.isArray(p.templates) ? p.templates : [];
  if (!named.length && !templates.length) return { text: '', tokens: 0, over: false };
  const lines = [`<图鉴>`, `${DEX_HEAD}。模板是一类对象的通用参考：写这一类新对象时，照着典型值和填写建议写，名字这类个人的内容自己起；具名是某个对象第一次登场时的样子。图鉴只是参考，变量照常用更新指令写。`];
  for (const t of templates) {
    lines.push(`【模板】${t.name}（${t.id}）${t.collection ? `｜集合：${t.collection}` : ''}`);
    lines.push(`典型值：${JSON.stringify(stripPrivate(t.data || {}))}`);
    const hints = Object.entries(t.hints || {}).filter(([, v]) => typeof v === 'string' && v.trim());
    if (hints.length) { lines.push('填写建议：'); for (const [k, v] of hints) lines.push(`- ${k}：${v}`); }
  }
  if ((p.templatesTotal || 0) > templates.length) lines.push(`（模板还有 ${p.templatesTotal - templates.length} 个没放，共 ${p.templatesTotal} 个）`);
  // 具名里「只写不读」的字段不放（第 11 条）；模板的典型值照放，那是给模型照着写新对象的
  const colOf = id => ((config && Array.isArray(config.collections)) ? config.collections : []).find(c => c.id === id || c.path === id) || null;
  for (const n of named) lines.push(`【具名】${visibleNames(colOf(n.collection),n.key,n.name).name || '未公开'}｜集合：${n.collection}${templateLabel(n)}｜${firstLabel(n)}：${JSON.stringify(compactEmpty(stripHidden(colOf(n.collection), n.data || {}, n.key)))}`);
  if ((p.namedTotal || 0) > named.length) lines.push(`（具名还有 ${p.namedTotal - named.length} 个没放，共 ${p.namedTotal} 个）`);
  lines.push('</图鉴>');
  const text = lines.join('\n');
  const tokens = estimateTokens(text);
  return { text, tokens, over: !!(config && config.dex && tokens > config.dex.warnTokens) };
}

// ───────── 导出成世界书条目 ─────────

/**
 * 把模板、具名排成角色卡内嵌世界书（character_book）的条目，外壳再用 shell/cardio.mjs 的 toWorldEntry 转成独立世界书的。
 * 关键词 = 名字 + 关键词／别名；绿灯（按关键词触发），不常驻。
 * @param templates  { id: 模板 }；named = [{ collection, name, aliases, data, template }]
 */
export function exportWorldEntries({ templates = {}, named = [] } = {}) {
  const out = [];
  let order = 100;
  for (const [id, t] of Object.entries(isObj(templates) ? templates : {})) {
    if (!isObj(t) || !t.name) continue;
    const hints = Object.entries(t.hints || {}).filter(([, v]) => typeof v === 'string' && v.trim()).map(([k, v]) => `- ${k}：${v}`);
    out.push({
      keys: Array.from(new Set([t.name, ...(t.keywords || [])])), comment: `图鉴·模板：${t.name}（${id}）`,
      content: [`【模板】${t.name}`, `典型值：${JSON.stringify(t.data || {})}`, ...(hints.length ? ['填写建议：', ...hints] : [])].join('\n'),
      enabled: true, constant: false, selective: false, insertion_order: order++, extensions: {},
    });
  }
  for (const n of Array.isArray(named) ? named : []) {
    if (!isObj(n) || !n.name) continue;
    out.push({
      keys: Array.from(new Set([n.name, ...(n.aliases || [])])), comment: `图鉴·具名：${n.name}`,
      content: `【具名】${n.name}${templateLabel(n, templates)}｜${firstLabel(n)}：${JSON.stringify(n.data || {})}`,
      enabled: true, constant: false, selective: false, insertion_order: order++, extensions: {},
    });
  }
  return out;
}

// ───────── 卡作者预置的模板：备份、镜像、还原（§9.28.12 第 3 条，驾驶员 12-11 定） ─────────
// 装插件（复制副本）时，把卡里预置的模板完整备份一份，编号前缀 backup（dex00001 → backup00001），存在副本卡的安装记录里，只读。
// 玩家改预置的模板时，改的是「这张卡通用」里编号相同的镜像（allTemplates 先用镜像）；还原 = 用备份的内容盖回镜像。
// 镜像在第一次改的时候才建：没改过时镜像和预置的一模一样，用预置的那份就行。
// 老副本没有备份时，拿卡里那份配置（config.dex.templates）当备份来源（那份本来就没人动过）。

const BACKUP_ID = /^backup(\d{5})$/;

/** 装插件时用：适配配置里预置的模板 → 备份（编号换成 backup 前缀，of 记原来的编号）。没有预置模板返回空对象 */
export function presetBackup(adapterConfig) {
  const src = isObj(adapterConfig) && isObj(adapterConfig.dex) && isObj(adapterConfig.dex.templates) ? adapterConfig.dex.templates : {};
  const out = {};
  for (const [id, t] of Object.entries(src)) {
    const m = DEX_ID.exec(id);
    if (!m || !isObj(t)) continue;
    out[`backup${m[1]}`] = { ...clone(t), of: id };
  }
  return out;
}

/** 预置模板 id 的原样：先找备份（of 等于它的），没有备份就用卡里配置的那份；都没有返回 null */
export function presetOriginal({ backup, config, id }) {
  if (isObj(backup)) {
    for (const [bid, t] of Object.entries(backup)) if (BACKUP_ID.test(bid) && isObj(t) && t.of === id) { const { of: _of, ...rest } = clone(t); return rest; }
  }
  const t = config && config.dex && isObj(config.dex.templates) ? config.dex.templates[id] : null;
  return isObj(t) ? clone(t) : null;
}

/** 这个模板是不是卡作者预置的（有备份或卡里配置写了它） */
export function isPresetTemplate({ backup, config, id }) {
  return presetOriginal({ backup, config, id }) !== null;
}

/** 这张卡通用里有没有改过的镜像（和预置的原样不一样） */
export function presetChanged({ backup, config, card, id }) {
  const orig = presetOriginal({ backup, config, id });
  const mirror = card && isObj(card.templates) ? card.templates[id] : null;
  if (!orig || !isObj(mirror)) return false;
  const pick = t => JSON.stringify([t.name, t.keywords || [], t.collection || '', t.data || {}, t.hints || {}]);
  return pick(orig) !== pick(mirror);
}

/**
 * 卡作者预置的模板改过哪几处（镜像和备份机械比对）：name、keywords 是否不一样；fields = 典型值或填写建议不一样的第一层字段。
 * 不是预置的、或没有镜像（没改过）返回 null。
 */
export function presetChanges({ backup, config, card, id }) {
  const orig = presetOriginal({ backup, config, id });
  const mirror = card && isObj(card.templates) ? card.templates[id] : null;
  if (!orig || !isObj(mirror)) return null;
  const hintsDiff = Object.keys(isObj(mirror.data) ? mirror.data : {}).filter(k => JSON.stringify((mirror.hints || {})[k] || '') !== JSON.stringify((orig.hints || {})[k] || ''));
  return {
    name: mirror.name !== orig.name,
    keywords: JSON.stringify(mirror.keywords || []) !== JSON.stringify(orig.keywords || []),
    fields: Array.from(new Set([...changedFields(mirror.data, orig.data), ...hintsDiff])),
  };
}

/** 还原：用备份（或卡里配置）的内容盖回这张卡通用里的镜像。@returns {{ ok, reason? }} */
export function restorePresetTemplate({ backup, config, card, id }) {
  const orig = presetOriginal({ backup, config, id });
  if (!orig) return { ok: false, reason: '这个模板不是卡作者预置的，没有可以还原的原样' };
  repairCardDex(card).templates[id] = { ...orig, source: 'preset', from: Array.isArray(orig.from) ? orig.from : [] };
  return { ok: true };
}

/**
 * 具名改参考的模板（重选或清空）。scope 'chat'：这段聊天的（按编号 key）；'card'：这张卡通用的（按名字 key）。
 * template 是模板编号，'' = 不参考模板。@returns {{ ok, reason?, cardChanged? }}
 */
export function setNamedTemplate({ store, card, scope, collection, key, template }) {
  const id = typeof template === 'string' ? template : '';
  if (scope === 'card') {
    const e = card && card.named && card.named[collection] && card.named[collection][key];
    if (!isObj(e)) return { ok: false, reason: '这张卡的图鉴里没有这个对象' };
    e.template = id;
    return { ok: true, cardChanged: true };
  }
  const meta = store && store.named && store.named[collection] && store.named[collection][key];
  if (!isObj(meta)) return { ok: false, reason: '这个对象没有具名图鉴' };
  meta.template = id;
  return { ok: true };
}

/**
 * 具名和它参考的模板比：第一层字段里值不一样的（模板没有这个字段的也算），给图鉴页面标出来。
 * 模板里这一项空着（空文字、空列表、空对象、没有值）不算：那是模板没给参考值，不是不一样（驾驶员 12-12 定）。
 */
export function diffFromTemplate(data, templateData) {
  if (!isObj(data) || !isObj(templateData)) return [];
  const blank = v => v === null || (typeof v === 'string' && !v.trim()) || (Array.isArray(v) && !v.length) || (isObj(v) && !Object.keys(v).length);
  return Object.keys(data).filter(k => !(k in templateData && blank(templateData[k])) && JSON.stringify(data[k]) !== JSON.stringify(templateData[k]));
}

