import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeConfig, createStore } from '../core/core.mjs';
import { fieldGuard } from '../core/full-check.mjs';
import { assignUids, checkReferences, commandTarget } from '../core/uid.mjs';
import { prepareUpdate, UPDATE_CONTRACT } from '../core/update.mjs';
import { createRuntime } from '../shell/runtime.mjs';
import { readFileSync } from 'node:fs';
import { readStore, STORE_KEY } from '../shell/host.mjs';
import { kitEntriesOf, parseKitEntries } from '../core/kitentry.mjs';

const insert = (parent, key, value) => ({ type:'insert', args:[parent,JSON.stringify(key),JSON.stringify(value)] });
const set = (path, value) => ({ type:'set', args:[path,JSON.stringify(value)] });
const config = normalizeConfig({collections:[
  {id:'角色',path:'角色',uidPrefix:'char',nameField:'名称'},
  {id:'物品',path:'物品',uidPrefix:'item',nameField:'名称'},
  {id:'地点',path:'地点',uidPrefix:'loc',nameField:'名称'},
]}).config;
const state = () => ({角色:{char00001:{名称:'旧人',归属:[],关系:{}}},物品:{},地点:{},元信息:{序号:{char:1}}});
const store = () => createStore();

test('全角临时键与半角引用共用一号，普通文字逐字保留', () => {
  const stat=state(), commands=[insert('角色','新＃１',{名称:'新客',描述:'门牌写着新＃１，口令是新#1。'}),
    set('/角色/char00001/归属/0','新#１'),set('角色.char00001.备注','新＃１')];
  const r=assignUids({config,stat,store:store(),commands});
  assert.deepEqual(r.assigned,[{temp:'新#1',uid:'char00002',collection:'角色'}]);
  assert.equal(commands[1].args[1],'"char00002"');
  assert.equal(commands[2].args[1],'"新＃１"');
  assert.equal(JSON.parse(commands[0].args[2]).描述,'门牌写着新＃１，口令是新#1。');
});

test('引号中的冲突引用也被拒收，普通备注不会被冲突误删', () => {
  const commands=[insert('角色','新#1',{名称:'人'}),insert('物品','新＃１',{名称:'物'}),
    set('角色.char00001.归属','新#1'),set('角色.char00001.备注','新#1')];
  const r=assignUids({config,stat:state(),store:store(),commands});
  assert.equal(r.conflicts.length,1);
  assert.deepEqual(commands,[set('角色.char00001.备注','新#1')]);
});

test('无声明的临时引用给出诊断，嵌入普通句子的临时文本不产生悬空引用', () => {
  const commands=[set('角色.char00001.归属','新＃９'),set('角色.char00001.描述','新#2 是墙上的文字')];
  const r=assignUids({config,stat:state(),store:store(),commands});
  assert.deepEqual(r.dangling,['新#9']);
});

test('复合地点字段同步改写，整对象、逐字段、引用字典及声明文字保持一致', () => {
  const declared=normalizeConfig({collections:[
    {id:'地点',path:'地点',uidPrefix:'loc'},
    {id:'大门',path:'地下城.大门列表',uidPrefix:'gate',textFields:['门牌位置']},
  ],fieldRules:{'地下城.大门列表.*.原始地点':{reference:false}}}).config;
  const commands=[insert('地下城.大门列表','新#1',{
    名称:'入口',地点:'新#2',外界地点:'新#2',目的位置:'新＃２',门牌位置:'新#2',原始地点:'新#2',
    描述:'前往新#2',个人授权:{'新#2':{说明:'原样保留新#2'}},
  }),insert('地点','新#2',{名称:'广场'}),set('地下城.大门列表.新#1.外界地点','新#2')];
  const r=prepareUpdate({config:declared,stat:{},store:store(),commands});
  const gate=JSON.parse(r.commands[0].args[2]);
  assert.equal(gate.外界地点,'loc00001');
  assert.equal(gate.地点,'loc00001');
  assert.equal(gate.目的位置,'loc00001');
  assert.equal(gate.门牌位置,'新#2');assert.equal(gate.原始地点,'新#2');
  assert.equal(gate.描述,'前往新#2');
  assert.deepEqual(gate.个人授权,{loc00001:{说明:'原样保留新#2'}});
  assert.equal(JSON.parse(r.commands[2].args[1]),'loc00001');
  assert.deepEqual(r.diagnostics.dangling,[]);
});

