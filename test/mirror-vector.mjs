import test from 'node:test';
import {createRequire} from 'node:module';
import {collectNotes,buildNotesBlock} from '../core/notes.mjs';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import * as core from '../core/core.mjs';
import {parseKitEntries} from '../core/kitentry.mjs';
import {vectorItems,semanticPicks,diffIndex} from '../core/vector.mjs';
import {createVectorService,memoryRows} from '../shell/vectors.mjs';
import {buildRecall} from '../core/read.mjs';
import {buildMirror,expandMirror,mirrorText} from '../core/mirror.mjs';
import {createRuntime} from '../shell/runtime.mjs';

const fields={名字:'姓名',特长:'擅长',禁用:'秘密',背景:'过去.记录',
  关系:{来源:'好感',映射:[{最小值:20,显示:'熟悉'},{最小值:60,显示:'亲近'}],默认:'陌生'},
  健康:{来源:'体力',除以:'上限',倍率:100,默认:'未知'},
  队友:{来源:'朋友',引用:'人物'},活动:{来源:'在场',枚举:{true:'在场',false:'离开'}}};
const definition={集合:'人物',范围:'全部',字段:fields};
const raw={collections:[{id:'人物',path:'人物',nameField:'姓名',aliasField:'别名',
  hiddenFields:['秘密','过去.秘密'],briefFields:['身份'],vectorScope:'all',vectorFields:['身份','擅长','过去','秘密'],
  presence:{field:'在场',absentValues:[false]},keepRounds:0}],views:{名单:definition}};
const one={姓名:'白露',别名:['阿露'],身份:'药师',擅长:'解蛇毒',过去:{记录:'北桥救船夫',秘密:'卧底'},在场:true,朋友:['char00002'],好感:72,秘密:'禁用词',$私有:'隐藏',体力:6,上限:8};
function fixture(input=raw) {
  const {config,errors}=core.normalizeConfig(input);
  assert.deepEqual(errors,[]);
  const store=core.createStore();
  const variables={人物:{char00001:structuredClone(one),char00002:{姓名:'老张',身份:'船夫',在场:true,体力:0,上限:0}}};
  core.syncManual({config,store,stat:variables,floor:0});
  return {config,store,variables,chatId:'unit'};
}
const good = (v=[1,0]) => ({embedding:v});
function service(responder,opts={}) {
  const s={enabled:true,expanded:true,model:'mock',backend:'custom',url:'https://a.invalid',...opts};
  const calls=[];
  const rows=memoryRows();
  const api=createVectorService({rows,getSettings:()=>s,syncTimeoutMs:40,
    fetchImpl:async(url,{body,signal})=>{
      const input=JSON.parse(body);
      calls.push(input);
      const data=await responder(input,url,signal);
      return {ok:true,json:async()=>data};
    }});
  return {api,s,calls,rows};
}

test('按层读取不带未来姓名、别名或对象，回放不改当前档',()=>{
  const f=fixture();
  core.recordObject(f.store,f.config,'人物','char00001',{姓名:'白霜',别名:['密探']},2,'live');
  core.recordObject(f.store,f.config,'人物','char00003',{姓名:'新对象'},3,'absent');
  const before=structuredClone(f.store);
  const old=core.getArchived(f.store,'人物','char00001',0);
  assert.equal(old.name,'白露');assert.deepEqual(old.aliases,['阿露']);
  const v=buildMirror({...f,floor:1});
  assert.equal(v.名单.char00001.名字,'白露');assert.ok(!v.名单.char00003);
  assert.deepEqual(f.store,before);
  assert.equal(core.getArchived(f.store,'人物','char00001').name,'白霜');
});

