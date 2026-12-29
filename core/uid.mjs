import { fieldGuard } from './full-check.mjs';
// MVU 变量库管理插件 · 自动编号（v0.4）
// 参考规范 §4.2「模型不碰新 uid」：模型遇到新对象时，用临时键「新#1」「新#2」……写进集合；
// 插件在「指令解析完成」、指令还没执行时，把临时键换成正式编号（前缀 + 5 位序号，如 char00057），
// 同一轮里所有引用它的地方（路径、写进去的值、整段对象里的归属字段）一并替换。
//
// 序号怎么来：不单独存计数器，每次现算「变量里、仓库里已经用过的最大序号 + 1」。
// 这样删楼、换 swipe 以后不会留空洞，也不会和已存档的对象撞号。变量里有 元信息.序号{前缀}（通用骨架）时顺带更新它。
//
// 纯逻辑：只改传进来的指令和变量，不碰酒馆。指令的形状依据 MVU 提交 571f5d6 的打包代码：
//   每条指令都有 args；补丁格式转成的指令里，路径是 ["a"]["b"] 写法，insert 是 [父路径, 键, 值的 JSON]，set 是 [路径, 值的 JSON]。

import { splitPath, getPath, presetPlayer } from './core.mjs';

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);

/** 临时键的样子：新#1、新#2…… */
export const TEMP_KEY = /新#\d+/g;
const isTemp = s => typeof s === 'string' && /^新#\d+$/.test(s);
const pad = n => String(n).padStart(5, '0');
const unquote = v => (typeof v === 'string' ? v.replace(/^\s*["'`]+|["'`]+\s*$/g, '') : v);
const parseValue = v => {
  if (typeof v !== 'string') return v;
  try { return JSON.parse(v); } catch { return unquote(v); }
};

/** 一条指令落在哪条路径上（insert 要把键拼上） */
export function commandTarget(c) {
  if (!isObj(c) || !Array.isArray(c.args)) return null;
  const base = splitPath(c.args[0]);
  if (c.type === 'insert' && c.args.length >= 3) return [...base, String(parseValue(c.args[1]))];
  return base;
}

/**
 * 已经用过的最大序号：变量里各编号集合的键、仓库里存过的键、元信息.序号。
 * floor = 这次在处理的楼层：仓库里「第一次出现在这一层或更晚」的对象不算——处理完这一层时它们会先被撤掉再重记
 * （同一层再处理一次变量时，上一次发的号还在仓库里，算进去就会跳号；12-11 实机 char00010 → char00011）。
 */
function usedMax(config, stat, store, prefix, floor) {
  let max = 0;
  const see = key => {
    const m = typeof key === 'string' && key.startsWith(prefix) ? /^(\d+)$/.exec(key.slice(prefix.length)) : null;
    if (m) max = Math.max(max, Number(m[1]));
  };
  for (const col of config.collections) {
    if (!col.uid) continue;
    const items = getPath(stat, col.path);
    if (isObj(items)) Object.keys(items).forEach(see);
  }
  const redo = (colId, key) => Number.isInteger(floor) && store && isObj(store.seen) && isObj(store.seen[colId]) && Number.isInteger(store.seen[colId][key]) && store.seen[colId][key] >= floor;
  for (const [colId, objects] of Object.entries((store && store.objects) || {})) if (isObj(objects)) Object.keys(objects).forEach(k => { if (!redo(colId, k)) see(k); });
  const counter = getPath(stat, '元信息.序号');
  if (isObj(counter) && Number.isInteger(counter[prefix])) max = Math.max(max, counter[prefix]);
  return max;
}

/**
 * 给插件自己建的对象发一个编号（不经过更新指令；现在只有单独写的大总结用）。
 * 和指令里的临时键一样往后排：变量、仓库里用过的、元信息.序号 里最大的再加 1。集合没有自动编号时返回 ''。
 */
export function nextUid({ config, stat, store, collection }) {
  const col = config && Array.isArray(config.collections) ? config.collections.find(c => c.id === collection) : null;
  const prefix = col && col.uid ? col.uid.prefix : '';
  if (!prefix) return '';
  return `${prefix}${pad(usedMax(config, isObj(stat) ? stat : {}, store, prefix) + 1)}`;
}

/**
 * 把这一轮指令里的临时键换成正式编号（会修改 commands 里的每条指令，以及 stat 里的 元信息.序号）。
 * @returns {{ assigned: { temp, uid, collection }[], dangling: string[], conflicts: { temp: string, reason: string, targets: string[] }[] }}
 *   dangling = 出现了、但没有任何一条指令在编号集合里新建它的临时键（原样留着，由外壳记日志）
 */
export function assignUids({ config, stat, store, commands, floor }) {
  const out = { assigned: [], dangling: [], conflicts: [] };
  const cols = (config && Array.isArray(config.collections) ? config.collections : []).filter(c => c.uid);
  if (!cols.length || !Array.isArray(commands) || !commands.length) return out;
  const text = JSON.stringify(commands);
  if (!/新#\d+/.test(text)) return out;

  // 一、哪些临时键出现在编号集合的路径里；同一临时键可以有多条字段更新，
  // 但不能在不同集合或多个对象根上复用。后者以前会静默共用一个正式编号。
  const found = new Map(); // 临时键 → { col, type, targets:Set, roots:Set, declarations:number }
  for (const c of commands) {
    const segs = commandTarget(c);
    if (!segs) continue;
    for (const col of cols) {
      const cs = splitPath(col.path);
      if (segs.length <= cs.length || !cs.every((s, i) => s === segs[i]) || !isTemp(segs[cs.length])) continue;
      const temp = segs[cs.length];
      const rec = found.get(temp) || { col: null, type: '', targets: new Set(), roots: new Set(), declarations: 0 };
      const target = `${col.id}:${segs.slice(0, cs.length + 1).join('.')}`;
      rec.targets.add(target);
      if (!rec.col) rec.col = col;
      if (rec.col.id !== col.id) rec.targets.add(`${rec.col.id}:${segs.slice(0, cs.length + 1).join('.')}`);
      if (segs.length === cs.length + 1) {
        rec.roots.add(target);
        if (c.type === 'insert' || c.op === 'insert') rec.declarations++;
      }
      const by = col.uid.by;
      if (by) {
        const rest = segs.slice(cs.length + 1);
        // insert 有两种写法：[父路径, 键, 值]（补丁格式转来的）和 [路径, 值]（_.insert 只写两个参数，12-13 自检）
        const value = parseValue(c.type === 'insert' && c.args.length >= 3 ? c.args[2] : c.args[1]);
        if (rest.length === 0 && isObj(value) && typeof value[by.field] === 'string') rec.type = value[by.field];
        else if (rest.length === 1 && rest[0] === by.field && typeof value === 'string') rec.type = value;
      }
      found.set(temp, rec);
    }
  }

  // 二、先筛掉冲突，再按临时键的数字顺序，同一前缀依次往后排
  const valid = [];
  for (const [temp, rec] of found) {
    const targetCollections = new Set([...rec.targets].map(x => x.split(':', 1)[0]));
    const duplicateRoot = rec.roots.size > 1 || rec.declarations > 1;
    if (targetCollections.size > 1 || duplicateRoot) {
      const reason = targetCollections.size > 1 ? '同一临时键被用于不同集合' : '同一临时键被用于多个新对象';
      out.conflicts.push({ temp, reason, targets: [...rec.targets].sort() });
      continue;
    }
    valid.push([temp, rec]);
  }
  if (out.conflicts.length) {
    const conflictTemps = new Set(out.conflicts.map(x => x.temp));
    const hasTemp = (v, temps) => typeof v === 'string'
      ? temps.has(v)
      : Array.isArray(v)
        ? v.some(x => hasTemp(x, temps))
        : isObj(v)
          ? Object.entries(v).some(([k, x]) => temps.has(k) || hasTemp(x, temps))
          : false;
    for (let i = commands.length - 1; i >= 0; i--) {
      const target = commandTarget(commands[i]);
      if (target?.some(seg => conflictTemps.has(seg)) || hasTemp(commands[i], conflictTemps)) commands.splice(i, 1);
    }
  }
  const next = {};
  const temps = valid.sort(([a], [b]) => Number(a.slice(2)) - Number(b.slice(2)));
  const map = new Map();
  for (const [temp, { col, type }] of temps) {
    const prefix = (col.uid.by && col.uid.by.map[type]) || col.uid.prefix;
    if (!prefix) continue;
    if (next[prefix] === undefined) next[prefix] = usedMax(config, stat, store, prefix, floor);
    next[prefix] += 1;
    const uid = `${prefix}${pad(next[prefix])}`;
    map.set(temp, uid);
    out.assigned.push({ temp, uid, collection: col.id });
  }
  const conflictTemps = new Set(out.conflicts.map(x => x.temp));
  for (const t of new Set(text.match(TEMP_KEY))) if (!map.has(t) && !conflictTemps.has(t)) out.dangling.push(t);
  if (!map.size) return out;

  // 三、替换：每条指令里所有文字（路径、键、值、原文）
  const swap = s => s.replace(TEMP_KEY, t => map.get(t) || t);
  const deep = v => (typeof v === 'string' ? swap(v) : Array.isArray(v) ? v.map(deep) : isObj(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [swap(k), deep(x)])) : v);
  for (const c of commands) {
    if (!isObj(c)) continue;
    if (Array.isArray(c.args)) c.args = c.args.map(deep);
    if (typeof c.full_match === 'string') c.full_match = swap(c.full_match);
  }

  // 四、通用骨架这类结构里有 元信息.序号：推进它
  const counter = getPath(stat, '元信息.序号');
  if (isObj(counter)) for (const [prefix, n] of Object.entries(next)) if (!(counter[prefix] >= n)) counter[prefix] = n;
  return out;
}

/** 过滤掉同轮已分配、但后续字段保护已经删掉的对象编号。 */
export function survivingCreated({ config, commands, assigned = [] }) {
  if (!Array.isArray(assigned) || !Array.isArray(commands)) return [];
  const out = [];
  for (const item of assigned) {
    const col = config?.collections?.find(c => c.id === item.collection);
    if (!col || typeof item.uid !== 'string') continue;
    const base = splitPath(col.path);
    const kept = commands.some(c => {
      if (!isObj(c) || ['delete', 'remove'].includes(c.type)) return false;
      const target = commandTarget(c);
      return Array.isArray(target) && target.length > base.length && base.every((s, i) => target[i] === s) && target[base.length] === item.uid;
    });
    if (kept) out.push(item.uid);
  }
  return out;
}

/**
 * 引用校验（第 18 条，参考规范 §4.3「指向不存在的编号就丢弃」）：这一轮指令写进去的值里，长得像编号（某个编号集合的前缀 + 5 位数字）、
 * 但变量里、仓库里都没有、这一轮也没新建的，是模型编出来或抄错的编号。
 *   整条指令的值就是这个编号（比如「归属」写成 char00099）→ 这条指令丢掉，字段保持原样
 *   值是一整个对象或列表，里面有这样的编号 → 只把那一项去掉，别的照写
 * 只在引用字段里看写进去的值。普通文字字段即使恰好等于编号外形也原样保留。
 * 要在 assignUids 之后调（临时键已经换成正式编号，算「这一轮新建的」）。会修改 commands（删掉的指令从数组里拿掉）。
 * @param created 这一轮新发的编号
 * @returns {{ dropped: { path: string, value: string }[], pruned: { path: string, value: string }[], unknownPaths: string[] }}
 */
export function checkReferences({ config, stat, store, commands, created = [] }) {
  const out = { dropped: [], pruned: [], unknownPaths: [] };
  const cols = (config && Array.isArray(config.collections) ? config.collections : []).filter(c => c.uid);
  if (!cols.length || !Array.isArray(commands) || !commands.length) return out;
  const prefixes = new Set();
  for (const c of cols) {
    if (c.uid.prefix) prefixes.add(c.uid.prefix);
    if (c.uid.by && isObj(c.uid.by.map)) for (const p of Object.values(c.uid.by.map)) prefixes.add(p);
  }
  if (!prefixes.size) return out;
  const idRe = new RegExp(`^(?:${[...prefixes].join('|')})\\d{5}$`);
  const known = new Set(created);
  const player = presetPlayer(stat, config, store);
  if (player) known.add(player.编号);
  for (const c of cols) { const items = getPath(stat, c.path); if (isObj(items)) Object.keys(items).forEach(k => known.add(k)); }
  for (const objs of Object.values((store && store.objects) || {})) if (isObj(objs)) Object.keys(objs).forEach(k => known.add(k));
  // 这一轮路径上写到的编号（比如 insert 一个带编号键的对象）也算有：它马上就会在变量里
  for (const c of commands) { const segs = commandTarget(c); if (segs) for (const s of segs) if (idRe.test(s)) { if (!known.has(s)) out.unknownPaths.push(s); } }
  for (const s of out.unknownPaths) known.add(s);
  const bad = v => typeof v === 'string' && idRe.test(v) && !known.has(v);
  const pathOf = c => (Array.isArray(c.args) ? String(c.args[0]) : '');
  const refField = /(?:归属|所在地|关系|关联|引用|编号|对象|事件|来源|来自|更正|定义|法则|效果|适用|编队|成员|人员|主体|客体|影响对象)$/u;
  const textField = /(?:名称|别名|公开名号|描述|内容|概要|说明|备注|地点|位置|场景|当前地点|现状|经过|结果|原因|起因|时间|日期|详情|状态)$/u;
  const colOf = segs => {
    let best = null, bestLen = -1;
    for (const col of cols) {
      const base = splitPath(col.path);
      if (segs.length >= base.length && base.every((s, i) => s === segs[i]) && base.length > bestLen) {
        best = col;
        bestLen = base.length;
      }
    }
    return best;
  };
  const fieldIs = (col, fields, fieldPath) => {
    if (!Array.isArray(fields) || !fields.length) return false;
    const full = fieldPath.join('.');
    const last = fieldPath.at(-1);
    return fields.some(f => f === full || f === last);
  };
  const declaredRule = (col, fieldPath) => {
    const parts = Array.isArray(fieldPath) ? fieldPath : splitPath(fieldPath);
    const match = (rules, rel) => {
      if (!isObj(rules)) return null;
      let best = null, score = -1;
      for (const [pattern, rule] of Object.entries(rules)) {
        const p = splitPath(pattern);
        if (p.length !== rel.length || p.some((x, i) => x !== '*' && x !== rel[i])) continue;
        const s = p.filter(x => x !== '*').length;
        if (s > score) { score = s; best = rule; }
      }
      return best;
    };
    const top = match(config?.fieldRules, parts);
    if (top) return top;
    if (!col) return null;
    const base = splitPath(col.path);
    const rel = base.every((s, i) => parts[i] === s) ? parts.slice(base.length + 1) : parts;
    return match(col.fieldRules, rel);
  };
  const isReferenceField = (col, fieldPath, inherited = false) => {
    const last = fieldPath.at(-1) || '';
    const declared = declaredRule(col, fieldPath);
    if (declared && typeof declared.reference === 'boolean') return declared.reference;
    if (fieldIs(col, col?.textFields, fieldPath)) return false;
    if (fieldIs(col, col?.referenceFields, fieldPath)) return true;
    if (col?.ownerField && last === col.ownerField) return true;
    if (last === config?.recall?.ownerField) return true;
    if (refField.test(last)) return true;
    if (textField.test(last)) return false;
    return inherited;
  };
  const prune = (v, path, col, fields = [], inherited = false) => {
    const active = isReferenceField(col, fields, inherited);
    if (Array.isArray(v)) {
      const keep = [];
      for (const x of v) {
        if (active && bad(x)) out.pruned.push({ path, value: x });
        else keep.push(prune(x, path, col, fields, active));
      }
      return keep;
    }
    if (isObj(v)) {
      const o = {};
      for (const [k, x] of Object.entries(v)) {
        const childFields = [...fields, k];
        const childPath = `${path}.${k}`;
        if (isReferenceField(col, childFields, active) && bad(x)) out.pruned.push({ path: childPath, value: x });
        else o[k] = prune(x, childPath, col, childFields, active);
      }
      return o;
    }
    return active && bad(v) ? undefined : v;
  };
  for (let i = commands.length - 1; i >= 0; i--) {
    const c = commands[i];
    if (!isObj(c) || !Array.isArray(c.args) || c.type === 'delete' || c.type === 'remove' || c.type === 'move') continue;
    // 值在哪个参数：insert 写三个参数时是第三个，其余是第二个（set 的 [路径, 旧值, 新值] 取最后一个）
    const at = c.type === 'insert' && c.args.length >= 3 ? 2 : c.args.length - 1;
    if (at < 1) continue;
    const raw = c.args[at];
    const value = parseValue(raw);
    const target = commandTarget(c) || [];
    const col = colOf(target);
    const base = col ? splitPath(col.path).length + 1 : 0;
    const fields = col && target.length > base ? target.slice(base) : target;
    if (bad(value) && isReferenceField(col, fields)) { out.dropped.push({ path: pathOf(c), value }); commands.splice(i, 1); continue; }
    if (!isObj(value) && !Array.isArray(value)) continue;
    const before = out.pruned.length;
    const next = prune(value, pathOf(c), col, fields, isReferenceField(col, fields));
    if (out.pruned.length !== before) c.args[at] = typeof raw === 'string' ? JSON.stringify(next) : next;
  }
  out.dropped.reverse();
  return out;
}

// 只对安装新版全面向的卡执行，原生 MVU 卡和旧结构沿用自己的协议。
export function guardFullCommands({stat,store,commands,created=[],meta={},config=null}) {
  const rejected=[];
  const diagnostics=[];
  if(!Array.isArray(commands))return rejected;
  let pending=created.slice();
  const deleteAt = (value, relative) => {
    if (!relative.length || !isObj(value)) return false;
    let cur = value;
    for (const key of relative.slice(0, -1)) {
      if (!cur || typeof cur !== 'object' || !(key in cur)) return false;
      cur = cur[key];
    }
    const key = relative.at(-1);
    if (!cur || typeof cur !== 'object' || !(key in cur)) return false;
    delete cur[key];
    return true;
  };
  // 新建被拒绝后，重新检查同轮其他指令对它的引用。
  for(;;){
    const check=fieldGuard({stat,store,created:pending,meta:{...meta,upFull:!!meta.upFull},declarations:config || meta?.declarations});
    let retry=false;
    for(let i=commands.length-1;i>=0;i--){
      const c=commands[i], path=commandTarget(c);
      if(!path?.length)continue;
      const remove=['delete','remove'].includes(c.type);
      const value=parseValue(c.args.at(-1));
      try {
        if(path.length===1 || (path[0]==='角色' && path.length===2 && !remove && c.type!=='insert'))throw Error(path.join('.')+' 不允许覆盖整表或整份档案');
        if(path[0]==='角色' && path.length===2 && !remove && (stat.角色?.[path[1]]||(!pending.includes(path[1])&&store?.objects?.角色?.[path[1]])))throw Error('该角色已存在，请逐字段修改');
        check(path,value,{remove,delta:['add','delta'].includes(c.type)});
      }catch(e){
        if (e.code === 'unknown-field') {
          const raw = c.args.at(-1);
          const parsed = parseValue(raw);
          const relative = Array.isArray(e.relative) ? e.relative : [];
          const rootWrite = c.type === 'insert' && c.args.length >= 3;
          if (rootWrite && relative.length && isObj(parsed) && deleteAt(parsed, relative)) {
            const next = typeof raw === 'string' ? JSON.stringify(parsed) : parsed;
            c.args[c.args.length - 1] = next;
            diagnostics.push({ path: e.path?.join('.') || path.join('.'), reason: '字段未登记，已跳过该字段并保留对象其余内容' });
            retry = true;
            continue;
          }
          rejected.push({command:c,reason:(e.message||'字段不存在')+'；请在卡的适配配置里声明字段规则'});
          commands.splice(i,1);
          if(c.type==='insert' && pending.includes(path.at(-1))){ pending=pending.filter(id=>id!==path.at(-1)); retry=true; }
          continue;
        }
        rejected.push({command:c,reason:e.message});
        commands.splice(i,1);
        if(c.type==='insert' && pending.includes(path.at(-1))){
          pending=pending.filter(id=>id!==path.at(-1));
          retry=true;
        }
      }
    }
    if(!retry){
      const out = rejected.reverse();
      if (diagnostics.length) out.diagnostics = diagnostics;
      return out;
    }
  }
}
