import test from 'node:test';
import assert from 'node:assert/strict';
import * as core from '../core/core.mjs';
import {assignUids} from '../core/uid.mjs';
import {experiences} from '../core/experience.mjs';
import {buildEvolution,formatEvolution} from '../core/evolve.mjs';
import {buildNotesBlock,collectNotes,buildEventRequest,recordEvent,trackClosures,failEvent} from '../core/notes.mjs';
import {traceObject} from '../core/trace.mjs';
import {exportCheckpoint,recoverCopy} from '../core/recovery.mjs';
import {createRuntime} from '../shell/runtime.mjs';
import {messageSig} from '../core/reply.mjs';

const collections = [
  ...['人','物','组织','事件','工程'].map((id,i)=>({id,path:id,nameField:'名称',uidPrefix:['char','item','org','event','task'][i]})),
  ...['总结','大总结','经历'].map((id,i)=>({id,path:'记事.'+id,inbox:true,uidPrefix:['sum','evt','exp'][i]}))
];
function setup(notes={}) {
  const {config,errors} = core.normalizeConfig({collections,notes:{experience:'经历',...notes},backupInterval:1});
  assert.deepEqual(errors,[]);
  return {config,store:core.createStore(),stat:{人:{char00001:{名称:'林山',债务:0},char00002:{名称:'林山'}},
    物:{item00001:{名称:'剑',状态:'完好'}},组织:{org00001:{名称:'守军'}},事件:{event00001:{名称:'守城',涉及:['char00001']}},
    记事:{摘要:[],经历:{},总结:{},大总结:{}}}};
}
const fact = (对象='char00001',结果='开医馆')=>({对象,来源:'补全',名称:'转行',时间:'王历125年',结果});
function commit(f,floor=1,before={},sig='') {
  const result = core.onUpdateEnded({...f,after:f.stat,before,floor,sig});
  core.applyEvictions(f.stat,result.evict);
  return result;
}
test('新店主和两段初始经历共用同轮临时编号，四件套停用与重启，前缀冲突',()=>{
  const f=setup();
  const cmd=(path,n,data)=>({type:'insert',args:[path,JSON.stringify('新#'+n),JSON.stringify(data)],reason:'json_patch'});
  const commands=[cmd('["人"]',1,{名称:'店主',债务:0}),...[2,3].map(n=>cmd('["记事"]["经历"]',n,
    {...fact('新#1',n===2?'随船经商':'还清贷款'),来源:'初始'}))];
  assignUids({...f,commands});
  for (const [i,c] of commands.entries()) (i ? f.stat.记事.经历 : f.stat.人)[JSON.parse(c.args[1])]=JSON.parse(c.args[2]);
  assert.equal(commit(f).invalid,undefined);
  const copy=JSON.parse(JSON.stringify(f));
  assert.deepEqual(experiences(copy,'char00003').rows.map(r=>r.data.结果),['随船经商','还清贷款']);
  assert.equal(copy.stat.人.char00003.债务,0);
  assert.deepEqual(copy.stat.记事.经历,{});
  const old=core.normalizeConfig({collections:collections.slice(0,-1),notes:{}}).config;
  assert.equal(experiences({...copy,config:old},'char00003').status,'unavailable');
  assert.equal(experiences(copy,'char00003').matched,2);
  assert.ok(core.normalizeConfig({collections:[...collections,{id:'重复',path:'重复',uidPrefix:'exp'}],notes:{experience:'经历'}}).errors.length);
});
test('第156楼确认旧事，多个主体共用事件，同名者与旁观者不认领，查阅不改档',()=>{
  const f=setup(), ids=['char00001','item00001','org00001'];
  ids.forEach((id,i)=>f.stat.记事.经历['exp0000'+(i+1)]={...fact(id,['转行','断裂又重铸','改编'][i]),关联事件:['event00001'],关联对象:['char00002']});
  commit(f,156);
  f.store.notes={summaries:[{id:'f00001',floor:1,text:'林山转行',uids:[ids[0]]},{id:'f00002',floor:2,text:'林山',uids:[]}]};
  const initial=structuredClone(f);
  for (const id of ids) {
    const page=experiences(f,id,{time:'125',event:'event00001'});
    assert.equal(page.matched,1);
    assert.equal(page.rows[0].floor,156);
    assert.equal(page.rows[0].data.起因,undefined);
  }
  const other=buildEvolution({...f,key:'char00002'});
  assert.equal(other.experiences.matched+other.summariesTotal+other.candidates.length,0);
  const trace=traceObject(f,ids[0],{events:'事件',fields:['涉及'],experiences:true});
  assert.deepEqual(trace.experiences.rows[0].data.关联事件,[trace.rows[0].key]);
  assert.match(formatEvolution(buildEvolution({...f,key:'item00001'}),f.config).text,/断裂又重铸/);
  assert.deepEqual(f,initial);
});
test('引用校验按条处理，归档主体有效，正式更正可撤回，重复阶段不重复收',()=>{
  const f=setup();
  commit(f);
  delete f.stat.人.char00001;
  f.stat.记事.经历={exp00001:fact(),exp00002:fact(),exp00003:fact('林山'),
    exp00004:{...fact(),关联事件:['item00001']},exp00005:{...fact(),关联对象:['char99999']}};
  assert.equal(commit(f,2).invalid.length,3);
  assert.equal(Object.keys(f.stat.记事.经历).length,3);
  assert.equal(experiences(f,'char00001').matched,1);
  f.stat.记事.经历={exp00006:{...fact(),更正:'exp00001',关联事件:['event00001']}};
  commit(f,3);
  assert.deepEqual(experiences(f,'char00001').rows.map(x=>x.key),['exp00006']);
  core.rollback(f.store,3);
  assert.deepEqual(experiences(f,'char00001').rows.map(x=>x.key),['exp00001']);
});
test('长历史分页、隐藏字段、世界不串档',()=>{
  const f=setup();
  f.stat.人.char00001.世界='东';
  f.config.collections.at(-1).hiddenFields=['起因'];
  for (let n=1;n<=120;n++) f.stat.记事.经历['exp'+String(n).padStart(5,'0')]={...fact(undefined,'阶段'+n),起因:'暗号'};
  f.stat.记事.经历.exp00121={...fact(),世界:'西'};
  assert.equal(commit(f).invalid.length,1);
  assert.equal(experiences(f,'char00001',{world:'西'}).matched,0);
  const page=experiences(f,'char00001',{limit:10,offset:10});
  assert.equal(page.rows.at(-1).data.结果,'阶段110');
  assert.equal(page.omitted,110);
  assert.doesNotMatch(JSON.stringify(page),/暗号/);
  assert.doesNotMatch(formatEvolution(buildEvolution({...f,key:'char00001'}),f.config).text,/暗号/);
});
function backlog(f,n) {
  f.store.notes={summaries:Array.from({length:n},(_,i)=>({id:'f'+String(i+1).padStart(5,'0'),floor:i+1,text:'材料'+(i+1),uids:[]}))};
}
test('19/20/35 条与材料裁剪，只有完整送达才合并最早30条',()=>{
  for(const n of [19,20,35]) for(const clipped of [false,true]){
    const f=setup();
    backlog(f,n);
    const prompt=buildNotesBlock(f);
    assert.equal(prompt.merge,n>=20);
    if (n>=20) assert.deepEqual(prompt.batch.map(x=>x.id),f.store.notes.summaries.slice(0,30).map(x=>x.id));
    f.stat.记事.总结.sum00001={名称:'汇总',内容:'经过'};
    f.stat.记事.摘要.push('本轮');
    const {archived}=commit(f,n+1);
    collectNotes({...f,floor:n+1,archived,delivered:clipped ? null : prompt.batch});
    assert.equal(buildNotesBlock(f).unmerged,n+1-(!clipped && n>=20 ? Math.min(30,n) : 0));
  }
});
test('大总结说明材料缺口，明确事件排除同期戏班、阻止模型带回无关编号',()=>{
  const f=setup();
  backlog(f,35);
  const p={open:'event00001',from:1,to:35,name:'调查'};
  assert.match(buildEventRequest({...f,pending:p}).prompt,/0 条由总结覆盖，5 条因上限省略/);
  f.store.notes.summaries[0].uids=['event00001','char00001'];
  Object.assign(f.store.notes.summaries[1],{uids:['char00002'],text:'戏班表演'});
  commit(f,35);
  const req=buildEventRequest({...f,pending:p});
  assert.doesNotMatch(req.prompt,/戏班|char00002/);
  f.store.notes.pending=[p];
  const r=recordEvent({...f,pending:p,data:{名称:'结案',关键对象:['char00002']}});
  const d=f.store.objects.大总结[r.key].head;
  assert.deepEqual(d.关键对象,[]);
  assert.deepEqual(d.关联对象,['char00001']);
});
test('工程收尾和指定字段记录均需显式配置，失败重试、去重和回退',()=>{
  for(const enabled of [true,false]) {
    const f=setup(enabled?{closures:[{collection:'工程',field:'状态',value:'完工'}],changes:[{collection:'工程',field:'状态'}]}:{});
    f.stat.工程={task00001:{名称:'修桥',状态:'开工'}};
    commit(f);
    const before=structuredClone(f.stat);
    f.stat.工程.task00001.状态='完工';
    commit(f,2,before);
    const close=()=>trackClosures({...f,before,floor:2}).added;
    const [pending]=close();
    assert.equal(!!pending,enabled);
    assert.equal(experiences(f,'task00001').matched,Number(enabled));
    if(!enabled) continue;
    assert.equal(close().length,0);
    assert.equal(failEvent({...f,pending}).tries,1);
    assert.ok(recordEvent({...f,pending,data:{名称:'修桥'}}).ok);
    assert.equal(close().length,0);
    core.rollback(f.store,2);
    assert.equal(experiences(f,'task00001').matched,0);
    assert.equal(recordEvent({...f,pending,data:{名称:'修桥'}}).ok,false);
  }
});
test('中间删楼不挪用来源，备份恢复保留原确认楼，切换回复拒绝恢复',()=>{
  const f=setup();
  const chat=[0,1,2,3].map(i=>({mes:'测试'+i,send_date:100+i}));
  for(let i=0;i<=3;i++){
    if(i===2) f.stat.记事.经历.exp00001=fact();
    commit(f,i,{},messageSig(chat[i]));
  }
  const t={...f,chat,avatar:'测试'};
  const input=exportCheckpoint(t,3);
  const empty={...t,store:core.createStore()};
  const {copy,report}=recoverCopy(input,empty);
  assert.equal(report.status,'ready',JSON.stringify(report));
  assert.equal(experiences({...f,store:copy},'char00001').rows[0].floor,2);
  chat[2].swipe_id=1;
  assert.equal(recoverCopy(input,empty).report.status,'blocked');
  core.reconcileFloors(f.store,[chat[0],chat[1],chat[3]].map(messageSig),3,f.config);
  assert.equal(experiences(f,'char00001').deleted,1);
  assert.equal(experiences(f,'char00001').matched,0);
});