test('双标记正文条目不参与配置，支持 YAML 对应的中文键',()=>{
  const entry={人物:{名称字段:'姓名',向量字段:['擅长'],向量范围:'全部'},插件设置:{只读镜像:{视图:{名单:definition}}}};
  const kit=parseKitEntries({entries:['[mvu_plot][mvu_kit]变量追踪','[mvu_kit][mvu_update]说明','[mvu_kit]参数'].map((comment,i)=>
    ({comment,disable:i===2,content:i===2?JSON.stringify(entry):'禁止解析'})),parse:JSON.parse});
  assert.deepEqual(kit.errors,[]);assert.equal(kit.found,1);
  const {config}=core.normalizeConfig(kit.config);
  assert.equal(config.collections[0].vectorScope,'all');
  assert.deepEqual(config.views.名单,definition);
  for (const invalid of [{范围:'全'}, {集合:'不存在'}, {字段:{x:'__proto__.p'}}, {字段:{x:'$私有'}}, {条件:{x:{}}}, {上限:0}])
    assert.ok(core.normalizeConfig({...raw,views:{坏:{...definition,...invalid}}}).errors.length);
});

test('实时拼装按 UID 取公开数据，范围、条件、数值、引用和枚举生效',()=>{
  const f=fixture();
  const first=buildMirror(f);
  assert.deepEqual(first.名单.char00001,{名字:'白露',特长:'解蛇毒',背景:'北桥救船夫',关系:'亲近',健康:75,队友:['老张'],活动:'在场'});
  assert.equal(first.名单.char00002.健康,'未知');
  first.名单.char00001.名字='破坏';
  assert.equal(buildMirror(f).名单.char00001.名字,'白露');
  f.config.views.名单.条件={上限:0};
  assert.deepEqual(Object.keys(buildMirror(f).名单),['char00002']);
  f.config.retrieval={where:{身份:'药师'}};
  assert.deepEqual(buildMirror(f).名单,{});
  f.config.retrieval={invalid:true};
  assert.equal(buildMirror(f),null);
});

