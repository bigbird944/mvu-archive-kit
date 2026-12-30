// 卡内底稿只供裁定。玩家材料只能来自已确认的个人记录，不把底稿、原变量或可编辑图鉴合并回来。
import { createStore, recordObject, splitPath, stripHidden, UID_LIKE } from './core.mjs';
import { same } from './history.mjs';
import { stringHash } from './vector.mjs';

const object = x => !!x && typeof x === 'object' && !Array.isArray(x);
const id = s => typeof s === 'string' && !!s.trim() && !(s in Object.prototype);
const time = Number.isSafeInteger;
const kinds = ['variable','archive','summary','template','entry','sharedTemplate'];
const lists = ['intervals','events','consequences','sharedTemplates','discoveries'];
function requireThat(ok, reason = '记录格式或编号不符') {
  if (!ok) throw Error(reason);
}

// 保证保存后重开得到的仍是同一份数据。拒绝特殊键、非 JSON 数值和循环引用。
export function checkData(value, parents = new Set()) {
  if (value === null || ['string','boolean'].includes(typeof value) || Number.isFinite(value)) return;
  requireThat(Array.isArray(value) || (object(value) && Object.getPrototypeOf(value) === Object.prototype));
  requireThat(!parents.has(value) && (!Array.isArray(value) || Object.keys(value).length === value.length));
  parents.add(value);
  for (const [key,v] of Object.entries(value)) {
    requireThat(id(key) && key !== 'prototype');
    checkData(v,parents);
  }
  parents.delete(value);
}

export function edition(book, pin) {
  requireThat(book?.schema === 1 && id(book.work) && id(book.current) && Array.isArray(book.editions),
    '缺少可用的随卡史料或格式版本不符');
  const version = pin ? pin.version : book.current;
  const found = book.editions.filter(x => x?.version === version);
  requireThat(id(version) && found.length === 1 && Array.isArray(found[0].entries), '未找到唯一的存档史料版本');
  const entries = new Map();
  checkData(found[0]);
  for (const row of found[0].entries) {
    requireThat(id(row?.id) && !entries.has(row.id), '史料编号无效或重复');
    entries.set(row.id,row);
  }
  const identity = {work:book.work,version,checksum:stringHash(JSON.stringify(found[0]))};
  requireThat(!pin || same(pin,identity), '作品或原版史料内容已变化，请核对旧版');
  return {identity,entries};
}

export function emptyLedger() {
  return {batches:[],intervals:[],events:[],consequences:[],discoveries:[]};
}

// 发布前拒收内部字段，防止连同原批次保存后，放宽隐藏设置又露出来。
function hasInternalField(value) {
  return value !== null && typeof value === 'object' &&
    Object.entries(value).some(([k,v]) => k.startsWith('_') || hasInternalField(v));
}

function sharedDefinition(ledger, row) {
  const definition = ledger.sharedTemplates?.find(t => t.id === row.key);
  requireThat(definition && definition.publishedAt <= row.learned, '获知时尚未发布此版共享模板');
  requireThat(row.collection === definition.collection && !Object.hasOwn(row,'data'),
    '共享模板须沿用发布集合，个人记录不能附带正文');
  return definition;
}

