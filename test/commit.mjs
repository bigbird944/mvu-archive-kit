import test from 'node:test';
import assert from 'node:assert/strict';
import {createStore,normalizeConfig} from '../core/core.mjs';
import {createRuntime} from '../shell/runtime.mjs';
import {statAt,latestStatData} from '../shell/host.mjs';
import {replyId} from '../shell/confirmed.mjs';
import {webcrypto} from 'node:crypto';

// Node 18 默认没有浏览器的全局 crypto。
globalThis.crypto ??= webcrypto;

const initial = () => ({人:{p1:{名:'林',分:10,书:0},p2:{名:'林',分:30}},记事:{摘要:[]}});
const row = (id, data) => ({send_date:id,mes:'买书',swipe_id:0,variables:[{stat_data:data}]});
const values = s => [s.人.p1.分,s.人.p2.分,s.人.p1.书,s.记事.摘要.length];
function fixture() {
  const {config,errors} = normalizeConfig({collections:[{id:'人',path:'人',nameField:'名',dexNamed:true}],
    notes:{eventAsk:0},dex:{scope:'card'}});
  assert.deepEqual(errors,[]);
  const c = {chat:[row(1,initial()),row(2,initial())],characters:[{avatar:'普通.png'}],characterId:0,
    chatId:'A',getCurrentChatId:()=>c.chatId};
  const jobs = new Set();
  const h = {c,config,saved:createStore(),card:{},writes:0,log:[],warnings:[],
    drain(){for(const fn of jobs){jobs.delete(fn);fn();}},
    stat:()=>statAt(c.chat,c.chat.length-1),
    write(vars){c.chat.at(-1).variables[0]=structuredClone(vars);},
    reopen(){c.chat=structuredClone(c.chat);h.rt.reload();h.rt.open();},
  };
  h.host = {
    context:()=>c,getConfig:()=>h.config,getFloor:()=>c.chat.length-1,getFloorSig:i=>String(replyId(c.chat[i])??''),
    getFloorText:i=>c.chat[i].mes,getChatSigs:()=>c.chat.map(m=>String(replyId(m)??'')),
    getLatestStat:()=>latestStatData(c.chat),getStat:h.stat,getMessages:()=>c.chat.map(m=>m.mes),
    readStore:()=>structuredClone(h.saved),readCardDex:()=>h.card,
    writeCardDex(d){h.card=d;},
    writeStore(s){if(h.fail) throw Error('模拟归档失败'); h.saved=structuredClone(s); h.writes++;},
    setTimer(fn){jobs.add(fn);return fn;},clearTimer:fn=>jobs.delete(fn),
    log:(level,msg)=>h.log.push(msg),notify:(level,msg)=>h.warnings.push(msg),setPrompt(){},
  };
  h.rt=createRuntime(h.host);
  h.parse = () => {
    const vars={stat_data:h.stat()}, before=structuredClone(vars);
    h.rt.onCommandParsed(vars,[{args:['人.p1.分']},{args:['人.p2.分']}],'买书');
    const {人,记事}=vars.stat_data;
    人.p1.分-=3; 人.p2.分+=3; 人.p1.书++; 记事.摘要.push('买书');
    h.rt.onUpdateEnded(vars,before);
    return vars;
  };
  return h;
}

test('T04 旧档无副本、玩家编辑过摘要或非末楼切换时保留原档',()=>{
  for (const cause of ['旧档','编辑','非末楼']) {
    const h=fixture();h.write(h.parse());h.drain();
    const m=h.c.chat[1];
    if(cause==='旧档')delete m.mvk_archive_notes;
    if(cause==='编辑')h.saved.notes.summaries[0].text='玩家编辑';
    if(cause==='非末楼')h.c.chat.push(row(3,h.stat()));
    const original=structuredClone(h.saved);
    m.variables.push({stat_data:initial()});m.swipe_id=1;
    assert.equal(h.rt.onSwiped(1),null);h.rt.syncManual();
    assert.deepEqual(h.saved,original);
    assert.match(h.warnings.at(-1),/待核对/);
  }
});

