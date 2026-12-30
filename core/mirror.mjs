// 按请求读取。不写聊天、不把镜像交回向量库。旧楼层只从该时点已归档的数据取值。
import { currentArchive, getArchived, makeMatcher, shapeData, visibleNames } from './core.mjs';
import { readContext, allObjects, publicPage, superseded } from './read.mjs';
import { retrievalOptions } from './retrieval.mjs';
import { lookup, project } from './projection.mjs';

function historical({store,config},floor) {
  const rows=[];
  for (const col of config.collections) {
    if (col.inbox) continue;
    for (const key of Object.keys(store.objects?.[col.id] || {})) {
      const snap=getArchived(store,col.id,key,floor);
      if (!snap || ['renamed','removed'].includes(snap.reason)) continue;
      rows.push({collection:col.id,key,floor:snap.floor,source:
        ['live','manual','correct','dupe','repair'].includes(snap.reason)?'variables':'archive',
        ...visibleNames(col,key,snap.name,snap.aliases),data:shapeData(col,snap.data,'full',key)});
    }
  }
  return rows;
}

export function buildMirror({store,config,variables,text='',semantic,floor}) {
  if (!config?.views || !store || (floor!==undefined && (!Number.isSafeInteger(floor)||floor<0))) return null;
  const ctx=readContext({store,config,variables});
  const historicalRead=floor!==undefined;
  const opt=Object.hasOwn(config,'retrieval') ? retrievalOptions(config.retrieval) : undefined;
  if (opt===null) return null;
  let rows=historicalRead ? historical(ctx,floor) : allObjects(ctx).filter(o=>!superseded(ctx,o));
  if (opt) rows=publicPage(ctx,rows,opt).items;
  if (!historicalRead) rows=rows.filter(r=>r.source!=='archive' || currentArchive(store,r.collection,r.key));
  const key=(col,id)=>JSON.stringify([col,id]);
  const names=new Map(rows.map(r=>[key(r.collection,r.key),r.name]));
  const ref=(col,id)=>names.get(key(col,id));
  const match=makeMatcher(text,config);
  const order=new Map((historicalRead ? [] : semantic?.objects || []).map((o,i)=>[key(o.collection,o.key),i+1]));
  const score=r=>[r.key,r.name,...r.aliases].some(w=>w && w.length>=config.recall.minNameLength && match(w))
    ? 0 : order.get(key(r.collection,r.key)) ?? Infinity;
  const result={};
  for (const [name,v] of Object.entries(config.views)) {
    let group=rows.filter(r=>r.collection===v.集合 && (!v.编号 || v.编号.includes(r.key)) &&
      (v.范围!=='当前' || r.source==='variables') && (v.范围!=='归档' || r.source==='archive') &&
      Object.entries(v.条件 || {}).every(([p,x])=>lookup(r.data,p)===x));
    if (v.范围==='相关') group=group.map(r=>[score(r),r]).filter(([n])=>Number.isFinite(n))
      .sort(([a],[b])=>a-b).map(([,r])=>r);
    const pairs=[];
    for (const r of group) {
      const data=project(r,v,ref);
      if (!Object.keys(data).length) continue;
      pairs.push([r.key,data]);
      if (pairs.length===v.上限) break;
    }
    result[name]=Object.fromEntries(pairs);
  }
  if (opt && JSON.stringify(result).length>opt.maxChars) return null;
  return structuredClone(result);
}

// 只转义 JSON 的字符串部分，不能破坏嵌套对象本身的闭合括号。
export function mirrorText(value) {
  return JSON.stringify(value ?? null).replace(/"(?:\\.|[^"\\])*"/g,
    s=>s.replace(/[<>{}]/g,c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0')));
}

export function expandMirror(data,read) {
  const pattern=/\{\{format_message_variable::mvukit_data(?:\.([^{}\r\n]+))?\}\}/gi;
  let loaded=false, mirror;
  const replace=s=>s.replace(pattern,(_,field)=>{
    if (!loaded) { mirror=read(); loaded=true; }
    return mirrorText(field ? lookup(mirror,field) : mirror);
  });
  if (typeof data?.prompt==='string') data.prompt=replace(data.prompt);
  if (Array.isArray(data?.prompt)) for (const msg of data.prompt) {
    if (typeof msg?.content==='string') msg.content=replace(msg.content);
    else if (Array.isArray(msg?.content)) for (const part of msg.content)
      if (part?.type==='text' && typeof part.text==='string') part.text=replace(part.text);
  }
  return loaded;
}
