import { fieldGuard } from './full-check.mjs';
import { collectionAt, fieldRuleAt, referenceAt } from './field-rules.mjs';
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

import { splitPath, getPath, presetPlayer, latestOf } from './core.mjs';

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);

/** 临时键的样子：新#1、新#2……，兼容中文模型常输出的全角井号和数字。 */
export const TEMP_KEY = /新[#＃][0-9０-９]+/g;
const toAsciiDigits = value => String(value).replace(/[０-９]/g, ch => String(ch.charCodeAt(0) - '０'.charCodeAt(0)));
export const normalizeTempKey = value => {
  if (typeof value !== 'string') return value;
  return /^新[#＃][0-9０-９]+$/.test(value) ? `新#${toAsciiDigits(value.slice(2))}` : value;
};
const isTemp = s => typeof s === 'string' && /^新#[0-9]+$/.test(normalizeTempKey(s));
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
  if (['delete','remove'].includes(c.type) && c.args.length===2 && isTemp(parseValue(c.args[1])))
    return [...base,parseValue(c.args[1])];
  return base;
}

// 仅用于插件已解析的 MVU 指令，不修改原消息正文。
function transformCommand(config, command, transform, collision, literal) {
  if (!isObj(command) || !Array.isArray(command.args)) return;
  const keyReference = parts => {
    const col=collectionAt(config,parts);
    const parent=parts.slice(0,-1),rule=fieldRuleAt(config,parent);
    if(col && parts.length===splitPath(col.path).length+1){
      if(col.uid || rule?.referenceKeys===true)return true;
      if(!rule && literal)literal(normalizeTempKey(parts.at(-1)));
      return false;
    }
    if(typeof rule?.referenceKeys==='boolean')return rule.referenceKeys;
    let active=null;
    for(let n=1;n<=parent.length;n++)active=referenceAt(config,parent.slice(0,n),active,{temporary:true});
    return active!==false;
  };
  const path = raw => {
    if(typeof raw!=='string' && !Array.isArray(raw))return raw;
    const parts=splitPath(raw);
    const next=parts.map((part,i)=>isTemp(part)&&keyReference(parts.slice(0,i+1))?transform(normalizeTempKey(part)):part);
    if(Array.isArray(raw))return next;
    if(parts.every((part,i)=>part===next[i]))return raw;
    // 没有文字键歧义时沿用原路径格式。受保护字典内采用 MVU 支持的括号格式逐段编码。
    if(parts.some((part,i)=>isTemp(part)&&!keyReference(parts.slice(0,i+1))))
      return next.map(part=>`[${JSON.stringify(part)}]`).join('');
    return raw.replace(/(^|[.\/[\]"'])((?:新[#＃][0-9０-９]+))(?=$|[.\/[\]"'])/g, (_, lead, token) => lead + transform(normalizeTempKey(token)));
  };
  command.args[0] = path(command.args[0]);
  const encoded = (raw, fn) => {
    const parsed = parseValue(raw), result = fn(parsed);
    if (JSON.stringify(parsed) === JSON.stringify(result)) return raw;
    return typeof raw === 'string' ? JSON.stringify(result) : result;
  };
  if (command.type === 'insert' && command.args.length >= 3 ||
      ['delete','remove'].includes(command.type) && command.args.length===2)
    command.args[1] = encoded(command.args[1], value => isTemp(value) && keyReference([...splitPath(command.args[0]),value]) ? transform(normalizeTempKey(value)) : value);
  if (command.type === 'move') { command.args[1] = path(command.args[1]); return; }
  if (['delete', 'remove'].includes(command.type)) return;
  const target = commandTarget(command);
  if (!target) return;
  let inherited = null;
  for (let n = 1; n < target.length; n++) inherited = referenceAt(config, target.slice(0, n), inherited, {temporary:true});
  const walk = (value, parts, inherited = null) => {
    const active = referenceAt(config, parts, inherited, {temporary:true});
    if (typeof value === 'string') return active !== false && isTemp(value) ? transform(normalizeTempKey(value)) : value;
    if (Array.isArray(value)) return value.map((v, i) => walk(v, [...parts, String(i)], active));
    if (!isObj(value)) return value;
    const root = config.collections.find(c => {
      const base = splitPath(c.path);
      return base.length === parts.length && base.every((x,i)=>x===parts[i]);
    });
    const keys = !!root?.uid || (fieldRuleAt(config, parts)?.referenceKeys ?? (!root && active !== false));
    const seen = new Set();
    return Object.fromEntries(Object.entries(value).map(([key, v]) => {
      const next = keys && isTemp(key) ? transform(normalizeTempKey(key)) : key;
      if (seen.has(next)) collision([...parts,next]);
      seen.add(next);
      return [next, walk(v, [...parts, next], active)];
    }));
  };
  for (let at = 1; at < command.args.length; at++) {
    if (command.type === 'insert' && command.args.length >= 3 && at === 1) continue;
    command.args[at] = encoded(command.args[at], value => walk(value, target, inherited));
  }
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
  const n = usedMax(config, isObj(stat) ? stat : {}, store, prefix) + 1;
  return prefix + pad(config.player?.key === prefix + pad(n) ? n+1 : n);
}

// 建档证明只看同一集合、同一对象上的实际写入。不能用进度、引用或删除替代建档。
const operation = c => c.type || c.op;
const writesValue = c => ['insert','set','replace'].includes(operation(c)) && c.args.length >= 2;
function isRootWrite(config,c,path) {
  const col=collectionAt(config,path);
  return writesValue(c) && (col ? path.length===splitPath(col.path).length+1 : path.length===2);
}
function records(config, commands, wanted) {
  const found = new Map();
  for (const command of commands) {
    const path=commandTarget(command);
    if(!path)continue;
    const col=collectionAt(config,path);
    if(!col?.uid)continue;
    const n=splitPath(col.path).length,key=path[n];
    if(!wanted(key))continue;
    const rec=found.get(key) || {col,targets:new Set(),rows:[],roots:0};
    rec.targets.add(col.id+':'+path.slice(0,n+1).join('.'));
    const tail=path.slice(n+1);
    if(!tail.length && writesValue(command))rec.roots++;
    rec.rows.push({command,tail});
    found.set(key,rec);
  }
  return found;
}
function creation(rec) {
  const {col,rows,roots}=rec;
  const fields=new Map();
  let invalidRoot=false, deleted=false;
  // 先看根声明，再合并逐字段写入，允许同轮前置引用及后写名称。
  for(const {command,tail} of rows)if(!tail.length){
    if(!writesValue(command)){deleted=true;continue;}
    const data=parseValue(command.args.at(-1));
    if(!isObj(data)){invalidRoot=true;continue;}
    for(const [k,v] of Object.entries(data))fields.set(k,v);
  }
  const rootFields=new Map(fields);
  for(const {command,tail} of rows)if(tail.length===1){
    if(writesValue(command))fields.set(tail[0],parseValue(command.args.at(-1)));
    else if(['delete','remove','move'].includes(operation(command)))fields.delete(tail[0]);
  }
  const name=col.nameField || (!roots && !col.requiredFields?.length ? (fields.has('姓名')?'姓名':'名称') : '');
  const required=[...new Set([name,...(col.requiredFields||[])].filter(Boolean))];
  const absent=(values,k)=>{
    const v=values.get(k);
    return k===name ? typeof v!=='string'||!v.trim()||isTemp(v)
      : v==null || typeof v==='string'&&!v.trim() || Array.isArray(v)&&!v.length || isObj(v)&&!Object.keys(v).length;
  };
  const missing=required.filter(k=>absent(fields,k) || col.requireRoot && absent(rootFields,k));
  const reason=deleted?'删除、移动或增减不能声明临时对象，请核对旧档后使用正式编号'
    : invalidRoot?'新档必须写入对象，不能只写标量或列表'
    : col.requireRoot && !rootFields.size?'此集合要求在对象根路径一次建档'
    : missing.length?'建档缺少有效字段「'+missing.join('、')+'」'
    : !fields.size?'空对象不能建档':'';
  return {fields,required,missing,reason,type:fields.get(col.uid.by?.field)};
}

// 仅在同集合给出有明确依据的候选，不按顺序、部分文本或编号尾数自动关联旧档。
function priorHints(col,fields,stat,store,floor) {
  const name=fields.get(col.nameField), explicit=fields.get('uid') || fields.get('编号');
  if(!explicit && !(typeof name==='string' && name.trim()))return [];
  const live=getPath(stat,col.path) || {}, archive=store?.objects?.[col.id] || {};
  const hits=[];
  for(const key of new Set([...Object.keys(live),...Object.keys(archive)])){
    const entry=archive[key], snap=latestOf(entry);
    if(!Object.hasOwn(live,key) && (snap?.reason==='removed'||Number.isInteger(floor)&&store?.seen?.[col.id]?.[key]>=floor))continue;
    const data=live[key] || snap?.data || entry?.head || {};
    const names=[data[col.nameField] ?? entry?.name,...(col.aliasFields||[]).flatMap(k=>[data[k]].flat())];
    if(!Object.hasOwn(live,key))names.push(...(entry?.aliases||[]));
    if(key===explicit || typeof name==='string' && name.trim() && names.some(n=>typeof n==='string'&&n.trim()===name.trim()))
      hits.push(key);
  }
  return hits;
}

export function assignUids({ config, stat, store, commands, floor, onIssue, excluded = new Set() }) {
  const out = { assigned: [], dangling: [], conflicts: [] };
  if (!config?.collections?.some(c=>c.uid) || !Array.isArray(commands) || !commands.length) return out;
  const collisions=new Map();
  const clash=(c,path)=>collisions.set(c,{code:'key-collision',path,
    reason:'临时编号转换后字典键重复，请合并同一对象的字段再提交'});
  const mentions=new Map(), encountered=new Set();
  for(const c of commands){
    const keys=new Set();
    transformCommand(config,c,k=>{keys.add(k);encountered.add(k);return k;},path=>clash(c,path),k=>encountered.add(k));
    mentions.set(c,keys);
  }
  const found=records(config,commands,isTemp);
  const invalid=new Map(), unique=new Map();
  // 显式新建的正式编号也参与同轮重名检查，但不参与发号。
  const candidates=new Map(found);
  for(const [id,rec] of records(config,commands,k=>!isTemp(k))){
    const {col,rows}=rec;
    if(!col.uniqueName || !col.nameField || !rows.some(r=>!r.tail.length && operation(r.command)==='insert'))continue;
    if(![col.uid.prefix,...Object.values(col.uid.by?.map||{})].some(p=>p && id.startsWith(p) && /^\d{5,}$/.test(id.slice(p.length))))continue;
    if(Object.hasOwn(getPath(stat,col.path)||{},id) || Object.hasOwn(store?.objects?.[col.id]||{},id))continue;
    candidates.set(id,rec);
    for(const {command} of rows)mentions.get(command).add(id);
  }
  for(const [temp,rec] of candidates){
    const {col,roots,targets}=rec, info=creation(rec);
    let reason=info.reason,code='incomplete-creation';
    const explicit=info.fields.get('uid') || info.fields.get('编号');
    const hints=(reason || explicit || col.uniqueName) ? priorHints(col,info.fields,stat,store,floor) : [];
    if(targets.size>1 || roots>1){
      reason=targets.size>1?'同一临时键被用于不同集合':'同一临时键被用于多个新对象';
      code='uid-conflict';
      out.conflicts.push({temp,reason,targets:[...targets].sort()});
    }else if(excluded.has(temp)){
      reason='建档指令被字段或引用检查拒收，请修正原始建档后再引用';
      code='filtered-creation';
    }else if(hints.length && (col.uniqueName || hints.includes(explicit))){
      reason='存在匹配的旧档，请核对后使用正式编号，不能用临时键重复建档';
      code='existing-record';
    }
    if(!reason && col.uniqueName && col.nameField){
      const nameKey=JSON.stringify([col.id,info.fields.get(col.nameField).trim()]);
      const first=unique.get(nameKey);
      if(first){
        code='duplicate-name';reason='同一集合声明名称唯一，请核对同轮重名对象并只保留一份建档';
        invalid.set(first,{code,temp:first,reason,collection:col.id});
      }else unique.set(nameKey,temp);
    }
    if(reason){
      const expected=info.required.length?info.required:['非空对象'];
      invalid.set(temp,{code,temp,collection:col.id,expected,missing:info.missing,candidates:hints,
        reason:temp+' '+reason+'。请核对旧档并沿用原编号，或在 /'+splitPath(col.path).join('/')+'/'+temp+
          ' 用 insert 写入新对象'+(hints.length?'。待核对编号 '+hints.join('、'):'')});
    }
  }
  for(const temp of encountered)if(!found.has(temp)){
    out.dangling.push(temp);
    invalid.set(temp,{code:'undeclared-temp',temp,reason:temp+' 未声明，请在同轮编号集合里建档或改用已核对的正式编号'});
  }
  for (;;) {
    out.assigned = [];
    // 冲突或拒收可能连带移除另一份新档。只在新增无效临时号时重查，循环互引本身合法。
    let changed;
    do{
      changed=false;
      for(let i=commands.length-1;i>=0;i--){
        const c=commands[i], issue=collisions.get(c) || [...mentions.get(c)].map(k=>invalid.get(k)).find(Boolean);
        if(!issue)continue;
        const path=commandTarget(c)||[];
        const detail={path,...issue};
        (out.rejected??=[]).push(detail);
        onIssue?.({command:c,issue:detail});
        commands.splice(i,1);
      }
      const kept=records(config,commands,isTemp);
      for(const [temp,rec] of found)if(!invalid.has(temp)){
        const after=kept.get(temp);
        if(!after || rec.roots>after.roots || creation(after).reason){
          invalid.set(temp,{code:'filtered-creation',temp,reason:temp+' 的建档依赖已失效，请修正冲突或缺失的临时编号'});
          changed=true;
        }
      }
    }while(changed);
    // 同一新档的根声明晚于子字段时，只重排该档占用的槽位，避免根写入覆盖前面的字段。
    const positions=new Map(commands.map((c,i)=>[c,i]));
    const surviving=records(config,commands,isTemp);
    for(const rec of surviving.values()){
      const root=rec.rows.findIndex(r=>!r.tail.length);
      if(root<=0)continue;
      const slots=rec.rows.map(r=>positions.get(r.command));
      const ordered=rec.rows.map(r=>r.command);
      ordered.unshift(...ordered.splice(root,1));
      slots.forEach((slot,i)=>{commands[slot]=ordered[i];});
    }
    const next = {};
    // 混用显式根 insert 和自动编号时，不能占用已明确声明给其他对象的号。
    const reserved = new Set(config.player ? [config.player.key] : []);
    for (const c of commands) {
      const path=commandTarget(c);
      if(!path || c.type!=='insert')continue;
      const col=collectionAt(config,path);
      if(col?.uid && path.length===splitPath(col.path).length+1 && !isTemp(path.at(-1)))reserved.add(path.at(-1));
    }
    const temps = [...surviving].filter(([temp])=>!invalid.has(temp)).sort(([a], [b]) => Number(a.slice(2)) - Number(b.slice(2)));
    const map = new Map();
    for (const [temp, rec] of temps) {
      const {col}=rec, {type}=creation(rec);
      const prefix = col.uid.by && Object.hasOwn(col.uid.by.map,type) ? col.uid.by.map[type] : col.uid.prefix;
      if (!prefix) continue;
      if (next[prefix] === undefined) next[prefix] = usedMax(config, stat, store, prefix, floor);
      do { next[prefix] += 1; } while(reserved.has(prefix+pad(next[prefix])));
      const uid = `${prefix}${pad(next[prefix])}`;
      map.set(temp, uid);
      out.assigned.push({ temp, uid, collection: col.id });
    }
    if (!map.size) return out;

    // 先在指令副本上试换号。若又发现碰撞，剔除指令和依赖，再从原序号重算。
    const trial = commands.map(c => {
      if (!Array.isArray(c?.args)) return c;
      const draft = {...c,args:c.args.slice()};
      transformCommand(config,draft,key=>map.get(key)||key,path=>clash(c,path));
      return draft;
    });
    if (commands.some(c=>collisions.has(c))) continue;
    commands.forEach((c,i)=>{ if (c !== trial[i]) c.args=trial[i].args; });
    // full_match 只用于显示原指令，保留旧的诊断行为，不作为写入数据。
    for (const c of commands) if (typeof c?.full_match === 'string')
      c.full_match = c.full_match.replace(TEMP_KEY, key => map.get(normalizeTempKey(key)) || key);

    // 四、通用骨架这类结构里有 元信息.序号：推进它
    const counter = getPath(stat, '元信息.序号');
    if (isObj(counter)) for (const [prefix, n] of Object.entries(next)) if (!(counter[prefix] >= n)) counter[prefix] = n;
    return out;
  }
}

/** 过滤掉同轮已分配、但后续字段保护已经删掉的对象编号。 */
export function survivingCreated({ config, commands, assigned = [] }) {
  if (!Array.isArray(assigned) || !Array.isArray(commands)) return [];
  const ids=new Set(assigned.map(item=>item.uid));
  const kept=records(config,commands,key=>ids.has(key));
  return assigned.filter(item=>{
    const rec=kept.get(item.uid);
    return rec && rec.col.id===item.collection && rec.targets.size===1 && rec.roots<=1 && !creation(rec).reason;
  }).map(item=>item.uid);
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
export function checkReferences({ config, stat, store, commands, created = [], onIssue = null }) {
  const out = { dropped: [], pruned: [], unknownPaths: [] };
  const cols = (config && Array.isArray(config.collections) ? config.collections : []).filter(c => c.uid);
  if (!cols.length || !Array.isArray(commands) || !commands.length) return out;
  const prefixes = new Set();
  for (const c of cols) {
    if (c.uid.prefix) prefixes.add(c.uid.prefix);
    if (c.uid.by && isObj(c.uid.by.map)) for (const p of Object.values(c.uid.by.map)) prefixes.add(p);
  }
  if (!prefixes.size) return out;
  const idRe = new RegExp(`^(?:${[...prefixes].join('|')})\\d{5,}$`);
  const known = new Set(created);
  const player = presetPlayer(stat, config, store);
  if (player) known.add(player.编号);
  for (const c of cols) { const items = getPath(stat, c.path); if (isObj(items)) Object.keys(items).forEach(k => known.add(k)); }
  for (const objs of Object.values((store && store.objects) || {})) if (isObj(objs)) Object.keys(objs).forEach(k => known.add(k));
  // 正式编号的根 insert 同样要有合格的建档数据，关系路径不能自证存在。
  for(const [key,rec] of records(config,commands,k=>idRe.test(k))){
    const {col,roots,rows}=rec;
    const prefixes=[col.uid.prefix,...Object.values(col.uid.by?.map || {})];
    if(roots===1 && rec.targets.size===1 && rows.some(r=>!r.tail.length&&operation(r.command)==='insert')
       && prefixes.includes(key.replace(/\d+$/,'')) && !creation(rec).reason)known.add(key);
  }
  for (const c of commands) { const segs = commandTarget(c); if (segs) for (const s of segs) if (idRe.test(s) && !known.has(s) && !out.unknownPaths.includes(s)) out.unknownPaths.push(s); }
  const bad = v => typeof v === 'string' && idRe.test(v) && !known.has(v);
  const pathOf = c => (Array.isArray(c.args) ? String(c.args[0]) : '');
  let currentCommand;
  const note = (kind, path, value, parts = splitPath(path)) => {
    out[kind].push({path,value});
    onIssue?.({command:currentCommand,kind,path:parts.slice(),value});
  };
  const prune = (v, path, col, fields = [], inherited = false) => {
    const active = referenceAt(config, fields, inherited);
    if (Array.isArray(v)) {
      const keep = [];
      for (const [i, x] of v.entries()) {
        const child = [...fields, String(i)];
        if (referenceAt(config, child, active) && bad(x)) note('pruned', `${path}.${i}`, x, child);
        else keep.push(prune(x, `${path}.${i}`, col, child, active));
      }
      return keep;
    }
    if (isObj(v)) {
      const o = {};
      const keys = fieldRuleAt(config, fields)?.referenceKeys ?? active;
      for (const [k, x] of Object.entries(v)) {
        if (keys && bad(k)) { note('pruned', `${path}.${k}`, k, [...fields,k]); continue; }
        const childFields = [...fields, k];
        const childPath = `${path}.${k}`;
        if (referenceAt(config, childFields, active) && bad(x)) note('pruned', childPath, x, childFields);
        else o[k] = prune(x, childPath, col, childFields, active);
      }
      return o;
    }
    return active && bad(v) ? undefined : v;
  };
  for (let i = commands.length - 1; i >= 0; i--) {
    const c = commands[i];
    if (!isObj(c) || !Array.isArray(c.args) || c.type === 'delete' || c.type === 'remove' || c.type === 'move') continue;
    currentCommand = c;
    // 值在哪个参数：insert 写三个参数时是第三个，其余是第二个（set 的 [路径, 旧值, 新值] 取最后一个）
    const at = c.type === 'insert' && c.args.length >= 3 ? 2 : c.args.length - 1;
    if (at < 1) continue;
    const raw = c.args[at];
    const value = parseValue(raw);
    const target = commandTarget(c) || [];
    const col = collectionAt(config, target);
    const fields = target;
    // 数组下标、关系键等直接写法必须继承父引用字段的语义。
    let inherited = null, invalidKey = false;
    for (let n = 1; n < fields.length; n++) {
      const parent=fields.slice(0,n);
      inherited=referenceAt(config,parent,inherited);
      if ((fieldRuleAt(config,parent)?.referenceKeys ?? inherited) && bad(fields[n])) {
        note('dropped',pathOf(c),fields[n],fields.slice(0,n+1));
        invalidKey=true;
        break;
      }
    }
    if (invalidKey) { commands.splice(i,1); continue; }
    if (bad(value) && referenceAt(config, fields, inherited)) { note('dropped', pathOf(c), value, fields); commands.splice(i, 1); continue; }
    if (!isObj(value) && !Array.isArray(value)) continue;
    const before = out.pruned.length;
    const next = prune(value, fields.join('.'), col, fields, referenceAt(config, fields, inherited));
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
        const col=collectionAt(config,path);
        if (config?.player && col?.id===config.player.collection &&
            path.length===splitPath(col.path).length+1 && path.at(-1)===config.player.key)
          throw Error('玩家对象只能逐字段修改');
        const key=col && path[splitPath(col.path).length];
        if(key && created.includes(key) && !pending.includes(key)){
          throw Error('该编号的原始建档已被拒收，请修正建档后再写子字段');
        }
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
          rejected.push({command:c,reason:(e.message||'字段不存在')+'；请在卡的适配配置里声明字段规则',code:e.code,path:e.path,actual:value});
          commands.splice(i,1);
          if(isRootWrite(config,c,path) && pending.includes(path.at(-1))){ pending=pending.filter(id=>id!==path.at(-1)); retry=true; }
          continue;
        }
        rejected.push({command:c,reason:e.message,code:e.code,path:e.path,expected:e.expected,actual:e.actual});
        commands.splice(i,1);
        if(isRootWrite(config,c,path) && pending.includes(path.at(-1))){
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
