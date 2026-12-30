// MVU 变量库管理插件 · 核心（v0.3）
// 纯逻辑：不碰 SillyTavern、不碰网络、不调用模型。外壳负责监听事件、读写变量、保存仓库。
// 规格见 插件规格书.md。所有函数处理的 before / after / variables 都是 stat_data 本身。

import { collectExperiences } from './experience.mjs';
import { latestOf, stateAt, timelineOf, migrateEntry, recordNode, truncateEntry, remapEntry, same } from './history.mjs';
export { latestOf, stateAt, timelineOf } from './history.mjs';
import { normalizeRepair } from './repair.mjs';
import { checkViews } from './projection.mjs';

export const CORE_VERSION = '0.9.8';
export const PLAYER_ID = 'char00000';

// 新卡显式指定集合成员，未声明的卡继续识别独立主角。绝不按零号自动认领。
export function presetPlayer(stat, config, store) {
  if (config?.player) {
    const {collection,key} = config.player;
    const col = config.collections.find(c => c.id === collection);
    const data = col && getPath(stat,col.path)?.[key];
    if (!isObj(data) || stat?.主角?.编号 === key || config.collections.some(c => c.id !== collection &&
      (Object.hasOwn(getPath(stat,c.path) || {},key) || Object.hasOwn(store?.objects?.[c.id] || {},key)))) return null;
    return {...data,编号:key};
  }
  const player = stat?.主角;
  if (player?.编号 !== PLAYER_ID || !config?.collections?.some(c => c.id === '角色' && c.uid?.prefix === 'char')) return null;
  if (config.collections.some(c => Object.hasOwn(getPath(stat, c.path) || {}, PLAYER_ID)
    || Object.hasOwn(store?.objects?.[c.id] || {}, PLAYER_ID))) return null;
  return player;
}

export const DEFAULTS = Object.freeze({
  checkpointEvery: 20, // 存档轨迹：只记改动的节点攒满几个就存一份整份（重算时最多往后叠这么多步）
  keepRounds: 3,       // 离场后在变量里再保留几层才移出
  backupInterval: 20,  // 每隔几层做一次备份（按编号合并所有存档对象的最新一份）；0 表示关闭
  backupKeep: 3,       // 保留几份备份
  logKeep: 200,
  // 召回（第 22 条「三层读取」）：被提到的对象是第 1 层，顺着关联往外：前 depthFull 层给完整、再 depthBrief 层给简要、更远只给名称和编号；
  // full / brief / anchor = 每一档最多几个，多出来的只记总数（「等，共 M 个」），不按字数截断。limit 是旧写法，等于 full
  recall: Object.freeze({ limit: 5, full: 5, brief: 10, anchor: 20, depthFull: 2, depthBrief: 1, ownerField: '归属', warnTokens: 30000, minNameLength: 2, mode: 'full', scanDepth: 2, caseSensitive: false }),
  lateRestore: 'absent', // 迟到读回：'absent' 只补插件自己移出的对象 / 'all' 被删除的也补 / 'off' 关闭
  // 按需型进出变量（第 22b 条，§9.25.8）：集合标了 onDemand 才生效。keepPaths = 这些路径上写的编号一直留在变量里；
  // keepOwner = 归属写着它的也留着；herePath = 当前地点；locationField = 「位于哪个地点」的字段；
  // limit = 一轮最多调回几个；remind = 「存在提醒」最多几行（只限条数，多的写「等，共 M 个」）
  onDemand: Object.freeze({ keepPaths: Object.freeze(['当前场景.当前地点', '主角.归属', '当前场景.我方', '当前场景.敌方']), keepOwner: '主角', herePath: '当前场景.当前地点', locationField: '所在地', limit: 10, remind: 10 }),
});

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
const clone = v => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
/** dexMatch 默认在名称字段之外再看的字段（§9.28.3 比模板） */
export const DEX_MATCH_EXTRA = ['身份', '类型', '类别'];
const isNonNegInt = v => Number.isInteger(v) && v >= 0;
const UID_LIKE = /^[A-Za-z]{2,}[-_]?\d{3,}$/; // 形如 char00057 的编号，扫描时总是可以按编号命中
export { UID_LIKE };

/**
 * 卡作者可以给插件补充「全面向」没有收录的字段。规则只描述写入边界，
 * 不会覆盖内置字段表的只读保护。值可以是类型字符串，也可以是
 * { type, reference, writable, readable }。
 */
function normalizeFieldRules(value, label, errors) {
  if (value === undefined || value === null) return {};
  if (!isObj(value)) { errors.push(`${label} 应为 { 字段路径: 类型或规则 }`); return {}; }
  const out = {};
  for (const [path, raw] of Object.entries(value)) {
    if (!path || typeof path !== 'string') { errors.push(`${label} 里的字段路径不能为空`); continue; }
    let rule = raw;
    if (typeof raw === 'string' || Array.isArray(raw)) rule = { type: clone(raw) };
    else if (isObj(raw)) rule = clone(raw);
    else { errors.push(`${label}.${path} 应写类型或规则对象`); continue; }
    if (rule.permission !== undefined) {
      if (['只读', 'readonly', 'read-only'].includes(rule.permission)) { rule.writable = false; rule.readable = true; }
      else if (['只写', 'writeonly', 'write-only'].includes(rule.permission)) { rule.writable = true; rule.readable = false; }
      else if (['读写', '可写', 'readwrite', 'read-write'].includes(rule.permission)) { rule.writable = true; rule.readable = true; }
      delete rule.permission;
    }
    if (rule.type === undefined && rule.writable === undefined && rule.readable === undefined && rule.reference === undefined && rule.referenceKeys === undefined) {
      errors.push(`${label}.${path} 缺少 type（字段类型）`); continue;
    }
    if (rule.type !== undefined && typeof rule.type !== 'string' && !Array.isArray(rule.type) && !isObj(rule.type)) {
      errors.push(`${label}.${path}.type 应为 string、数组或对象`); continue;
    }
    for (const key of ['reference', 'referenceKeys', 'writable', 'readable']) {
      if (rule[key] !== undefined && typeof rule[key] !== 'boolean') errors.push(`${label}.${path}.${key} 应为 true 或 false`);
    }
    out[path] = rule;
  }
  return out;
}
const mergeFieldRuleSources = (base, types, permissions) => {
  const out = isObj(base) ? clone(base) : {};
  if (isObj(types)) for (const [path, type] of Object.entries(types)) out[path] = { ...(isObj(out[path]) ? out[path] : {}), type: clone(type) };
  if (isObj(permissions)) for (const [path, permission] of Object.entries(permissions)) out[path] = { ...(isObj(out[path]) ? out[path] : {}), permission: clone(permission) };
  return out;
};

/**
 * 去掉 `$` 开头的字段（一层层往下都去）：MVU 卡常用 `$meta` 这类字段放给脚本看的东西，模型不用看（驾驶员 12-11 定，第 22 条）。
 * 返回新的一份，不改原来的
 */
export function stripPrivate(v) {
  if (Array.isArray(v)) return v.map(stripPrivate);
  if (!isObj(v)) return v;
  const out = {};
  for (const [k, x] of Object.entries(v)) if (!k.startsWith('$')) out[k] = stripPrivate(x);
  return out;
}
/** 备份里放摘要的那一栏的名字（摘要没有对象编号，按楼层编号 id 合并） */
export const SUMMARY_BACKUP_KEY = '记事·摘要';

/** 把 source 里有、target 里缺的字段补进 target（逐层）；target 已有的值不动。返回是否补过东西。 */
function fillMissing(target, source) {
  if (!isObj(target) || !isObj(source)) return false;
  let changed = false;
  for (const [k, v] of Object.entries(source)) {
    if (!(k in target)) { target[k] = clone(v); changed = true; }
    else if (isObj(target[k]) && isObj(v) && fillMissing(target[k], v)) changed = true;
  }
  return changed;
}

/**
 * 路径拆段：接受 `a.b.c`、`/a/b/c`，以及 MVU 交出来的方括号写法 `["a"]["b"]`、`a["b"][0]`。
 * 整条路径外面包着的引号会先去掉（MVU 在「指令解析完成」时还没去）。方括号里的键可以含点和斜杠。
 */
export function splitPath(path) {
  if (Array.isArray(path)) return path.map(String);
  const raw = String(path ?? '').trim().replace(/^[\\"'`]+(?=[^\]])/, '').replace(/(?<!\])[\\"'`]+$/, '');
  if (!raw.includes('[')) return raw.split(/[./]/).filter(Boolean);
  const out = [];
  const re = /\[\s*"((?:\\.|[^"\\])*)"\s*\]|\[\s*'((?:\\.|[^'\\])*)'\s*\]|\[\s*([^\]"']*?)\s*\]|([^./[\]]+)/g;
  let m;
  while ((m = re.exec(raw))) {
    if (m[1] !== undefined) { try { out.push(JSON.parse(`"${m[1]}"`)); } catch { out.push(m[1]); } }
    else if (m[2] !== undefined) out.push(m[2].replace(/\\(.)/g, '$1'));
    else if (m[3] !== undefined) { if (m[3]) out.push(m[3]); }
    else if (m[4]) out.push(m[4]);
  }
  return out;
}

export function getPath(root, path) {
  let cur = root;
  for (const seg of splitPath(path)) {
    if (cur === null || typeof cur !== 'object') return undefined;
    cur = cur[seg];
  }
  return cur;
}

function ensurePath(root, path) {
  let cur = root;
  for (const seg of splitPath(path)) {
    if (!isObj(cur[seg])) cur[seg] = {};
    cur = cur[seg];
  }
  return cur;
}

/**
 * 检查并补全适配配置。
 * @returns {{ config: object|null, errors: string[] }}
 */