test('整段数组和单下标写入都检查引用，六位编号也不能漏检', () => {
  const commands=[set('角色.char00001.归属',['char00001','char999999']),
    set('角色.char00001.归属.0','char999999')];
  const r=checkReferences({config,stat:state(),store:store(),commands});
  assert.equal(r.dropped.length,1);
  assert.equal(r.pruned.length,1);
  assert.deepEqual(JSON.parse(commands[0].args[1]),['char00001']);
});

test('字典键引用与值引用独立声明，整段和逐键写入均生效', () => {
  const declared=normalizeConfig({...config,collections:config.collections.map(c=>({
    id:c.id,path:c.path,uidPrefix:c.uid.prefix,fieldRules:c.id==='物品'?{
      个人授权:{type:'object',reference:false,referenceKeys:true},
    }:undefined,
  }))}).config;
  const commands=[insert('物品','新#1',{名称:'钥匙',个人授权:{'新＃２':'char99999'}}),insert('角色','新#2',{名称:'乙'})];
  assignUids({config:declared,stat:state(),store:store(),commands});
  assert.deepEqual(JSON.parse(commands[0].args[2]).个人授权,{char00002:'char99999'});
  const invalid=[set('物品.item00001.个人授权',{char99999:'说明'}),set('物品.item00001.个人授权.char99999','说明')];
  const r=checkReferences({config:declared,stat:state(),store:store(),commands:invalid});
  assert.equal(r.dropped.length,1);assert.equal(r.pruned.length,1);
  assert.deepEqual(JSON.parse(invalid[0].args[1]),{});
});

test('路径中的关系编号不能自我声明为有效对象', () => {
  const commands=[set('角色.char00001.关系.char99999','熟人'),set('物品.item00001.归属','char99999')];
  const r=checkReferences({config,stat:state(),store:store(),commands});
  assert.equal(r.dropped.length,2);
  assert.equal(commands.length,0);
});

test('文字字典的键按整体、逐键路径和独立 insert 写入均不参与发号', () => {
  const declared=normalizeConfig({collections:[{id:'角色',path:'角色',uidPrefix:'char',fieldRules:{
    注释:{type:'object',reference:false,referenceKeys:false},
  }}]}).config;
  const commands=[insert('角色','新#1',{名称:'甲',注释:{'新＃２':'正文'}}),
    set('角色.新#1.注释.新＃２','正文'),insert('角色.新#1.注释','新＃２','正文')];
  const r=assignUids({config:declared,stat:{角色:{}},store:store(),commands});
  assert.deepEqual(r.dangling,[]);
  assert.deepEqual(commandTarget(commands[1]),['角色','char00001','注释','新＃２']);
  assert.deepEqual(commandTarget(commands[2]),['角色','char00001','注释','新＃２']);
  assert.deepEqual(JSON.parse(commands[0].args[2]).注释,{'新＃２':'正文'});
});

test('卡级声明优先且继承集合属性，字段保护和引用检查采用相同优先顺序', () => {
  const c=normalizeConfig({collections:[{id:'地点',path:'地点',uidPrefix:'loc',fieldRules:{
    自定:{type:'string',reference:true,writable:true},
  }}],fieldRules:{'地点.*.自定':{writable:false,reference:false}}}).config;
  assert.throws(()=>fieldGuard({stat:{},declarations:c})(['地点','loc00001','自定'],'loc99999'),/只读/);
  const commands=[set('地点.loc00001.自定','loc99999')];
  assert.equal(checkReferences({config:c,stat:{},store:store(),commands}).dropped.length,0);
});

