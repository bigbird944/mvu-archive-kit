import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {MVU_PRESETS, readPresetFiles, buildMvuComponents} from '../core/mvupreset.mjs';
import {inspectCard, planInjection} from '../core/cardkit.mjs';
import {normalizeConfig, createStore, onUpdateEnded, applyEvictions} from '../core/core.mjs';
import {experiences} from '../core/experience.mjs';
import {createReadApi} from '../core/read.mjs';
import {nextUid,checkReferences,assignUids} from '../core/uid.mjs';
import {onDemandPass} from '../core/ondemand.mjs';
import {buildViewModel} from '../ui/viewer-data.mjs';
import {buildNotesBlock, collectNotes, trackClosures, buildEventRequest, recordEvent} from '../core/notes.mjs';
import {exportCheckpoint,recoverCopy} from '../core/recovery.mjs';
import {createRuntime} from '../shell/runtime.mjs';
import {rollback} from '../core/core.mjs';
import {mergedCount} from '../core/notes.mjs';

const require = createRequire(import.meta.url);
const z = require(process.env.MVK_TEST_ZOD || 'zod'), parseYaml = require('yaml').parse;
z.ZodType.prototype.prefault ??= z.ZodType.prototype.default;
const filesFor = id => readPresetFiles(id, path => readFileSync(new URL('../'+path,import.meta.url),'utf8'));
function assemble(id, files, withRules, summaryMode) {
  const built = buildMvuComponents(id, files, {withRules,summaryMode,parseYaml});
  const {config,errors} = normalizeConfig(built.adapterConfig);
  assert.deepEqual(errors,[]);
  const {scripts,entries} = built.components;
  const body = scripts.find(s=>s.id==='mvk-mvu-schema').content
    .replace(/^const \{ registerMvuSchema \} = await \(async \(\) => \{[\s\S]*?\n\}\)\(\);\n/m,'');
  let schema;
  new Function('z','registerMvuSchema','$',body)(z,s=>{schema=s;},f=>f());
  const init = JSON.parse(entries.find(e=>e.comment.startsWith('[InitVar]')).content);
  assert.deepEqual(schema.parse(init),init);
  return {...built,config,schema,init};
}

test('记事独立安装，原卡摘要三种选择互不影响', async()=>{
    const id='记事', withRules=false;
    const files = await filesFor(id);
    const full = assemble(id,files,withRules,'merge');
    const keep = assemble(id,files,withRules,'keep-original');
    const card = {data:{extensions:{},character_book:{entries:[{id:1,comment:'原卡摘要',content:'原文',enabled:true}]}}};
    const plan = summaryMode => planInjection(card,{components:full.components,mvuPreset:id,summaryMode,inspection:inspectCard(card)}).card.data.character_book.entries;
    const kept = plan('keep-original');
    assert.ok(kept[0].enabled && plan('merge')[0].enabled);
    assert.equal(plan('replace-original')[0].enabled,false);
    assert.deepEqual(kept.slice(1).map(e=>e.content),keep.components.entries.map(e=>e.content));
    assert.ok(plan('merge').some(e=>e.content.includes('/记事/摘要/-')));
    assert.ok(!kept.some(e=>/\/记事\/(摘要|总结)|摘要追加了/.test(e.content)));
    assert.deepEqual(keep.init.记事,{未了结:{}});
    assert.deepEqual(keep.panelLayout.sections.map(x=>x.path),['记事.未了结']);
    assert.equal(keep.config.notes.eventAsk,0);
    assert.equal(keep.config.notes.mergeAt,0);
    assert.equal(keep.config.summary.mode,'keep-original');
    const store = createStore();
    const stat = {记事:{摘要:['旧档保留']}};
    assert.equal(collectNotes({store,config:keep.config,stat,floor:1}).added,0);
    assert.deepEqual(stat.记事.摘要,['旧档保留']);
    assert.equal(buildNotesBlock({store,config:keep.config}).text,'');
    assert.deepEqual(trackClosures({store,config:keep.config,floor:1}).added,[]);
    assert.deepEqual(full.init,{记事:{摘要:[],总结:{},大总结:{},未了结:{}}});
    assert.deepEqual(full.schema.parse({}),full.init);
    assert.equal(full.config.notes.experience,undefined);
    assert.equal(full.hasRules,false);
    assert.deepEqual(Object.keys(MVU_PRESETS),[]);
    assert.doesNotMatch(JSON.stringify(full.components),/经历|主角|战斗|手机补充|@角色:/);
});

function legacy(mode='merge') {
  const raw=JSON.parse(readFileSync(new URL('样本/旧卡适配.json',import.meta.url),'utf8'));
  const {config,errors}=normalizeConfig({...raw,summary:{mode}});
  assert.deepEqual(errors,[]);
  const init={主角:{编号:'char00000'},角色:{},物品:{},记事:{未了结:{},经历:{}}};
  return {config,init};
}