export function normalizeConfig(raw) {
  const errors = [];
  if (!isObj(raw)) return { config: null, errors: ['适配配置必须是一个对象'] };
  const cols = Array.isArray(raw.collections) ? raw.collections : null;
  if (!cols) errors.push('缺少 collections（对象集合列表）；没有对象集合时请写空数组 []');

  const num = (v, def, label) => {
    if (v === undefined) return def;
    if (!isNonNegInt(v)) { errors.push(`${label} 应为非负整数`); return def; }
    return v;
  };
  const str = (v, label, required) => {
    if (v === undefined || v === null || v === '') {
      if (required) errors.push(`${label} 不能为空`);
      return '';
    }
    if (typeof v !== 'string') { errors.push(`${label} 应为文字`); return ''; }
    return v;
  };

  const seenIds = new Set();
  const seenPaths = [];
  const topFieldRules = normalizeFieldRules(mergeFieldRuleSources(raw.fieldRules, raw.fieldTypes, raw.fieldPermissions), 'fieldRules', errors);
  const collections = (cols || []).map((c, i) => {
    const at = `collections[${i}]`;
    if (!isObj(c)) { errors.push(`${at} 必须是对象`); return null; }
    const path = str(c.path, `${at}.path`, true);
    const id = str(c.id, `${at}.id`, false) || path;
    if (id) {
      if (seenIds.has(id)) errors.push(`${at}.id「${id}」重复`);
      seenIds.add(id);
    }
    const segs = splitPath(path);
    for (const other of seenPaths) {
      const n = Math.min(other.length, segs.length);
      if (n && other.slice(0, n).join('.') === segs.slice(0, n).join('.')) {
        errors.push(`${at}.path「${path}」与另一个集合的路径互相包含`);
      }
    }
    seenPaths.push(segs);

    let presence = null;
    if (c.presence !== undefined && c.presence !== null) {
      if (!isObj(c.presence)) errors.push(`${at}.presence 必须是对象`);
      else {
        const field = str(c.presence.field, `${at}.presence.field`, true);
        const absentValues = c.presence.absentValues === undefined ? [false] : c.presence.absentValues;
        if (!Array.isArray(absentValues) || !absentValues.length) errors.push(`${at}.presence.absentValues 应为非空数组`);
        else presence = { field, absentValues: clone(absentValues) };
        // 离场例外（12-13 轮回空间第 7 条）：另一个字段取这些值时不算离场（「不在场，但是队友」照样留在变量里）
        if (presence && c.presence.exceptField !== undefined && c.presence.exceptField !== null && c.presence.exceptField !== '') {
          const ef = str(c.presence.exceptField, `${at}.presence.exceptField`, true);
          const ev = c.presence.exceptValues === undefined ? [true] : c.presence.exceptValues;
          if (!Array.isArray(ev) || !ev.length) errors.push(`${at}.presence.exceptValues 应为非空数组`);
          else if (ef === field) errors.push(`${at}.presence.exceptField 不能和离场字段是同一个`);
          else { presence.exceptField = ef; presence.exceptValues = clone(ev); }
        }
      }
    }
    let recallFields = null;
    if (c.recallFields !== undefined && c.recallFields !== null) {
      if (!Array.isArray(c.recallFields) || c.recallFields.some(f => typeof f !== 'string')) {
        errors.push(`${at}.recallFields 应为字段名数组`);
      } else recallFields = c.recallFields.slice();
    }
    // 简要字段（第 22 条）：给「简要」这一档带哪几个字段。不写就用旧的 recallFields；都没写按字段命名约定找（身份、类型、现状……）
    let briefFields = recallFields;
    if (c.vectorFields !== undefined && (!Array.isArray(c.vectorFields) ||
        c.vectorFields.some(f => typeof f !== 'string' || !f.trim() || f.startsWith('$'))))
      errors.push(`${at}.vectorFields 应为可见字段名数组`);
    if (c.vectorScope !== undefined && !['all','archive','off'].includes(c.vectorScope))
      errors.push(`${at}.vectorScope 应为 all、archive 或 off`);
    if (c.briefFields !== undefined && c.briefFields !== null) {
      if (!Array.isArray(c.briefFields) || c.briefFields.some(f => typeof f !== 'string' || !f)) errors.push(`${at}.briefFields 应为字段名数组`);
      else briefFields = c.briefFields.slice();
    }
    // 只写不读（第 11 条，§9.25.4）：模型照常写、插件照常存档读回，只是不放进 <存档资料>、具名图鉴、读取口
    let hiddenFields = [];
    if (c.hiddenFields !== undefined && c.hiddenFields !== null) {
      if (!Array.isArray(c.hiddenFields) || c.hiddenFields.some(f => typeof f !== 'string' || !f)) errors.push(`${at}.hiddenFields 应为字段名数组`);
      else hiddenFields = Array.from(new Set(c.hiddenFields));
    }
    // 引用字段 / 普通文字字段（第 18 条）：声明后由 uid.mjs 只在引用字段里裁剪无效编号。
    // 旧配置没有这两项时仍按通用字段名规则兼容，避免把普通文字误当编号。
    const fieldList = (value, label) => {
      if (value === undefined || value === null) return [];
      if (!Array.isArray(value) || value.some(f => typeof f !== 'string' || !f)) {
        errors.push(`${label} 应为字段名数组`);
        return [];
      }
      return Array.from(new Set(value));
    };
    const referenceFields = fieldList(c.referenceFields ?? c.refFields, `${at}.referenceFields`);
    const textFields = fieldList(c.textFields, `${at}.textFields`);
    const requiredFields = fieldList(c.requiredFields, `${at}.requiredFields`);
    if (requiredFields.some(k => !k.trim() || k !== k.trim() || /[.\/\[\]]/.test(k)))
      errors.push(`${at}.requiredFields 应列出对象的直接字段名`);
    for (const key of ['requireRoot','uniqueName']) if (c[key] !== undefined && typeof c[key] !== 'boolean')
      errors.push(`${at}.${key} 应为 true 或 false`);
    const fieldRules = normalizeFieldRules(mergeFieldRuleSources(c.fieldRules ?? c.fields, c.fieldTypes, c.fieldPermissions), `${at}.fieldRules`, errors);
    for (const [field, rule] of Object.entries(fieldRules)) {
      if (rule.readable === false && !hiddenFields.includes(field)) hiddenFields.push(field);
    }
    // 卡级路径包含集合路径及对象键，保留精确到单个对象的限制。
    const base = splitPath(path);
    const readLocks = Object.entries(topFieldRules).flatMap(([pattern,rule]) => {
      const parts = splitPath(pattern);
      if (rule.readable !== false || !base.every((x,i) => parts[i] === '*' || parts[i] === x)) return [];
      return [{key:parts[base.length] || '*', field:parts.slice(base.length+1).join('.') || '*'}];
    });
    let aliasFields = [];
    if (Array.isArray(c.aliasField)) {
      if (c.aliasField.some(f => typeof f !== 'string')) errors.push(`${at}.aliasField 应为字段名或字段名数组`);
      else aliasFields = c.aliasField.filter(Boolean);
    } else { const one = str(c.aliasField, `${at}.aliasField`, false); if (one) aliasFields = [one]; }
    // 自动编号：键是编号的集合写 uidPrefix（如 "char"）；同一个集合里放多种对象、要按某个字段换前缀时再写 uidPrefixBy
    let uidRule = null;
    if (c.uidPrefix !== undefined || c.uidPrefixBy !== undefined) {
      const prefix = str(c.uidPrefix, `${at}.uidPrefix`, true);
      if (prefix && !/^[A-Za-z]{2,8}$/.test(prefix)) errors.push(`${at}.uidPrefix 只能是 2～8 个英文字母`);
      let by = null;
      if (c.uidPrefixBy !== undefined && c.uidPrefixBy !== null) {
        const b = c.uidPrefixBy;
        if (!isObj(b) || typeof b.field !== 'string' || !b.field || !isObj(b.map)) errors.push(`${at}.uidPrefixBy 应为 { field: 字段名, map: { 字段值: 前缀 } }`);
        else if (Object.values(b.map).some(v => typeof v !== 'string' || !/^[A-Za-z]{2,8}$/.test(v))) errors.push(`${at}.uidPrefixBy.map 里的前缀只能是 2～8 个英文字母`);
        else by = { field: b.field, map: clone(b.map) };
      }
      uidRule = { prefix, by };
    }
    let stubFields = null;
    if (c.stubFields !== undefined && c.stubFields !== null) {
      if (!Array.isArray(c.stubFields) || c.stubFields.some(f => typeof f !== 'string' || !f)) errors.push(`${at}.stubFields 应为字段名数组`);
      else if (!presence) errors.push(`${at}.stubFields 需要同时设置 presence（没有离场判断就不会移出）`);
      else stubFields = Array.from(new Set([presence.field, ...c.stubFields]));
    }
    // 图鉴（规格书 §9.28）：dexNamed = 这个集合的对象第一次出现时建具名图鉴（默认：有自动编号或「按键名触发」〔名字当键，原生卡、UP 卡〕、不是投递口的集合；12-13 实机原生卡、UP 卡图鉴一直是空的，加了后一种）；
    // dexMatch = 拿哪几个字段去和模板的名字比（默认名称字段 + 身份、类型、类别，对象里没有的字段不管）；commonField = 「常见对象」栏（地点、情报这类，填模板编号或名字）
    const nameField = str(c.nameField, `${at}.nameField`, false);
    let dexMatch = Array.from(new Set([...(nameField ? [nameField] : []), ...DEX_MATCH_EXTRA]));
    if (c.dexMatch !== undefined && c.dexMatch !== null) {
      if (!Array.isArray(c.dexMatch) || c.dexMatch.some(f => typeof f !== 'string' || !f)) errors.push(`${at}.dexMatch 应为字段名数组`);
      else dexMatch = c.dexMatch.slice();
    }
    if (c.dexNamed !== undefined && typeof c.dexNamed !== 'boolean') errors.push(`${at}.dexNamed 应为 true 或 false`);
    // 按需型（第 22b 条）：用到的那一轮才在变量里，平时在存档；靠名字认，所以要有名称字段；不和「活跃」「投递口」一起用
    if (c.onDemand !== undefined && typeof c.onDemand !== 'boolean') errors.push(`${at}.onDemand 应为 true 或 false`);
    if (c.onDemand === true) {
      if (!nameField) errors.push(`${at}.onDemand 需要同时设置 nameField（按名字认出被提到的对象）`);
      if (presence) errors.push(`${at}.onDemand 不能和 presence 一起用（按需型不靠离场移出）`);
      if (c.inbox === true) errors.push(`${at}.onDemand 不能和 inbox 一起用`);
    }
    // 同名检查（第 22c 条）：同一个集合里名字一样还要归属一样才算撞上（地点：每家客栈都有「后院」）
    if (c.dupByOwner !== undefined && typeof c.dupByOwner !== 'boolean') errors.push(`${at}.dupByOwner 应为 true 或 false`);
    return {
      id, path, label: str(c.label, `${at}.label`, false) || id,
      dexNamed: typeof c.dexNamed === 'boolean' ? c.dexNamed : ((!!uidRule || c.matchKey === true) && c.inbox !== true),
      dexMatch,
      commonField: str(c.commonField, `${at}.commonField`, false),
      nameField,
      aliasField: aliasFields[0] || '',
      aliasFields,
      stubFields,
      ownerField: str(c.ownerField, `${at}.ownerField`, false),
      presence,
      keepRounds: num(c.keepRounds, DEFAULTS.keepRounds, `${at}.keepRounds`),
      // 投递口：写进来的对象存档后立刻移出变量，不在变量里停留（记事的 总结、大总结 用）
      inbox: c.inbox === true,
      // 只留最新的几个：超出的（排在最前面的、最早建的）存档后移出。0 = 不限。给「总结」这类只增不减的集合用
      keepLatest: num(c.keepLatest, 0, `${at}.keepLatest`),
      matchKey: c.matchKey === true,
      onDemand: c.onDemand === true,
      dupByOwner: c.dupByOwner === true,
      recallFields,
      briefFields,
      ...(Array.isArray(c.vectorFields) ? {vectorFields:[...new Set(c.vectorFields)]} : {}),
      ...(c.vectorScope ? {vectorScope:c.vectorScope} : {}),
      hiddenFields,
      ...(readLocks.length ? { readLocks } : {}),
      referenceFields,
      textFields,
      ...(requiredFields.length ? { requiredFields } : {}),
      ...(c.requireRoot ? { requireRoot:true } : {}),
      ...(c.uniqueName ? { uniqueName:true } : {}),
      ...(Object.keys(fieldRules).length ? { fieldRules } : {}),
      uid: uidRule,
    };
  }).filter(Boolean);

  const r = isObj(raw.recall) ? raw.recall : {};
  checkViews(raw.views,collections,errors);
  let player;
  if (raw.player !== undefined) {
    const p = raw.player;
    const col = isObj(p) && collections.find(c => c.id === p.collection);
    if (!col?.uid?.prefix || col.inbox || col.onDemand || col.uid.by ||
        typeof p.key !== 'string' || !p.key.startsWith(col.uid.prefix) ||
        !/^\d{5,}$/.test(p.key.slice(col.uid.prefix.length))) {
      errors.push('玩家对象需指定固定编号前缀的普通集合和匹配的编号，不支持投递口、按需或多前缀集合');
    } else player = {collection:col.id,key:p.key};
  }
  const pick = (v, allowed, def, label) => {
    if (v === undefined) return def;
    if (!allowed.includes(v)) { errors.push(`${label} 只能是 ${allowed.map(x => x || '（空）').join(' / ')}`); return def; }
    return v;
  };
  const sm = isObj(raw.summary) ? raw.summary : {};
  const recallLimit = num(r.limit, DEFAULTS.recall.limit, 'recall.limit');
  const config = {
    version: 1,
    name: typeof raw.name === 'string' ? raw.name : '',
    collections,
    ...(player ? {player} : {}),
    ...(Object.keys(topFieldRules).length ? { fieldRules: topFieldRules } : {}),
    // 旧配置里的 snapshotKeep（每个对象留几份快照）已作废：存档改成完整的轨迹，不再按份数删（规格书 §9.20）。写了也不报错
    checkpointEvery: Math.max(1, num(raw.checkpointEvery, DEFAULTS.checkpointEvery, 'checkpointEvery')),
    backupInterval: num(raw.backupInterval, DEFAULTS.backupInterval, 'backupInterval'),
    backupKeep: Math.max(1, num(raw.backupKeep, DEFAULTS.backupKeep, 'backupKeep')),
    // 旧配置里的 maxChars（每个对象最多几个字）已作废：只按条数限制，不截断内容（第 22 条）。写了也不报错
    recall: {
      limit: recallLimit,
      full: num(r.full, recallLimit, 'recall.full'),
      brief: num(r.brief, DEFAULTS.recall.brief, 'recall.brief'),
      anchor: num(r.anchor, DEFAULTS.recall.anchor, 'recall.anchor'),
      depthFull: Math.max(1, num(r.depthFull, DEFAULTS.recall.depthFull, 'recall.depthFull')),
      depthBrief: num(r.depthBrief, DEFAULTS.recall.depthBrief, 'recall.depthBrief'),
      ownerField: str(r.ownerField, 'recall.ownerField', false) || DEFAULTS.recall.ownerField,
      warnTokens: num(r.warnTokens, DEFAULTS.recall.warnTokens, 'recall.warnTokens'),
      minNameLength: Math.max(1, num(r.minNameLength, DEFAULTS.recall.minNameLength, 'recall.minNameLength')),
      mode: pick(r.mode, ['full', 'index', 'off'], DEFAULTS.recall.mode, 'recall.mode'),
      scanDepth: Math.max(1, num(r.scanDepth, DEFAULTS.recall.scanDepth, 'recall.scanDepth')),
      caseSensitive: r.caseSensitive === true,
    },
    lateRestore: pick(raw.lateRestore, ['absent', 'all', 'off'], DEFAULTS.lateRestore, 'lateRestore'),
    // 原卡自带摘要/总结时怎么办：'' 未决定 / replace-original 停用原卡的 / keep-original 停用本插件的 / merge 两边并用
    summary: { mode: pick(sm.mode, ['', 'replace-original', 'keep-original', 'merge'], '', 'summary.mode') },
    fillFields: raw.fillFields === true, // 是否按参考规范的粒度给原卡变量补字段（默认不补）
    // 每轮全量存档：变量里的每个对象，一出现就整份存下，有变化就换成最新的。关掉后只在被删除、移出时才存（旧做法）
    mirror: raw.mirror !== false,
    ...(isObj(raw.views) ? {views:clone(raw.views)} : {}),
    // 什么时候把离场的对象移出变量：rounds = 离场满 keepRounds 层；user = 用户发出消息时（keepRounds 是再缓冲几轮，0 = 不缓冲）
    sweep: pick(raw.sweep, ['rounds', 'user'], 'rounds', 'sweep'),
    notes: normalizeNotes(raw.notes, errors),
    hide: normalizeHide(raw.hide, errors),
    // 变量更新块写坏了自动补写（§9.24 第一条）：默认关；thinkTags = 用户另加的思维链标签
    repair: normalizeRepair(raw.repair, errors),
    dex: normalizeDex(raw.dex, errors, collections),
    onDemand: normalizeOnDemand(raw.onDemand, errors),
  };
  const nc = config.notes;
  if (nc && raw.notes.experience === false) {
    config.collections = collections.filter(c=>!(c.inbox && c.path===[nc.path,'经历'].filter(Boolean).join('.')));
  }
  if (nc && raw.notes.experience != null && raw.notes.experience !== false) {
    const id = raw.notes.experience;
    const col = collections.find(c => c.id === id);
    if (!col?.inbox || !col.uid?.prefix || col.path !== [nc.path,id].filter(Boolean).join('.') ||
        [nc.open,nc.digest,nc.summary,nc.event].includes(id) ||
        collections.some(c => c !== col && [c.uid?.prefix,...Object.values(c.uid?.by?.map || {})].includes(col.uid.prefix))) {
      errors.push('notes.experience 需要独立的同名投递口和未占用的编号前缀');
    } else nc.experience = id;
  }
  if (nc) for (const option of ['closures','changes','eventCollections']) {
    const rules = raw.notes[option];
    if (rules == null) continue;
    if (!Array.isArray(rules) || !rules.every(r => {
      const id = option === 'eventCollections' ? r : r?.collection;
      return collections.some(c => !c.inbox && c.id === id) && (option === 'eventCollections' ||
        (typeof r.field === 'string' && r.field.trim() && (option !== 'closures' || Object.hasOwn(r,'value'))));
    })) errors.push('无效的记事配置 notes.' + option);
    else nc[option] = clone(rules);
  }
  return { config: errors.length ? null : config, errors };
}

