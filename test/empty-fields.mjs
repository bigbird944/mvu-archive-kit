import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import { createStore, normalizeConfig, recordObject } from '../core/core.mjs';
import { inspectEmptyFields, isEmptyFieldValue } from '../core/empty-fields.mjs';
import { createRuntime } from '../shell/runtime.mjs';
import { parseKitEntries } from '../core/kitentry.mjs';
import { prepareUpdate } from '../core/update.mjs';
import { mirrorText } from '../core/mirror.mjs';
import { latestStatData, latestStoredStatData, statAt } from '../shell/host.mjs';

const read = file => readFileSync(new URL('../文档/读写分离/'+file,import.meta.url),'utf8').replaceAll('\r\n','\n');
const js = read('酒馆助手/空字段补漏.js');
const pkg = JSON.parse(read('酒馆助手/空字段补漏.json'));
const book = read('世界书条目.md');
const template = book.split('## 5　')[1].split('```text')[1].split('```')[0];
const parse = createRequire(import.meta.url)('yaml').parse;
const example = parseKitEntries({parse,entries:[read('README.md').split('```yaml')[1].split('```')[0],
  read('../../预设/版块/核心/适配.yaml')].map(content=>({content,comment:'[mvu_kit]',disable:true}))});
const config = normalizeConfig(example.config).config;
const initial = () => parse(book.split('```yaml')[1].split('```')[0]);
const setup = () => ({config, store:createStore(),variables:initial()});
const check = (f,fields,allowEmpty=[]) => inspectEmptyFields(f,{fields:{人物:fields},allowEmpty:{人物:allowEmpty}});

test('空值判断保留 0、false 和明确状态', () => {
  for (const v of [undefined,null,'',' \n','\t　\r\n',[],{}]) assert.equal(isEmptyFieldValue(v),true);
  for (const v of [0,false,'未探知','被隐藏','不适用',[0],{值:false}]) assert.equal(isEmptyFieldValue(v),false);
});

test('非空白文本按原文保留，不根据语言、词义或 JSON 的写法判空',()=>{
  const f=setup();
  const texts=['空','无','内容物：空','装填：无',' empty ','none','null','[]','{}','なし','없음','пусто','فارغ'];
  const data=Object.fromEntries(texts.map((value,i)=>['字段'+i,value]));
  f.variables.人物.char00001=data;
  assert.deepEqual(check(f,Object.keys(data)).objects,[]);
});

test('持有物允许空数组时仍提醒漏键、null、空白文本和空对象，可独立允许 null',()=>{
  const f=setup();
  f.variables.人物={
    char00001:{持有物:[]},char00002:{持有物:null},char00003:{持有物:'　'},
    char00004:{持有物:{}},char00005:{},char00006:{持有物:['药草']}
  };
  const before=structuredClone(f);
  const run=rules=>check(f,['持有物'],rules).objects.map(({uid,missing,empty})=>[uid,missing,empty]);
  const row=n=>['char0000'+n,[],['持有物']];
  const missing=['char00005',['持有物'],[]];
  assert.deepEqual(run({持有物:['emptyArray']}),[row(2),row(3),row(4),missing]);
  assert.deepEqual(run({持有物:['null']}),[row(1),row(3),row(4),missing]);
  assert.deepEqual(run({持有物:['emptyArray','null']}),[row(3),row(4),missing]);
  assert.deepEqual(run(['持有物']),[missing]);
  assert.deepEqual(f,before);
});

test('例外只对指定集合及字段路径生效，配置错误不放宽检查',()=>{
  const f=setup();
  f.variables.人物.char00001={箱子:{属性:{},备注:'\t'},关键对象:[]};
  f.variables.记事.未了结.open00001={关键对象:[]};
  const fields={人物:['箱子.属性','箱子.备注','关键对象'],'记事.未了结':['关键对象']};
  const allowEmpty={人物:{'箱子.属性':['emptyObject'],'箱子.备注':['blankString']},'记事.未了结':{关键对象:['emptyArray']}};
  assert.deepEqual(inspectEmptyFields(f,{fields,allowEmpty}).objects,
    [{path:'人物',uid:'char00001',missing:[],empty:['关键对象']}]);
  for (const bad of [null,1,'*',{关键对象:'emptyArray'},{关键对象:[]},{关键对象:['emptyArray','all']},
    {关键对象:[null]},{'箱子.*':['null']},['$私有']])
    assert.deepEqual(check(f,['关键对象'],bad),{status:'invalid',blocked:false});
});