test('T03 部分结果重开或前楼发生变化时不猜来源',()=>{
  for (const failed of [true,false]) {
    const h=fixture();h.fail=failed;
    const v=h.parse();
    if(!failed)v.stat_data.人.p2.分=30;
    h.write(v);h.drain();h.fail=false;
    if(failed)h.c.chat[0].variables[0].stat_data.人.p1.分++;
    h.reopen();h.rt.syncManual();
    assert.equal(h.writes,0);
    assert.equal(h.stat().记事.摘要.length,1);
    assert.match(h.rt.status().commit,/待核对/);
  }
});

function helperFixture(){
  const h=fixture(),m=h.c.chat[1];
  delete m.send_date;
  Object.assign(m,{swipes:[m.mes,m.mes],extra:{custom:1},swipe_info:[{extra:{custom:1}},{extra:{}}]});
  m.variables.push({stat_data:initial()});
  return h;
}
test('删除候选 A 后 B 的摘要按自身编号恢复，新旧副本均可重开',()=>{
  for(const legacy of [false,true]){
    const h=helperFixture(),m=h.c.chat[1];
    h.write(h.parse());h.drain();
    m.swipe_id=1;m.extra={};h.rt.onSwiped(1);
    const v=h.parse();m.variables[1]=v;h.drain();
    const id=replyId(m),notes=structuredClone(h.saved.notes.summaries);
    assert.equal(notes.length,1);
    if(legacy){
      const all=m.mvk_archive_notes,key=Object.keys(all).find(k=>JSON.parse(k)[2]===id);
      const tuple=JSON.parse(key);tuple[1]=1;
      all[JSON.stringify(tuple)]=all[key];delete all[key];
    }
    m.swipe_id=0;m.extra=structuredClone(m.swipe_info[0].extra);h.rt.onSwiped(1);
    m.swipes.shift();m.swipe_info.shift();m.variables.shift();
    m.extra=structuredClone(m.swipe_info[0].extra);assert.equal(replyId(m),id);
    h.rt.onSwiped(1);h.rt.syncManual({swipedFloor:1});h.reopen();
    assert.deepEqual(h.saved.notes.summaries,notes);
  }
});
test('补写原楼拒绝扣费后不写回，也不能继续叠加',()=>{
  const h=fixture(),before={stat_data:initial()},vars=structuredClone(before);
  const calls=[];
  h.host.reviewId=()=>'test';h.host.reviewUpdate=p=>{calls.push(p.floor);throw Error('未确认');};
  h.rt.beginReplay(1);h.rt.onCommandParsed(vars,[],'买书');vars.stat_data.人.p1.分=0;
  assert.equal(h.rt.onUpdateEnded(vars,before).rejected,true);
  assert.deepEqual(vars,before);assert.deepEqual(calls,[1]);
  assert.throws(()=>h.rt.replayChecked(1,before.stat_data,vars.stat_data,vars.stat_data,[]),/未确认/);
  assert.equal(h.rt.endReplay(),null);assert.equal(h.writes,0);
});
test('补写后逐层核对原楼与余额，拒绝负余额，合法结果照常重演',()=>{
  const h=fixture(),start={分:2},calls=[];
  h.host.reviewId=()=>'test';h.host.reviewUpdate=p=>{
    calls.push([p.floor,p.before.分,p.after.分]);
    if(p.after.分<0)throw Error('余额不足');
  };
  h.rt.beginReplay(1);
  const reapply=n=>h.rt.replayChecked(1,{分:7},start,start,[{floor:2,prev:{分:7},cur:{分:n}}]);
  assert.throws(()=>reapply(1),/余额不足/);
  assert.deepEqual(calls,[[1,7,2],[2,2,-4]]);
  assert.deepEqual(start,{分:2});assert.equal(h.writes,0);
  assert.deepEqual(reapply(6),{分:1});h.rt.endReplay();
});
test('T02 酒馆助手无时间回复只在真实写回后分配标识，重开保留来源',()=>{
  const h=helperFixture(),m=h.c.chat[1],v=h.parse();
  assert.equal(replyId(m),null);assert.deepEqual(m.extra,{custom:1});
  h.write(v);h.drain();
  const key=replyId(m);
  assert.ok(key);assert.equal(m.extra.custom,1);assert.equal(m.swipe_info[0].extra.mvk_archive_id,key);
  assert.equal(h.saved.floorSigs[1],key);
  h.reopen();h.rt.committedFloor();
  assert.equal(replyId(h.c.chat[1]),key);assert.equal(h.saved.notes.summaries.length,1);
  assert.deepEqual(h.saved.notes.summaries[0].uids,['p1','p2']);
});
test('T04 同文无时间候选分别存档，切回原回复不会串用编号',()=>{
  const h=helperFixture(),m=h.c.chat[1];
  h.write(h.parse());h.drain();const first=replyId(m);
  m.swipe_id=1;m.extra={};h.rt.onSwiped(1);
  assert.equal(h.saved.notes.summaries.length,0);
  const v=h.parse();m.variables[1]=v;h.drain();
  assert.ok(replyId(m));assert.notEqual(replyId(m),first);
  m.swipe_id=0;m.extra=structuredClone(m.swipe_info[0].extra);h.rt.onSwiped(1);
  assert.equal(replyId(m),first);assert.equal(h.saved.notes.summaries.length,1);
});
test('T03 无时间回复归档中断后只补收一次，槽位不符时保留待交',()=>{
  const h=helperFixture();h.fail=true;h.write(h.parse());h.drain();h.fail=false;
  h.reopen();h.reopen();assert.equal(h.saved.notes.summaries.length,1);
  const bad=helperFixture();bad.c.chat[1].swipes[0]='其他回复';
  bad.write(bad.parse());bad.drain();
  assert.equal(bad.writes,0);assert.equal(bad.stat().记事.摘要.length,1);
});
test('T03 回复缺发送时间及候选槽或副本损坏时保留待交，不误报已收',()=>{
  for(const change of [m=>delete m.send_date,m=>m.mvk_archive_notes='坏']){
    const h=fixture();change(h.c.chat[1]);h.write(h.parse());h.drain();
    assert.equal(h.writes,0);
    assert.equal(h.stat().记事.摘要.length,1);
    assert.equal(h.rt.status().commitState,'failed');
  }
});