test('自定义对象与列表支持整段、下标、增减和删除，子字段类型及权限一致', () => {
  const declared=normalizeConfig({collections:[{id:'角色',path:'角色',uidPrefix:'char',fieldRules:{
    账本:{type:{金额:'number',备注:'string'}},清单:{type:[{名称:'string',数量:'number'}]},任意列表:{type:[]},
    '清单.*.数量':{writable:false},
  }}]}).config;
  const stat={角色:{char00001:{名称:'甲',账本:{金额:1,备注:'旧'},清单:[{名称:'笔',数量:2}]}}};
  const check=fieldGuard({stat,declarations:declared});
  const path=['角色','char00001'];
  assert.doesNotThrow(()=>check([...path,'账本'],{金额:3,备注:'新'}));
  assert.doesNotThrow(()=>check([...path,'账本','金额'],2,{delta:true}));
  assert.doesNotThrow(()=>check([...path,'账本','备注'],undefined,{remove:true}));
  assert.throws(()=>check([...path,'账本','金额'],'文字'),/应为数字/);
  assert.throws(()=>check([...path,'账本','备注'],2,{delta:true}),/只能增减数字/);
  assert.doesNotThrow(()=>check([...path,'清单','0','名称'],'铅笔'));
  assert.throws(()=>check([...path,'清单','0','数量'],3),/只读/);
  assert.throws(()=>check([...path,'清单'],[{名称:'铅笔',数量:3}]),/只读/);
  assert.throws(()=>check([...path,'清单'],[]),/只读/);
  assert.throws(()=>check([...path,'清单'],undefined,{remove:true}),/只读/);
  assert.doesNotThrow(()=>check([...path,'任意列表'],[{说明:'任意内容'},1]));
});

test('字段保护按既有声明启用，普通手机数据不会意外启动全面向校验', () => {
  const commands=[set('角色.char00001.未登记','原生字段')];
  const legacy=prepareUpdate({config,stat:{...state(),手机补充:{}},store:store(),commands,meta:{upFull:true}});
  assert.equal(legacy.commands.length,1);
  const current=prepareUpdate({config,stat:{...state(),手机补充:{角色档案版:2}},store:store(),commands});
  assert.equal(current.commands.length,0);
});

test('中文作者参数识别键引用，并拒绝非布尔配置', () => {
  const r=parseKitEntries({entries:[{comment:'[mvu_kit]',content:'测试'}],parse:()=>({角色:{编号前缀:'char',字段规则:{授权:{类型:'对象',引用:false,键引用:true}}}})});
  assert.equal(r.errors.length,0);
  assert.equal(normalizeConfig(r.config).config.collections[0].fieldRules.授权.referenceKeys,true);
  assert.ok(normalizeConfig({collections:[],fieldRules:{字段:{referenceKeys:'是'}}}).errors.some(e=>e.includes('referenceKeys')));
});

test('只读预检不修改指令、变量或存档，逐条返回字段类型错误及编号映射', () => {
  const stat=state(), saved=store(), commands=[insert('角色','新#1',{名称:'甲',活跃:'错误'}),insert('物品','新#2',{名称:'笔'})];
  const original=structuredClone({stat,saved,commands});
  const r=prepareUpdate({config,stat,store:saved,commands,meta:{fieldVersion:1}});
  assert.deepEqual({stat,saved,commands},original);
  assert.equal(r.diagnostics.status,'partial');
  assert.equal(r.diagnostics.items[0].index,0);
  assert.equal(r.diagnostics.items[0].status,'rejected');
  assert.equal(r.diagnostics.items[0].issues[0].expected,'boolean');
  assert.equal(r.diagnostics.items[0].issues[0].actual,'错误');
  assert.equal(r.diagnostics.assigned.find(a=>a.temp==='新#1').valid,false);
  assert.equal(r.commands.length,1);
});

