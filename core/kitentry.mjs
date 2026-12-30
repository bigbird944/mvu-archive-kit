// MVU 变量库管理插件 · 作者参数写在世界书条目里（第 22d 条，规格书 §9.29）
// 卡作者在卡绑定的世界书里写名称带 `[mvu_kit]`（全角 `［mvu_kit］` 也认）的条目，内容是 YAML：
//   顶层的键 = 变量里的版块名（必须和变量结构完全一样，中文就写中文、英文就写英文）；插件自己的设置放在 `插件设置:` 下。
//   参数名是插件定的中文名（下面的表），这里换成现在的适配配置（英文键）交给 normalizeConfig 检查。
// 可以只写一条，也可以拆成几条；同一个版块（或 插件设置 下同一项）出现在两条里算冲突，这几条都不用。
// 纯逻辑：YAML 怎么解析由外壳传进来（酒馆自带 SillyTavern.libs.yaml），这里只解析、不执行任何东西。

import { normalizeConfig, getPath, splitPath } from './core.mjs';

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
const clone = v => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

/** 条目名称里的标记：半角、全角方括号都认 */
export const KIT_MARK = /[[［]mvu_kit[\]］]/;
/** 插件自己的设置放在这个键下 */
export const PLUGIN_KEY = '插件设置';

export function isKitEntry(comment) {
  return typeof comment === 'string' && KIT_MARK.test(comment) && !/[[［]mvu_(?:plot|update)[\]］]/i.test(comment);
}

// 是／否：YAML 的 true/false，也认「是」「否」
const BOOL = v => (v === true || v === '是' ? true : v === false || v === '否' ? false : undefined);
const choice = map => v => (typeof v === 'string' && v in map ? map[v] : undefined);

/** 版块下面的参数：中文名 → [适配配置里的键, 值怎么换（不写就原样）] */
const SECTION_KEYS = {
  显示名: ['label'],
  名称字段: ['nameField'],
  建档必填字段: ['requiredFields'],
  必须整档新建: ['requireRoot', 'bool'],
  名称唯一: ['uniqueName', 'bool'],
  公开名号字段: ['aliasField'],
  归属字段: ['ownerField'],
  引用字段: ['referenceFields'],
  普通文字字段: ['textFields'],
  字段规则: ['fieldRules', 'fieldRules'],
  字段类型: ['fieldTypes', 'fieldTypes'],
  字段权限: ['fieldPermissions', 'fieldPermissions'],
  活跃字段: ['presence.field'],
  离场值: ['presence.absentValues'],
  离场例外字段: ['presence.exceptField'],
  离场例外值: ['presence.exceptValues'],
  编号前缀: ['uidPrefix'],
  按字段换前缀: ['uidPrefixBy', 'prefixBy'],
  简要字段: ['briefFields'],
  向量字段: ['vectorFields'],
  向量范围: ['vectorScope', {全部:'all', 归档:'archive', 关闭:'off'}],
  只写不读字段: ['hiddenFields'],
  留桩字段: ['stubFields'],
  缓冲层数: ['keepRounds'],
  只留最新: ['keepLatest'],
  投递口: ['inbox', 'bool'],
  按键名触发: ['matchKey', 'bool'],
  建具名图鉴: ['dexNamed', 'bool'],
  图鉴比对字段: ['dexMatch'],
  常见对象字段: ['commonField'],
  按需: ['onDemand', 'bool'],
  同名看归属: ['dupByOwner', 'bool'],
};