test('记事输出协议只保留 MVU 可执行的四种 JSONPatch 操作', async()=>{
  const files = await filesFor('记事');
  assert.match(files.outputFormat, /replace/);
  assert.match(files.outputFormat, /delta/);
  assert.match(files.outputFormat, /insert/);
  assert.match(files.outputFormat, /remove/);
  assert.doesNotMatch(files.outputFormat, /不使用 `move`、`add` 或自定义操作/);
  assert.match(files.outputFormat, /`add` 只表示数字加法/);
  assert.match(files.outputFormat, /`move` 在当前固定版本里没有可执行的搬移分支/);
});

for (const mode of ['merge','keep-original']) test('主角经历、归属、事项关联与恢复 '+mode,async()=>{
  const {config} = legacy(mode);
  const store = createStore();
  const variables = {主角:{名称:'小满',编号:'char00000'},角色:{char00001:{名称:'林舟'}},
    物品:{item00001:{名称:'灯',归属:['主角']},item00002:{名称:'剑',归属:['char00000']}},
    据点:{base00001:{名称:'家',归属:['char00000']}},事项:{task00001:{名称:'护送'}},
    记事:{未了结:{open00001:{名称:'失踪'}},经历:{
      exp00001:{对象:'char00000',名称:'学剑',来源:'初始',结果:'入门',关联事件:['task00001']},
      exp00002:{对象:'char00001',名称:'访友',来源:'剧情',经过:'同行',关联对象:['char00000'],关联事件:['open00001']},
      exp00003:{对象:'char00000',名称:'错误关联',来源:'剧情',结果:'未核对',关联事件:['item00001']},
    }}};
  const ctx = {variables,config,store};
  const result = onUpdateEnded({config,store,before:{},after:variables,floor:1});
  applyEvictions(variables,result.evict);
  assert.deepEqual(Object.keys(variables.记事.经历),['exp00003']);
  assert.deepEqual(result.invalid.map(i=>i.key),['exp00003']);
  assert.equal(experiences(ctx,'char00000',{event:'task00001'}).rows[0].data.名称,'学剑');
  assert.deepEqual(experiences(ctx,'char00001').rows[0].data.关联对象,['char00000']);
  const api = createReadApi(()=>ctx);
  assert.equal(api.get('char00000').name,'小满');
  assert.deepEqual(api.children('char00000').map(x=>x.key).sort(),['base00001','item00001','item00002']);
  assert.ok(onDemandPass({config,store,stat:variables,floor:2,dry:true}).kept.includes('base00001'));
  assert.equal(buildViewModel({store,config,player:variables.主角}).links.char00000.tab,'archive');
  assert.equal(experiences({...ctx,variables:{}},'char00000').status,'miss');
  const source = {...ctx,chat:[{mes:'开场'},{mes:'学剑'}],avatar:'测试.png'};
  store.backups = [{floor:1,data:{经历:{exp00001:store.objects.经历.exp00001.nodes[0].full}}}];
  const backup = exportCheckpoint(source,1);
  const recovered = recoverCopy(backup,{...source,store:createStore()});
  assert.equal(recovered.report.status,'ready',JSON.stringify(recovered.report));
  assert.equal(experiences({...ctx,store:recovered.copy},'char00000').matched,1);
});

test('指令解析保留主角和新角色，旧档中的同号人物仍按旧资料读取',async()=>{
  const {config,init:stat} = legacy();
  const store = createStore();
  const insert = (path,key,value)=>({type:'insert',args:[path,JSON.stringify(key),JSON.stringify(value)]});
  const commands = [insert('["角色"]','新#1',{名称:'林舟'}),
    insert('["记事"]["经历"]','新#2',{对象:'char00000',来源:'剧情',名称:'会合',结果:'同行',关联对象:['新#1']}),
    insert('["物品"]','新#3',{名称:'灯',归属:['char00000']})];
  const {assigned} = assignUids({store,config,stat,commands});
  const refs = checkReferences({store,config,stat,commands,created:assigned.map(a=>a.uid)});
  assert.deepEqual(refs,{pruned:[],dropped:[],unknownPaths:[]});
  assert.deepEqual(JSON.parse(commands[1].args[2]).关联对象,['char00001']);
  const old = {主角:{名称:'旧主角'},角色:{char00000:{名称:'原角色'}}};
  assert.equal(createReadApi(()=>({store,config,variables:old})).get('char00000').name,'原角色');
  old.主角.编号='char00000';
  assert.equal(createReadApi(()=>({store,config,variables:old})).get('char00000'),null);
  assert.equal(experiences({store,config,variables:old},'char00000').status,'miss');
});