/** 按需型进出变量的设置（第 22b 条）；没有集合标 onDemand 时这些设置不起作用 */
function normalizeOnDemand(raw, errors) {
  const D = DEFAULTS.onDemand;
  if (raw !== undefined && raw !== null && !isObj(raw)) { errors.push('onDemand 必须是对象'); return { ...D, keepPaths: D.keepPaths.slice() }; }
  const o = isObj(raw) ? raw : {};
  const text = (v, def, label) => {
    if (v === undefined) return def;
    if (typeof v !== 'string') { errors.push(`${label} 应为文字`); return def; }
    return v;
  };
  const count = (v, def, label) => {
    if (v === undefined) return def;
    if (!isNonNegInt(v)) { errors.push(`${label} 应为非负整数`); return def; }
    return v;
  };
  let keepPaths = D.keepPaths.slice();
  if (o.keepPaths !== undefined) {
    if (!Array.isArray(o.keepPaths) || o.keepPaths.some(p => typeof p !== 'string' || !p)) errors.push('onDemand.keepPaths 应为路径数组');
    else keepPaths = o.keepPaths.slice();
  }
  return {
    keepPaths,
    keepOwner: text(o.keepOwner, D.keepOwner, 'onDemand.keepOwner'),
    herePath: text(o.herePath, D.herePath, 'onDemand.herePath'),
    locationField: text(o.locationField, D.locationField, 'onDemand.locationField'),
    limit: count(o.limit, D.limit, 'onDemand.limit'),
    remind: count(o.remind, D.remind, 'onDemand.remind'),
  };
}

/** 图鉴（规格书 §9.28）的默认值 */
export const DEX_DEFAULTS = Object.freeze({
  scope: 'chat',      // 新建的具名、模板存在哪：chat = 随聊天（默认）；card = 这张卡通用（存进扩展设置）
  limit: 5,           // 一次最多放几条具名、几条模板（各算各的）；只限条数，不截断内容
  warnTokens: 30000,  // 图鉴这一段估算超过这么多 token 只提醒
});
const DEX_ID = /^dex\d{5}$/;
function normalizeDex(raw, errors, collections) {
  if (raw !== undefined && raw !== null && !isObj(raw)) errors.push('dex 必须是对象');
  const d = isObj(raw) ? raw : {};
  const pick = (v, allowed, def, label) => {
    if (v === undefined) return def;
    if (!allowed.includes(v)) { errors.push(`${label} 只能是 ${allowed.join(' / ')}`); return def; }
    return v;
  };
  const num = (v, def, label) => {
    if (v === undefined) return def;
    if (!isNonNegInt(v)) { errors.push(`${label} 应为非负整数`); return def; }
    return v;
  };
  let herePaths = [];
  if (d.herePaths !== undefined) {
    if (!Array.isArray(d.herePaths) || d.herePaths.some(p => typeof p !== 'string' || !p)) errors.push('dex.herePaths 应为变量路径数组');
    else herePaths = d.herePaths.slice();
  }
  // 卡作者预置的模板：{ dex00001: { name, keywords[], collection, data, hints } }
  const templates = {};
  if (d.templates !== undefined) {
    if (!isObj(d.templates)) errors.push('dex.templates 必须是对象（编号 → 模板）');
    else {
      const ids = new Set(collections.map(c => c.id));
      for (const [id, t] of Object.entries(d.templates)) {
        const at = `dex.templates.${id}`;
        if (!DEX_ID.test(id)) { errors.push(`${at}：模板编号要写成 dex 加 5 位数字（如 dex00001）`); continue; }
        if (!isObj(t) || typeof t.name !== 'string' || !t.name) { errors.push(`${at} 要有 name（模板名字）`); continue; }
        if (t.collection !== undefined && !ids.has(t.collection)) errors.push(`${at}.collection「${t.collection}」不是已有的集合`);
        if (t.data !== undefined && !isObj(t.data)) errors.push(`${at}.data 应为对象`);
        if (t.hints !== undefined && (!isObj(t.hints) || Object.values(t.hints).some(v => typeof v !== 'string'))) errors.push(`${at}.hints 应为 { 字段名: 填写建议 }`);
        if (t.keywords !== undefined && (!Array.isArray(t.keywords) || t.keywords.some(k => typeof k !== 'string'))) errors.push(`${at}.keywords 应为文字数组`);
        templates[id] = {
          name: t.name, keywords: Array.isArray(t.keywords) ? t.keywords.filter(Boolean) : [],
          collection: typeof t.collection === 'string' ? t.collection : '',
          data: isObj(t.data) ? clone(t.data) : {}, hints: isObj(t.hints) ? clone(t.hints) : {}, source: 'preset',
        };
      }
    }
  }
  return {
    enabled: d.enabled !== false,
    scope: pick(d.scope, ['chat', 'card'], DEX_DEFAULTS.scope, 'dex.scope'),
    limit: num(d.limit, DEX_DEFAULTS.limit, 'dex.limit'),
    warnTokens: Math.max(1, num(d.warnTokens, DEX_DEFAULTS.warnTokens, 'dex.warnTokens')),
    herePaths,
    templates,
  };
}

/** 隐藏楼层（规格书 §9.21）：生成时只把最近 keep 层聊天记录发给模型；keepGreeting = 开场白（第 0 层）一直发。不改聊天文件 */
export const HIDE_DEFAULTS = Object.freeze({ enabled: false, keep: 10, keepGreeting: false });
function normalizeHide(raw, errors) {
  const h = isObj(raw) ? raw : {};
  if (raw !== undefined && raw !== null && !isObj(raw)) errors.push('hide 必须是对象');
  let keep = HIDE_DEFAULTS.keep;
  if (h.keep !== undefined) {
    if (!isNonNegInt(h.keep) || h.keep < 1) errors.push('hide.keep 应为正整数（至少发送 1 层）');
    else keep = h.keep;
  }
  return { enabled: h.enabled === true, keep, keepGreeting: h.keepGreeting === true };
}

/**
 * 隐藏楼层要留下哪几条。floors[i] 是第 i 条消息的楼层号（认不出时为 -1），旧的在前。
 * 留最后 keep 条；keepGreeting 时第 0 层另外留着（不占名额）。没开就全留。
 * @returns {number[]} 要留下的下标（从小到大）
 */
export function hideKeep(floors, hide) {
  const all = floors.map((_, i) => i);
  if (!hide || !hide.enabled || floors.length <= hide.keep) return all;
  const from = floors.length - hide.keep;
  return all.filter(i => i >= from || (hide.keepGreeting && floors[i] === 0));
}