/** 插件设置下面的几组：中文名 → { 配置里放在哪（'' = 顶层）, 项: { 中文名: [键, 值怎么换] } } */
const PLUGIN_GROUPS = {
  玩家对象: { at:'player', keys:{ 集合:['collection'], 编号:['key'] } },
  只读镜像: { at:'', keys:{ 视图:['views'] } },
  读取: { at: 'recall', keys: {
    完整: ['full'], 简要: ['brief'], 锚点: ['anchor'], 完整层数: ['depthFull'], 简要层数: ['depthBrief'],
    归属字段: ['ownerField'], 提醒token: ['warnTokens'], 最短名字: ['minNameLength'],
    方式: ['mode', { 放存档内容: 'full', 只放名称和编号: 'index', 不放: 'off' }], 扫描层数: ['scanDepth'], 区分大小写: ['caseSensitive', 'bool'],
  } },
  记事: { at: 'notes', keys: {
    位置: ['path'], 摘要栏: ['summary'], 总结栏: ['digest'], 大总结栏: ['event'], 未了结栏: ['open'], 经历栏: ['experience'],
    事件集合: ['eventCollections'], 收尾条件: ['closures'], 经历字段: ['changes'],
    跳过最近: ['skipRecent'], 再放摘要: ['showSummaries'], 合并条数: ['mergeAt'], 合并材料上限: ['mergeMax'],
    固定总结: ['showDigests'], 固定大总结: ['showEvents'], 调出摘要: ['recallSummaries'], 调出总结: ['recallDigests'],
    未了结提醒: ['openWarn'], 大总结重试: ['eventAsk'], 大总结材料: ['eventMaterials'],
  } },
  隐藏楼层: { at: 'hide', keys: { 打开: ['enabled', 'bool'], 保留层数: ['keep'], 保留开场白: ['keepGreeting', 'bool'] } },
  按需: { at: 'onDemand', keys: {
    常留路径: ['keepPaths'], 常留归属: ['keepOwner'], 当前地点路径: ['herePath'], 所在地字段: ['locationField'], 调回条数: ['limit'], 提醒条数: ['remind'],
  } },
  自动补写: { at: 'repair', keys: { 打开: ['enabled', 'bool'], 思维链标签: ['thinkTags'] } },
  图鉴: { at: 'dex', keys: {
    打开: ['enabled', 'bool'], 存在哪: ['scope', { 随聊天: 'chat', 这张卡通用: 'card' }], 条数: ['limit'], 提醒token: ['warnTokens'],
    当前所在路径: ['herePaths'], 模板: ['templates', 'templates'],
  } },
  存档: { at: '', keys: {
    存底间隔: ['checkpointEvery'], 备份间隔: ['backupInterval'], 备份份数: ['backupKeep'],
    迟到读回: ['lateRestore', { 只补插件移出的: 'absent', 被删除的也补: 'all', 关闭: 'off' }],
    每轮全量存: ['mirror', 'bool'], 移出时机: ['sweep', { 离场满层数: 'rounds', 玩家发消息时: 'user' }],
    原卡摘要: ['summary.mode', { 停用原卡的: 'replace-original', 停用本插件的: 'keep-original', 融合: 'merge' }],
    补足字段: ['fillFields', 'bool'],
    字段规则: ['fieldRules', 'fieldRules'],
    字段类型: ['fieldTypes', 'fieldTypes'],
    字段权限: ['fieldPermissions', 'fieldPermissions'],
  } },
};
const TEMPLATE_KEYS = { 名字: 'name', 关键词: 'keywords', 版块: 'collection', 典型值: 'data', 填写建议: 'hints' };

const setPath = (obj, path, value) => {
  const segs = path.split('.');
  let cur = obj;
  for (const s of segs.slice(0, -1)) { if (!isObj(cur[s])) cur[s] = {}; cur = cur[s]; }
  cur[segs[segs.length - 1]] = value;
};

/**
 * 读 [mvu_kit] 条目，换成适配配置。
 * @param entries   [{ comment, content, disable }]（世界书条目；卡里的 character_book 条目外壳先换成这个样子）
 * @param parse     YAML 解析函数（文字 → 值）
 * @param variables 此刻的变量（stat_data），用来提示「变量里没有这个版块」；不给就不查
 * @returns {{ found: number, names: string[], config: object|null, errors: string[], warnings: string[], hash: string }}
 *   found = 认出的条目数；config 有错时是 null；hash 用来比对条目变没变（名称、内容、开关）
 */
