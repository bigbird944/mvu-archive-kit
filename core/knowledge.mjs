// 卡内底稿只供裁定。玩家材料只能来自已确认的个人记录，不把底稿、原变量或可编辑图鉴合并回来。
import { createStore, recordObject, splitPath, stripHidden, UID_LIKE } from './core.mjs';
import { same } from './history.mjs';
import { stringHash } from './vector.mjs';

const object = x => !!x && typeof x === 'object' && !Array.isArray(x);
const id = s => typeof s === 'string' && !!s.trim() && !(s in Object.prototype);
const time = Number.isSafeInteger;
const kinds = ['variable','archive','summary','template','entry'];
const lists = ['intervals','events','consequences','discoveries'];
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

// 在临时账本上重放。整批校验通过后才允许外壳保存，重复批次不再生效。
export function appendBatch(ledger, batch, floor, config, entries) {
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
    for (const row of batch[name]) {
      requireThat(object(row) && id(row.id) && !ledger[name].some(x => x.id === row.id), '记录编号无效或重复');
      if (name === 'intervals') {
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
        if (row.kind === 'summary') {
          requireThat(typeof row.text === 'string');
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

// 先裁字段及未见过的编号，再建立名称、反向索引和关联。归属必须是明确的编号，禁止同名猜测。
function prune(value, visible) {
  if (typeof value === 'string') {
    const ids = value.match(/[A-Za-z]{2,}[-_]?\d{3,}/g) || [];
    return ids.every(k => visible.has(k)) ? value : undefined;
  }
  if (Array.isArray(value)) {
    const kept = value.map(x => prune(x,visible)).filter(x => x !== undefined);
    return value.length && !kept.length ? undefined : kept;
  }
  if (!object(value)) return value;
  const out = {};
  for (const [k,v] of Object.entries(value)) {
    if (k.startsWith('_') || prune(k,visible) === undefined) continue;
    const kept = prune(v,visible);
    if (kept !== undefined) out[k] = kept;
  }
  return Object.keys(value).length && !Object.keys(out).length ? undefined : out;
}

function material(row, config, visible) {
  const col = config.collections.find(c => c.id === row.collection);
  const allowed = new Set([row.key,...(row.refs || []).filter(ref=>visible.has(ref))]);
  const data = prune(stripHidden(col,row.data),allowed);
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

export function projectKnowledge(config, ledger, who, at) {
  const latest = ledger.batches.at(-1)?.batch;
  requireThat(id(who) && time(at) && latest && at <= latest.time, '尚无可用的已确认视角');
  const rows = new Map();
  for (const row of ledger.discoveries) {
    if (row.who === who && row.learned <= at && row.recorded <= at && row.asOf <= at) rows.set(row.key,row);
  }
  const visible = new Set([...rows.values()].filter(r => r.kind !== 'summary').map(r => r.key));
  // 一条资料若裁完后没有任何内容，它也不能在别人的字段里留下编号或空标题。
  const materials = new Map();
  let changed;
  do {
    changed = false;
    for (const key of visible) {
      const item = material(rows.get(key),config,visible);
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
      Object.assign(data,stripHidden(col,{消息截至:asOf}));
      pages.push({key,collection,asOf,data});
      (store.named[collection] ||= {})[key] = {floor,original:data};
    }
    recordObject(store,safe,collection,key,data,floor,kind === 'variable' ? 'live' : 'absent');
  }
  return {config:safe,store,variables,card:{},pages};
}