/** 记事（摘要、总结、大总结、未了结）的默认数量；都可以在适配配置的 notes 里改 */
export const NOTE_DEFAULTS = Object.freeze({
  path: '记事',        // 记事放在变量的哪里
  summary: '摘要', digest: '总结', event: '大总结', open: '未了结', // 四栏各自的键名；digest、event 同时是对应集合的 id
  skipRecent: 10,      // 最近几条摘要不放进提示词（聊天记录里还看得到）
  showSummaries: 10,   // 再往前的摘要放几条
  mergeAt: 20,         // 没合并的摘要满几条时，要求模型合并成一条总结
  mergeMax: 30,        // 合并时最多给多少条摘要做材料（多出来的是已经合并过的，只当衔接）
  showDigests: 5,      // 固定放最新几条总结
  showEvents: 5,       // 固定放最新几条大总结（只放名称、关键对象、起因、结果、影响）
  recallSummaries: 20, // 提到旧对象、旧事时，最多调出几条相关的旧摘要（对象、大总结、总结各成一队轮流挑，见 core/notes.mjs）
  recallDigests: 10,   // 最多调出几条相关的旧总结（旧的大总结不限）
  openWarn: 12,        // 未了结超过几条时提醒模型清理
  eventAsk: 3,         // 未了结了结后，插件单独调用一次模型写大总结（§9.28.10）；失败（没回、回的不是 JSON）最多试几次；0 = 不单独写
  eventMaterials: 30,  // 给大总结的材料最多几条摘要（多出来的、已经合并进总结的，用总结代替）
});
function normalizeNotes(raw, errors) {
  if (raw === undefined || raw === null || raw === false) return null;
  if (!isObj(raw)) { errors.push('notes 必须是对象'); return null; }
  const out = {};
  for (const [k, def] of Object.entries(NOTE_DEFAULTS)) {
    const v = raw[k];
    if (v === undefined) out[k] = def;
    else if (typeof def === 'string') { if (typeof v === 'string' && (v || k === 'path')) out[k] = v; else { errors.push(`notes.${k} 应为非空文字`); out[k] = def; } } // path 可以空：记事字段在变量最外层（原生卡指定摘要字段，§9.32）
    else if (isNonNegInt(v)) out[k] = v;
    else { errors.push(`notes.${k} 应为非负整数`); out[k] = def; }
  }
  return out;
}

/**
 * 一份没有任何对象集合的空配置。第 0 档（不适配、只做整库备份）已取消（规格书 §9.20）：
 * 用它跑核心不会存任何东西，外壳在卡没有适配配置时也不启用自动存档。留着只为兼容旧调用。
 */
export function defaultConfig() {
  return normalizeConfig({ name: '未适配', collections: [] }).config;
}

/**
 * 新建空仓库。仓库是普通对象，由外壳负责保存（存聊天变量）。
 * objects{集合id}{键} = { name, aliases[], head, nodes[] }，轨迹的写法见 core/history.mjs。
 */
export function createStore() {
  return { version: 2, objects: {}, tracking: {}, backups: [], log: [], dex: {}, stubs: {}, seen: {} };
}

export function repairStore(store) {
  const s = isObj(store) ? store : {};
  if (!isObj(s.objects)) s.objects = {};
  if (s.version !== 2) { // 旧仓库（每个对象几份整份快照）→ 轨迹：每份快照变成一个整份节点，数据不丢
    for (const entries of Object.values(s.objects)) if (isObj(entries)) for (const entry of Object.values(entries)) migrateEntry(entry);
  }
  if (!isObj(s.tracking)) s.tracking = {};
  if (!Array.isArray(s.backups)) s.backups = [];
  if (!Array.isArray(s.log)) s.log = [];
  if (!isObj(s.dex)) s.dex = {}; // 这段聊天的模板图鉴：{ dex00001: { name, keywords[], collection, data, hints, source, from[] } }（规格书 §9.28）
  if (!isObj(s.named)) s.named = {}; // 具名图鉴的记录：{ 集合id: { 键: { floor, template, original, edited } } }；original 是原样的备份，edited 是玩家改过、刷新过的内容（core/dex.mjs）
  if (!isObj(s.namedStash)) s.namedStash = {}; // 回退时暂存玩家改过、刷新过的具名（多一个 name），同一层重新处理后同名对象再出现就接回去
  if (!isObj(s.stubs)) s.stubs = {}; // 留桩：{ 集合id: { 键: 留桩时的楼层 } }
  if (!isObj(s.seen)) s.seen = {};   // { 集合id: { 键: 第一次见到它的楼层 } }
  if (!isObj(s.floorSigs)) s.floorSigs = {}; // { 楼层: 那一层消息的标识 }：删了中间楼层时靠它认出删的是哪几层（reconcileFloors）
  if (!Array.isArray(s.gaps)) s.gaps = [];   // 删掉过的中间楼层：[{ floors, at, summaries }]
  s.version = 2;
  return s;
}

function addLog(store, floor, level, message) {
  store.log.push({ floor, level, message });
  if (store.log.length > DEFAULTS.logKeep) store.log.splice(0, store.log.length - DEFAULTS.logKeep);
}

/**
 * 回退：丢弃楼层号 ≥ floor 的全部记录。
 * 删楼、swipe、重新生成第 floor 层时调用；onUpdateEnded 开头也会自动调用。
 */
export function rollback(store, floor, config) {
  repairStore(store);
  // 具名：对象第一次出现的那一层被撤销，具名跟着没了。玩家改过、刷新过的内容不跟楼层走（12-12 起刷新也算玩家改的，不限次数；
  // 旧版「刷新一次」存的 refreshed 在撤销范围里就撤掉）。
  // 玩家改过、刷新过的具名先放进 namedStash（连同原样的备份和名字；要在下面截断存档前读名字）：同一层重新处理（重新生成、换 swipe、
  // 再处理一次变量）时同名对象又出现，就接回去（core/dex.mjs 的 dexOnUpdate）
  for (const [colId, t] of Object.entries(store.named)) {
    if (!isObj(t)) { delete store.named[colId]; continue; }
    for (const [key, m] of Object.entries(t)) {
      if (!isObj(m) || (isNonNegInt(m.floor) && m.floor >= floor)) {
        if (isObj(m) && (isObj(m.edited) || isObj(m.refreshed))) {
          const entry = store.objects[colId] && store.objects[colId][key];
          (store.namedStash[colId] ||= {})[key] = { ...clone(m), name: (isObj(entry) && entry.name) || '' };
        }
        delete t[key];
        continue;
      }
      if (isObj(m.refreshed) && isNonNegInt(m.refreshed.floor) && m.refreshed.floor >= floor) m.refreshed = null;
    }
    if (!Object.keys(t).length) delete store.named[colId];
  }
  for (const [colId, entries] of Object.entries(store.objects)) {
    for (const [key, entry] of Object.entries(entries)) {
      const history = Array.isArray(entry?.nodes) ? entry.nodes : entry?.snapshots;
      const changed = Array.isArray(history) && history.at(-1)?.floor >= floor;
      if (!isObj(entry) || !truncateEntry(entry, floor)) { delete entries[key]; continue; } // 丢掉这一层及以后的节点，从整份存底重算最新的一份
      const node = entry.nodes.at(-1);
      const col = config?.collections?.find(c => c.id === colId);
      if (changed && (col || entry.indexFields)) {
        entry.name = key;
        entry.aliases = [];
        indexSnapshot(entry, col || entry.indexFields, key, entry.head);
      }
      // 没开全量存档时，取回或删除桩可能没有新增快照。用解除楼层判断是否还要恢复桩。
      if (node.stubUntil >= floor || (changed && node.stubUntil == null && node.reason === 'absent' && col?.stubFields && isObj(entry.head))) {
        (store.stubs[colId] ||= {})[key] = node.floor;
        delete node.stubUntil;
      }
      if (entry.renamedTo && (latest(entry) || {}).reason !== 'renamed') delete entry.renamedTo; // 改名那一层被撤掉了（第 28 条）
    }
    if (!Object.keys(entries).length) delete store.objects[colId];
  }
  for (const [colId, t] of Object.entries(store.tracking)) {
    for (const [key, since] of Object.entries(t)) if (since >= floor) delete t[key];
    if (!Object.keys(t).length) delete store.tracking[colId];
  }
  store.backups = store.backups.filter(b => b.floor < floor);
  store.log = store.log.filter(l => l.floor < floor);
  for (const [colId, t] of Object.entries(store.stubs)) {
    for (const [key, since] of Object.entries(t)) if (since >= floor) delete t[key];
    if (!Object.keys(t).length) delete store.stubs[colId];
  }
  for (const [id, entry] of Object.entries(store.dex)) {
    if (isObj(entry) && Number.isInteger(entry.floor) && entry.floor >= floor) delete store.dex[id];
  }
  for (const [colId, t] of Object.entries(store.seen)) {
    for (const [key, since] of Object.entries(t)) if (since >= floor) delete t[key];
    if (!Object.keys(t).length) delete store.seen[colId];
  }
  for (const f of Object.keys(store.floorSigs)) if (Number(f) >= floor) delete store.floorSigs[f];
  if (isObj(store.notes)) { // 记事（core/notes.mjs）：摘要和「合并到第几条」的记号一起回退
    if (Array.isArray(store.notes.summaries)) store.notes.summaries = store.notes.summaries.filter(x => x.floor < floor);
    if (Array.isArray(store.notes.marks)) store.notes.marks = store.notes.marks.filter(x => x.floor < floor);
    if (Array.isArray(store.notes.pending)) store.notes.pending = store.notes.pending.filter(x => isObj(x) && x.to < floor); // 等着写大总结的：在撤销范围里了结的不算了
  }
  // 同名检查（第 22c 条，core/dupes.mjs）：这一层及以后才查出来的待处理撤掉；玩家点过的「忽略」不撤
  if (isObj(store.dupes) && Array.isArray(store.dupes.pending)) store.dupes.pending = store.dupes.pending.filter(p => !(isObj(p) && Number.isInteger(p.floor) && p.floor >= floor));
  return store;
}

/**
 * 打开一段聊天时：仓库记到的楼层比聊天还多，就把多出来的那一段回退掉（已知问题 11）。
 * 酒馆开分支（/branch-create）、检查点会把整份聊天元数据连仓库一起抄过去，分支里的仓库还带着分出点之后的存档。
 * 只在「聊天现有的楼层都对得上」时动手：仓库记着标识（floorSigs）的楼层里，比聊天短的那些，标识都和聊天里同一层一样，
 * 而且至少对上一层。对不上的（中间楼层被删、记录乱了、没记过标识的旧仓库）不在这里动，留给删楼那条路（reconcileFloors）。
 * @param sigs  现在每一层消息的标识（下标就是楼层号）
 * @returns {{ from: number, to: number } | null}  回退了第 from–to 层；没动返回 null
 */
export function alignToChat(store, sigs, chatLength, config) {
  repairStore(store);
  if (!Array.isArray(sigs) || !isNonNegInt(chatLength)) return null;
  const recorded = Object.entries(store.floorSigs).map(([f, s]) => [Number(f), s]).filter(([f, s]) => isNonNegInt(f) && typeof s === 'string' && s);
  const to = recorded.reduce((m, [f]) => Math.max(m, f), -1);
  if (to < chatLength) return null;
  const inside = recorded.filter(([f]) => f < chatLength);
  if (!inside.length || inside.some(([f, s]) => sigs[f] !== s)) return null;
  rollback(store, chatLength, config);
  return { from: chatLength, to };
}

/**
 * 删楼以后对齐楼层号。酒馆删掉中间某一层时，后面的消息整体往前挪，楼层号都变了；只按「剩下几层」回退会删错东西。
 * 做法：每次变量更新结束时记下那一层消息的标识（floorSigs），删楼后拿现在每一层的标识去对：
 * - 对不上的就是被删的。只删了末尾（被删的都在最后一个还在的楼层之后）：照旧回退，和以前一样。
 * - 删了中间的：末尾被删的照旧回退；中间被删的那几层，存档里的变化**不丢**（后面楼层的变量本来就带着这些变化），
 *   挪到它前面最近一个还在的楼层上；那几层的摘要标记为「楼层已删除」；之后所有楼层号换成新的；记一条 gaps 说明哪一段没了。
 * 没有记过标识的旧仓库：照旧按剩下的楼层数回退。
 * @param sigs        删完以后每一层消息的标识（下标就是楼层号）
 * @param chatLength  删完以后的楼层数
 * @returns {{ mode: 'tail'|'middle', deleted: number[], summaries: string[], at?: number }}
 */