test('缺键和空值分列，允许空列表不放过缺键，嵌套路径不泄露姓名和原值',()=>{
  const f=setup();
  f.variables.人物.char00001={姓名:'不应外发',身份:' ',经历:null,列表:[],地址:{城市:''},其他:{},好感度:0,在场:false};
  f.variables.人物.char00002={...f.variables.人物.char00001,身份:'药师',经历:'被隐藏',其他:{状态:0},地址:{城市:'未知'},擅长:'医术'};
  delete f.variables.人物.char00002.列表;
  const before=structuredClone(f);
  const r=check(f,['身份','经历','列表','地址.城市','其他','好感度','在场','擅长','身份'],['列表']);
  assert.equal(r.blocked,false);
  assert.equal(r.totalObjects,2);
  assert.equal(r.missingCount,6);
  assert.deepEqual(r.objects,[
    {path:'人物',uid:'char00001',missing:['擅长'],empty:['身份','经历','地址.城市','其他']},
    {path:'人物',uid:'char00002',missing:['列表'],empty:[]}
  ]);
  assert.doesNotMatch(JSON.stringify(r),/不应外发|药师|医术/);
  assert.deepEqual(f,before);
});

test('照抄指南可在整批预检下保留漏项新档和同轮有效变化，旧硬规则继续生效',()=>{
  assert.deepEqual(example.errors,[]);
  const f=setup();
  const commands=[{type:'insert',args:['人物','"新#1"',JSON.stringify({姓名:'小雨',身份:''})]},
    {type:'set',args:['人物.char00001.好感度','73']}];
  const run=cfg=>prepareUpdate({config:cfg,commands,stat:f.variables,store:f.store,atomic:true});
  const result=run(config);
  assert.equal(result.diagnostics.status,'accepted');
  assert.equal(result.commands.length,2);
  const uid=result.diagnostics.assigned[0].uid;
  f.variables.人物[uid]=JSON.parse(result.commands[0].args.at(-1));
  assert.deepEqual(check(f,['身份','经历']).objects,[{path:'人物',uid,missing:['经历'],empty:['身份']}]);
  const strict=structuredClone(config);
  strict.collections.find(c=>c.path==='人物').requiredFields=['身份'];
  assert.equal(run(strict).diagnostics.status,'rejected');
});

test('离场、留桩、同号旧快照与当前值按对象核对，删除、旧名及投递口不提示',()=>{
  const f=setup();
  for(const [id,reason] of [['1','live'],['2','absent'],['3','removed'],['4','renamed'],['5','ondemand']])
    recordObject(f.store,config,'人物','char0000'+id,{身份:id==='2'?'药师':''},1,reason);
  f.variables.人物.char00002={姓名:'留桩'};
  f.store.stubs.人物={char00002:1};
  f.variables.记事.总结.sum00001={名称:''};
  const before=structuredClone(f);
  assert.deepEqual(check(f,['身份']).objects.map(x=>x.uid),['char00005']);
  assert.deepEqual(f,before);
});

test('私有字段、按编号隐藏、只读父字段和通配隐藏不产生假缺项',()=>{
  const f=setup(), raw=structuredClone(example.config);
  Object.assign(raw.collections.find(c=>c.path==='人物'),{
    hiddenFields:['秘密','*.内情'],fieldRules:{系统:{writable:false},'后台':{readable:false}}
  });
  raw.fieldRules={'人物.char00001.经历':{readable:false},'人物.*.计算值':{writable:false}};
  f.config=normalizeConfig(raw).config;
  f.variables.人物={char00001:{箱子:{$保留:'物品'}},char00002:{箱子:{内情:'物品'}},$meta:{}};
  const r=check(f,['经历','秘密','过去.内情','系统.备注','后台','计算值','箱子']);
  assert.deepEqual(r.objects,[{path:'人物',uid:'char00002',missing:['经历'],empty:[]}]);
  for(const field of ['$meta','x.$私有','__proto__.字段','路径.*',''])
    assert.equal(check(f,[field]).status,'invalid');
  assert.ok(inspectEmptyFields(f).warnings.length);
});