function isolated() {
  const f=setup();
  const row=i=>({mes:'固定样本'+i,send_date:10+i,swipe_id:0,variables:[{stat_data:structuredClone(f.stat)}]});
  const chat=[row(0),row(1)];
  const c={chat,characters:[{avatar:'测试.png'}],characterId:0,getCurrentChatId:()=> '测试局'};
  const current=()=>chat.at(-1).variables[chat.at(-1).swipe_id].stat_data;
  const host={context:()=>c,getConfig:()=>f.config,getFloor:()=>chat.length-1,getStat:current,
    getMessages:()=>chat.map(r=>r.mes),getFloorText:i=>chat[i].mes,getFloorSig:i=>messageSig(chat[i]),
    getChatSigs:()=>chat.map(messageSig),getLatestStat:()=>({floor:chat.length-1,stat:current()}),
    readStore:()=>structuredClone(f.store),writeStore:s=>{if(f.fail) throw Error('写库失败');f.store=structuredClone(s)},
    setTimer:()=>0,clearTimer(){},log:(level,msg)=>{if(level==='error') f.error=msg},setPrompt(){}};
  const rt=createRuntime(host);
  function send(edit,cancel=false) {
    const before={stat_data:structuredClone(current())},vars=structuredClone(before);
    rt.onCommandParsed(vars,[],chat.at(-1).mes);
    edit(vars.stat_data);
    rt.onUpdateEnded(vars,before);
    if(cancel) return rt.cancelUpdate();
    chat.at(-1).variables[chat.at(-1).swipe_id]=structuredClone(vars);
    rt.checkUpdate();
  }
  return {f,rt,chat,send,current};
}
test('隔离运行时：仅经历，取消、归档失败、重开补收、同楼两次与候选切回',()=>{
  const {f,rt,chat,send,current}=isolated();
  const edit=s=>{s.记事.经历.exp00001=fact('item00001','断裂又重铸')};
  send(edit,true);
  assert.deepEqual(f.store.objects,{});
  f.fail=true;
  send(edit);
  assert.ok(current().记事.经历.exp00001);
  f.fail=false;
  const open=()=>{rt.reload();rt.open()};
  open();open();
  const query=()=>rt.readApi().experiences('item00001');
  assert.equal(query().matched,1,f.error);
  assert.deepEqual(current().记事.经历,{});
  send(edit);
  assert.equal(query().matched,1);
  send(s=>{s.记事.经历.exp00002=fact('item00001','交还')});
  assert.equal(query().matched,2);
  const m=chat[1];m.variables.push({stat_data:structuredClone(f.stat)});
  m.swipe_id=1;m.send_date=12;
  assert.equal(query().status,'unavailable');
  rt.onSwiped(1);rt.syncManual({swipedFloor:1});
  assert.equal(query().matched,0);
  m.swipe_id=0;m.send_date=11;
  rt.onSwiped(1);rt.syncManual({swipedFloor:1});open();
  assert.equal(query().matched,2);
});
test('隔离运行时：请求缺尾不推进，完整材料写库失败可补交，切回恢复合并范围',()=>{
  for(const kind of ['clipped','full','parts','separate']) {
    const clipped=kind==='clipped'||kind==='separate';
    const {f,rt,send,chat}=isolated();
    backlog(f,35);
    for(const s of f.store.notes.summaries)s.floor=0;
    const prompt=rt.onGenerate();
    const parts=[{text:prompt.text.slice(0,10)},{text:prompt.text.slice(10)}];
    rt.confirmPrompt(kind==='separate'?parts.map(p=>({content:p.text})):
      [{content:kind==='parts'?parts:clipped?prompt.text.slice(0,-20):prompt.text}]);
    f.fail=true;
    send(s=>{s.记事.总结.sum00001={名称:'总结',内容:'经过'};s.记事.摘要.push('第36条')});
    assert.equal(f.store.notes.marks?.length||0,0);
    f.fail=false;
    rt.reload();rt.open();
    assert.equal(buildNotesBlock(f).unmerged,clipped?36:6);
    const m=chat[1];m.variables.push({stat_data:structuredClone(f.stat)});
    m.swipe_id=1;m.send_date=12;rt.onSwiped(1);
    assert.equal(buildNotesBlock(f).unmerged,35);
    m.swipe_id=0;m.send_date=11;rt.onSwiped(1);
    assert.equal(buildNotesBlock(f).unmerged,clipped?36:6);
  }
});
test('写库中断后直接进下一楼，上一楼的经历和总结合并范围一起补收',()=>{
  const {f,rt,send,chat,current}=isolated();
  backlog(f,35);
  for (const s of f.store.notes.summaries) s.floor=0;
  rt.confirmPrompt([{content:rt.onGenerate().text}]);
  f.fail=true;
  send(s=>{
    s.记事.经历.exp00001=fact();
    s.记事.总结.sum00001={名称:'小结',内容:'经过'};
  });
  f.fail=false;
  chat.push({mes:'下一楼',send_date:12,swipe_id:0,variables:[{stat_data:structuredClone(current())}]});
  send(s=>s.记事.摘要.push('新楼'));
  assert.equal(rt.readApi().experiences('char00001').rows[0]?.floor,1,rt.status().error);
  assert.equal(buildNotesBlock(f).unmerged,6);
  assert.deepEqual(current().记事.经历,{});
  assert.deepEqual(chat[1].variables[0].stat_data.记事.总结,{});
});