export function parseKitEntries({ entries, parse, variables = null }) {
  const out = { found: 0, names: [], config: null, errors: [], warnings: [], hash: '' };
  const list = (Array.isArray(entries) ? entries : []).filter(e => isObj(e) && isKitEntry(e.comment));
  out.found = list.length;
  out.names = list.map(e => e.comment);
  out.hash = list.length ? JSON.stringify(list.map(e => [e.comment, String(e.content ?? ''), !!e.disable])) : '';
  if (!list.length) return out;
  if (typeof parse !== 'function') { out.errors.push('没有 YAML 解析器，读不了 [mvu_kit] 条目'); return out; }

  const sections = new Map(); // 版块名 → { from: 条目名, value }
  const groups = new Map();   // 插件设置下的组名 → { from, value }
  for (const e of list) {
    const at = `条目「${e.comment}」`;
    if (!e.disable) out.warnings.push(`${at}开着，会发给模型；建议在世界书里关上（插件照样读得到）`);
    let doc;
    try { doc = parse(String(e.content ?? '')); } catch (err) {
      out.errors.push(`${at}的内容不是正确的 YAML：${err && err.message ? err.message.split('\n')[0] : err}`);
      continue;
    }
    if (doc === null || doc === undefined || doc === '') { out.warnings.push(`${at}是空的，没有读到东西`); continue; }
    if (!isObj(doc)) { out.errors.push(`${at}的内容最外层要是「键: 值」的写法（版块名、插件设置），现在是${Array.isArray(doc) ? '列表' : '一段文字'}`); continue; }
    for (const [k, v] of Object.entries(doc)) {
      if (k === PLUGIN_KEY) {
        if (!isObj(v)) { out.errors.push(`${at}的「${PLUGIN_KEY}」下面要写「组名: 设置」`); continue; }
        for (const [g, gv] of Object.entries(v)) {
          if (groups.has(g)) { out.errors.push(`「${PLUGIN_KEY}.${g}」在条目「${groups.get(g).from}」和「${e.comment}」里都写了，不知道用哪个`); continue; }
          groups.set(g, { from: e.comment, value: gv });
        }
        continue;
      }
      if (sections.has(k)) { out.errors.push(`版块「${k}」在条目「${sections.get(k).from}」和「${e.comment}」里都写了，不知道用哪个`); continue; }
      sections.set(k, { from: e.comment, value: v });
    }
  }

  // 版块：编号（集合 id）用路径最后一段（「记事.总结」→「总结」，和现在的预设一样，旧存档接得上）；最后一段撞了就用整个路径
  const paths = [...sections.keys()];
  const last = p => { const s = splitPath(p); return s[s.length - 1] || p; };
  const idOf = p => (paths.filter(x => last(x) === last(p)).length > 1 ? p : last(p));
  const collections = [];
  for (const [path, { from, value }] of sections) {
    const at = `条目「${from}」的版块「${path}」`;
    if (value !== null && !isObj(value)) { out.errors.push(`${at}下面要写「参数: 值」`); continue; }
    const col = { id: idOf(path), path };
    for (const [k, v] of Object.entries(value || {})) {
      const rule = SECTION_KEYS[k];
      if (!rule) { out.errors.push(`${at}里的「${k}」不是认得的参数（可以写：${Object.keys(SECTION_KEYS).join('、')}）`); continue; }
      const [key, how] = rule;
      if (how === 'bool') { const b = BOOL(v); if (b === undefined) out.errors.push(`${at}的「${k}」要写 true／false（或 是／否）`); else col[key] = b; }
      else if (isObj(how)) {
        const code = choice(how)(v);
        if (typeof code !== 'string') out.errors.push(`${at}的「${k}」只能写：${Object.keys(how).join('／')}`);
        else col[key] = code;
      } else if (how === 'prefixBy') {
        if (!isObj(v) || typeof v.字段 !== 'string' || !isObj(v.对照)) out.errors.push(`${at}的「${k}」要写成 { 字段: 字段名, 对照: { 字段值: 前缀 } }`);
        else col.uidPrefixBy = { field: v.字段, map: clone(v.对照) };
      } else setPath(col, key, clone(v));
    }
    if (isObj(variables) && getPath(variables, path) === undefined) out.warnings.push(`版块「${path}」在现在的变量里找不到（版块名要和变量结构完全一样；还没开始聊天、变量是空的时也会这样）`);
    collections.push(col);
  }
  const colIdByPath = new Map(collections.map(c => [c.path, c.id]));

  const raw = { name: '', collections };
  for (const [g, { from, value }] of groups) {
    const meta = PLUGIN_GROUPS[g];
    const at = `条目「${from}」的「${PLUGIN_KEY}.${g}」`;
    if (!meta) { out.errors.push(`「${PLUGIN_KEY}」下面的「${g}」不是认得的组（可以写：${Object.keys(PLUGIN_GROUPS).join('、')}）`); continue; }
    if (!isObj(value)) { out.errors.push(`${at}下面要写「项: 值」`); continue; }
    const target = meta.at ? (isObj(raw[meta.at]) ? raw[meta.at] : (raw[meta.at] = {})) : raw;
    for (const [k, v] of Object.entries(value)) {
      const rule = meta.keys[k];
      if (!rule) { out.errors.push(`${at}里的「${k}」不是认得的项（可以写：${Object.keys(meta.keys).join('、')}）`); continue; }
      const [key, how] = rule;
      if (how === 'bool') { const b = BOOL(v); if (b === undefined) out.errors.push(`${at}的「${k}」要写 true／false（或 是／否）`); else setPath(target, key, b); }
      else if (isObj(how)) { const c = choice(how)(v); if (c === undefined) out.errors.push(`${at}的「${k}」只能写：${Object.keys(how).join('／')}`); else setPath(target, key, c); }
      else if (how === 'templates') {
        if (!isObj(v)) { out.errors.push(`${at}的「模板」要写成「dex00001: { 名字, 关键词, 版块, 典型值, 填写建议 }」`); continue; }
        const ts = {};
        for (const [id, t] of Object.entries(v)) {
          if (!isObj(t)) { out.errors.push(`${at}的模板「${id}」要写成「名字: …」这样的几项`); continue; }
          const tt = {};
          for (const [tk, tv] of Object.entries(t)) {
            const en = TEMPLATE_KEYS[tk];
            if (!en) { out.errors.push(`${at}的模板「${id}」里的「${tk}」不是认得的项（可以写：${Object.keys(TEMPLATE_KEYS).join('、')}）`); continue; }
            tt[en] = en === 'collection' && typeof tv === 'string' && colIdByPath.has(tv) ? colIdByPath.get(tv) : clone(tv);
          }
          ts[id] = tt;
        }
        setPath(target, key, ts);
      } else setPath(target, key, clone(v));
    }
  }
  // 兼容分开写的字段类型 / 字段权限。它们最后合并为 fieldRules，
  // 这样运行时只需要一套校验入口。
  const normalizeRuleText = value => {
    if (!isObj(value)) return value;
    const outRules = {};
    for (const [path, raw] of Object.entries(value)) {
      if (!isObj(raw)) { outRules[path] = raw; continue; }
      const r = clone(raw);
      for (const [zh, en] of [['类型','type'], ['引用','reference'], ['键引用','referenceKeys'], ['可写','writable'], ['可读','readable'], ['权限','permission']]) {
        if (Object.hasOwn(r, zh) && !Object.hasOwn(r, en)) r[en] = r[zh];
        delete r[zh];
      }
      if (r.permission !== undefined) {
        const p = r.permission;
        if (['只读', 'readonly', 'read-only'].includes(p)) { r.writable = false; r.readable = true; }
        else if (['只写', 'writeonly', 'write-only'].includes(p)) { r.writable = true; r.readable = false; }
        else if (['读写', '可写', 'readwrite', 'read-write'].includes(p)) { r.writable = true; r.readable = true; }
        delete r.permission;
      }
      outRules[path] = r;
    }
    return outRules;
  };
  const mergeRules = (target, types, permissions) => {
    const base = isObj(target) ? normalizeRuleText(target) : {};
    if (isObj(types)) for (const [path, type] of Object.entries(types)) base[path] = { ...(isObj(base[path]) ? base[path] : {}), type: clone(type) };
    if (isObj(permissions)) for (const [path, permission] of Object.entries(permissions)) base[path] = { ...(isObj(base[path]) ? base[path] : {}), permission: clone(permission) };
    return base;
  };
  for (const col of collections) {
    const rules = mergeRules(col.fieldRules, col.fieldTypes, col.fieldPermissions);
    if (Object.keys(rules).length) col.fieldRules = rules;
    else delete col.fieldRules;
  }
  const topRules = mergeRules(raw.fieldRules, raw.fieldTypes, raw.fieldPermissions);
  if (Object.keys(topRules).length) raw.fieldRules = topRules;
  else delete raw.fieldRules;
  delete raw.fieldTypes;
  delete raw.fieldPermissions;
  if (out.errors.length) return out;
  if (raw.player && colIdByPath.has(raw.player.collection)) raw.player.collection = colIdByPath.get(raw.player.collection);
  const checked = normalizeConfig(raw);
  if (checked.errors.length) { out.errors.push(...checked.errors.map(m => `检查没通过：${m}`)); return out; }
  out.config = raw;
  return out;
}