test('集合及其父路径的只读和隐藏限制也适用于补漏',()=>{
  const f=setup();
  f.variables.记事.未了结.open00001={名称:'约定'};
  for (const path of ['记事','记事.未了结','记事.未了结.open00001']) {
    for (const rule of [{writable:false},{readable:false}]) {
      f.config={...config,fieldRules:{[path]:rule}};
      const report=inspectEmptyFields(f,{fields:{'记事.未了结':['起因']}});
      assert.deepEqual(report.objects,[],path);
    }
  }
});

test('离场留桩同名字段优先于快照，私有内容不能误报为空',()=>{
  const f=setup();
  for (const [id,box] of [['char00002',{}],['char00003',{物品:'药草'}]])
    recordObject(f.store,config,'人物',id,{箱子:box},1,'absent');
  f.store.stubs.人物={char00002:1,char00003:1};
  f.variables.人物={char00002:{姓名:'甲',箱子:{$私有:1}},char00003:{姓名:'乙',箱子:{}}};
  assert.deepEqual(check(f,['箱子']).objects,[{path:'人物',uid:'char00003',missing:[],empty:['箱子']}]);
});

test('检索按镜像的公开行计量，跳过删除对象不能把下一页的编号提前带出',()=>{
  const f=setup();
  f.variables.人物.char00001.身份='';
  f.config={...config,retrieval:{maxItemChars:106}};
  assert.deepEqual(check(f,['身份']).objects,[]);
  f.variables.人物={};
  recordObject(f.store,config,'人物','old',{姓名:'旧'},1,'removed');
  recordObject(f.store,config,'人物','next',{姓名:'新'},1,'absent');
  f.config={...config,retrieval:{limit:1}};
  assert.deepEqual(check(f,['身份']).objects,[]);
  f.config.retrieval.offset=1;
  assert.deepEqual(check(f,['身份']).objects.map(o=>o.uid),['next']);
});

test('检索条件与分页限制不把未发送的非空字段当成漏项',()=>{
  const f=setup();
  f.variables.人物.char00002={身份:'已填',擅长:''};
  f.config={...config,retrieval:{ids:['char00002'],select:['身份','擅长'],maxItemChars:300}};
  f.variables.人物.char00002.身份='药'.repeat(400);
  assert.deepEqual(check(f,['身份','经历','擅长']).objects,[{path:'人物',uid:'char00002',missing:[],empty:['擅长']}]);
  f.config.retrieval.maxChars=0;
  assert.equal(check(f,['擅长']).objects.length,0);
  f.config.retrieval={bad:1};
  assert.equal(check(f,['擅长']).status,'invalid');
});

function register(api) {
  const handlers={};
  const events={CHAT_COMPLETION_PROMPT_READY:'chat',GENERATE_AFTER_COMBINE_PROMPTS:'text',GENERATE_AFTER_DATA:'data'};
  vm.runInNewContext(pkg.content,{window:{parent:{MvuArchive:api}},tavern_events:events,eventOn(k,fn){handlers[k]=fn;}});
  return handlers;
}

function reportBlock(prompt) {
  const blocks=[...prompt.matchAll(/<mvukit_missing_fields>\s*([^<>]*?)\s*<\/mvukit_missing_fields>/g)];
  assert.equal(blocks.length,1);
  assert.ok(blocks[0].index<prompt.indexOf('<UpdateVariable>'));
  return blocks[0][1];
}

test('普通正文、未闭合版块及更新模板标签外的同名标记不展开',()=>{
  let calls=0;
  const handlers=register({mirrorText,checkEmptyFields(opts){calls++;return inspectEmptyFields(setup(),opts);}});
  const marker=reportBlock(template);
  for(const content of ['解释[补漏]和已有资料核对的区别，'+marker,template.replace('</mvukit_missing_fields>','')]){
    const data={chat:[{role:'user',content}]};
    handlers.chat(data);
    assert.equal(data.chat[0].content,content);
  }
  assert.equal(calls,0);
  const data={prompt:marker+template.replaceAll('\n','\r\n')+marker};
  handlers.text(data);
  assert.equal(calls,1);
  assert.ok(data.prompt.startsWith(marker)&&data.prompt.endsWith(marker));
  assert.deepEqual(JSON.parse(reportBlock(data.prompt)).缺项,[]);
});

