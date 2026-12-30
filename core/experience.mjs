// 经历只认明确的对象键。用快照所在楼作确认楼，时间原样保留。
import {getPath, latestOf, recordObject, stripHidden, PLAYER_ID, presetPlayer} from './core.mjs';
import {nextUid} from './uid.mjs';
import {same} from './history.mjs';

const text = x => typeof x === 'string' && x.trim() !== '';
const fields = ['对象','来源','名称','时间','世界','起因','经过','结果','更正'];
const eventIds = (nc, config) => new Set([nc.open,nc.event,config.summaryLinks?.collection,
  ...(nc.eventCollections || ['事件']),...(nc.closures || []).map(r=>r.collection)]);

function resolveKey(store, config, stat, key, floor) {
  if (!text(key) || /^新#/.test(key) || key in Object.prototype) return null;
  if (key === PLAYER_ID && stat?.主角?.编号 === PLAYER_ID) {
    const data = presetPlayer(stat,config,store);
    return data ? {col:{id:'主角'},data} : null;
  }
  const hits = [];
  for (const col of config.collections) {
    const raw = getPath(stat,col.path)?.[key];
    const entry = store.objects[col.id]?.[key];
    const snap = latestOf(entry);
    const data = raw ?? (snap && snap.floor <= floor ? snap.data : null);
    if (data && typeof data === 'object') hits.push({col,data});
  }
  return hits.length === 1 ? hits[0] : null;
}

function validate(raw, resolve, nc, events) {
  const owner = resolve(raw?.对象);
  if (!owner || owner.col.inbox) return '主体编号不存在、重复或指向投递口';
  if (!['初始','剧情','补全'].includes(raw.来源) || !text(raw.名称) || !(text(raw.经过) || text(raw.结果)))
    return '需要来源、名称和经过或结果';
  if (fields.some(k=>raw[k] != null && typeof raw[k] !== 'string')) return '文字字段格式不对';
  if (raw.更正) {
    const old = resolve(raw.更正);
    if (old?.col.id !== nc.experience || old.data.对象 !== raw.对象) return '更正须指向同一主体的原经历';
  }
  const world = raw.世界 || owner.data.世界 || (owner.col.id === '世界' ? raw.对象 : '');
  if (world && (!text(world) || owner.data.世界 && owner.data.世界 !== world ||
      (raw.世界 && !owner.data.世界 && resolve(world)?.col.id !== '世界'))) return '世界无法核对';
  for (const k of ['关联对象','关联事件']) {
    if (raw[k] == null) continue;
    if (!Array.isArray(raw[k])) return k + '应为编号列表';
    for (const id of raw[k]) {
      const ref = resolve(id);
      if (!ref || (k === '关联对象' ? ref.col.inbox : !events.has(ref.col.id)) ||
          (world && ref.data.世界 && world !== ref.data.世界)) return k + '不存在、集合不符或世界冲突';
    }
  }
  const data = Object.fromEntries(fields.filter(k=>text(raw[k])).map(k=>[k,raw[k]]));
  if (world) data.世界 = world;
  for (const k of ['关联对象','关联事件']) if (raw[k]?.length) data[k] = [...new Set(raw[k])];
  return data;
}

export function collectExperiences({store,config,stat,before,floor,sig='',result}) {
  const nc = config.notes;
  if (!nc?.experience) return;
  const col = config.collections.find(c=>c.id === nc.experience);
  const box = getPath(stat,col.path) || {};
  const resolve = key => resolveKey(store,config,stat,key,floor);
  const events = eventIds(nc,config);
  const existing = store.objects[col.id] || {};
  const used = new Set(Object.values(existing).map(latestOf).filter(s=>s?.floor === floor)
    .map(s=>JSON.stringify(s.data)));
  function accept(key, raw, automatic=false) {
    const correction = raw?.更正 && latestOf(store.objects[col.id]?.[raw.更正]);
    const data = raw?.更正 && (!correction || correction.floor>floor || Object.values(store.objects[col.id]||{})
      .some(entry=>latestOf(entry)?.data?.更正===raw.更正 && entry!==existing[key]))
      ? '更正须指向尚未被替代的正式经历' : validate(raw,resolve,nc,events);
    let error = typeof data === 'string' ? data : '';
    if (!new RegExp('^'+col.uid.prefix+'[0-9]{5,}$').test(key) ||
        config.collections.some(c=>c!==col && (Object.hasOwn(getPath(stat,c.path)||{},key) || store.objects[c.id]?.[key])))
      error = '经历编号无效或冲突';
    if (!error && !data.世界 && data.来源==='剧情') {
      const world = stat?.当前场景?.当前世界;
      if (world && resolve(world)?.col.id==='世界') data.世界 = world;
    }
    if (sig && !error) data._reply = sig;
    const old = latestOf(existing[key]);
    if (old && !same(old.data,data)) error = '编号已用，请另投更正';
    if (error) {
      (result.invalid ||= []).push({key,error});
      return;
    }
    const fingerprint = JSON.stringify(data);
    if (!old && !used.has(fingerprint)) {
      recordObject(store,config,col.id,key,data,floor);
      result.archived.push({collection:col.id,key,reason:'inbox'});
      used.add(fingerprint);
    }
    if (!automatic) result.evict.push({collection:col.id,path:col.path,key});
  }
  for (const [key,row] of Object.entries(box)) accept(key,row);
  for (const {collection,field} of nc.changes || []) {
    const c = config.collections.find(x=>x.id===collection);
    for (const [id,row] of Object.entries(getPath(stat,c.path)||{})) {
      const a = getPath(stripHidden(c,getPath(before,c.path)?.[id],id),field);
      const b = getPath(stripHidden(c,row,id),field);
      if (a == null || b == null || typeof a === 'object' || typeof b === 'object' || same(a,b)) continue;
      accept(nextUid({config,stat,store,collection:col.id}),
        {对象:id,来源:'剧情',名称:field+'变化',结果:String(a)+' → '+String(b)},true);
    }
  }
}

// 查询不补建历史，也不把关联对象当成经历主体。
export function experiences({store,config,variables={},floor=Infinity}, id, options={}) {
  const nc = config?.notes, col = config?.collections.find(c=>c.id===nc?.experience);
  if (!col) return {status:'unavailable',rows:[],omitted:0};
  const {limit=24,offset=0,time,event,world,brief=false} = options || {};
  if (!text(id) || !Number.isInteger(limit) || limit<1 || limit>100 || !Number.isInteger(offset) || offset<0 ||
      [time,event,world].some(x=>x != null && !text(x))) return {status:'invalid',rows:[],omitted:0};
  const target = resolveKey(store,config,variables,id,floor);
  if (!target || target.col.inbox) return {status:'miss',rows:[],omitted:0};
  const home = target.data.世界 || (target.col.id === '世界' ? id : '');
  const matches = [], superseded = new Set();
  let unresolved = 0;
  for (const [key,entry] of Object.entries(store.objects[col.id] || {})) {
    const s = latestOf(entry);
    if (!s || s.floor>floor || s.data?.对象!==id) continue;
    const d = stripHidden(col,s.data,key);
    if (!d.对象 || !d.名称) continue;
    if (s.data._reply && store.floorSigs?.[s.floor] !== s.data._reply) { unresolved++; continue; }
    if (s.data.更正) superseded.add(s.data.更正);
    if ((home && home!==s.data.世界) || (world && world!==d.世界)) continue;
    for (const field of ['关联事件','关联对象']) if (Array.isArray(d[field])) {
      d[field] = d[field].filter(ref=>{
        const x = resolveKey(store,config,variables,ref,floor);
        const ok = x && (!x.data.世界 || !d.世界 || x.data.世界===d.世界) &&
          (field==='关联事件' ? eventIds(nc,config).has(x.col.id) : !x.col.inbox);
        if (!ok) unresolved++;
        return ok;
      });
    }
    if (time && !d.时间?.includes(time) || event && !d.关联事件?.includes(event)) continue;
    const data = brief ? Object.fromEntries(['名称','时间','来源','结果'].filter(k=>d[k]).map(k=>[k,d[k]])) : d;
    delete data._reply;
    matches.push({key,floor:s.floor,data});
  }
  const active = matches.filter(row=>!superseded.has(row.key)).sort((a,b)=>a.floor-b.floor);
  const end = Math.max(0,active.length-offset);
  const rows = active.slice(Math.max(0,end-limit),end);
  const deleted = (store.notes?.deletedExperiences || []).filter(x=>x.owner===id && (!world || x.world===world)).length;
  return {status:'hit',rows,matched:active.length,omitted:active.length-rows.length,deleted,unresolved};
}