test('大总结保留参与事件的主角，过滤无关编号',async()=>{
  const {config,init} = legacy();
  const store = createStore();
  const stat = {...init,记事:{未了结:{open00001:{名称:'过河',关键对象:['char00000'],活跃:false}}}};
  onUpdateEnded({store,config,before:{},after:stat,floor:1});
  const pending = {open:'open00001',name:'过河',from:1,to:1};
  store.notes = {summaries:[],pending:[pending]};
  assert.match(buildEventRequest({store,config,pending,stat}).prompt,/主角（char00000）/);
  const saved = recordEvent({store,config,pending,stat,data:{名称:'过河',关键对象:['char00000','char99999']}});
  assert.equal(saved.ok,true);
  assert.deepEqual(store.objects.大总结[saved.key].nodes[0].full.关键对象,['char00000']);
});

test('同轮两人的关系键跟随发号',()=>{
    const {config,init}=legacy();
    const insert=(key,v)=>({type:'insert',args:['["角色"]',JSON.stringify(key),JSON.stringify(v)]});
    const commands=[insert('新#1',{名称:'甲',关系:{'新#2':{态度:['嫉妒']}}}),insert('新#2',{名称:'乙'})];
    const store=createStore();
    const {assigned}=assignUids({store,config,stat:init,commands});
    assert.equal(assigned.length,2);
    const refs=checkReferences({store,config,stat:init,commands,created:assigned.map(x=>x.uid)});
    assert.deepEqual(refs,{pruned:[],dropped:[],unknownPaths:[]});
    const state={角色:Object.fromEntries(commands.map(c=>c.args.slice(1).map(x=>JSON.parse(x))))};
    assert.deepEqual(state.角色.char00001.关系.char00002.态度,['嫉妒']);
    assert.equal(state.角色.char00002.名称,'乙');
});


async function notesSession(mode='merge') {
  const {schema,init,config}=assemble('记事',await filesFor('记事'),true,mode);
  const h={stat:init,store:createStore(),floor:0,logs:[],config};
  const host={
    readStore:()=>structuredClone(h.store), writeStore:s=>{h.store=structuredClone(s);},
    getConfig:()=>h.config, getStat:()=>structuredClone(h.stat), getFloor:()=>h.floor,
    isUserFloor:()=>h.user, getMessages:()=>[], setPrompt:t=>{h.prompt=t;},
    log:(level,msg)=>h.logs.push([level,msg]),
  };
  h.restart=()=>{h.rt=createRuntime(host);};
  h.restart();
  h.host=host;
  h.step=(text,extra=[],user=false)=>{
    h.user=user;
    h.floor++;
    const before={stat_data:structuredClone(h.stat)}, vars=structuredClone(before);
    const commands=text?[{type:'insert',args:['["记事"]["摘要"]','-',JSON.stringify(text)],reason:'json_patch'},...extra]:extra;
    h.rt.onCommandParsed(vars,commands);
    for(const c of commands) {
      const [path,key,value]=c.args;
      const [,field,id,prop]=Array.from(path.matchAll(/"([^"]+)"/g),m=>m[1]);
      const entries=vars.stat_data.记事[field];
      if(c.type==='set') entries[id][prop]=JSON.parse(key);
      else if(key==='-') entries.push(JSON.parse(value));
      else entries[JSON.parse(key)]=JSON.parse(value);
    }
    vars.stat_data=schema.parse(vars.stat_data);
    const result=h.rt.onUpdateEnded(vars,before);
    assert.ok(result,JSON.stringify(h.logs.slice(-2)));
    h.stat=vars.stat_data;
    assert.deepEqual(h.stat,schema.parse(h.stat));
    return result;
  };
  return h;
}

const post=(field,value)=>({type:'insert',args:['["记事"]["'+field+'"]','"新#1"',JSON.stringify(value)],reason:'json_patch'});
const begin=()=>post('未了结',{名称:'钥匙去向',起因:'借出',活跃:true});
const finish=()=>['进度','活跃'].map((field,i)=>({type:'set',args:['["记事"]["未了结"]["open00001"]["'+field+'"]',JSON.stringify(i?false:'已归还')]}));