test('核对标签与实际清单一致，无缺项或未检查也保留正文变化核对',()=>{
  assert.equal(reportBlock(template),'写入区待核对项【MVK_补漏清单】');
  assert.doesNotMatch(template,/脚本/);
  const data={prompt:template};
  const handlers=register({mirrorText,checkEmptyFields:opts=>inspectEmptyFields(setup(),opts)});
  handlers.text(data);
  handlers.data(data);
  assert.deepEqual(JSON.parse(reportBlock(data.prompt)),{已查对象数:1,缺项:[],未检查项:[]});
  assert.match(data.prompt,/\[补漏\]\s*空字段检查：核对 <mvukit_missing_fields> 中的缺键、空值和未检查项。.*\s*变化遗漏检查：即使清单为空或未检查，.*获得、失去、转移、消耗和状态变化.*不重复结算。[\s\S]*本轮补漏：[\s\S]*补漏结果：[\s\S]*纠错：/);
});

test('持有物默认提示空数组，放行后变化遗漏检查仍在请求中',()=>{
  const f=setup();
  f.variables.人物.char00001.持有物=[];
  const render=allow=>{
    const handlers=register({mirrorText,checkEmptyFields({fields,allowEmpty}){
      fields.人物.push('持有物');
      if (allow) allowEmpty.人物={持有物:['emptyArray']};
      return inspectEmptyFields(f,{fields,allowEmpty});
    }});
    const data={prompt:'白露接过船夫的匕首。\n'+template};
    handlers.text(data);
    assert.match(data.prompt,/白露接过船夫的匕首。[\s\S]*变化遗漏检查：.*转移/);
    return JSON.parse(reportBlock(data.prompt)).缺项;
  };
  assert.deepEqual(render(false),[['人物','char00001',[],['持有物']]]);
  assert.deepEqual(render(true),[]);
  assert.deepEqual(f.variables.人物.char00001.持有物,[]);
});

test('可导入脚本和源码一致，世界书七项核对顺序正确，未安装或异常时仍保留更新模板',()=>{
  assert.equal(pkg.content,js);
  assert.equal(pkg.type,'script');
  assert.equal(pkg.enabled,false);
  assert.match(template,/<Analysis>[\s\S]*登记核对[\s\S]*统计核对[\s\S]*正文复查[\s\S]*已有资料核对[\s\S]*\[补漏\][\s\S]*纠错[\s\S]*最终更新[\s\S]*<\/Analysis>/);
  for(const api of [null,{}, {checkEmptyFields(){throw Error('读取失败');}}, {checkEmptyFields:()=>({status:'unavailable'})}]){
    const data={prompt:template};
    register(api).text(data);
    assert.match(reportBlock(data.prompt),/^未检查，请/);
    assert.ok(data.prompt.endsWith(template.slice(template.indexOf('<UpdateVariable>'))));
  }
});

test('通过脚本与公开读取口连续核对，末楼无变量、未登场、补齐、回退和切换候选',()=>{
  const f=setup();
  f.variables.人物.char00001.身份='';
  f.variables.记事.未了结.open00001={名称:'续租',关键对象:[],活跃:false,起因:'租约',进度:'完结',关键点:'已付'};
  const chat=[{swipe_id:0,variables:[{stat_data:f.variables},{stat_data:initial()}]},{}];
  let count=0;
  const rt=createRuntime({getStat:()=>latestStatData(chat)?.data,getConfig:()=>config,readSnapshotStore:()=>{count++;return f.store;}});
  const handlers=register({...rt.readApi(),mirrorText});
  const prompt=()=>{const d={prompt:template};handlers.text(d);return d.prompt;};
  const before=structuredClone(chat);
  const d={chat:[{content:[{type:'text',text:template},{type:'image_url',text:template}]}]};
  handlers.chat(d);
  const first=d.chat[0].content[0].text;
  assert.match(first,/\["人物","char00001",\[\],\["身份"\]\]/);
  assert.doesNotMatch(first,/白露|open00001|亲近|72|MVK_补漏/);
  assert.equal(d.chat[0].content[1].text,template);
  handlers.data({prompt:d.chat},false);
  handlers.data({prompt:[{content:template}]},true);
  handlers.text({prompt:'正文写入区待核对项【MVK_补漏清单】'});
  assert.equal(count,1);
  assert.deepEqual(chat,before);
  assert.equal(prompt(),first);
  chat[0].swipe_id=1;
  assert.match(prompt(),/"缺项":\[\]/);
  chat[0].swipe_id=0;
  assert.equal(prompt(),first);
  f.variables.人物.char00001.身份='药师';
  assert.match(prompt(),/"缺项":\[\]/);
  f.variables.记事.未了结.open00001.关键对象=null;
  assert.match(prompt(),/\["记事.未了结","open00001",\[\],\["关键对象"\]\]/);
});