test('引用裁剪诊断保留原指令、实际编号及准确下标路径', () => {
  const commands=[insert('物品','新#1',{名称:'笔',归属:['char00001','char99999']})];
  const r=prepareUpdate({config,stat:state(),store:store(),commands});
  const item=r.diagnostics.items[0],issue=item.issues[0];
  assert.equal(item.status,'pruned');
  assert.deepEqual(item.originalCommand,commands[0]);
  assert.deepEqual(issue.path,['物品','item00001','归属','1']);
  assert.equal(issue.actual,'char99999');
  assert.deepEqual(JSON.parse(item.command.args[2]).归属,['char00001']);
});

test('可选整批预检拒绝整批并保留计数器，旧方式保留独立合法更新', () => {
  const args={config,stat:state(),store:store(),commands:[insert('角色','新#1',{名称:'甲',活跃:'错误'}),insert('物品','新#2',{名称:'笔'})],meta:{fieldVersion:1}};
  const atomic=prepareUpdate({...args,atomic:true});
  assert.equal(atomic.commands.length,0);
  assert.deepEqual(atomic.stat,args.stat);
  assert.equal(atomic.diagnostics.items[1].status,'batch-rejected');
  assert.equal(prepareUpdate(args).commands.length,1);
});

function runtimeFixture({atomic=false,notifyThrows=false}={}) {
  const stat=state(),saved=store(),commands=[insert('角色','新#1',{名称:'甲',活跃:'错误'}),insert('物品','新#2',{名称:'笔'})];
  const c={chat:[{mes:'初始',send_date:1,variables:[{stat_data:structuredClone(stat)}]},
    {mes:'测试',send_date:2,swipe_id:0,variables:[{stat_data:structuredClone(stat)}]}],
    characters:[{avatar:'插件合成测试.png',data:{extensions:{mvk_archive:{fieldVersion:1},mvu_archive_policy:{atomicPreflight:atomic}}}}],
    characterId:0,getCurrentChatId:()=>c.chatId,chatId:'合成测试'};
  let writes=0;
  const events=[];
  const host={context:()=>c,getConfig:()=>config,getStat:()=>stat,readStore:()=>structuredClone(saved),
    getFloor:()=>1,findFloorByText:()=>1,getMessages:()=>[],setPrompt(){},log(){},reviewFailed(){},
    setTimer:()=>0,clearTimer(){},writeStore(){writes++;},
    updateDiagnostics(d){events.push(d);if(notifyThrows)throw Error('通知回调故障');}};
  return {rt:createRuntime(host),host,events,c,stat,commands,writes:()=>writes};
}

test('变量尚未加载时公共预检返回未就绪，不以空变量发号', () => {
  const rt=createRuntime({getConfig:()=>config,getStat:()=>null,readStore:()=>store()});
  assert.equal(rt.preflightUpdate({commands:[]}).status,'not-ready');
});

test('公共只读预检及能力声明可用，诊断副本不能篡改内部结果', () => {
  const h=runtimeFixture({notifyThrows:true}),api=h.rt.readApi();
  assert.deepEqual(api.capabilities(),UPDATE_CONTRACT);
  assert.equal(api.preflightUpdate({commands:h.commands}).status,'partial');
  const vars={stat_data:structuredClone(h.stat)};
  h.rt.onCommandParsed(vars,h.commands,'测试');
  const d=api.inspectUpdate({chatId:'合成测试',floor:1,swipeId:0});
  assert.equal(d.status,'partial');d.items[0].issues.length=0;
  assert.ok(api.inspectUpdate().items[0].issues.length>0);
  h.rt.status().updateDiagnostics.items.length=0;
  assert.equal(api.inspectUpdate().items.length,2);
  assert.equal(h.writes(),0);
});

test('换聊天、换候选、错楼层或取消后，不返回旧诊断', () => {
  for(const mode of ['chat','swipe','floor','cancel']){
    const h=runtimeFixture();h.rt.onCommandParsed({stat_data:structuredClone(h.stat)},h.commands,'测试');
    if(mode==='chat')h.c.chatId='其他';
    if(mode==='swipe')h.c.chat[1].swipe_id=1;
    if(mode==='cancel')h.rt.cancelUpdate();
    const d=h.rt.inspectUpdate(mode==='floor'?{floor:0}:{});
    assert.ok(['stale','empty'].includes(d.status));
    assert.equal(d.items,undefined);
  }
});