// 在临时账本上重放。整批校验通过后才允许外壳保存，重复批次不再生效。
export function appendBatch(ledger, batch, floor, config, entries, {replay = false} = {}) {
  checkData(batch);
  requireThat(object(batch) && id(batch.id) && id(batch.observer) && time(batch.time) &&
    Object.keys(batch).every(k => ['id','observer','time',...lists].includes(k)));
  const prior = ledger.batches.find(b => b.batch.id === batch.id);
  if (prior) {
    requireThat(same(prior.batch,batch), '批次编号已被其他内容使用');
    return false;
  }
  requireThat(!ledger.batches.length || ledger.batches.at(-1).batch.time <= batch.time, '不能倒写世界时');
  for (const name of lists) {
    if (!Object.hasOwn(batch,name)) continue;
    requireThat(Array.isArray(batch[name]));
    if (name === 'sharedTemplates') ledger.sharedTemplates ??= [];
    for (const row of batch[name]) {
      requireThat(object(row) && id(row.id) && !ledger[name].some(x => x.id === row.id), '记录编号无效或重复');
      if (name === 'sharedTemplates') {
        // 一版一号，批次时间就是发布时间。只接受独立的公开正文，不取发布者资料。
        const col = config.collections.find(c => c.id === row.collection);
        requireThat(col && !col.inbox && UID_LIKE.test(row.id) && id(row.publisher) && object(row.data) &&
          Object.keys(row).every(k => ['id','publisher','collection','data'].includes(k)), '共享模板发布格式不符');
        // 重开时按现有配置重新裁剪，收紧隐藏范围不会使整个旧档失效。
        if (!replay) {
          requireThat(!hasInternalField(row.data) && same(stripHidden(col,row.data,row.id),row.data),
            '共享模板不能发布隐藏或内部字段');
          requireThat(typeof row.data[col.nameField] === 'string' && row.data[col.nameField].trim(),
            '共享模板必须有公开名称');
        }
        ledger.sharedTemplates.push({...row,publishedAt:batch.time,floor});
        continue;
      } else if (name === 'intervals') {
        requireThat(id(row.subject) && time(row.from) && time(row.to) && row.from < row.to && row.to <= batch.time);
        requireThat(!ledger.intervals.some(x => x.subject === row.subject && x.from < row.to && row.from < x.to),
          '同一对象的处理区间重叠');
      } else if (name === 'events') {
        requireThat(time(row.at) && row.at <= batch.time);
      } else if (name === 'consequences') {
        requireThat(id(row.subject) && ledger.events.some(x => x.id === row.event), '后果缺少共同事件');
        requireThat(!ledger.consequences.some(x => x.event === row.event && x.subject === row.subject),
          '同一事件对同一对象只能结算一次');
      } else {
        requireThat(id(row.who) && id(row.source) && id(row.key) && kinds.includes(row.kind) &&
          time(row.asOf) && time(row.learned) && time(row.recorded) &&
          row.asOf <= row.learned && row.learned <= row.recorded && row.recorded <= batch.time,
          '发现缺少来源、人物或有效时间');
        if (row.entry !== undefined) requireThat(entries.has(row.entry), '史料引用无效');
        requireThat(row.refs === undefined || Array.isArray(row.refs) && row.refs.every(id));
        if (row.textCodes !== undefined) {
          requireThat(['archive','variable','entry'].includes(row.kind) && Array.isArray(row.textCodes) &&
            row.textCodes.every(v => typeof v === 'string' && /^[A-Z]{2,8}-?\d{3,4}$/.test(v)) &&
            new Set(row.textCodes).size === row.textCodes.length, '正文型号应逐项列出且不可重复');
        }
        if (row.kind === 'summary') {
          requireThat(typeof row.text === 'string');
        } else if (row.kind === 'sharedTemplate') {
          sharedDefinition(ledger,row);
        } else {
          const col = config.collections.find(c => c.id === row.collection);
          requireThat(col && id(col.id) && object(row.data) && UID_LIKE.test(row.key) &&
            (row.kind !== 'variable' || !col.inbox), '资料缺少有效集合、编号或内容');
        }
        const old = ledger.discoveries.filter(x => x.who === row.who && x.key === row.key).at(-1);
        if (old) requireThat(old.collection === row.collection && old.recorded <= row.recorded &&
          (old.kind === row.kind || [old.kind,row.kind].every(k => ['archive','variable'].includes(k))),
          '不能混用同一人物的资料编号');
        if (row.corrects !== undefined) requireThat(old?.id === row.corrects, '只能更正本人同条资料的上一版');
      }
      ledger[name].push({...row,floor});
    }
  }
  for (const row of batch.discoveries || []) {
    for (const ref of row.refs || []) {
      requireThat(ledger.discoveries.some(d => d.who === row.who && d.kind !== 'summary' &&
        d.key === ref && d.recorded <= row.recorded), '关联对象尚未获知');
    }
  }
  ledger.batches.push({floor,batch});
  return true;
}

// 卡端逐条确认的短型号只豁免正文字符串，不参与编号授权。真实对象和已配置前缀优先。
const comparable = key => key.replace(/[-_]/g,'').toUpperCase();
function reservedCodes(config,ledger,entries) {
  const reserved = new Set();
  const reserve = key => { if (typeof key === 'string' && UID_LIKE.test(key)) reserved.add(comparable(key)); };
  // 底稿即使从未被引用也占用编号。只查锁定版本的键，不读取正文。
  for (const key of entries.keys()) reserve(key);
  for (const c of config.collections) if (c.uid) {
    for (const prefix of [c.uid.prefix,...Object.values(c.uid.by?.map ?? {})]) reserved.add(prefix.toUpperCase());
  }
  for (const row of ledger.discoveries) {
    reserve(row.key);
    reserve(row.who);
    reserve(row.id);
  }
  for (const {batch} of ledger.batches) {
    reserve(batch.id);
    reserve(batch.observer);
  }
  for (const name of ['sharedTemplates','intervals','events','consequences']) {
    for (const row of ledger[name] || []) {
      reserve(row.id);
      reserve(row.publisher);
      reserve(row.subject);
    }
  }
  return reserved;
}

