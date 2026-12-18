import {experiences} from './experience.mjs';
import {readContext,resolve,view} from './read.mjs';
import {getPath,latestOf} from './core.mjs';

// 只把显式关联到窗口内事件的摘要列为依据。范围重叠的大总结不能当作引用。
function noteTrail(store, config, rows, limit) {
  const nc = config.notes, all = store.notes?.summaries || [], marks = store.notes?.marks || [];
  const result = {summaries:[],digests:[],events:[],omitted:0,deleted:0,unresolved:0};
  if (!nc) return result;
  const keys = new Set(rows.map(r => r.key));
  const matches = [];
  for (const [index,s] of all.entries()) {
    const via = Array.isArray(s.uids) ? s.uids.filter(id => keys.has(id)) : [];
    if (!via.length) continue;
    if (s.gone) { result.deleted++; continue; }
    if (!s.id) { result.unresolved++; continue; }
    matches.push({index, id:s.id, floor:s.floor, via});
  }
  const selected = matches.slice(-limit);
  result.omitted = matches.length - selected.length;
  result.summaries = selected.map(({index,...s}) => s);
  for (const [key,entry] of Object.entries(store.objects?.[nc.digest] || {})) {
    const snap = latestOf(entry);
    const i = marks.findIndex(m => m.floor === snap?.floor);
    const lo = i > 0 ? marks[i-1].count : 0, hi = marks[i]?.count;
    if (!Number.isInteger(lo) || !Number.isInteger(hi) || lo < 0 || lo > hi || hi > all.length) {
      result.unresolved++;
      continue;
    }
    if (marks[i].key && marks[i].key!==key) continue;
    const ids = selected.filter(x => marks[i].ids ? marks[i].ids.includes(x.id) : x.index >= lo && x.index < hi).map(x => x.id);
    if (ids.length) result.digests.push({key,floor:snap.floor,summaries:ids});
  }
  for (const [key,entry] of Object.entries(store.objects?.[nc.event] || {})) {
    const snap = latestOf(entry), origin = snap?.data?.来自;
    const via = [origin,...(Array.isArray(snap?.data?.关联对象) ? snap.data.关联对象 : []),
      ...(Array.isArray(snap?.data?.关键对象) ? snap.data.关键对象 : [])].filter(id => keys.has(id));
    const ids = selected.filter(x => all[x.index].uids.includes(key) ||
      (origin && all[x.index].uids.includes(origin))).map(x => x.id);
    if (via.length || ids.length) result.events.push({key,floor:snap.floor,via:[...new Set(via)],summaries:ids});
  }
  for (const list of [result.digests,result.events]) {
    list.sort((a,b) => a.floor-b.floor);
    if (list.length > limit) result.omitted += list.splice(0,list.length-limit).length;
  }
  return result;
}

// 只读对象沿革。调用者明确提供集合与字段，沿用已有读取层级和只写字段裁剪。
export function traceObject(snapshot,id,edges,limit=24){
  if(!snapshot?.config)return {status:'unavailable'};
  if(typeof id!=='string'||!snapshot.config.collections.some(c=>c.id===edges?.events)
    || !Array.isArray(edges?.fields)||!edges.fields.length||!edges.fields.every(f=>typeof f==='string'&&f.trim())
    || (edges.revoked !== undefined && !(typeof edges.revoked==='string' && edges.revoked.trim()))
    || !Number.isInteger(limit)||limit<1||limit>100)return {status:'invalid'};
  const ctx=readContext(snapshot);
  const get=k=>typeof k==='string'&&/^[a-z]+[0-9]+$/i.test(k)?view(ctx,resolve(ctx,k),'full'):null;
  const target=get(id);
  if(!target)return {status:'miss'};
  const home=target.data?.[edges.world]??target.key;
  const links=new Map(),refs=new Set();
  const collect=o=>{
    const list=o.data?.[edges.refs];
    if(Array.isArray(list))for(const key of list)refs.add(key);
  };
  for(const col of ctx.config.collections){
    if(![edges.events,edges.relations].includes(col.id)||col.inbox)continue;
    const keys=new Set([...Object.keys(ctx.store.objects?.[col.id]||{}),...Object.keys(getPath(ctx.vars,col.path)||{})]);
    for(const key of keys){
      const row=get(key);
      if(!row?.data||row.collection!==col.id||edges.world&&row.data[edges.world]!==home)continue;
      if(edges.fields.some(f=>[row.data[f]].flat().includes(id)))links.set(key,row);
    }
  }
  const rows=[...links.values()].slice(-limit);
  for(const row of rows)collect(row);
  const resolved=[...refs].map(get).filter(x=>x&&x.collection===edges.sources&&(!edges.world||x.data?.[edges.world]===home));
  const sources=resolved.filter(x=>!edges.revoked || getPath(x.data,edges.revoked)!==true);
  const extras={};
  if(edges.credits){
    const {path,owner,target:goal,origin}=edges.credits;
    if(![path,owner,goal,origin].every(k=>typeof k==='string'&&k.trim()))return {status:'invalid'};
    const seen=new Set();
    extras.credits=[];extras.duplicates=[];
    for(const row of rows){
      if(row.collection!==edges.events)continue;
      const entries=getPath(row.data,path);
      if(!Array.isArray(entries))continue;
      for(const item of entries){
        const fields=[item?.[owner],item?.[goal],item?.[origin]];
        if(!fields.every(x=>typeof x==='string'&&x.length)||!fields.includes(id))continue;
        const key=JSON.stringify(fields);
        if(seen.has(key))extras.duplicates.push(row.key);
        else extras.credits.push({event:row.key,item});
        seen.add(key);
      }
    }
  }
  const omitted=links.size-rows.length, missing=refs.size-resolved.length;
  const omittedSources=Math.max(0,sources.length-limit), revoked=resolved.length-sources.length;
  if (edges.notes === true) extras.notes=noteTrail(ctx.store,ctx.config,rows,limit);
  if (edges.experiences && ctx.config.notes?.experience) {
    const options = typeof edges.experiences==='object' ? edges.experiences : {};
    const history = experiences(snapshot,id,{...options,limit,...(edges.world && target.data?.[edges.world] ? {world:home} : {})});
    if (history.status==='invalid') return {status:'invalid'};
    extras.experiences = history;
    if (edges.notes && history.status==='hit') {
      const via = new Set(history.rows.flatMap(x=>x.data.关联事件||[]));
      for (const row of rows) via.add(row.key);
      extras.notes = noteTrail(ctx.store,ctx.config,[...via].map(key=>({key})),limit);
    }
  }
  const truncated=!!(extras.experiences?.omitted || omitted || omittedSources || extras.notes?.omitted);
  return structuredClone({status:'hit',target,rows,...extras,sources:sources.slice(-limit),omitted,missing,omittedSources,
    revoked,truncated,incomplete:!!(truncated || extras.experiences?.deleted || extras.experiences?.unresolved || missing || extras.notes?.deleted || extras.notes?.unresolved),
    window:{limit,matched:links.size,returned:rows.length}});
}
