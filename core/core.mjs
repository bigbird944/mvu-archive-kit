// MVU 变量库管理插件 · 核心（v0.3）
// 纯逻辑：不碰 SillyTavern、不碰网络、不调用模型。外壳负责监听事件、读写变量、保存仓库。
// 规格见 插件规格书.md。所有函数处理的 before / after / variables 都是 stat_data 本身。

export const CORE_VERSION = '0.4.0';

export const DEFAULTS = Object.freeze({
  snapshotKeep: 3,     // 每个对象保留几份快照
  keepRounds: 3,       // 离场后在变量里再保留几层才移出
  backupInterval: 20,  // 每隔几层给整个变量库做一次备份；0 表示关闭
  backupKeep: 5,       // 保留几份整库备份
  logKeep: 200,
  recall: Object.freeze({ limit: 5, minNameLength: 2, maxChars: 600, mode: 'full', scanDepth: 2, caseSensitive: false }),
  lateRestore: 'absent', // 迟到读回：'absent' 只补插件自己移出的对象 / 'all' 被删除的也补 / 'off' 关闭
});

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
const clone = v => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const isNonNegInt = v => Number.isInteger(v) && v >= 0;
const UID_LIKE = /^[A-Za-z]{2,}[-_]?\d{3,}$/; // 形如 char00057 的编号，扫描时总是可以按编号命中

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
      }
    }
    let recallFields = null;
    if (c.recallFields !== undefined && c.recallFields !== null) {
      if (!Array.isArray(c.recallFields) || c.recallFields.some(f => typeof f !== 'string')) {
        errors.push(`${at}.recallFields 应为字段名数组`);
      } else recallFields = c.recallFields.slice();
    }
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
    return {
      id, path, label: str(c.label, `${at}.label`, false) || id,
      nameField: str(c.nameField, `${at}.nameField`, false),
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
      recallFields,
      uid: uidRule,
    };
  }).filter(Boolean);

  const r = isObj(raw.recall) ? raw.recall : {};
  const pick = (v, allowed, def, label) => {
    if (v === undefined) return def;
    if (!allowed.includes(v)) { errors.push(`${label} 只能是 ${allowed.map(x => x || '（空）').join(' / ')}`); return def; }
    return v;
  };
  const sm = isObj(raw.summary) ? raw.summary : {};
  const config = {
    version: 1,
    name: typeof raw.name === 'string' ? raw.name : '',
    collections,
    snapshotKeep: Math.max(1, num(raw.snapshotKeep, DEFAULTS.snapshotKeep, 'snapshotKeep')),
    backupInterval: num(raw.backupInterval, DEFAULTS.backupInterval, 'backupInterval'),
    backupKeep: Math.max(1, num(raw.backupKeep, DEFAULTS.backupKeep, 'backupKeep')),
    recall: {
      limit: num(r.limit, DEFAULTS.recall.limit, 'recall.limit'),
      minNameLength: Math.max(1, num(r.minNameLength, DEFAULTS.recall.minNameLength, 'recall.minNameLength')),
      maxChars: Math.max(50, num(r.maxChars, DEFAULTS.recall.maxChars, 'recall.maxChars')),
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
    // 什么时候把离场的对象移出变量：rounds = 离场满 keepRounds 层；user = 用户发出消息时（keepRounds 是再缓冲几轮，0 = 不缓冲）
    sweep: pick(raw.sweep, ['rounds', 'user'], 'rounds', 'sweep'),
    notes: normalizeNotes(raw.notes, errors),
  };
  return { config: errors.length ? null : config, errors };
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
  recallSummaries: 10, // 提到旧对象时，最多调出几条相关的旧摘要
  recallDigests: 10,   // 最多调出几条相关的旧总结（旧的大总结不限）
  openWarn: 12,        // 未了结超过几条时提醒模型清理
});
function normalizeNotes(raw, errors) {
  if (raw === undefined || raw === null || raw === false) return null;
  if (!isObj(raw)) { errors.push('notes 必须是对象'); return null; }
  const out = {};
  for (const [k, def] of Object.entries(NOTE_DEFAULTS)) {
    const v = raw[k];
    if (v === undefined) out[k] = def;
    else if (typeof def === 'string') { if (typeof v === 'string' && v) out[k] = v; else { errors.push(`notes.${k} 应为非空文字`); out[k] = def; } }
    else if (isNonNegInt(v)) out[k] = v;
    else { errors.push(`notes.${k} 应为非负整数`); out[k] = def; }
  }
  return out;
}

/** 没有任何适配配置时使用：只做整库备份（第 0 档） */
export function defaultConfig() {
  return normalizeConfig({ name: '未适配', collections: [] }).config;
}

/** 新建空仓库。仓库是普通对象，由外壳负责保存（建议存聊天变量）。 */
export function createStore() {
  return { version: 1, objects: {}, tracking: {}, backups: [], log: [], dex: {}, stubs: {}, seen: {} };
}