export function reconcileFloors(store, sigs, chatLength, config) {
  repairStore(store);
  const recorded = Object.entries(store.floorSigs).map(([f, s]) => [Number(f), s])
    .filter(([f, s]) => isNonNegInt(f) && typeof s === 'string' && s).sort((a, b) => a[0] - b[0]);
  const tail = () => { rollback(store, chatLength, config); return { mode: 'tail', deleted: [], summaries: [] }; };
  if (!recorded.length || !Array.isArray(sigs)) return tail();
  const where = new Map();
  sigs.forEach((s, i) => { if (typeof s === 'string' && s && !where.has(s)) where.set(s, i); });
  const surv = [];
  const gone = [];
  for (const [f, s] of recorded) { const n = where.get(s); if (n === undefined) gone.push(f); else surv.push([f, n]); }
  if (surv.some(([, n], i) => i > 0 && n <= surv[i - 1][1])) return tail(); // 先后乱了：认不准，照旧
  const maxSurv = surv.length ? surv[surv.length - 1][0] : -1;
  const middle = gone.filter(f => f < maxSurv);
  if (!middle.length && surv.every(([f, n]) => f === n)) return tail();

  rollback(store, maxSurv + 1, config); // 末尾被删的照旧撤销
  const survMap = new Map(surv);
  const goneSet = new Set(middle);
  // 被删的经历不能挪到幸存的上一楼，否则会误认来源。
  const exp = config?.notes?.experience || (Object.values(store.objects.经历||{}).some(e=>latestOf(e)?.data?._reply) ? '经历' : null);
  if (exp) for (const [key,entry] of Object.entries(store.objects[exp] || {})) {
    const snap = latestOf(entry);
    if (!snap || !goneSet.has(snap.floor)) continue;
    ((store.notes ||= {}).deletedExperiences ||= []).push({owner:snap.data.对象,world:snap.data.世界 || ''});
    delete store.objects[exp][key];
    for (const b of store.backups) if (b.data?.[exp]) delete b.data[exp][key];
  }
  const map = x => {
    if (survMap.has(x)) return survMap.get(x);
    let base = null;
    let next = null;
    for (const p of surv) { if (p[0] < x) base = p; else { next = p; break; } }
    if (goneSet.has(x)) return base ? base[1] : 0; // 被删的：挪到前面最近一个还在的楼层
    const guess = base ? base[1] + (x - base[0]) : x; // 没记过标识的：跟着前面最近一层平移
    return Math.max(base ? base[1] : 0, next ? Math.min(guess, next[1]) : guess);
  };
  const mapRec = obj => { if (isObj(obj)) for (const [k, v] of Object.entries(obj)) if (isNonNegInt(v)) obj[k] = map(v); };
  const dedupeByFloor = list => { // 换完同一层有几条时留最后一条
    const out = [];
    for (const x of list) { if (out.length && out[out.length - 1].floor === x.floor) out[out.length - 1] = x; else out.push(x); }
    return out;
  };

  for (const entries of Object.values(store.objects)) {
    if (isObj(entries)) for (const entry of Object.values(entries)) if (isObj(entry)) remapEntry(entry, map, config ? config.checkpointEvery : DEFAULTS.checkpointEvery);
  }
  for (const t of Object.values(store.tracking)) mapRec(t);
  for (const t of Object.values(store.stubs)) mapRec(t);
  for (const t of Object.values(store.seen)) mapRec(t);
  const remapSummary = s => {
    if (!isObj(s) || !isNonNegInt(s.floor)) return;
    if (goneSet.has(s.floor)) s.gone = true;
    s.floor = map(s.floor);
  };
  for (const b of store.backups) for (const s of Object.values(b.data?.[SUMMARY_BACKUP_KEY] || {})) remapSummary(s);
  store.backups = dedupeByFloor(store.backups.map(b => ({ ...b, floor: map(b.floor) })));
  for (const l of store.log) if (isObj(l) && isNonNegInt(l.floor)) l.floor = map(l.floor);
  for (const e of Object.values(store.dex)) if (isObj(e) && isNonNegInt(e.floor)) e.floor = map(e.floor);
  // 同名检查的待处理组也记着楼层（回退时按它撤）：跟着对齐，免得同一组被撤掉又重报一次（12-13 自检）
  if (isObj(store.dupes) && Array.isArray(store.dupes.pending)) for (const p of store.dupes.pending) if (isObj(p) && isNonNegInt(p.floor)) p.floor = map(p.floor);
  for (const t of [...Object.values(store.named), ...Object.values(store.namedStash || {})]) if (isObj(t)) for (const m of Object.values(t)) {
    if (!isObj(m)) continue;
    if (isNonNegInt(m.floor)) m.floor = map(m.floor);
    if (isObj(m.refreshed) && isNonNegInt(m.refreshed.floor)) m.refreshed.floor = map(m.refreshed.floor);
  }

  const goneSummaries = [];
  if (isObj(store.notes)) {
    if (Array.isArray(store.notes.summaries)) for (const s of store.notes.summaries) {
      if (!isObj(s) || !isNonNegInt(s.floor)) continue;
      if (goneSet.has(s.floor) && s.id) goneSummaries.push(s.id);
      remapSummary(s);
    }
    if (Array.isArray(store.notes.marks)) store.notes.marks = dedupeByFloor(store.notes.marks.map(m => ({ ...m, floor: map(m.floor) })));
    if (Array.isArray(store.notes.pending)) for (const p of store.notes.pending) if (isObj(p)) { if (isNonNegInt(p.from)) p.from = map(p.from); if (isNonNegInt(p.to)) p.to = map(p.to); }
    // 之后新摘要的编号接着原来的楼层往下排，所以编号断开的地方就是删掉的那一段
    store.notes.offset = (isNonNegInt(store.notes.offset) ? store.notes.offset : 0) + (surv.length ? maxSurv - survMap.get(maxSurv) : 0);
  }
  store.floorSigs = Object.fromEntries(surv.map(([f, n]) => [n, store.floorSigs[f]]));

  const result = { mode: 'middle', deleted: middle, summaries: goneSummaries };
  if (middle.length) {
    result.at = map(middle[0]);
    store.gaps.push({ floors: middle.slice(), at: result.at, summaries: goneSummaries.slice() });
    if (store.gaps.length > 20) store.gaps.splice(0, store.gaps.length - 20);
    addLog(store, result.at, 'warn', `中间楼层被删除：原来的第 ${middle.join('、')} 层` +
      (goneSummaries.length ? `，对应的摘要 ${goneSummaries.join('、')} 已标记为「楼层已删除」` : '') + '；之后的楼层号已对齐');
  }
  return result;
}

export function isAbsent(col, item) {
  if (!col.presence || !isObj(item)) return false;
  const v = item[col.presence.field];
  if (!col.presence.absentValues.some(a => a === v)) return false;
  const ef = col.presence.exceptField;
  return !(ef && col.presence.exceptValues.some(a => a === item[ef]));
}

function indexSnapshot(entry, col, key, data) {
  if (isObj(data)) {
    const nm = col.nameField ? data[col.nameField] : undefined;
    entry.name = typeof nm === 'string' && nm ? nm : (entry.name || key);
    const fields = col.aliasFields || (col.aliasField ? [col.aliasField] : []);
    if (fields.length) {
      const all = [];
      for (const f of fields) {
        const al = data[f];
        if (Array.isArray(al)) all.push(...al.filter(a => typeof a === 'string' && a));
        else if (typeof al === 'string' && al) all.push(...al.split(/[,，、]/).map(s => s.trim()).filter(Boolean));
      }
      entry.aliases = Array.from(new Set(all)).filter(a => a !== entry.name);
    }
  } else if (!entry.name) entry.name = key;
}

function saveSnapshot(store, config, col, key, data, floor, reason) {
  const entries = (store.objects[col.id] ||= {});
  const entry = (entries[key] ||= { name: '', aliases: [], nodes: [] });
  const seen = ((store.seen ||= {})[col.id] ||= {}); // 第一次见到这个对象是在第几层（大总结找事件起点用）
  if (!(key in seen)) seen[key] = floor;
  // 直接调用 rollback 时可能没有卡配置，保留重建索引所需的字段名。
  entry.indexFields = { nameField:col.nameField, aliasFields:col.aliasFields || (col.aliasField ? [col.aliasField] : []) };
  indexSnapshot(entry, col, key, data);
  // 轨迹上记一个节点：live（还在变量里时的变化）只记改了哪几项；离场、删除、投递口这些关键时刻存整份
  return recordNode(entry, { floor, reason, data, forceFull: reason !== 'live', checkpointEvery: config.checkpointEvery });
}

/**
 * 插件自己往仓库里记一个对象（不经过变量）：现在只有单独一轮写出来的大总结用（§9.28.10）。
 * 和投递口收进来的一样存整份；记在哪一层，回退到那一层之前时就跟着撤。
 */
export function recordObject(store, config, collection, key, data, floor, reason = 'inbox') {
  const col = config && Array.isArray(config.collections) ? config.collections.find(c => c.id === collection) : null;
  if (!col || !isNonNegInt(floor)) return false;
  repairStore(store);
  return saveSnapshot(store, config, col, key, data, floor, reason);
}

/** 这个对象现在是不是只剩一个「桩」（真正的数据在仓库里） */
function isStub(store, col, key) {
  return !!(store.stubs && store.stubs[col.id] && key in store.stubs[col.id]);
}
export { isStub };
function clearStub(store, col, key, floor) {
  if (!store.stubs[col.id]) return;
  const node = store.objects[col.id]?.[key]?.nodes?.at(-1);
  if (node) node.stubUntil = floor;
  delete store.stubs[col.id][key];
  if (!Object.keys(store.stubs[col.id]).length) delete store.stubs[col.id];
}

/**
 * 找出「所在」链最终指向 rootKey 的所有对象（跨集合），含环保护。
 * 归属是列表、写了几个主人的（共有物品）：只要还有一个主人留在场上（stillHere 说是），就不跟着走（12-13 自检）。
 * @param stillHere (key) => boolean，这个主人还在不在场；不在这一组里的主人才问它
 */
function collectOwned(config, lookup, rootKey, stillHere = () => false) {
  const out = [];
  const seen = new Set([rootKey]);
  const queue = [rootKey];
  while (queue.length) {
    const owner = queue.shift();
    for (const col of config.collections) {
      if (!col.ownerField) continue;
      for (const [key, item] of lookup(col)) {
        // 归属可以是一个编号，也可以是列表（第 23 条起的新结构：归属是列表，物品一般只有一个）
        if (seen.has(key) || !isObj(item)) continue;
        const owners = Array.isArray(item[col.ownerField]) ? item[col.ownerField] : [item[col.ownerField]];
        if (!owners.includes(owner)) continue;
        if (owners.some(o => typeof o === 'string' && o && !seen.has(o) && stillHere(o))) continue;
        seen.add(key);
        out.push({ col, key, item });
        queue.push(key);
      }
    }
  }
  return out;
}

/**
 * 变量更新结束后调用。
 * - 被删掉的对象：先把删除前的数据存进仓库
 * - 离场满 keepRounds 层的对象：连同它持有的对象一起存档，并列入 evict（由外壳从变量里移除）
 * - 到达备份间隔：把所有存档对象的最新一份按编号合进上一份备份，存成新的一份
 * - 迟到读回：有存档的对象在变量里重新出现（或桩被改动、解除离场）时，把存档里有、变量里缺的字段补回去，列入 merge
 * - 留桩：集合设置了 stubFields 时，移出不是删除，而是只留这几个字段（evict 项带 stub）
 * - 每轮全量存档（config.mirror）：变量里的每个对象，新出现的整份存下，有变化的换成最新的（原因记为 live）
 * - 投递口（集合的 inbox）：里面的对象存档后立刻移出
 * @param isUser  正在处理的是不是用户发出的那一层；config.sweep 为 user 时，只在这种楼层移出离场的对象
 * @param sig     这一层消息的标识（外壳给，例如发送时间）；记下来，删了中间楼层时用来认出删的是哪几层
 * @param readBack 这一轮在「指令解析完」时已经整份读回的对象（[{ collection, key }]）：不再做迟到读回的补齐，
 *                 否则模型同一轮删掉的栏会被存档补回来（第 26 条实机发现）
 * @param renames  这一轮用 move 改了键的对象（[{ collection, from, to }]，第 28 条：UP 的角色档案用名字当键，改名就是 move）：
 *                 旧键不记「被删除」，记「改名」（entry.renamedTo = 新键），以后不再按旧名字调回
 * @returns {{ archived: object[], evict: object[], merge: object[], backedUp: boolean, mirrored: number }}
 */