test('整批预检拒绝后不进入归档，旧变量和编号计数器保持原样', () => {
  const h=runtimeFixture({atomic:true}),vars={stat_data:structuredClone(h.stat)},before=structuredClone(vars);
  h.rt.onCommandParsed(vars,h.commands,'测试');
  assert.deepEqual(h.commands,[]);
  assert.deepEqual(vars,before);
  assert.equal(h.rt.onUpdateEnded(vars,before).rejected,true);
  assert.equal(h.writes(),0);
});

test('能力列表与清单同步，创作者示例识别旧版、未加载和现有接口',()=>{
  const api=runtimeFixture().rt.readApi(), info=api.capabilities();
  const read=name=>readFileSync(new URL('../'+name,import.meta.url),'utf8');
  assert.equal(info.pluginVersion,JSON.parse(read('manifest.json')).version);
  assert.deepEqual(info.capabilities,JSON.parse(read('capability-contract.json')).plugin.capabilities);
  assert.ok(info.capabilities.includes('playerObject') && info.capabilities.includes('views'));
  const example=read('文档/接口列表.md').split('```js')[1].split('for (const path')[0];
  const check=new Function(example+'return checkNumbering;')();
  assert.match(check(null,'地点'),/启用/);
  for (const old of [{},{capabilities:()=>({version:1,capabilities:['preflightUpdate']})}])
    assert.match(check(old,'世界'),/更新.*刷新/);
  assert.equal(check(api,'地点'),'');
  assert.match(check(api,'世界'),/未登记/);
});

test('绑定书缺少适配时读内嵌，已有标记即使解析失败也不拼接或绕开',async()=>{
  const card={data:{extensions:{world:'主书'},character_book:{entries:[
    {name:'[mvu_kit]',enabled:false,content:'{"地点":{"编号前缀":"loc"}}'}]}}};
  const load=entries=>kitEntriesOf(card,async()=>({entries}));
  for(const entries of [{},{0:{comment:'其他'}},{1:{comment:'[mvu_plot][mvu_kit]'}}]){
    const result=await load(entries);
    assert.equal(result.fallback,'world-kit-missing');
    assert.equal(result.source,'card');
    assert.equal(parseKitEntries({...result,parse:JSON.parse}).config.collections[0].uidPrefix,'loc');
  }
  const source=await load({0:{comment:'［mvu_kit］',disable:true,content:'{' }});
  assert.equal(source.source,'world');
  assert.equal(source.entries.length,1);
  assert.equal(parseKitEntries({...source,parse:JSON.parse}).config,null);
  assert.equal((await kitEntriesOf(card,async()=>{throw Error('网络中断');})).fallback,'world-read-failed');
  card.data.character_book.entries=[];
  assert.equal((await load({})).source,'world');
});

test('地点和世界各自能发号，同轮共用临时键要拒收，预检不占号',()=>{
  const h=runtimeFixture(),api=h.rt.readApi();
  const cfg=normalizeConfig({collections:[...['地点','世界'].map((id,i)=>({id,path:id,nameField:'名称',uidPrefix:['loc','world'][i]})),{id:'文字',path:'文字'}]}).config;
  h.host.getConfig=()=>cfg;
  const before=structuredClone(h.stat);
  assert.equal(api.updateReadiness({path:'文字'}).code,'prefix-missing');
  assert.equal(api.updateReadiness({path:'错误'}).code,'collection-missing');
  const commands=['世界','地点'].map(name=>insert(name,'新#1',{名称:name}));
  for(const cmd of commands){
    assert.deepEqual(api.updateReadiness({path:cmd.args[0]}),{status:'ready'});
    assert.equal(api.preflightUpdate({commands:[cmd]}).diagnostics.assigned[0].valid,true);
  }
  assert.equal(api.preflightUpdate({commands}).diagnostics.conflicts.length,1);
  commands[1].args[1]='"新#2"';
  const d=api.preflightUpdate({commands}).diagnostics;
  assert.deepEqual(d.assigned.map(x=>x.uid).sort(),['loc00001','world00001']);
  assert.deepEqual(h.stat,before);assert.equal(h.writes(),0);assert.equal(h.events.length,0);
});