test('正文和额外请求宏支持多段文本、子路径，禁止执行资料内的宏和模板',()=>{
  const raw='{{format_message_variable::stat_data}}<%= 1 %>"\\\n';
  let calls=0;
  const data={prompt:[{content:'{{format_message_variable::mvukit_data}}'},
    {content:[{type:'text',text:'{{format_message_variable::mvukit_data.人.名字}}'},{type:'image_url'}]},
    {content:'{{format_message_variable::stat_data}}'}]};
  assert.ok(expandMirror(data,()=>{calls++;return {人:{名字:raw}};}));
  assert.equal(calls,1);
  const value=data.prompt[0].content;
  assert.doesNotMatch(value,/\{\{|<%/);assert.equal(JSON.parse(value).人.名字,raw);
  assert.equal(JSON.parse(data.prompt[1].content[0].text),raw);
  assert.equal(data.prompt[2].content,'{{format_message_variable::stat_data}}');
  assert.equal(mirrorText(undefined),'null');
});

test('开局自动补记后可选索引，分段不丢长文尾部，隐藏字段不外发，同一 UID 只取一次',()=>{
  const f=fixture();
  assert.equal(vectorItems(f).length,0);
  const extended={...f,expanded:true};
  const a=vectorItems(extended);
  assert.ok(a.some(x=>x.field==='过去'&&x.text.includes('北桥')));
  assert.doesNotMatch(JSON.stringify(a),/卧底|禁用词|隐藏/);
  assert.equal(semanticPicks(a.map(x=>x.hash),a).total,2);
  f.variables.人物.char00001.擅长='甲'.repeat(660)+'尾段';
  core.syncManual({...f,stat:f.variables,floor:1});
  const b=vectorItems(extended);
  assert.ok(b.every(x=>x.text.length<=500));
  assert.ok(b.some(x=>x.text.includes('尾段')&&x.floor===1));
  assert.equal(diffIndex(b,a.map(x=>x.hash)).remove.length,1);
  f.config.collections[0].vectorScope='off';
  assert.deepEqual(vectorItems(extended),[]);
});

test('删除同名重复档后，旧索引即使迟到也不能把旧编号放回提示词或镜像',()=>{
  const f=fixture();
  const before=structuredClone(f.variables);
  delete f.variables.人物.char00001;
  f.variables.人物.char00002.姓名='白露';
  core.onUpdateEnded({...f,before,after:f.variables,floor:1});
  const picks=[{collection:'人物',key:'char00001'}];
  assert.ok(!vectorItems({...f,expanded:true}).some(i=>i.ref==='char00001'));
  assert.equal(buildRecall({...f,text:'找药师',semantic:picks}).items.length,0);
  assert.deepEqual(Object.keys(buildMirror(f).名单),['char00002']);
});

test('同模型更换地址重算；乱序返回可以归位；同义命中和未命中分别核对可见镜像',async()=>{
  const f=fixture();f.config.views.名单.范围='相关';
  const {api,s}=service(({input})=>({data:input.map((x,index)=>({index,...good(/蛇|中毒/.test(x)?[1,0]:[0,1])})).reverse()}));
  assert.ok((await api.sync(f)).inserted>0);
  assert.equal((await api.sync(f)).inserted,0);
  s.url='https://b.invalid';assert.ok((await api.sync(f)).inserted>0);
  const semantic=await api.query({...f,text:'中毒该去哪'});
  assert.equal(semantic.total,1);
  assert.deepEqual(Object.keys(buildMirror({...f,semantic}).名单),['char00001']);
  assert.deepEqual(buildMirror({...f,text:'造火箭'}).名单,{});
  assert.deepEqual(Object.keys(buildMirror({...f,text:'阿露'}).名单),['char00001']);
});

test('向量空值、重复序号、越界、非有限数和维度变化不会被静默接受',async()=>{
  for (const bad of [()=>good([]),()=>good([NaN]),()=>good([0]),()=>({...good(),index:0}),()=>({...good(),index:88}),i=>good(i?[1]:[1,0])]) {
    const {api,rows}=service(({input})=>({data:input.map((_,i)=>bad(i))}));
    assert.equal(await api.sync(fixture()),null);assert.equal(rows.m.size,0);
    assert.match(api.status().error,/无效向量/);
  }
});

test('错误的重排序序号保留原始向量结果',async()=>{
  const f=fixture();
  const {api}=service(({input})=>input?{data:input.map(()=>good())}:{results:[{index:88}]},
    {rerank:{enabled:true,model:'rr',url:'https://rr.invalid'}});
  await api.sync(f);
  assert.ok((await api.query({...f,text:'药师'})).total>0);
  assert.match(api.status().lastQuery.rerankError,/序号/);
});

test('建库挂起时中止并释放队列，下一聊天可以继续同步',async()=>{
  let signal;
  const {api,calls}=service(({input},url,ac)=>{
    if (!signal) {signal=ac;return new Promise(()=>{});}
    return {data:input.map(()=>good())};
  });
  const first=api.sync(fixture());
  const next=api.sync({...fixture(),chatId:'next'});
  await Promise.all([first,next]);
  assert.ok(signal.aborted);assert.equal(calls.length,2);
  assert.ok(api.status().lastSync.inserted>0);
});

test('追踪正则保留原文和本轮，历史去除成对标签，不误删未闭合正文',async()=>{
  const rules=JSON.parse(await readFile(new URL('../文档/读写分离/变量追踪正则.json',import.meta.url),'utf8'));
  const input='<regist>\n甲\n</regist>正文<statistic>乙</statistic>';
  const run=(s,stage,depth)=>rules.reduce((t,r)=>r[stage] && (r.minDepth===null || depth>=r.minDepth)
    ? t.replace(new RegExp(r.findRegex.slice(1,-3),'gi'),r.replaceString) : t,s);
  assert.equal(run(input,'promptOnly',0),input);
  assert.equal(run(input,'promptOnly',1),'正文');
  assert.equal(run(input,'markdownOnly',5).match(/<details>/g)?.length,2);
  assert.equal(run('<regist>正文','promptOnly',5),'<regist>正文');
});

test('运行时切换为普通旧卡或无镜像配置时不再提供上张卡的镜像',()=>{
  const f=fixture();
  const runtime=createRuntime({getConfig:()=>f.config, getStat:()=>f.variables,readSnapshotStore:()=>f.store,getMessages:()=>['白露']});
  assert.equal(runtime.mirror().名单.char00001.名字,'白露');
  delete f.config.views;
  assert.equal(runtime.mirror(),null);
});

test('直接解析指南和四件套 YAML，核对开局、四类索引、运行中任务及本轮记事',async()=>{
  const parse=createRequire(import.meta.url)('yaml').parse;
  const read=file=>readFile(new URL('../'+file,import.meta.url),'utf8');
  const yaml=async file=>[...(await read('文档/读写分离/'+file)).matchAll(/```yaml\r?\n([\s\S]*?)```/g)].map(m=>m[1]);
  const [example,open]=await yaml('README.md');
  const [init,types,noteTypes]=await yaml('世界书条目.md');
  const rules=parse(types+noteTypes).变量更新规则;
  assert.ok(rules.人物.type && rules.记事.type);
  const entries=[example+open,await read('预设/版块/核心/适配.yaml')].map((content,i)=>({comment:'[mvu_kit]'+i,content,disable:true}));
  const kit=parseKitEntries({entries,parse});
  assert.deepEqual(kit.errors,[]);
  const {config}=core.normalizeConfig(kit.config);
  const variables=parse(init),store=core.createStore();
  const base={store,config,variables};
  core.syncManual({...base,floor:0,stat:variables});
  assert.deepEqual(buildMirror(base).当前人物.char00001,{名字:'白露',身份:'药师',态度:'亲近'});
  assert.equal(vectorItems(base).length,0);
  variables.记事.未了结.open00001={名称:'还钥匙',活跃:true,进度:'等船夫',关键点:'北桥'};
  variables.记事.摘要.push('白露收到钥匙');
  core.syncManual({...base,floor:1,stat:variables});
  collectNotes({...base,stat:variables,touched:['char00001'],floor:1});
  core.recordObject(store,config,'总结','sum00001',{名称:'借钥匙',内容:'药房开门'},2);
  core.recordObject(store,config,'大总结','evt00001',{名称:'探访',关联对象:['char00001'],结果:'治愈'},3);
  const items=vectorItems({...base,expanded:true});
  assert.equal(new Set(items.map(i=>i.kind)).size,4);
  assert.ok(items.some(i=>i.kind==='summary' && i.text.includes('char00001')));
  assert.ok(items.some(i=>i.kind==='event' && i.text.includes('char00001')));
  assert.ok(items.some(i=>i.ref==='open00001' && i.text.includes('等船夫')));
  assert.equal(buildMirror(base).进行中的事.open00001.进度,'等船夫');
  assert.match(buildNotesBlock({...base,sent:[],text:'白露'}).text,/借钥匙|药房开门/);
  const semantic=semanticPicks(items.filter(i=>i.field==='擅长').map(i=>i.hash),items);
  assert.equal(buildMirror({...base,semantic}).相关档案.char00001.擅长,'解蛇毒');
  assert.deepEqual(buildMirror({...base,semantic,floor:0}).相关档案,{});
  config.collections.find(c=>c.id==='总结').vectorFields=['名称'];
  config.collections.find(c=>c.id==='大总结').vectorScope='off';
  for(const expanded of [true,false]) {
    const restricted=vectorItems({...base,expanded});
    assert.ok(!restricted.some(i=>i.kind==='event'||i.text.includes('药房开门')));
  }
});

test('向量字段清单不附加姓名、别名或公开名号，空清单不发送',()=>{
  const f=fixture();
  const col=f.config.collections[0];
  col.vectorFields=['身份'];
  f.variables.人物.char00001.公开名号='绝密代号';
  core.recordObject(f.store,f.config,'人物','char00001',f.variables.人物.char00001,1,'absent');
  delete f.variables.人物.char00001;
  for(const expanded of [false,true]){
    const items=vectorItems({...f,expanded});
    assert.ok(items.some(i=>i.text==='身份：药师'));
    assert.doesNotMatch(items.map(i=>i.text).join(),/白露|绝密代号|阿露|老张/);
  }
  col.vectorFields=[];
  assert.deepEqual(vectorItems({...f,expanded:true}),[]);
});

test('查询时的无答案、错误维度、连接测试和重排失败可以区分',async()=>{
  const f=fixture();
  let mode='ok';
  const {api}=service(({input})=>({data:input.map(()=>good(({ok:[1,0],none:[0,1],err:[1],bad:[]})[mode]))}));
  await api.sync(f);
  assert.ok(api.inspect(f).every(i=>i.indexed && !i.hit));
  assert.equal((await api.query({...f,text:'药'})).total,2);
  assert.ok(api.inspect(f).every(i=>i.hit));
  mode='none';
  assert.equal((await api.query({...f,text:'造火箭'})).total,0);
  assert.ok(api.inspect(f).every(i=>!i.hit));
  mode='err';
  assert.match((await api.query({...f,text:'药'})).error,/维度/);
  mode='bad';
  await assert.rejects(api.test(),/无效向量/);
  for(const results of [[],[{}],[{index:0},{index:0}],[{index:-1}]]){
    const rr=service(({input})=>input?{data:input.map(()=>good())}:{results},
      {rerank:{enabled:true,model:'rr',url:'https://rr.invalid'}}).api;
    await rr.sync(f);
    assert.equal((await rr.query({...f,text:'药师'})).total,2);
    assert.match(rr.status().lastQuery.rerankError,/序号/);
  }
});

test('切换设置或聊天后，迟到的自填接口结果不写入索引',async()=>{
  const f=fixture();
  let valid=true;
  const {api,rows}=service(({input})=>{
    valid=false;
    return {data:input.map(()=>good())};
  });
  assert.equal(await api.sync({...f,valid:()=>valid}),null);
  assert.equal(rows.m.size,0);
  assert.equal(api.status().lastSync,null);
});

test('同名正常离场仍可找到，换名后旧楼别名保持原值，回退后索引恢复',()=>{
  const f=fixture();
  const original=vectorItems({...f,expanded:true}).map(i=>i.hash);
  const first=f.variables.人物.char00001;
  f.variables.人物.char00002.姓名='白露';
  delete f.variables.人物.char00001;
  core.recordObject(f.store,f.config,'人物','char00001',first,1,'absent');
  assert.ok(vectorItems(f).some(i=>i.ref==='char00001'));
  assert.equal(buildRecall({...f,text:'蛇毒',semantic:[{collection:'人物',key:'char00001'}]}).items.length,1);
  core.recordObject(f.store,f.config,'人物','char00001',{姓名:'白霜',别名:['药师']},2,'absent');
  core.recordObject(f.store,f.config,'人物','char00001',{姓名:'白霜'},3,'absent');
  assert.deepEqual(core.getArchived(f.store,'人物','char00001',2).aliases,['药师']);
  assert.deepEqual(core.getArchived(f.store,'人物','char00001',3).aliases,[]);
  core.rollback(f.store,1);
  assert.deepEqual(vectorItems({...f,expanded:true}).map(i=>i.hash),original);
});

test('待核对和分支错位时暂停向量与镜像，切换聊天后恢复',()=>{
  const f=fixture();
  const c={chatId:'A',getCurrentChatId:()=>c.chatId,characterId:0,characters:[{avatar:'test.png'}],
    chat:[{mes:'正文',swipe_id:0,send_date:1,variables:[{stat_data:f.variables}]}]};
  let writes=0;
  const rt=createRuntime({context:()=>c,getConfig:()=>f.config,getStat:()=>f.variables,
    getMessages:()=>['正文'],getChatSigs:()=>['now'],readSnapshotStore:()=>f.store,
    readStore:()=>structuredClone(f.store),writeStore:()=>{writes++;},log(){}});
  rt.onSwiped(1);
  assert.equal(rt.status().commitState,'unverified');
  assert.equal(rt.vectorSource(),null);assert.equal(rt.mirror(),null);
  c.chatId='B';rt.reload();
  assert.ok(rt.vectorSource());assert.ok(rt.mirror());
  f.store.floorSigs={0:'other'};
  assert.equal(rt.vectorSource(),null);assert.equal(rt.mirror(),null);
  assert.equal(writes,0);
});