export function onUpdateEnded({ store, config, before, after, floor, isUser = false, sig = '', readBack = [], renames = [], retain = null }) {
  const retained = new Set(Array.isArray(config.retainOnAbsence) ? config.retainOnAbsence : []);
  if (!isNonNegInt(floor)) throw new Error('floor 必须是非负整数');
  const readSet = new Set((Array.isArray(readBack) ? readBack : []).filter(r => r && r.collection && r.key).map(r => `${r.collection}\u0000${r.key}`));
  repairStore(store);
  rollback(store, floor, config);
  retain?.(store);
  if (typeof sig === 'string' && sig) store.floorSigs[floor] = sig;
  const result = { archived: [], evict: [], merge: [], backedUp: false, mirrored: 0 };
  const protectedKey = (col,key) => config.player?.collection === col.id && config.player.key === key;
  const evicted = new Set();

  for (const col of config.collections) {
    if (col.id === config.notes?.experience) continue;
    const b = getPath(before, col.path);
    const a = getPath(after, col.path);
    const bItems = isObj(b) ? b : {};
    const aItems = isObj(a) ? a : {};
    const tracking = (store.tracking[col.id] ||= {});

    for (const key of Object.keys(bItems)) {
      if (key in aItems) continue;
      if (isStub(store, col, key)) { // 被删的只是桩，完整数据早已在仓库里，不能用桩去覆盖
        clearStub(store, col, key, floor);
        delete tracking[key];
        addLog(store, floor, 'info', `${col.id}/${key} 的桩被删除，仓库里的存档保留`);
        continue;
      }
      const ren = (Array.isArray(renames) ? renames : []).find(r => r && r.collection === col.id && r.from === key && r.to in aItems);
      if (ren) {
        saveSnapshot(store, config, col, key, bItems[key], floor, 'renamed');
        store.objects[col.id][key].renamedTo = ren.to;
        result.archived.push({ collection: col.id, key, reason: 'renamed' });
        delete tracking[key];
        continue;
      }
      saveSnapshot(store, config, col, key, bItems[key], floor, 'removed');
      result.archived.push({ collection: col.id, key, reason: 'removed' });
      delete tracking[key];
    }
    for (const key of Object.keys(tracking)) if (!(key in aItems)) delete tracking[key];
    if (col.inbox) { // 投递口：写进来的都收走
      for (const [key, item] of Object.entries(aItems)) {
        evicted.add(`${col.id}\u0000${key}`);
        saveSnapshot(store, config, col, key, item, floor, 'inbox');
        result.archived.push({ collection: col.id, key, reason: 'inbox' });
        result.evict.push({ collection: col.id, path: col.path, key });
      }
      if (!Object.keys(tracking).length) delete store.tracking[col.id];
      continue;
    }

    for (const [key, rawItem] of Object.entries(aItems)) {
      if (evicted.has(`${col.id}\u0000${key}`)) continue; // 已经跟着主人一起存档移出了，不能再记成「还在变量里」
      let item = rawItem;
      const snap = latest(store.objects[col.id] && store.objects[col.id][key]);
      const stub = isStub(store, col, key);
      if (stub) {
        const pure = isObj(item) && Object.keys(item).every(k => (col.stubFields || []).includes(k));
        if (pure && isAbsent(col, item)) continue; // 仍是原样的桩：不计层数、不重复存档
        clearStub(store, col, key, floor);
      }
      const wanted = stub || (!(key in bItems) && snap && config.lateRestore !== 'off'
        && (config.lateRestore === 'all' || snap.reason === 'absent' || snap.reason === 'overflow' || snap.reason === 'ondemand'));
      if (wanted && snap && isObj(item) && isObj(snap.data) && !readSet.has(`${col.id}\u0000${key}`)) {
        const merged = clone(item);
        if (fillMissing(merged, snap.data)) {
          item = merged;
          result.merge.push({ collection: col.id, path: col.path, key, floor: snap.floor, data: merged });
        }
      }
      if (config.mirror && saveSnapshot(store, config, col, key, item, floor, 'live')) result.mirrored++;
      if (protectedKey(col,key) || retained.has(col.id) || !isAbsent(col, item)) { delete tracking[key]; continue; }
      if (!(key in tracking)) tracking[key] = floor;
      // 一轮 = 用户一层 + 回复一层，所以按「用户发出时」清的时候，缓冲几轮要乘 2
      if (config.sweep === 'user' ? (!isUser || floor - tracking[key] < col.keepRounds * 2) : (floor - tracking[key] < col.keepRounds)) continue;
      // 共有物品的另一个主人还在不在场：在变量里、没在这一轮移出、也没标离场的算在；
      // 变量里没有、仓库里有存档的（早先已经存档移出）算不在；两边都找不到的（如「主角」这类写法）按在场算，宁可不移出
      const stillHere = o => {
        if (o === config.player?.key) return true;
        let found = false;
        for (const c of config.collections) {
          const items = getPath(after, c.path);
          if (!isObj(items) || !(o in items)) continue;
          found = true;
          if (!evicted.has(`${c.id}\u0000${o}`) && !isAbsent(c, items[o])) return true;
        }
        if (found) return false;
        return !config.collections.some(c => store.objects[c.id] && store.objects[c.id][o]);
      };
      const group = [{ col, key, item }, ...collectOwned(config, c => {
        const items = getPath(after, c.path);
        return isObj(items) ? Object.entries(items) : [];
      }, key, stillHere)];
      for (const g of group) {
        if (protectedKey(g.col,g.key) || retained.has(g.col.id)) continue;
        const id = `${g.col.id}\u0000${g.key}`;
        if (evicted.has(id) || isStub(store, g.col, g.key)) continue;
        evicted.add(id);
        const full = g === group[0] ? item : g.item; // 领头对象用补齐后的数据
        saveSnapshot(store, config, g.col, g.key, full, floor, 'absent');
        result.archived.push({ collection: g.col.id, key: g.key, reason: 'absent' });
        const ev = { collection: g.col.id, path: g.col.path, key: g.key };
        if (g.col.stubFields && isObj(full)) {
          ev.stub = Object.fromEntries(g.col.stubFields.filter(f => f in full).map(f => [f, clone(full[f])]));
          (store.stubs[g.col.id] ||= {})[g.key] = floor;
        }
        result.evict.push(ev);
        if (store.tracking[g.col.id]) delete store.tracking[g.col.id][g.key];
      }
    }
    // 只留最新几个：按键在变量里的先后（先建的在前），把超出的存档后移出
    if (col.keepLatest > 0) {
      const alive = Object.keys(aItems).filter(k => !protectedKey(col,k) && !evicted.has(`${col.id}\u0000${k}`) && !isStub(store, col, k));
      for (const key of alive.slice(0, Math.max(0, alive.length - col.keepLatest))) {
        evicted.add(`${col.id}\u0000${key}`);
        saveSnapshot(store, config, col, key, aItems[key], floor, 'overflow');
        result.archived.push({ collection: col.id, key, reason: 'overflow' });
        result.evict.push({ collection: col.id, path: col.path, key });
        delete tracking[key];
      }
    }
    if (!Object.keys(tracking).length) delete store.tracking[col.id];
  }

  collectExperiences({store,config,stat:after,before,floor,sig,result});
  result.backedUp = periodicBackup(store, config, floor);
  if (result.merge.length) {
    addLog(store, floor, 'info', `迟到读回 ${result.merge.length} 个对象：` +
      result.merge.map(x => `${x.collection}/${x.key}`).join('、'));
  }
  if (result.archived.length) {
    addLog(store, floor, 'info', `存档 ${result.archived.length} 个对象：` +
      result.archived.map(x => `${x.collection}/${x.key}`).join('、'));
  }
  return result;
}

// 切回已确认候选时也按原顺序备份。当前楼的摘要要到下一次备份才合并。
export function periodicBackup(store, config, floor) {
  if (store.backups.at(-1)?.floor >= floor) return false;
  // 备份：只备份存档里的对象，按编号合并——从上一份备份出发，已有的编号换成最新的，没有的直接写进去（规格书 §9.20）
  if (config.backupInterval > 0 && floor > 0 && floor % config.backupInterval === 0) {
    const prev = store.backups[store.backups.length - 1];
    const data = prev && isObj(prev.data) ? clone(prev.data) : {};
    for (const [colId, entries] of Object.entries(store.objects)) {
      if (!isObj(entries)) continue;
      for (const [key, entry] of Object.entries(entries)) {
        const now = latestOf(entry);
        if (now) (data[colId] ||= {})[key] = clone(now.data);
      }
    }
    // 摘要没有对象编号，按它的楼层编号（id）合并进来
    const sums = isObj(store.notes) && Array.isArray(store.notes.summaries) ? store.notes.summaries : [];
    for (const s of sums) if (isObj(s) && s.floor !== floor && typeof s.id === 'string' && s.id) (data[SUMMARY_BACKUP_KEY] ||= {})[s.id] = clone(s);
    if (Object.keys(data).length) { // 还没有任何存档对象时不做空备份
      store.backups.push({ floor, data });
      if (store.backups.length > config.backupKeep) store.backups.splice(0, store.backups.length - config.backupKeep);
      return true;
    }
  }
  return false;
}

/** 把 evict 列表里的对象从变量里移除（会修改 variables） */
export function applyEvictions(variables, evict) {
  let n = 0;
  for (const e of evict || []) {
    const items = getPath(variables, e.path);
    if (!isObj(items) || !(e.key in items)) continue;
    if (isObj(e.stub)) items[e.key] = clone(e.stub); // 留桩：只留几个字段
    else delete items[e.key];
    n++;
  }
  return n;
}

/** 把迟到读回的结果写进变量（会修改 variables） */
export function applyMerges(variables, merge) {
  let n = 0;
  for (const m of merge || []) {
    const items = getPath(variables, m.path);
    if (!isObj(items) || !(m.key in items)) continue;
    items[m.key] = clone(m.data);
    n++;
  }
  return n;
}

/** 存档里「还在变量里」的那几种原因：最新节点是这几种的对象，按理此刻应该在变量里 */
const LIVE_REASONS = new Set(['live', 'manual', 'correct', 'dupe', 'repair']);

// 仅用于当前镜像和补漏中来源为 archive 的行。变量里已消失的在场快照不能当离场档复用。
// 同名处理也能直接修改离场档，不能仅凭 dupe 判为在场。分页之后再排除，避免提前带出下一页。
export function currentArchive(store, collection, key) {
  const snap = latestOf(store.objects?.[collection]?.[key]);
  if (!snap || ['removed','renamed'].includes(snap.reason)) return null;
  if (LIVE_REASONS.has(snap.reason) && snap.reason !== 'dupe' && !isStub(store,{id:collection},key)) return null;
  return snap;
}