test('异常存档、未知版本及未加载分别给出诊断，不覆盖存档或泄露异常内容',()=>{
  for (const raw of [null,'损坏',{version:77,objects:{}},'抛出']){
    const h=runtimeFixture(),api=h.rt.readApi(),vars={stat_data:structuredClone(h.stat)};
    const commands=structuredClone(h.commands);
    h.host.readSnapshotStore=()=>{
      if(raw==='抛出')throw Error('内部内容');
      return raw===null ? null : readStore({variables:{[STORE_KEY]:raw}},{strict:true});
    };
    const code=raw===null?'store-not-ready':'store-read-failed';
    assert.equal(api.updateReadiness().code,code);
    assert.equal(api.preflightUpdate({commands}).code,code);
    h.rt.onCommandParsed(vars,commands,'测试');
    h.rt.onUpdateEnded(vars,structuredClone(vars));
    const d=api.inspectUpdate();
    assert.equal(d.code,code);assert.equal(d.stage,'read');assert.equal(d.skipped,true);
    assert.doesNotMatch(JSON.stringify(h.events),/内部内容/);
    assert.deepEqual(commands,h.commands);assert.deepEqual(vars.stat_data,h.stat);
    assert.equal(h.writes(),0);
    delete h.host.readSnapshotStore;
    h.rt.onCommandParsed(vars,commands,'测试');
    assert.equal(api.inspectUpdate().status,'partial');
  }
});

test('楼层原件、旧楼、卡端确认模式和变量缺失均能收到跳过原因，切换候选后失效',()=>{
  for(const code of ['live-variables','old-floor','confirmed-only','variables-not-ready','config-missing']){
    const h=runtimeFixture(),api=h.rt.readApi(),floor=code==='old-floor'?0:1;
    let vars={stat_data:structuredClone(h.stat)};
    if(code==='live-variables')vars=h.c.chat[1].variables[0];
    if(code==='old-floor')h.host.findFloorByText=()=>0;
    if(code==='confirmed-only')h.c.characters[0].data.extensions.mvu_archive_policy.confirmed=true;
    if(code==='variables-not-ready')vars={};
    if(code==='config-missing')h.host.getConfig=()=>null;
    const commands=structuredClone(h.commands);
    h.rt.onCommandParsed(vars,commands,'测试');
    const d=api.inspectUpdate({chatId:'合成测试',floor,swipeId:0});
    assert.equal(d.code,code);assert.ok(d.reason);assert.equal(d.skipped,true);
    assert.deepEqual(h.events.at(-1),d);assert.deepEqual(commands,h.commands);
    h.c.chat[floor].swipe_id=1;
    assert.equal(api.inspectUpdate().status,'stale');
    assert.equal(h.writes(),0);
  }
});

test('无有效楼层仅通知，逐人模式不发普通诊断',()=>{
  const h=runtimeFixture(),api=h.rt.readApi();
  h.c.chatId='';
  h.rt.onCommandParsed({stat_data:h.stat},h.commands,'测试');
  assert.equal(h.events.at(-1).code,'floor-not-ready');
  h.c.chatId='新聊天';
  assert.equal(api.inspectUpdate().status,'empty');
  h.c.characters[0].data.extensions.mvk_history={};
  assert.equal(api.updateReadiness().status,'unavailable');
  assert.equal(api.inspectUpdate().status,'unavailable');
  assert.equal(api.preflightUpdate({commands:h.commands}).status,'unavailable');
});