test('未核实分支、逐人资料、无变量、旧层补写和无镜像时不带出其他对象',()=>{
  const f=setup();
  for(const overrides of [{getStat:()=>null},{checkingCurrentFloor:()=>false},{getConfig:()=>({...config,views:null})},
    {context:()=>({chatMetadata:{mvk_knowledge:{}},chat:[]})},
    {readSnapshotStore:()=>({...f.store,floorSigs:{0:'old'}}),getChatSigs:()=>['new']}]){
    const api=createRuntime({getConfig:()=>config,getStat:()=>f.variables,readSnapshotStore:()=>f.store,...overrides}).readApi();
    assert.deepEqual(api.checkEmptyFields({fields:{人物:['经历']}}),{status:'unavailable',blocked:false});
  }
});

test('多条消息同次只读取一次，特殊编号不能展开宏、模板或闭合 XML 版块',()=>{
  const uid='{{宏}}<%=1%>&</mvukit_missing_fields>';
  const f=setup();f.variables.人物={[uid]:{}};
  let calls=0;
  const handlers=register({mirrorText,checkEmptyFields(opts){calls++;return inspectEmptyFields(f,opts);}});
  const d={prompt:[{content:template},{content:template}]};
  handlers.data(d);
  assert.equal(calls,1);
  assert.doesNotMatch(d.prompt[0].content,/\{\{宏|<%|\[object Object\]/);
  assert.match(d.prompt[0].content,/\\u007b/);
  const block=reportBlock(d.prompt[0].content);
  assert.doesNotMatch(block,/&/);
  assert.equal(JSON.parse(block).缺项[0][1],uid);
  assert.equal(d.prompt[0].content,d.prompt[1].content);
});

// 不借用示例卡的字段，模拟当前回复还没有完成变量更新的请求。
function pending() {
  const {config}=normalizeConfig({collections:[{id:'箱',path:'仓.箱',nameField:'名称',
    fieldRules:{私密:{readable:false},系统:{writable:false}}}],
    views:{库存:{集合:'箱',范围:'全部',字段:{名:'名称',隐:'私密'}}}});
  const store=createStore();
  const row=(uid)=>({stat_data:{仓:{箱:{[uid]:{名称:uid,私密:'隐藏',物件:[],位置:' '}}}}});
  const chat=[{swipe_id:1,variables:[row('候选甲'),row('候选乙')]},{is_user:true,variables:[{stat_data:{}}]}];
  const options={fields:{'仓.箱':['大小','物件','位置','私密','系统']},allowEmpty:{'仓.箱':{物件:['emptyArray']}}};
  const host={getConfig:()=>config,readSnapshotStore:()=>store,getMessages:()=>[],
    getStat:()=>latestStoredStatData(chat)?.data,getReadStat:()=>latestStatData(chat),
    getChatSigs:()=>chat.map((_,i)=>String(i))};
  const rt=createRuntime(host);
  const api=rt.readApi();
  return {chat,store,config,host,rt,check:()=>api.checkEmptyFields(options)};
}

test('用户楼和助手楼的空根、系统楼及空候选不能遮住前文，也不借用同楼其他候选',()=>{
  const {chat,store,rt,check}=pending();
  for(const last of [chat[1],{swipe_id:1,variables:[chat[0].variables[0],{stat_data:{}}]},
    {is_system:true,variables:[chat[0].variables[0]]},{swipe_id:1,variables:[chat[0].variables[0]]}]){
    chat[1]=last;
    const before=structuredClone({chat,store});
    assert.equal(latestStatData(chat).floor,0);
    assert.deepEqual(check().objects,[{path:'仓.箱',uid:'候选乙',missing:['大小'],empty:['位置']}]);
    assert.deepEqual(rt.mirror(),{库存:{候选乙:{名:'候选乙'}}});
    assert.deepEqual({chat,store},before);
  }
  chat[1]={swipe_id:1,swipes:['旧'],variables:[{},chat[0].variables[0]]};
  assert.equal(check().objects[0].uid,'候选乙');
  for (const swipe_id of [-1,'0',undefined]) {
    chat[1]={swipe_id,variables:chat[0].variables};
    assert.equal(check().status,'unavailable');
  }
  chat.pop();
  chat[0].swipe_id=0;
  assert.equal(check().objects[0].uid,'候选甲');
  chat[0].swipe_id=2;
  assert.equal(check().status,'unavailable');
  assert.equal(rt.mirror(),null);
});

test('只读跳过空根，原楼原值、明确空集合和新快照均不向前拼接',()=>{
  const {chat,rt,check}=pending();
  assert.deepEqual(statAt(chat,1),{});
  assert.deepEqual(latestStoredStatData(chat),{floor:1,data:{}});
  const slot=chat[1].variables[0];
  slot.stat_data={仓:{箱:{}}};
  assert.deepEqual(check(),{status:'ok',blocked:false,totalObjects:0,missingCount:0,objects:[],warnings:[]});
  assert.deepEqual(rt.mirror(),{库存:{}});
  for(const data of [{其他:{}},{仓:{}},{仓:{箱:[]}}]){
    slot.stat_data=data;
    assert.ok(check().warnings.length);
    assert.deepEqual(check().objects,[]);
  }
  chat.shift();
  for(const data of [{},null,[],undefined]){
    slot.stat_data=data;
    assert.deepEqual(check(),{status:'unavailable',blocked:false});
    assert.equal(rt.mirror(),null);
  }
});

test('旧层补写、存档分支错位、仅有已归档的后续楼层、读取尚未就绪时暂停两种当前查询',()=>{
  const {chat,store,host,rt,check}=pending();
  const paused=()=>{assert.equal(check().status,'unavailable');assert.equal(rt.mirror(),null);};
  rt.beginReplay(0);paused();rt.endReplay();
  host.checkingCurrentFloor=()=>false;paused();delete host.checkingCurrentFloor;
  store.floorSigs={0:'其他回复'};paused();
  store.floorSigs={1:'1'};paused();
  store.floorSigs={};
  recordObject(store,host.getConfig(),'箱','未来',{名称:'未来'},1,'absent');paused();
  delete store.objects.箱.未来;
  store.floorSigs={0:'0'};assert.equal(check().totalObjects,1);
  delete host.getChatSigs;paused();
  store.floorSigs={};host.getReadStat=()=>null;paused();
  delete host.readSnapshotStore;host.readStore=()=>assert.fail('不能对齐重写仓库');paused();
});

test('当前镜像和补漏都遵循检索范围，删除前旧档不回填，合法离场档仍可查',()=>{
  const {chat,store,config,rt,check}=pending();
  config.retrieval={ids:['候选甲']};
  assert.deepEqual(check().objects,[]);
  assert.ok(check().warnings.length);
  assert.deepEqual(rt.mirror().库存,{});
  config.retrieval={select:['名称','大小']};
  assert.deepEqual(check().objects,[{path:'仓.箱',uid:'候选乙',missing:['大小'],empty:[]}]);
  config.retrieval={tier:'brief'};
  assert.equal(check().status,'unavailable');
  delete config.retrieval;
  for(const reason of ['removed','renamed','live','absent'])
    recordObject(store,config,'箱',reason,{名称:reason},0,reason);
  chat[1].variables[0].stat_data={仓:{箱:{}}};
  assert.deepEqual(check().objects.map(o=>o.uid),['absent']);
  assert.deepEqual(Object.keys(rt.mirror().库存),['absent']);
  assert.deepEqual(Object.keys(rt.mirror(0).库存),['live','absent']);
});

test('生成前的比对补记跳过空根，但明确清空集合仍记录删除',()=>{
  const {chat,store,host,rt,config}=pending();
  recordObject(store,config,'箱','候选乙',{名称:'乙'},0,'live');
  let writes=0;
  Object.assign(host,{getLatestStat:()=>latestStoredStatData(chat),readStore:()=>store,
    writeStore:()=>writes++,log(){},readCardDex:()=>({}),writeCardDex(){}});
  const before=structuredClone(store);
  assert.equal(rt.syncManual(),null);
  assert.equal(writes,0);
  assert.deepEqual(store,before);
  chat[1].variables[0].stat_data={仓:{箱:{}}};
  assert.equal(rt.syncManual().changed[0].reason,'removed');
  assert.equal(writes,1);
});