test('T02 正文和额外解析交错结束时只收真正写回的摘要及来源',()=>{
  for (const reverse of [false,true]) {
    const h=fixture(),before={stat_data:initial()},a=structuredClone(before),b=structuredClone(before);
    h.rt.onCommandParsed(a,[{args:['人.p1.分']}],'买书');
    h.rt.onCommandParsed(b,[{args:['人.p2.分']}],'独立回包');
    a.stat_data.记事.摘要=['已交'];b.stat_data.记事.摘要=['预览'];
    for(const v of reverse?[b,a]:[a,b])h.rt.onUpdateEnded(v,before);
    h.write(a);h.rt.committedFloor();h.rt.syncManual();h.drain();
    assert.deepEqual(h.saved.notes.summaries.map(n=>[n.text,n.uids]),[['已交',['p1']]]);
    assert.equal(h.writes,1);
  }
});

test('T05 同楼重演不重复收，追加同文的新交易仍独立记账',()=>{
  const h=fixture();
  for (let i=0;i<2;i++) {
    const before={stat_data:initial()}, vars=structuredClone(before);
    h.rt.onCommandParsed(vars,[{args:['人.p1.分']}],'买书');
    Object.assign(vars.stat_data.人.p1,{分:7,书:1});
    vars.stat_data.人.p2.分=33;
    vars.stat_data.记事.摘要=['买书'];
    h.rt.onUpdateEnded(vars,before);h.write(vars);h.drain();h.reopen();
    assert.equal(h.saved.notes.summaries.length,1);
  }
  h.write(h.parse());h.drain();h.reopen();
  assert.deepEqual(values(h.stat()),[4,36,2,0]);
  assert.deepEqual(h.saved.notes.summaries.map(x=>x.id),['f00001','f00001-2']);
});

test('T08 上一楼写库失败，下一楼带来同文新摘要，分别按原楼收取',()=>{
  const h=fixture();h.fail=true;
  h.write(h.parse());h.drain();
  h.c.chat.push(row(3,h.stat()));h.fail=false;
  h.write(h.parse());h.drain();h.reopen();
  assert.deepEqual(h.saved.notes.summaries.map(x=>[x.floor,x.text,x.uids]),
    [[1,'买书',['p1','p2']],[2,'买书',['p1','p2']]]);
  assert.equal(h.c.chat[1].variables[0].stat_data.记事.摘要.length,0);
  assert.deepEqual(values(h.stat()),[4,36,2,0]);
  h.c.chat.pop();h.rt.onDeleted(2);h.reopen();
  assert.deepEqual(values(h.stat()),[7,33,1,0]);
  assert.equal(h.saved.notes.summaries.length,1);
});