test('独立四件套从空卡连续写入 42 层，重开后按 20 条合并，保留新摘要和两个总结',async()=>{
  const h=await notesSession();
  for(let i=1;i<=42;i++) {
    if(i===14 || i===34)h.restart();
    const g=h.rt.onGenerate();
    const due=i===21 || i===41;
    assert.equal(g.notes.merge,due,'第'+i+'层');
    if(due) assert.equal(g.text.match(/未合并｜/g).length,20);
    h.step('记录'+i,due?[post('总结',{名称:'小结'+i,内容:'前二十轮的进度'})]:[]);
    assert.deepEqual(h.stat,{记事:{摘要:[],总结:{},大总结:{},未了结:{}}});
  }
  assert.deepEqual(h.store.notes.summaries.map(x=>x.text),Array.from({length:42},(_,i)=>'记录'+(i+1)));
  assert.deepEqual(h.store.notes.marks.map(m=>[m.key,m.count,m.ids.length]),[['sum00001',20,20],['sum00002',40,20]]);
  assert.equal(h.rt.onGenerate().notes.unmerged,2);
  rollback(h.store,41,h.config);
  assert.equal(mergedCount(h.store),20);
  assert.equal(h.store.objects.总结.sum00002,undefined);
  assert.equal(buildNotesBlock(h).merge,true);
});

test('未了结结束、下轮移出、重启、失败重试、别名召回、回退和重新发号',async()=>{
  const h=await notesSession();
  h.step('借出钥匙',[begin()]);
  assert.equal(h.stat.记事.未了结.open00001.活跃,true);
  h.step('无关的花展');
  h.step('归还钥匙',finish());
  assert.equal(h.store.notes.pending.length,1);
  assert.equal(h.store.notes.pending[0].tries,0);
  h.step('',[],true);
  assert.deepEqual(h.stat.记事.未了结,{});
  h.restart();
  h.host.generateRaw=async()=>'{错误';
  assert.equal((await h.rt.writeEvents()).failed.length,1);
  assert.equal(h.store.notes.pending[0].tries,1);
  let prompt='';
  h.host.generateRaw=async req=>{
    prompt=req.prompt;
    return JSON.stringify({名称:'借还钥匙',别称:['旧锁往事'],结果:'已物归原主',关键对象:['char00000']});
  };
  assert.equal((await h.rt.writeEvents()).written[0].key,'evt00001');
  assert.match(prompt,/借出钥匙[\s\S]*归还钥匙/);
  assert.doesNotMatch(prompt,/无关的花展/);
  assert.deepEqual(h.store.notes.pending,[]);
  assert.deepEqual(h.store.objects.大总结.evt00001.head.关键对象,[]);
  assert.match(buildNotesBlock({...h,text:'旧锁往事'}).text,/已物归原主/);
  assert.equal(nextUid({...h,collection:'未了结'}),'open00002');
  assert.equal(nextUid({...h,collection:'大总结'}),'evt00002');
  rollback(h.store,3,h.config);
  assert.doesNotMatch(buildNotesBlock({...h,text:'旧锁往事'}).text,/已物归原主/);
  assert.equal(h.store.objects.未了结.open00001.head.活跃,true);
  assert.equal(nextUid({...h,collection:'大总结'}),'evt00001');
});

test('保留原卡摘要时只安装未了结，结束后不调用模型',async()=>{
  const h=await notesSession('keep-original');
  let calls=0;
  h.host.generateRaw=async()=>{calls++;return '{}';};
  h.step('',[begin()]);
  h.step('',finish());
  h.step('',[],true);
  await h.rt.writeEvents();
  assert.equal(calls,0);
  assert.deepEqual(h.stat,{记事:{未了结:{}}});
  assert.equal(h.store.objects.未了结.open00001.head.进度,'已归还');
});

test('请求期间关闭记事或自动存档，旧回复不再归档或消耗重试次数',async()=>{
  for (const response of ['{"名称":"过时的回包"}','无有效 JSON']) {
    const h=await notesSession();
    h.step('借钥匙',[begin()]);
    h.step('已归还',finish());
    const saved=structuredClone(h.store);
    h.host.generateRaw=async()=>{ h.config=null; return response; };
    assert.deepEqual(await h.rt.writeEvents(),{written:[],failed:[]});
    assert.deepEqual(h.store,saved);
  }
});

test('大总结只用该事件期间的材料，不引入包含更早剧情的整批总结',async()=>{
  const h=await notesSession();
  h.step('过往的其他经历');
  h.step('借钥匙',[begin()]);
  h.step('已归还',finish());
  h.step('新一轮',[post('总结',{名称:'过往',内容:'无关背景不应进入事件'})]);
  const {store,config,stat}=h;
  store.notes.marks=[{floor:4,key:'sum00001',count:3,ids:store.notes.summaries.slice(0,3).map(s=>s.id)}];
  for(const s of store.notes.summaries)s.uids=[];
  const ask=buildEventRequest({store,config,stat,pending:store.notes.pending[0]});
  assert.match(ask.prompt,/借钥匙/);
  assert.doesNotMatch(ask.prompt,/无关背景不应进入事件/);
});