/**
 * 比对补记（规格书 §9.28.7）：玩家手动改了变量（酒馆助手的变量管理器、别的脚本写变量都不发事件），插件在固定的时机拿
 * 最新一层变量里每个对象和存档里它的最新状态比，不一样就当成手动改的，在这一层记一个节点（原因 manual）。
 * - 只在每轮全量存档（config.mirror）开着时做：关着时存档本来就不跟变量走，比了也全是「不一样」。
 * - 变量里有、存档里没有：手动新加的，整份存下。
 * - 存档说它还在变量里（最新节点是 live/manual/correct），变量里却没有、也不是桩：手动删掉的，照常当成离开变量（removed）。
 * - 桩、投递口不比（桩本来就和存档不一样；投递口等下一次变量更新时照常收走）。
 * 和 MVU 刚做完的那一轮不会撞：变量更新结束时插件已经把变量整份记进存档，两边一样，比不出差别。
 * @param floor  stat 是哪一层的变量（最新一层有变量的楼层）
 * @param reason 节点原因：默认 manual；补写中间楼层重演到最后一层后用 repair（v0.9 第 13 条，§9.31）
 * @returns {{ changed: { collection, key, reason }[] }}
 */
export function syncManual({ store, config, stat, floor, reason = 'manual' }) {
  repairStore(store);
  const out = { changed: [] };
  if (!config || !config.mirror || !isObj(stat) || !isNonNegInt(floor)) return out;
  for (const col of config.collections) {
    if (col.inbox) continue;
    const items = getPath(stat, col.path);
    const live = isObj(items) ? items : {};
    for (const [key, item] of Object.entries(live)) {
      if (isStub(store, col, key)) continue;
      const snap = latest(store.objects[col.id] && store.objects[col.id][key]);
      if (snap && same(snap.data, item)) continue;
      saveSnapshot(store, config, col, key, item, floor, reason);
      out.changed.push({ collection: col.id, key, reason });
    }
    for (const [key, entry] of Object.entries(store.objects[col.id] || {})) {
      if (key in live || isStub(store, col, key)) continue;
      const snap = latest(entry);
      if (!snap || !LIVE_REASONS.has(snap.reason)) continue;
      saveSnapshot(store, config, col, key, clone(snap.data), floor, 'removed');
      if (store.tracking[col.id]) delete store.tracking[col.id][key];
      out.changed.push({ collection: col.id, key, reason: 'removed' });
    }
  }
  if (out.changed.length) addLog(store, floor, 'info', `比对补记：发现 ${out.changed.length} 个对象与存档不同，来源未确认。` + out.changed.map(x => `${x.collection}/${x.key}`).join('、'));
  return out;
}

/**
 * 校正写进变量以后记一个节点（§9.28.2c）：玩家确认了模型的校正、插件把它写进最新一层的变量（不新建楼层），
 * 在那一层给改到的对象各记一个节点，原因 correct（「校正写入」）。和比对补记一样整份对比，没变的不记。
 * @param targets [{ collection, key }]
 * @returns {{ changed: { collection, key }[] }}
 */
export function recordCorrect({ store, config, stat, floor, targets, reason = 'correct' }) {
  repairStore(store);
  const out = { changed: [] };
  if (!config || !isObj(stat) || !isNonNegInt(floor)) return out;
  for (const t of Array.isArray(targets) ? targets : []) {
    const col = config.collections.find(c => c.id === t.collection);
    if (!col) continue;
    const items = getPath(stat, col.path);
    if (!isObj(items) || !(t.key in items)) continue;
    const snap = latest(store.objects[col.id] && store.objects[col.id][t.key]);
    if (snap && same(snap.data, items[t.key])) continue;
    saveSnapshot(store, config, col, t.key, items[t.key], floor, reason);
    out.changed.push({ collection: col.id, key: t.key });
  }
  if (out.changed.length) addLog(store, floor, 'info', `${reason === 'dupe' ? '同名处理' : '校正写入'}：${out.changed.map(x => `${x.collection}/${x.key}`).join('、')}`);
  return out;
}

const latest = latestOf; // 最新的一份：{ floor, reason, data }，data 是仓库里的 head 本身，要改先复制

/**
 * 改写某个对象最新那个节点的内容（会修改仓库）。给插件自己补字段用，例如大总结的「关联对象」。
 * 同一层只留最后一次，所以这等于把那一层重新记一遍，并存成整份。
 */
export function amendLatest(store, collection, key, data) {
  const entry = store && store.objects && store.objects[collection] && store.objects[collection][key];
  const now = latestOf(entry);
  if (!now) return false;
  return recordNode(entry, { floor: now.floor, reason: now.reason, data, forceFull: true });
}

/** 从更新指令的路径里认出它指向哪个集合的哪个对象 */
export function locate(config, path) {
  const segs = splitPath(path);
  for (const col of config.collections) {
    const cs = splitPath(col.path);
    if (segs.length <= cs.length) continue;
    if (cs.every((s, i) => s === segs[i])) return { col, key: segs[cs.length] };
  }
  return null;
}

/**
 * 更新指令执行前调用：指令引用了不在变量里、但在仓库里的对象时，给出要读回的数据。
 * @param paths 本轮更新指令涉及的全部路径
 * @returns {{ restore: object[], unknown: object[] }}  unknown = 变量和仓库里都没有（可能是新对象）
 */
export function resolveReferences({ store, config, variables, paths }) {
  repairStore(store);
  const restore = [];
  const unknown = [];
  const done = new Set();
  const inVars = (col, key) => {
    const items = getPath(variables, col.path);
    return isObj(items) && key in items && !isStub(store, col, key);
  };
  const push = (col, key, snap) => {
    const r = { collection: col.id, path: col.path, key, floor: snap.floor, data: clone(snap.data) };
    const items = getPath(variables, col.path);
    if (isStub(store, col, key) && isObj(items) && isObj(items[key])) { // 盖在桩上：桩里现有的值优先
      const merged = clone(items[key]);
      fillMissing(merged, snap.data);
      r.data = merged;
      r.overStub = true;
    }
    restore.push(r);
  };
  for (const p of paths || []) {
    const hit = locate(config, p);
    if (!hit) continue;
    const id = `${hit.col.id}\u0000${hit.key}`;
    if (done.has(id)) continue;
    done.add(id);
    if (inVars(hit.col, hit.key)) continue;
    const snap = latest(store.objects[hit.col.id] && store.objects[hit.col.id][hit.key]);
    if (!snap) { unknown.push({ collection: hit.col.id, key: hit.key, path: String(p) }); continue; }
    push(hit.col, hit.key, snap);
    const owned = collectOwned(config, c => Object.entries(store.objects[c.id] || {})
      .filter(([k]) => !inVars(c, k))
      .map(([k, entry]) => [k, (latest(entry) || {}).data]), hit.key);
    for (const o of owned) {
      const oid = `${o.col.id}\u0000${o.key}`;
      if (done.has(oid)) continue;
      done.add(oid);
      push(o.col, o.key, latest(store.objects[o.col.id][o.key]));
    }
  }
  return { restore, unknown };
}

/** 把读回的数据放进变量（会修改 variables）；已存在的不覆盖，桩除外 */
export function applyRestores(variables, restore) {
  let n = 0;
  for (const r of restore || []) {
    const items = ensurePath(variables, r.path);
    if (r.key in items && !r.overStub) continue;
    items[r.key] = clone(r.data);
    n++;
  }
  return n;
}

/** 列出仓库里的对象。borrowed=true 表示它此刻在变量里（仓库里那份暂不生效）。 */
export function listArchived(store, config, variables) {
  repairStore(store);
  const out = [];
  for (const col of config.collections) {
    const items = getPath(variables, col.path);
    for (const [key, entry] of Object.entries(store.objects[col.id] || {})) {
      const snap = latest(entry);
      if (!snap) continue;
      out.push({
        collection: col.id, key, name: entry.name || key, aliases: (entry.aliases || []).slice(),
        floor: snap.floor, reason: snap.reason, borrowed: isObj(items) && key in items && !isStub(store, col, key),
        stub: isStub(store, col, key),
      });
    }
  }
  return out;
}

/** 读取某个对象的存档：floor 省略时取最新一份，给了就是「到第 floor 层为止」的样子（从整份存底往后叠出来） */
export function getArchived(store, collection, key, floor) {
  const entry = store && store.objects && store.objects[collection] && store.objects[collection][key];
  if (!entry) return null;
  const snap = floor === undefined ? latest(entry) : stateAt(entry, floor);
  if (!snap) return null;
  let names = entry;
  if (floor !== undefined && snap.floor < latest(entry).floor) {
    names = { name:key, aliases:[] };
    // 旧仓库可能没有名称字段定义。宁可只返回编号，也不引用未来的名称。
    if (entry.indexFields) indexSnapshot(names, entry.indexFields, key, snap.data);
  }
  return { floor:snap.floor, reason:snap.reason, name:names.name, aliases:(names.aliases || []).slice(), data:clone(snap.data) };
}

/** 某个对象的时间线：每个节点在第几层、为什么记、改了哪几项 */
export function getTimeline(store, collection, key) {
  const entry = store && store.objects && store.objects[collection] && store.objects[collection][key];
  return entry ? timelineOf(entry) : [];
}

export function listBackups(store) {
  return (store && Array.isArray(store.backups) ? store.backups : []).map(b => ({ floor: b.floor }));
}

export function getBackup(store, floor) {
  const b = (store && Array.isArray(store.backups) ? store.backups : []).find(x => x.floor === floor);
  return b ? clone(b.data) : null;
}

/**
 * 去掉不算「正文」的部分，只留剧情文字（§9.24 第二条）：
 * - 思维链 `<think>` `<thinking>` `<thought>` `<COT>` `<chain_of_thought>`（和自动补写用的默认标签一样，见 repair.mjs）：
 *   只去成对的（没闭合的不动，免得把整条正文当成思维链去掉）；
 * - 变量更新块 `<UpdateVariable>…</UpdateVariable>`：没闭合时从标签头去到结尾（模型漏写结束标签时，后面也都是更新指令）。
 * 先去思维链，再去更新块：思维链里写到的 `<UpdateVariable>` 不会被当成更新块的开头，把后面的正文一起去掉。
 */