// 先裁字段及未见过的编号，再建立名称、反向索引和关联。归属必须是明确的编号，禁止同名猜测。
function prune(value, visible, codes, original = value) {
  if (typeof value === 'string') {
    for (const {0:key,index} of value.matchAll(/[A-Za-z]{2,}[-_]?\d{3,}/g)) {
      if (visible.has(key)) continue;
      // 只给整段型号例外。RX100A、RX100-123 等不能从 RX100 借用许可。
      if (!codes?.has(key) || /[\w-]/.test(value.charAt(index-1)) ||
          /[\w-]/.test(value.charAt(index+key.length))) return undefined;
    }
    return value;
  }
  if (Array.isArray(value)) {
    const kept = value.map((x,i) => x === null && original[i] !== null ? undefined : prune(x,visible,codes,original[i])).filter(x => x !== undefined);
    return value.length && !kept.length ? undefined : kept;
  }
  if (!object(value)) return value;
  const out = {};
  for (const [k,v] of Object.entries(value)) {
    if (k.startsWith('_') || prune(k,visible) === undefined) continue;
    const kept = prune(v,visible,codes,original[k]);
    if (kept !== undefined) out[k] = kept;
  }
  return Object.keys(original).length && !Object.keys(out).length ? undefined : out;
}

function material(row, config, visible, reserved) {
  const col = config.collections.find(c => c.id === row.collection);
  const allowed = new Set([row.key,...(row.refs || []).filter(ref=>visible.has(ref))]);
  const codes = row.textCodes && new Set(row.textCodes.filter(code =>
    !reserved.has(comparable(code)) && !reserved.has(code.match(/^[A-Z]+/)[0])));
  const data = prune(stripHidden(col,row.data,row.key),allowed,codes,row.data);
  if (!data) return null;
  // 不让名称匹配绕过明确的指向，特别是重名的物主和模板。
  for (const field of [col.ownerField || config.recall.ownerField,col.commonField].filter(Boolean)) {
    if (!Object.hasOwn(data,field)) continue;
    const refs = [data[field]].flat().filter(x => allowed.has(x) && x !== row.key);
    if (!refs.length) delete data[field];
    else data[field] = Array.isArray(data[field]) ? refs : refs[0];
  }
  if (!Object.keys(data).length) return null;
  if (row.kind === 'template' && !(typeof data[col.nameField] === 'string' && data[col.nameField])) return null;
  return {col,data};
}

export function projectKnowledge(config, ledger, who, at, entries) {
  const latest = ledger.batches.at(-1)?.batch;
  requireThat(id(who) && time(at) && latest && at <= latest.time, '尚无可用的已确认视角');
  const rows = new Map();
  for (const row of ledger.discoveries) {
    if (row.who === who && row.learned <= at && row.recorded <= at && row.asOf <= at) rows.set(row.key,row);
  }
  // 仅对本人此时有效的授权展开公开正文，沿用本人 refs 和模板的全部裁剪规则。
  const visible = new Set();
  for (const [key,row] of rows) {
    if (row.kind === 'summary') continue;
    visible.add(key);
    if (row.kind === 'sharedTemplate') {
      rows.set(key,{...row,kind:'template',data:sharedDefinition(ledger,row).data});
    }
  }
  // 一条资料若裁完后没有任何内容，它也不能在别人的字段里留下编号或空标题。
  const materials = new Map();
  const reserved = Array.from(rows.values()).some(r=>r.textCodes?.length) ? reservedCodes(config,ledger,entries) : null;
  let changed;
  do {
    changed = false;
    for (const key of visible) {
      const item = material(rows.get(key),config,visible,reserved);
      if (item) materials.set(key,item);
      else {
        visible.delete(key);
        materials.delete(key);
        changed = true;
      }
    }
  } while (changed);
  const store = createStore(), variables = {}, pages = [];
  store.notes = {summaries:[],marks:[]};
  store.named = {};
  const safe = {...config,dex:{...config.dex,templates:{}},
    notes:config.notes && {...config.notes,mergeAt:0}};
  for (const r of rows.values()) {
    const {key,collection,floor,kind,asOf} = r;
    if (kind === 'summary') {
      const uids = (r.refs || []).filter(x=>visible.has(x));
      const text = prune(r.text,new Set(uids));
      if (text) store.notes.summaries.push({id:key,text,floor,uids});
      continue;
    }
    if (!materials.has(key)) continue;
    const {col,data} = materials.get(key);
    if (kind === 'template') {
      store.dex[key] = {collection,name:data[col.nameField],data,keywords:[],hints:{}};
      continue;
    }
    if (kind === 'variable') {
      let bag = variables;
      for (const part of splitPath(col.path)) {
        requireThat(id(part));
        bag = bag[part] ||= {};
      }
      bag[key] = data;
    }
    if (kind === 'entry') {
      Object.assign(data,stripHidden(col,{消息截至:asOf},key));
      pages.push({key,collection,asOf,data});
      (store.named[collection] ||= {})[key] = {floor,original:data};
    }
    recordObject(store,safe,collection,key,data,floor,kind === 'variable' ? 'live' : 'absent');
  }
  return {config:safe,store,variables,card:{},pages};
}
