// A11. Read a selected set of snapshots. No calls to repair, sync, VM or persistence.
import {nodesOf,stateAt,same} from '../core/history.mjs';
export function browseHistory(store,{floor,allow,project,format,valid:check=()=>true,label}){
  if(!Number.isInteger(floor)||floor<0||!Array.isArray(allow)||typeof project!=='function'||typeof format!=='function')throw Error('缺少可见范围');
  // 一次失效即作废，包括校验器因旧视角已卸载而抛错的情况。
  let expired=false;
  function valid(){
    if(!expired){try{expired=!check()}catch{expired=true}}
    return !expired;
  }
  const permitted=new Set(allow),result=[];
  for(const [table,items] of Object.entries(store?.objects||{})){
    for(const [id,entry] of Object.entries(items||{})){
      if(!permitted.has(id))continue;
      const floors=[...new Set(nodesOf(entry).map(n=>n.floor).filter(n=>Number.isInteger(n)&&n>=0&&n<=floor))].sort((a,b)=>b-a);
      const at=n=>{
        if(!valid()||!floors.includes(n))return null;
        const snap=stateAt(entry,n);
        if (!snap?.data) return null;
        const raw = structuredClone(snap.data);
        if (table==='经历') {
          if (!permitted.has(raw.对象) || (raw._reply && store.floorSigs?.[snap.floor]!==raw._reply)) return null;
          delete raw._reply;
          for (const key of ['关联对象','关联事件']) if (Array.isArray(raw[key])) raw[key]=raw[key].filter(ref=>permitted.has(ref));
          if (!permitted.has(raw.更正)) delete raw.更正;
        }
        return project(table,id,raw)||null;
      };
      const data=at(floors[0]);if(!data)continue;
      const first=store.named?.[table]?.[id];
      const dex=Number.isInteger(first?.floor)&&first.floor>=0&&first.floor<=floor&&first.original?project(table,id,structuredClone(first.original)):null;
      const dexAt=n=>valid()&&dex&&Number.isInteger(n)&&n>=first.floor&&n<=floor?structuredClone(dex):null;
      const title=table==='关系'?format(data.主体)+' → '+format(data.客体)+' · '+format(data.身份||data.名称):
        table==='角色'&&label?label(id):format(data.名称||data.名||table);
      const sub=[data.身份,data.所在地,data.世界,data.阶段].filter(Boolean).map(v=>format(v)).join(' · ');
      const world= format(data.世界||''),aliases=format(data.公开名号||[]);
      // A12 旧页面持有的查询在切档、换扮或切换候选后不再返回资料。
      result.push({valid,at,dexAt,format:value=>valid()?format(value):'',
        get id(){return valid()?id:''},get table(){return valid()?table:''},
        get title(){return valid()?title:''},get sub(){return valid()?sub:''},
        get world(){return valid()?world:''},get aliases(){return valid()?aliases:''},
        get floors(){return valid()?[...floors]:[]},get dex(){return dexAt(floor)}});
    }
  }
  // 即使没有可见条目，也要能撤销搜索框。整页共用一次视角检查。
  Object.defineProperty(result,'valid',{value:valid});
  return result.sort((a,b)=>b.floors[0]-a.floors[0]);
}
// 关联记录取当时最近的一份。编号可能是单值或列表，不能做子串匹配。
export function sourcesAt(rows,cur,current){
  const data=cur.at(current);
  if(!data)return [];
  const has=(refs,id)=>Array.isArray(refs)?refs.includes(id):refs===id;
  return rows.flatMap(r=>{
    const floor=r.floors.find(n=>n<=current);
    if(floor==null||r===cur)return [];
    const record=r.at(floor);
    if(!record)return [];
    const linked=has(data.来源引用,r.id)||has(data.关联事件,r.id)||
      r.table==='经历'&&record.对象===cur.id||r.table==='事件'&&has(record.涉及,cur.id)||
      r.table==='关系'&&[record.主体,record.客体].includes(cur.id);
    return linked?[{id:r.id,table:r.table,floor,record}]:[];
  });
}
export function compareSnapshots(old,next,format){
  if(!old||!next)return [];
  return [...new Set([...Object.keys(old),...Object.keys(next)])].filter(k=>!same(old[k],next[k])).map(k=>k+'　'+format(old[k])+' → '+format(next[k]));
}
export function mountHistory(root,{model,target,state={},personal=false}){
  const doc=root.ownerDocument,s=state;
  let rows=model(),closed=false,observer;
  const attached=()=>root.contains(controls)&&root.contains(layout);
  function valid(){
    try{return !closed&&(rows.valid?rows.valid():rows.every(r=>!r.valid||r.valid()))}
    catch{return false}
  }
  function destroy(){
    closed=true;observer?.disconnect();controls.remove();layout.remove();rows=[];
  }
  function invalidate(){
    if(closed)return;
    if(attached()){
      for(const key of ['q','from','mode','table','world','scroll','limit','restore','recent','id','target','tab','floor','compare'])delete s[key];
      controls.before(el('p','记录已失效，请从当前聊天重新打开。'));
    }
    destroy();
  }
  const singleScroll=root.hasAttribute('data-simx-scroll');
  const initialRecent=[...(s.recent||[])];
  const scrollBox=()=>singleScroll?root:list;
  const el=(tag,t='',css='')=>{const e=doc.createElement(tag);e.textContent=t;e.style.cssText=css;return e};
  const item='min-height:44px;height:auto;white-space:normal;border-radius:10px;padding:9px 11px;font:inherit;line-height:1.45;box-sizing:border-box;color:#183e3b;min-width:0;border:1px solid #c9dcd3;background:white;overflow-wrap:anywhere;max-width:100%';
  function button(title,fn,on=false){
    const b=el('button',title,item+';cursor:pointer;text-align:left;'+(on?'color:white;background:#17574d':''));
    b.type='button';b.onclick=()=>{if(valid())fn();else invalidate()};return b;
  }
  if(target!==s.target||target&&target!==s.id){s.id=target;s.target=target;s.floor=null;s.compare=null;s.tab='存档'}
  const controls=el('div','','display:flex;gap:6px;flex-wrap:wrap;min-width:0'),layout=el('div','','display:grid;gap:10px;min-width:0;overflow-wrap:anywhere');
  const list=el('div'),detail=el('div');
  layout.append(list,detail);root.append(controls,layout);
  const search=el('input','',item+';width:100%');search.placeholder='查姓名、别名或地点';search.setAttribute('aria-label',search.placeholder);search.value=s.q||'';
  function filter(){s.limit=20;s.scroll=0;s.id=null;s.restore=null;render()}
  search.oninput=()=>{if(!valid())return invalidate();s.q=search.value;filter()};
  function select(label,key,values,fn){
    const sel=el('select','',item);sel.setAttribute('aria-label',label);sel.style.paddingRight='24px';sel.style.fontSize='max(14px,.85em)';
    for(const [v,n] of values){const op=el('option',n);op.value=v;sel.append(op)}
    sel.value=s[key]??values[0][0];sel.onchange=()=>{if(!valid())return invalidate();s[key]=sel.value;fn()};return sel;
  }
  s.mode??='存档';
  const tabs=['存档','图鉴'].map(mode=>button(mode,()=>{
    s.mode=mode;s.tab=mode;s.id=null;s.scroll=0;s.limit=20;render();
  }));
  function filters(){
    controls.replaceChildren(...tabs,search);
    for(const [name,k] of [['类别','table'],['世界','world']]){
      const values=[...new Set(rows.map(x=>x[k]).filter(Boolean))];
      if(!values.includes(s[k]))s[k]='';
      if(values.length>1)controls.append(select(name,k,[['','全部'+name],...values.map(v=>[v,v])],filter));
    }
    controls.append(from);
  }
  const from=el('input','',item+';width:6em;flex:1 1 5em;font-size:max(14px,.82em)');
  from.type='number';from.min=0;from.placeholder='起始楼层';from.setAttribute('aria-label',from.placeholder);
  from.value=s.from??'';from.oninput=()=>{if(!valid())return invalidate();s.from=from.value;filter()};filters();
  function render(){
    if(!valid()){invalidate();return}
    tabs.forEach(b=>{const selected=b.textContent===s.mode;
      b.setAttribute('aria-pressed',String(selected));b.style.background=selected?'#17574d':'white';b.style.color=selected?'white':'#183e3b'});
    let restore;
    const cur=rows.find(x=>x.id===s.id),narrow=singleScroll||root.clientWidth<550;
    layout.style.gridTemplateColumns=cur&&!narrow?'repeat(2,minmax(0,1fr))':'minmax(0,1fr)';
    list.replaceChildren();detail.replaceChildren();
    list.style.cssText='display:grid;grid-template-columns:minmax(0,1fr);grid-auto-rows:max-content;gap:7px;min-width:0;align-content:start;max-height:52dvh;overflow:auto;scroll-padding:4px;padding:2px;overscroll-behavior:contain';
    detail.style.cssText='display:grid;grid-template-columns:minmax(0,1fr);min-width:0;gap:10px;align-content:start';
    controls.style.display=narrow&&cur?'none':'flex';
    if(singleScroll){list.style.maxHeight='none';list.style.overflow='visible'}
    if(narrow&&cur)list.style.display='none';
    if(!cur)detail.style.display='none';
    const filtered=rows.filter(r=>(s.mode!=='图鉴'||r.dex)&&(!s.table||r.table===s.table)&&(!s.world||s.world===r.world)&&r.floors[0]>=Number(s.from||0)&&[r.title,r.aliases,r.sub].join(' ').includes(s.q||''));
    if(!filtered.length)list.append(el('p',s.mode==='图鉴'?(personal?'暂无匹配的本局图鉴。':'暂无匹配的初见图鉴。模板不计入已遇见的对象。'):'暂无匹配的已知存档。'));
    const recent=s.recent||[];
    // 返回时保留原顺序，避免刚查看的末项跳到视口外。
    const pinned=initialRecent;
    filtered.sort((a,b)=>Number(pinned.includes(b.id))-Number(pinned.includes(a.id)));
    for(const r of filtered.slice(0,s.limit||20)){
      const b=button('',()=>{
        s.scroll=scrollBox().scrollTop;s.id=r.id;s.floor=null;s.compare=null;s.tab=s.mode;s.recent=[r.id,...recent.filter(k=>k!==r.id)].slice(0,4);render();detail.querySelector('button')?.focus();
      },r===cur);
      const active=r===cur;
      b.style.cssText+=';display:grid;grid-template-columns:minmax(0,1fr) fit-content(42%);align-items:center;gap:3px 8px;width:100%';
      const meta='font-size:.89em;color:'+(active?'#e1faf4':'#496b68');
      b.append(el('strong',r.title,'font-weight:600;min-width:0'),
        el('span',r.table,meta+';padding:2px 6px;border-radius:5px;background:'+(active?'#286e66':'#e5f3ef')),
        el('span',[recent.includes(r.id)?'最近查看':'',r.sub,'第 '+r.floors[0]+' 楼'].filter(Boolean).join(' · '),meta+';grid-column:1/-1;min-width:0'));
      list.append(b);if(r.id===s.restore)restore=b;
    }
    if(filtered.length>(s.limit||20))list.append(button('显示更多',()=>{s.scroll=scrollBox().scrollTop;s.limit=(s.limit||20)+20;render()}));
    scrollBox().scrollTop=cur&&narrow?0:(s.scroll||0);
    if(restore){restore.focus({preventScroll:true});restore.scrollIntoView({block:'nearest'});s.restore=null}
    if(!cur){if(s.id)list.prepend(el('p','暂无该对象的可见记录。'));return}
    const {floors,at,format}=cur,bar=el('div','','display:flex;gap:5px;flex-wrap:wrap');
    if(!floors.includes(Number(s.floor))||s.floor==null)s.floor=floors[0];
    const current=Number(s.floor),data=at(current);
    detail.append(button('‹ '+s.mode+'列表',()=>{s.restore=s.id;s.id=null;render()}));
    if(!data){detail.append(el('p','记录已失效或不可见，请重新打开。'));return}
    const title=current===floors[0]?cur.title:format(data.名称||data.名||cur.table);
    detail.append(el('strong',title+' · '+cur.table),el('div','历史快照 · 第 '+current+' 楼'),bar);
    for(const tab of ['存档','图鉴','来源'])bar.append(button(tab,()=>{s.tab=tab;render();Array.from(detail.querySelectorAll('button')).find(b=>b.textContent===tab)?.focus({preventScroll:true})},(s.tab||'存档')===tab));
    const opts=floors.map(n=>[n,'第 '+n+' 楼']);
    function changeFloor(){s.compare=null;render();detail.querySelector('select')?.focus({preventScroll:true})}
    if(floors.length>1)detail.append(select('查看楼层','floor',opts,changeFloor));
    function show(obj){
      for(const [k,v] of Object.entries(obj||{}))detail.append(el('div',k+'　'+format(v),'border-bottom:1px solid #d5dfd9;padding-bottom:5px'));
    }
    if(s.tab==='图鉴'){
      const dex=cur.dexAt?cur.dexAt(current):current===floors[0]?cur.dex:null;
      detail.append(el('strong',personal?(dex?'本局获知的内容':'没有可见的图鉴内容'):(dex?'初见记录':'本楼尚未建立具名图鉴')));show(dex);return;
    }
    if(s.tab==='来源'){
      const refs=sourcesAt(rows,cur,current);
      if(!refs.length)detail.append(el('p','没有可见的来源或关联记录。'));
      for(const r of refs)detail.append(button(r.table+' · '+format(r.record.名称||r.record.名||r.table)+' · 第 '+r.floor+' 楼',()=>{s.id=r.id;s.tab='存档';s.floor=r.floor;s.compare=null;render()}));return;
    }
    const others=opts.filter(([n])=>n<current);
    if(others.length){
      if(!others.some(([n])=>n===Number(s.compare))||s.compare==null)s.compare=others[0][0];
      detail.append(el('strong','与更早记录对比'),select('对比楼层','compare',others,render));
      const other=Number(s.compare??others[0][0]),changes=compareSnapshots(at(other),data,format);
      detail.append(el('div','第 '+other+' 楼 → 第 '+current+' 楼'));
      detail.append(el('div',changes.join('\n')||'没有可对比的可见变化。','white-space:pre-wrap;background:#e5eee8;padding:10px;border-radius:8px'));
    }
    show(data);
  }
  render();
  const Resize=doc.defaultView?.ResizeObserver;
  if(!singleScroll&&Resize&&!closed){
    let narrow=root.clientWidth<550;
    observer=new Resize(()=>{
      if(!attached()){destroy();return}
      if(narrow!==(root.clientWidth<550)){
        if(!narrow||!s.id)s.scroll=list.scrollTop;
        narrow=!narrow;render();
      }
    });
    observer.observe(root);
  }
  return {attached,valid,invalidate,destroy,refresh(){
    if(!valid()){invalidate();return}
    const active=doc.activeElement;
    const prior=active===search||active===from?active:null;
    if(!s.id||!singleScroll&&root.clientWidth>=550)s.scroll=scrollBox().scrollTop;
    try{rows=model();filters();render();prior?.focus({preventScroll:true})}
    catch{invalidate()}
  }};
}