export function repairStore(store) {
  const s = isObj(store) ? store : {};
  if (!isObj(s.objects)) s.objects = {};
  if (!isObj(s.tracking)) s.tracking = {};
  if (!Array.isArray(s.backups)) s.backups = [];
  if (!Array.isArray(s.log)) s.log = [];
  if (!isObj(s.dex)) s.dex = {}; // 图鉴条目：{ name, keywords[], collection, floor, data }；生成逻辑在第二版
  if (!isObj(s.stubs)) s.stubs = {}; // 留桩：{ 集合id: { 键: 留桩时的楼层 } }
  if (!isObj(s.seen)) s.seen = {};   // { 集合id: { 键: 第一次见到它的楼层 } }
  s.version = 1;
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
export function rollback(store, floor) {
  repairStore(store);
  for (const [colId, entries] of Object.entries(store.objects)) {
    for (const [key, entry] of Object.entries(entries)) {
      entry.snapshots = (entry.snapshots || []).filter(s => s.floor < floor);
      if (!entry.snapshots.length) delete entries[key];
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
  if (isObj(store.notes)) { // 记事（core/notes.mjs）：摘要和「合并到第几条」的记号一起回退
    if (Array.isArray(store.notes.summaries)) store.notes.summaries = store.notes.summaries.filter(x => x.floor < floor);
    if (Array.isArray(store.notes.marks)) store.notes.marks = store.notes.marks.filter(x => x.floor < floor);
  }
  return store;
}

function isAbsent(col, item) {
  if (!col.presence || !isObj(item)) return false;
  const v = item[col.presence.field];
  return col.presence.absentValues.some(a => a === v);
}

function saveSnapshot(store, config, col, key, data, floor, reason) {
  const entries = (store.objects[col.id] ||= {});
  const entry = (entries[key] ||= { name: '', aliases: [], snapshots: [] });
  const seen = ((store.seen ||= {})[col.id] ||= {}); // 第一次见到这个对象是在第几层（大总结找事件起点用）
  if (!(key in seen)) seen[key] = floor;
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
  // 「live」是对象还在变量里时的最新一份，每个对象只留一份、总在最后；对象离开变量时，它被离开时那一份顶替
  entry.snapshots = entry.snapshots.filter(s => s.floor !== floor && s.reason !== 'live');
  entry.snapshots.push({ floor, reason, data: clone(data) });
  entry.snapshots.sort((a, b) => a.floor - b.floor);
  if (entry.snapshots.length > config.snapshotKeep) {
    entry.snapshots.splice(0, entry.snapshots.length - config.snapshotKeep);
  }
}

/** 这个对象现在是不是只剩一个「桩」（真正的数据在仓库里） */
function isStub(store, col, key) {
  return !!(store.stubs && store.stubs[col.id] && key in store.stubs[col.id]);
}
function clearStub(store, col, key) {
  if (!store.stubs[col.id]) return;
  delete store.stubs[col.id][key];
  if (!Object.keys(store.stubs[col.id]).length) delete store.stubs[col.id];
}

/** 找出「所在」链最终指向 rootKey 的所有对象（跨集合），含环保护 */
function collectOwned(config, lookup, rootKey) {
  const out = [];
  const seen = new Set([rootKey]);
  const queue = [rootKey];
  while (queue.length) {
    const owner = queue.shift();
    for (const col of config.collections) {
      if (!col.ownerField) continue;
      for (const [key, item] of lookup(col)) {
        if (seen.has(key) || !isObj(item) || item[col.ownerField] !== owner) continue;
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
 * - 到达备份间隔：给整个变量库做一份备份
 * - 迟到读回：有存档的对象在变量里重新出现（或桩被改动、解除离场）时，把存档里有、变量里缺的字段补回去，列入 merge
 * - 留桩：集合设置了 stubFields 时，移出不是删除，而是只留这几个字段（evict 项带 stub）
 * - 每轮全量存档（config.mirror）：变量里的每个对象，新出现的整份存下，有变化的换成最新的（原因记为 live）
 * - 投递口（集合的 inbox）：里面的对象存档后立刻移出
 * @param isUser  正在处理的是不是用户发出的那一层；config.sweep 为 user 时，只在这种楼层移出离场的对象
 * @returns {{ archived: object[], evict: object[], merge: object[], backedUp: boolean, mirrored: number }}
 */
export function onUpdateEnded({ store, config, before, after, floor, isUser = false }) {
  if (!isNonNegInt(floor)) throw new Error('floor 必须是非负整数');
  repairStore(store);
  rollback(store, floor);
  const result = { archived: [], evict: [], merge: [], backedUp: false, mirrored: 0 };
  const evicted = new Set();

  for (const col of config.collections) {
    const b = getPath(before, col.path);
    const a = getPath(after, col.path);
    const bItems = isObj(b) ? b : {};
    const aItems = isObj(a) ? a : {};
    const tracking = (store.tracking[col.id] ||= {});

    for (const key of Object.keys(bItems)) {
      if (key in aItems) continue;
      if (isStub(store, col, key)) { // 被删的只是桩，完整数据早已在仓库里，不能用桩去覆盖
        clearStub(store, col, key);
        delete tracking[key];
        addLog(store, floor, 'info', `${col.id}/${key} 的桩被删除，仓库里的存档保留`);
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
      let item = rawItem;
      const snap = latest(store.objects[col.id] && store.objects[col.id][key]);
      const stub = isStub(store, col, key);
      if (stub) {
        const pure = isObj(item) && Object.keys(item).every(k => (col.stubFields || []).includes(k));
        if (pure && isAbsent(col, item)) continue; // 仍是原样的桩：不计层数、不重复存档
        clearStub(store, col, key);
      }
      const wanted = stub || (!(key in bItems) && snap && config.lateRestore !== 'off'
        && (config.lateRestore === 'all' || snap.reason === 'absent' || snap.reason === 'overflow'));
      if (wanted && snap && isObj(item) && isObj(snap.data)) {
        const merged = clone(item);
        if (fillMissing(merged, snap.data)) {
          item = merged;
          result.merge.push({ collection: col.id, path: col.path, key, floor: snap.floor, data: merged });
        }
      }
      if (config.mirror) {
        const now = latest(store.objects[col.id] && store.objects[col.id][key]);
        if (!now || now.reason !== 'live' || JSON.stringify(now.data) !== JSON.stringify(item)) {
          saveSnapshot(store, config, col, key, item, floor, 'live');
          result.mirrored++;
        }
      }
      if (!isAbsent(col, item)) { delete tracking[key]; continue; }
      if (!(key in tracking)) tracking[key] = floor;
      // 一轮 = 用户一层 + 回复一层，所以按「用户发出时」清的时候，缓冲几轮要乘 2
      if (config.sweep === 'user' ? (!isUser || floor - tracking[key] < col.keepRounds * 2) : (floor - tracking[key] < col.keepRounds)) continue;
      const group = [{ col, key, item }, ...collectOwned(config, c => {
        const items = getPath(after, c.path);
        return isObj(items) ? Object.entries(items) : [];
      }, key)];
      for (const g of group) {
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
      const alive = Object.keys(aItems).filter(k => !evicted.has(`${col.id}\u0000${k}`) && !isStub(store, col, k));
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

  if (config.backupInterval > 0 && floor > 0 && floor % config.backupInterval === 0 && isObj(after)) {
    store.backups.push({ floor, data: clone(after) });
    if (store.backups.length > config.backupKeep) store.backups.splice(0, store.backups.length - config.backupKeep);
    result.backedUp = true;
  }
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

function latest(entry) {
  const s = entry && entry.snapshots;
  return s && s.length ? s[s.length - 1] : null;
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

/** 读取某个对象的存档；floor 省略时取最新一份 */
export function getArchived(store, collection, key, floor) {
  const entry = store && store.objects && store.objects[collection] && store.objects[collection][key];
  if (!entry) return null;
  const snap = floor === undefined ? latest(entry) : (entry.snapshots || []).find(s => s.floor === floor);
  return snap ? { floor: snap.floor, reason: snap.reason, name: entry.name, aliases: entry.aliases.slice(), data: clone(snap.data) } : null;
}

export function listBackups(store) {
  return (store && Array.isArray(store.backups) ? store.backups : []).map(b => ({ floor: b.floor }));
}

export function getBackup(store, floor) {
  const b = (store && Array.isArray(store.backups) ? store.backups : []).find(x => x.floor === floor);
  return b ? clone(b.data) : null;
}

/** 取最近几条消息拼成要扫描的文字（类似世界书的「扫描深度」） */
export function buildScanText(messages, depth) {
  const list = (Array.isArray(messages) ? messages : [messages]).filter(m => typeof m === 'string' && m);
  return list.slice(-Math.max(1, depth || 1)).join('\n');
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
 * @returns {{ kind: 'archive'|'dex', collection: string, key: string, name: string, matched: string }[]}
 */
export function scanTriggers({ store, config, variables, text, presetDex }) {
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
      const words = [entry.name, ...(entry.aliases || [])];
      if (col.matchKey || UID_LIKE.test(key)) words.push(key);
      const matched = best(words);
      if (matched) archive.push({ kind: 'archive', collection: col.id, key, name: entry.name || key, matched, _floor: snap.floor });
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
  return [...archive.slice(0, limit).map(({ _floor, ...h }) => h), ...dex.slice(0, limit)];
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

/** 把召回结果排成可以注入提示词的文字 */
export function formatRecall(items, config) {
  if (config.recall.mode === 'off') return '';
  if (config.recall.mode === 'index') return formatIndex((items || []).map(it => ({ ...it, kind: 'archive' })));
  const cols = new Map(config.collections.map(c => [c.id, c]));
  return (items || []).map(it => {
    const col = cols.get(it.collection);
    let data = it.data;
    if (col && col.recallFields && isObj(data)) {
      data = Object.fromEntries(col.recallFields.filter(f => f in data).map(f => [f, data[f]]));
    }
    let body = JSON.stringify(data);
    if (body.length > config.recall.maxChars) body = body.slice(0, config.recall.maxChars) + '…';
    const title = it.name === it.key ? it.name : `${it.name}（${it.key}）`;
    return `${title}｜第 ${it.floor} 层存档：${body}`;
  }).join('\n');
}