/**
 * 主世界书只要有适配标记就以它为准，包含关闭注入、内容为空或解析出错的条目。
 * 仅在整本缺少标记时尝试内嵌条目，不拼接两套配置。
 */
export async function kitEntriesOf(card, loadWorld) {
  const data = card?.data;
  const world = typeof data?.extensions?.world === 'string' ? data.extensions.world : '';
  let bound, fallback = '';
  if (world && typeof loadWorld === 'function') {
    let book;
    try { book = await loadWorld(world); } catch { fallback = 'world-read-failed'; }
    if (isObj(book?.entries)) {
      const entries = Object.values(book.entries).filter(isObj).map(e => ({ comment:e.comment, content:e.content, disable:!!e.disable }));
      bound = { source:'world', world, entries };
      if (entries.some(e => isKitEntry(e.comment))) return bound;
      fallback = 'world-kit-missing';
    } else if (!fallback) fallback = 'world-unavailable';
  }
  const cb = data?.character_book;
  if (Array.isArray(cb?.entries)) {
    const entries = cb.entries.filter(isObj).map(e => ({
      comment: typeof e.comment === 'string' && e.comment ? e.comment : e.name, content:e.content, disable:e.enabled === false,
    }));
    if (!bound || entries.some(e => isKitEntry(e.comment))) return { source:'card', world, entries, fallback };
  }
  return bound || { source:'none', world, entries:[], fallback };
}