const snapshot='<status_current_variable>\n{"场景":{}}\n{"物品":{}}\n</status_current_variable>';
const patch='<UpdateVariable>\n<JSONPatch>[{"op":"replace","path":"/角色/char00001/名称","value":"新名"}]</JSONPatch>\n</UpdateVariable>';
const placeholder='\n\n<StatusPlaceHolderImpl/>';
function splitUpdate({block=snapshot,change=()=>{},source}={}){
  const h=runtimeFixture(), row=h.c.chat[1], before=structuredClone(row.variables[0]);
  row.mes='正文\n'+block+'\n\n'+patch;
  change(row);
  const vars=structuredClone(before), original=row.mes;
  h.rt.onCommandParsed(vars,[set('角色.char00001.名称','新名')],source??original);
  vars.stat_data.角色.char00001.名称='新名';
  assert.equal(h.rt.onUpdateEnded(vars,before).pending,true);
  row.mes=original.replace(block,'')+placeholder;
  return {...h,row,vars,original};
}
test('分离更新只清除回抄快照，按实存值归档一次并保留本次诊断',()=>{
  const h=splitUpdate();
  h.rt.checkUpdate();
  assert.equal(h.writes(),0,'清理文字不能代替变量写回');
  h.row.variables[0]=structuredClone(h.vars);
  h.rt.checkUpdate();
  h.rt.checkUpdate();
  assert.equal(h.writes(),1);
  const d=h.rt.readApi().inspectUpdate({chatId:h.c.chatId,floor:1,swipeId:0});
  assert.equal(d.stage,'archive');
  assert.equal(d.executed,'observed-writeback');
  assert.equal(d.persisted,'unknown');
  assert.equal(d.items.length,1);
  h.row.mes=h.original;
  assert.equal(h.rt.inspectUpdate().status,'stale','回填快照不应再次匹配');
});
test('正文或指令有改动、目标变更、取消或非当前解析均不能借清理快照提交',()=>{
  for(const change of [
    h=>h.row.mes='新'+h.row.mes, h=>h.row.mes=h.row.mes.replace('新名','另一人'),
    h=>h.row.mes=h.row.mes.replace('\n\n','\n'), h=>h.c.chat.push({mes:'下一楼'}),
    h=>h.row.swipe_id=1, h=>h.c.chatId='新聊天',h=>h.row.send_date=3,
    h=>h.c.chat[1]={...h.row}, h=>h.c.characters[0].avatar='新卡.png',
    h=>h.rt.cancelUpdate(),
  ]){
    const h=splitUpdate();
    h.row.variables[0]=structuredClone(h.vars);
    change(h);h.rt.checkUpdate();
    assert.equal(h.writes(),0,String(change));
    assert.ok(['empty','stale'].includes(h.rt.inspectUpdate().status),String(change));
  }
  for(const options of [
    {source:'其他解析'}, {change:r=>r.is_user=true}, {change:r=>r.is_system=true},
    {change:r=>r.mes=patch+'\n'+r.mes}, {change:r=>r.mes=r.mes.replace('</JSONPatch>','')},
    {change:r=>r.mes=r.mes.replace('正文\n','正文')}, {block:snapshot+snapshot}, {block:snapshot.split('</')[0]},
    {block:'<status_current_variable>剧情</status_current_variable>'},
    {block:'<status_current_variable>'+patch+'</status_current_variable>'},
    {block:'<status_current_variable>{"备注":"<JSONPatch>"}</status_current_variable>'},
  ]){
    const h=splitUpdate(options);
    h.row.variables[0]=structuredClone(h.vars);
    h.rt.checkUpdate();
    assert.equal(h.writes(),0,JSON.stringify(options));
    assert.equal(h.rt.inspectUpdate().status,'stale');
  }
});

test('清理缩进的快照后仍需核对实际变量，再编辑时旧任务失效',()=>{
  const h=splitUpdate({block:'<status_current_variable>\n{\n  "场景": {}\n}\n</status_current_variable>'});
  h.row.variables[0].stat_data.角色.char00001.名称='不相符';
  h.rt.checkUpdate();
  assert.equal(h.writes(),0);
  assert.notEqual(h.rt.inspectUpdate().status,'stale');
  h.row.variables[0]=structuredClone(h.vars);
  h.row.mes+='修改正文';
  h.rt.checkUpdate();
  assert.equal(h.writes(),0);
  assert.equal(h.rt.inspectUpdate().status,'stale');
});