test('补写中间楼，取消和重复重演不产生第二段经历',()=>{
  const {rt,f}=isolated();
  rt.beginReplay(0);rt.endReplay();
  assert.equal(f.store.objects.经历,undefined);
  const statN=structuredClone(f.stat);
  statN.记事.经历.exp00001=fact();
  for(let i=0;i<2;i++) {
    rt.beginReplay(0);
    rt.endReplay({statN,lastFloor:1,lastStat:f.stat});
    assert.equal(experiences(f,'char00001').matched,1);
  }
});

test('无手机查看页分批展开，按时间和事件筛选，查看演变史不改仓库',async()=>{
  const {mountViewer}=await import('../ui/viewer.mjs');
  const f=setup();
  for(let i=1;i<=22;i++) f.stat.记事.经历['exp'+String(i).padStart(5,'0')]={
    ...fact(undefined,'影响'+i),时间:'王历'+i+'年',关联事件:['event00001']};
  commit(f);
  const old=structuredClone(f.store);
  const all=n=>[n,...(n.children||[]).flatMap(all)];
  const mk=tag=>({
    tag,children:[],attrs:{},events:{},value:'',classList:{toggle(){},add(){}},
    append(...items){this.children.push(...items)},replaceChildren(...items){this.children=items},
    setAttribute(k,v){this.attrs[k]=v},getAttribute(k){return this.attrs[k]},
    addEventListener(k,fn){this.events[k]=fn},focus(){},querySelector(){return null},
    get lastChild(){return this.children.at(-1)}
  });
  const saved=globalThis.document;
  try {
    globalThis.document={createElement:mk};
    const box=mk('main'), viewer=mountViewer(box,f);
    assert.ok(viewer.open('char00001'));
    const details=title=>all(box).find(n=>n.tag==='details' && n.children[0]?.textContent===title);
    const history=details('经历与演变史');
    history.open=true;history.events.toggle();
    const count=()=>all(history).filter(n=>n.tag==='summary' && n.textContent.includes('层确认')).length;
    assert.equal(count(),20);
    all(history).find(n=>n.textContent==='更早的经历').events.click();
    assert.equal(count(),22);
    const [time,event]=all(history).filter(n=>n.tag==='input');
    time.value='王历1年';time.events.input();assert.equal(count(),1);
    event.value='event00002';event.events.input();assert.equal(count(),0);
    const full=details('查看演变史');full.open=true;full.events.toggle();
    assert.match(full.lastChild.textContent,/影响22/);
    assert.deepEqual(f.store,old);
  } finally {globalThis.document=saved;}
});