test('T03 部分写回超时后外部通知不能补成完整交易',()=>{
  const h=fixture(),v=h.parse();v.stat_data.人.p2.分=30;
  h.write(v);h.drain();h.rt.syncManual();h.rt.committedFloor();
  assert.equal(h.rt.inspectUpdate().code,'writeback-timeout');
  assert.equal(h.writes,0);
  assert.deepEqual(values(h.stat()),[7,30,1,1]);
});

test('T08 在读取仓库时中断，仍能核对上一楼的原始来源',()=>{
  const h=fixture(),v=h.parse(),read=h.host.readStore;
  h.host.readStore=()=>{throw Error('暂时不可读')};
  h.write(v);h.drain();h.host.readStore=read;
  assert.equal(h.rt.inspectUpdate().code,'archive-failed');
  h.c.chat.push(row(3,h.stat()));
  h.write(h.parse());h.drain();h.reopen();
  assert.deepEqual(h.saved.notes.summaries.map(x=>x.floor),[1,2]);
  assert.deepEqual(h.saved.notes.summaries[0].uids,['p1','p2']);
});

test('T01 只解析、取消、拒绝、超时均不入档',()=>{
  for (const action of ['取消','拒绝','超时']) {
    const h=fixture(), v=h.parse();
    if(action==='取消') h.rt.reload();
    if(action==='拒绝') h.write({stat_data:initial()});
    h.drain();
    assert.deepEqual(values(h.stat()),[10,30,0,0]);
    assert.equal(h.writes,0);
    assert.deepEqual(h.card,{});
    assert.deepEqual(values(v.stat_data),[7,33,1,1]);
  }
});
test('T02 回调返回后写回，同文两笔、重复通知、重开',()=>{
  const h=fixture();
  for(let n=1;n<=2;n++){
    const v=h.parse();
    assert.equal(h.writes,n-1);
    h.write(v);h.drain();
    assert.deepEqual(values(h.stat()),[10-3*n,30+3*n,n,0]);
    assert.equal(h.saved.objects.人.p1.head.分,10-3*n);
    assert.ok(h.card.named.人.林);
    h.rt.syncManual();h.rt.syncManual();h.reopen();
    assert.deepEqual(h.saved.notes.summaries.map(s=>s.floor),n===1?[1]:[1,2]);
    assert.equal(h.writes,n);
    h.c.chat.push(row(3,h.stat()));
  }
});
test('T03 归档失败时保留待交，已有图鉴和旧档不变',()=>{
  const h=fixture();h.fail=true;
  const v=h.parse();h.write(v);h.drain();
  assert.deepEqual(values(h.stat()),[7,33,1,1]);
  assert.equal(h.writes,0);
  assert.deepEqual(h.card,{});
  assert.match(h.warnings.join(' '),/摘要待归档/);
  h.fail=false;h.rt.syncManual();
  assert.equal(h.saved.notes.summaries.length,1);
  assert.equal(h.stat().记事.摘要.length,0);
});
test('T04 切未成交再切回，重开后仍有原来的摘要与来源',()=>{
  const h=fixture(),v=h.parse();h.write(v);h.drain();
  const notes=structuredClone(h.saved.notes.summaries);
  const m=h.c.chat[1];m.variables.push({stat_data:initial()});
  for (const sw of [1,0]){
    h.c.chat[1].swipe_id=sw;
    h.rt.onSwiped(1);h.rt.syncManual();h.reopen();
    assert.equal(h.saved.objects.人.p1.head.分,sw?10:7);
    assert.deepEqual(h.saved.notes.summaries,sw?[]:notes);
  }
});
test('T04/A06 切回确认回复后重建到期备份，不带入另一候选的交易或重复备份',()=>{
  const h=fixture();h.config.backupInterval=1;
  h.write(h.parse());h.drain();
  const original=structuredClone(h.saved.backups);
  assert.equal(original[0].data.人.p1.分,7);
  h.c.chat[1].variables.push({stat_data:initial()});
  for(const sw of [1,0,1,0]){
    h.c.chat[1].swipe_id=sw;
    h.rt.onSwiped(1);h.rt.syncManual({swipedFloor:1});h.reopen();
    assert.deepEqual(h.saved.backups,sw?[]:original);
  }
});
test('T03 重开时按楼层补收仍在待交的摘要',()=>{
  const h=fixture();h.fail=true;
  h.write(h.parse());h.drain();h.fail=false;
  h.reopen();h.reopen();
  assert.equal(h.saved.notes?.summaries.length,1);
  assert.deepEqual(values(h.stat()),[7,33,1,0]);
});
test('T03 只写一半不动旧档、不补做另一半',()=>{
  const h=fixture(),v=h.parse();v.stat_data.人.p2.分=30;h.write(v);h.drain();
  assert.deepEqual(values(h.stat()),[7,30,1,1]);
  assert.equal(h.writes,0);
  assert.match(h.warnings.join(' '),/不符/);
});
test('T03 保存未落盘时报告待核实，重开以服务器为准',()=>{
  const h=fixture(),server=structuredClone({chat:h.c.chat,saved:h.saved});
  h.write(h.parse());h.drain();
  assert.match(h.rt.status().commit,/保存待核实/);
  h.saved=server.saved;h.c.chat=server.chat;h.reopen();
  assert.deepEqual(values(h.stat()),[10,30,0,0]);
  assert.equal(h.saved.notes?.summaries?.length||0,0);
});
test('T04 迟到回调不写到改文、同楼新消息、其他候选、卡或聊天',()=>{
  for(const change of [c=>c.chat[1].mes+='改',c=>c.chat[1].send_date++,c=>c.chat[1]=structuredClone(c.chat[1]),
    c=>c.chat[1].swipe_id++,c=>c.characters[0].avatar='B',c=>c.chatId='B',c=>c.chat.pop(),c=>c.chat.push(row(3,initial()))]){
    const h=fixture();h.write(h.parse());change(h.c);h.drain();
    assert.equal(h.writes,0);assert.deepEqual(h.card,{});
  }
});
test('T02 确认楼先到或后到，重开再通知均不重收',()=>{
  for(const first of [true,false]){
    const h=fixture();h.write(h.parse());
    if(!first)h.drain();
    h.rt.committedFloor();h.drain();h.reopen();h.rt.committedFloor();
    assert.equal(h.writes,1);assert.equal(h.saved.notes.summaries.length,1);
  }
});
test('卡审核取得写入前的报价，丢单时回退摘要，不污染下一次解析',()=>{
  const h=fixture(), seen=[],failed=[];
  h.host.reviewId=()=> 'chaos-0170';
  h.host.reviewUpdate=({writes,historical})=>{
    seen.push({writes,historical});
    if(writes.some(w=>w.path[1]==='报价'))throw Error('报价未完整写入');
  };
  h.host.reviewFailed=(reason,floor)=>failed.push({reason,floor});
  const vars={stat_data:h.stat()},before=structuredClone(vars),bad={金额:1,编号:'Q1'};
  const commands=[{type:'insert',args:['["金手指"]','"报价"',JSON.stringify(bad)]}];
  h.rt.onCommandParsed(vars,commands,'买书');
  commands.splice(0);
  vars.stat_data.记事.摘要.push('已报价');
  assert.equal(h.rt.onUpdateEnded(vars,before).rejected,true);
  h.write(vars);h.drain();
  assert.deepEqual(seen,[{writes:[{type:'insert',path:['金手指','报价'],value:bad}],historical:false}]);
  assert.deepEqual(failed,[{reason:'报价未完整写入',floor:1}]);
  assert.deepEqual(h.stat(),before.stat_data);
  assert.equal(h.writes,0);
  h.write(h.parse());h.drain();
  assert.equal(seen.length,2);
  assert.equal(seen[1].writes.some(w=>w.path[1]==='报价'),false);
  assert.equal(h.saved.notes.summaries.length,1);
  assert.equal(h.saved.notes.summaries[0].text,'买书');
});
test('没有声明核对标识的卡仍按原方式存档',()=>{
  const h=fixture();
  let calls=0;
  h.host.reviewUpdate=()=>calls++;
  h.write(h.parse());h.drain();
  assert.equal(calls,0);
  assert.equal(h.saved.notes.summaries.length,1);
});