export function stripNonStory(text) {
  if (typeof text !== 'string' || !text) return '';
  return text
    .replace(/<(think|thinking|thought|cot|chain_of_thought)(?:\s[^<>]*)?>[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<UpdateVariable(?:\s[^<>]*)?>[\s\S]*?(?:<\/UpdateVariable\s*>|$)/gi, '')
    .trim();
}

/** 取最近几条消息拼成要扫描的文字（类似世界书的「扫描深度」）；每条只取正文，变量更新块和思维链不算 */
export function buildScanText(messages, depth) {
  const list = (Array.isArray(messages) ? messages : [messages]).filter(m => typeof m === 'string' && m);
  return list.slice(-Math.max(1, depth || 1)).map(stripNonStory).filter(Boolean).join('\n');
}

export function makeMatcher(text, config) {
  const cs = config.recall.caseSensitive;
  const hay = cs ? text : text.toLowerCase();
  return word => {
    if (typeof word !== 'string') return false;
    const w = cs ? word : word.toLowerCase();
    if (/^[\x21-\x7e]+$/.test(w)) { // 纯英文数字：要求前后不是字母数字，免得 cat 命中 category
      let from = 0;
      for (;;) {
        const at = hay.indexOf(w, from);
        if (at < 0) return false;
        const pre = hay[at - 1], post = hay[at + w.length];
        if (!(pre && /[A-Za-z0-9]/.test(pre)) && !(post && /[A-Za-z0-9]/.test(post))) return true;
        from = at + 1;
      }
    }
    return hay.includes(w);
  };
}

/**
 * 关键词触发扫描（类似世界书的绿灯）：在文字里找出被提到的存档对象和图鉴条目。
 * 纯字面匹配，不调用模型。只返回编号和名字，不带内容——内容由 recall / 读回按需去取。
 * 存档对象按 名字 / 别名 / 编号 命中；图鉴按 名字 / 关键词 / 编号 命中。已经在变量里的对象不算。
 * @param all  true = 存档对象不按 recall.limit 截（三层读取自己按档位限条数）
 * @returns {{ kind: 'archive'|'dex', collection: string, key: string, name: string, matched: string }[]}
 */
export function scanTriggers({ store, config, variables, text, presetDex, all = false }) {
  repairStore(store);
  const raw = String(text ?? '');
  if (!raw) return [];
  const hit = makeMatcher(raw, config);
  const min = config.recall.minNameLength;
  const best = words => {
    let m = '';
    for (const w of words) if (typeof w === 'string' && w.length >= min && w.length > m.length && hit(w)) m = w;
    return m;
  };
  const archive = [];
  for (const col of config.collections) {
    if (col.inbox) continue; // 记事的总结、大总结另有一套放法（core/notes.mjs）
    const items = getPath(variables, col.path);
    // 变量里现有对象的名字：被删掉的重复条目（建错了又删的）和它们同名，不该再被当成「已存档的那个人」提出来
    const liveNames = new Set();
    if (col.nameField && isObj(items)) for (const it of Object.values(items)) if (isObj(it) && typeof it[col.nameField] === 'string' && it[col.nameField]) liveNames.add(it[col.nameField]);
    for (const [key, entry] of Object.entries(store.objects[col.id] || {})) {
      if (isObj(items) && key in items && !isStub(store, col, key)) continue;
      const snap = latest(entry);
      if (!snap) continue;
      if (snap.reason === 'removed' && liveNames.has(entry.name)) continue;
      if (snap.reason === 'renamed') continue; // 改了名的（第 28 条）：新名字的那份在变量里，旧的不再提
      const {name,aliases} = visibleNames(col,key,entry.name,entry.aliases || []);
      const words = [name,...aliases];
      if (col.matchKey || UID_LIKE.test(key)) words.push(key);
      const matched = best(words);
      if (matched) archive.push({ kind: 'archive', collection: col.id, key, name: name || key, matched, _floor: snap.floor });
    }
  }
  archive.sort((a, b) => b.matched.length - a.matched.length || b._floor - a._floor);
  const dex = [];
  const seen = new Set();
  for (const src of [store.dex, presetDex]) { // 仓库里的图鉴优先于预置的
    if (!isObj(src)) continue;
    for (const [id, e] of Object.entries(src)) {
      if (!isObj(e) || seen.has(id)) continue;
      seen.add(id);
      const matched = best([e.name, ...(Array.isArray(e.keywords) ? e.keywords : []), id]);
      if (matched) dex.push({ kind: 'dex', collection: typeof e.collection === 'string' ? e.collection : '', key: id, name: (typeof e.name === 'string' && e.name) || id, matched });
    }
  }
  dex.sort((a, b) => b.matched.length - a.matched.length);
  const limit = config.recall.limit;
  return [...(all ? archive : archive.slice(0, limit)).map(({ _floor, ...h }) => h), ...dex.slice(0, limit)];
}

/** 召回：先做关键词扫描，再把命中的存档内容取出来。 */
export function recall({ store, config, variables, text }) {
  if (config.recall.limit === 0 || config.recall.mode === 'off') return [];
  return scanTriggers({ store, config, variables, text })
    .filter(h => h.kind === 'archive')
    .map(h => {
      const snap = latest(store.objects[h.collection][h.key]);
      return { collection: h.collection, key: h.key, name: h.name, matched: h.matched, floor: snap.floor, data: clone(snap.data) };
    });
}

/** 把扫描结果排成「名字（编号）」清单：只告诉模型有这些东西，不带内容 */
export function formatIndex(hits) {
  return (hits || []).map(h => (h.name === h.key ? h.name : `${h.name}（${h.key}）`) + (h.kind === 'dex' ? '｜图鉴' : '｜已存档')).join('\n');
}

/** 简要字段没写时，按字段命名约定（规格书 §9.25.13）找的那几个，对象里有哪个带哪个 */
export const BRIEF_GUESS = Object.freeze(['身份', '类型', '现状', '状态', '状况', '阶段', '概要']);

/** 这个对象「简要」一档带哪几个字段：集合写了 briefFields（或旧的 recallFields）用它，没写按 BRIEF_GUESS 找 */
export function briefFieldsOf(col, data, key) {
  const hidden = new Set(hiddenTop(col, key));
  if (col && Array.isArray(col.briefFields) && (col.briefFields.length || col.briefSet)) return col.briefFields.filter(f => !hidden.has(f));
  return BRIEF_GUESS.filter(f => isObj(data) && f in data && !hidden.has(f));
}

/**
 * 只写不读字段的三种写法（12-13 轮回空间第 10 条加了后两种）：
 * - `开关`：对象最外层的这个字段；
 * - `*.真属性`：各层叫这个名字的字段都删（最外层也算）；
 * - `装备.真属性`：照路径删，某一段写 `*` 表示这一层的每个键（`装备.*.真属性`）。
 */
export function hiddenList(col, key) {
  const fields = new Set(col?.hiddenFields || []);
  for (const [field,rule] of Object.entries(col?.fieldRules || {}))
    if (rule.readable === false) fields.add(field);
  for (const lock of col?.readLocks || [])
    if (key == null || lock.key === '*' || lock.key === key) fields.add(lock.field);
  return [...fields];
}
/** 最外层要藏的字段名（简要字段、面板排除用） */
export function hiddenTop(col, key) {
  return hiddenList(col, key).map(f => (f.startsWith('*.') && !f.slice(2).includes('.') ? f.slice(2) : f)).filter(f => !f.includes('.'));
}
// 标题与别名来自索引，并不在裁剪后的对象里，需单独执行同样的可见性限制。
export function visibleNames(col, key, name, aliases = []) {
  const hidden = new Set(hiddenTop(col,key));
  const hideName = hidden.has('*') || hidden.has(col?.nameField);
  const hideAliases = hideName || col?.aliasFields?.some(f => hidden.has(f));
  return {name:hideName ? key : name, aliases:hideAliases ? [] : aliases};
}
function dropDeep(v, name) {
  if (Array.isArray(v)) { v.forEach(x => dropDeep(x, name)); return; }
  if (!isObj(v)) return;
  delete v[name];
  for (const x of Object.values(v)) dropDeep(x, name);
}
function dropPath(v, segs) {
  if (!segs.length) return;
  const [s, ...rest] = segs;
  const keys = s === '*' ? (isObj(v) ? Object.keys(v) : Array.isArray(v) ? v.map((_, i) => i) : []) : [s];
  for (const k of keys) {
    if (v == null || typeof v !== 'object' || !Object.hasOwn(v,k)) continue;
    if (!rest.length) {
      if (Array.isArray(v)) v[k] = null; // 保留下标，避免其他字段错位
      else delete v[k];
    } else dropPath(v[k], rest);
  }
}

/** 去掉不给模型读的字段：`$` 开头的（各层）和这个集合标了「只写不读」的（写法见上）。返回新的对象，不改传进来的 */
export function stripHidden(col, data, key) {
  const clean = stripPrivate(clone(data));
  if (!isObj(clean)) return clean;
  for (const f of hiddenList(col, key)) {
    if (f === '*') return {};
    if (!f.includes('.')) delete clean[f];
    else if (f.startsWith('*.') && !f.slice(2).includes('.')) dropDeep(clean, f.slice(2));
    else dropPath(clean, f.split('.'));
  }
  return clean;
}

/**
 * 写进提示词前去掉空值（12-13 第 12 条：一个人上千字，大半是空的弹匣、装填）：空字符串、null、空列表、空对象，各层都去，
 * 去完变空的上一层也去。0 和 false 留着（好感 0、HP 0、在场 否都是有意思的值）。只用在排成文字的那一步，读取口给的数据不动
 */
export function compactEmpty(v) {
  if (Array.isArray(v)) return v.map(compactEmpty).filter(x => !isEmptyValue(x));
  if (!isObj(v)) return v;
  const out = {};
  for (const [k, x] of Object.entries(v)) { const c = compactEmpty(x); if (!isEmptyValue(c)) out[k] = c; }
  return out;
}
const isEmptyValue = x => x === '' || x === null || x === undefined || (Array.isArray(x) && !x.length) || (isObj(x) && !Object.keys(x).length);

/**
 * 按档位取一个对象要给出去的内容（都去掉 `$` 开头的字段）：
 * full = 全部字段；brief = 简要字段；anchor = 不带内容（只给名称、编号、公开名号），返回 null
 */
export function shapeData(col, data, tier = 'full', key) {
  if (tier === 'anchor') return null;
  const clean = stripHidden(col, data, key);
  if (tier !== 'brief' || !isObj(clean)) return clean;
  return Object.fromEntries(briefFieldsOf(col, clean, key).filter(f => f in clean).map(f => [f, clean[f]]));
}

/** 名称后面带编号：「守卫（char00057）」；名称就是编号时只写一次 */
const titleOf = it => (it.name === it.key ? it.name : `${it.name}（${it.key}）`);
const sourceLabel = it => (it.source === 'variables' ? '当前' : it.source === 'dex' ? '图鉴' : `第 ${it.floor} 层存档`);

/**
 * 一个对象排成一行：
 * - anchor：「名称（编号）｜又称：甲、乙｜第 N 层存档」
 * - brief：「名称（编号）｜第 N 层存档（简要）：{…}」
 * - full：「名称（编号）｜第 N 层存档：{…}」
 * via = 从哪个对象关联过来的（第 2 层起），写成「｜和 某某 有关」
 * it.data 是还没按档位取过的原始内容；col 给了才认得简要字段
 */
export function formatObjectLine(it, col) {
  it = {...it,...visibleNames(col,it.key,it.name,it.aliases)};
  const tier = it.tier || 'full';
  const via = it.semantic ? '｜没被点名，意思和眼下的话相近' : it.via ? `｜和 ${it.via} 有关` : '';
  if (tier === 'anchor') {
    const aka = Array.isArray(it.aliases) && it.aliases.length ? `｜又称：${it.aliases.join('、')}` : '';
    return `${titleOf(it)}${aka}${via}｜${it.source === 'variables' ? '当前在变量里' : it.source === 'dex' ? '图鉴' : '已存档'}`;
  }
  const body = compactEmpty(shapeData(col, it.data, tier, it.key));
  const empty = tier === 'brief' && isObj(body) && !Object.keys(body).length; // 简要字段一个都没有：不写空的 {}
  return `${titleOf(it)}${via}｜${sourceLabel(it)}${tier === 'brief' ? '（简要）' : ''}${empty ? '' : `：${JSON.stringify(body)}`}`;
}

/**
 * 把召回结果排成可以注入提示词的文字。
 * items：数组（旧写法，都按完整给），或三层读取的结果 { items, omitted: { full, brief, anchor } }：
 * 每个对象按自己的档位（tier）排一行；某一档放不下的，在最后写「另有 M 个……没放（共 T 个）」。不按字数截断
 */
export function formatRecall(items, config) {
  if (config.recall.mode === 'off') return '';
  const list = Array.isArray(items) ? items : (items && Array.isArray(items.items) ? items.items : []);
  const cols = new Map(config.collections.map(c => [c.id, c]));
  // 名字作键时，不同集合中可能有同名对象。提示词区分来源，键本身保持原样。
  const lines = list.map(it => {
    const col = cols.get(it.collection);
    const prefix = col?.matchKey && !col.uid ? '【' + col.path + '】' : '';
    return prefix + (config.recall.mode === 'index'
      ? formatIndex([{ ...it,...visibleNames(col,it.key,it.name,it.aliases), kind: 'archive' }])
      : formatObjectLine({ source: 'archive', ...it }, col));
  });
  if (config.recall.mode === 'index') return lines.join('\n');
  const om = !Array.isArray(items) && items && isObj(items.omitted) ? items.omitted : {};
  const label = { full: '完整资料', brief: '简要资料', anchor: '名称' };
  for (const t of ['full', 'brief', 'anchor']) {
    const n = om[t] || 0;
    if (!n) continue;
    const shown = list.filter(it => (it.tier || 'full') === t).length;
    lines.push(`……${label[t]}这一档还有 ${n} 个没放（等，共 ${shown + n} 个）`);
  }
  return lines.join('\n');
}