test('玩家投影必须同时允许经历和主体，关联编号随权限裁剪，撤销后不可再读',async()=>{
  const {browseHistory}=await import('../ui/player-history.mjs');
  const f=setup();
  f.stat.记事.经历.exp00001={...fact(),关联对象:['char00002'],关联事件:['event00001']};
  commit(f,1,{},'一楼');
  let open=true;
  const browse=allow=>browseHistory(f.store,{floor:1,allow,project:(_t,_k,d)=>d,format:String,valid:()=>open});
  assert.equal(browse(['exp00001']).length,0);
  const row=browse(['exp00001','char00001']).find(x=>x.table==='经历');
  assert.deepEqual(row.at(1).关联事件,[]);
  assert.deepEqual(row.at(1).关联对象,[]);
  assert.equal(row.at(1)._reply,undefined);
  open=false;
  assert.equal(row.at(1),null);
});

test('已明确关联的事件可追到原摘要，同名无编号不触发旧摘要召回',()=>{
  const f=setup({skipRecent:0,showSummaries:0});
  f.stat.记事.经历.exp00001={...fact(),关联事件:['event00001']};
  commit(f);
  f.store.notes={summaries:[{floor:1,id:'f00001',text:'林山',uids:['event00001']},
    {floor:1,id:'f00001-2',text:'林山',uids:[]},{floor:1,id:'f00001-3',text:'其他',uids:[]}]};
  assert.equal(buildNotesBlock({...f,text:'林山'}).recalled.summaries,0);
  const trail=traceObject(f,'char00001',{events:'事件',fields:['参与者'],notes:true,experiences:true});
  assert.deepEqual(trail.notes.summaries.map(s=>s.id),['f00001']);
});

test('跨世界更正先淘汰旧版，再按世界筛选',()=>{
 const f=setup();f.config.collections.push({...f.config.collections[0],id:'世界',path:'世界',uidPrefix:'world'});
 f.stat.世界={world00001:{名称:'东'},world00002:{名称:'西'}};
 f.stat.记事.经历={exp00001:{...fact(),世界:'world00001'}};commit(f);
 f.stat.记事.经历={exp00002:{...fact(),世界:'world00002',更正:'exp00001'}};commit(f,2);
 assert.equal(experiences(f,'char00001',{world:'world00001'}).rows.length,0);
 assert.equal(experiences(f,'char00001',{world:'world00002'}).rows[0].key,'exp00002');
});
