import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {normalizeConfig,createStore} from '../core/core.mjs';
import {assignUids,commandTarget,survivingCreated,checkReferences} from '../core/uid.mjs';
import {prepareUpdate,UPDATE_CONTRACT} from '../core/update.mjs';
import {createRuntime} from '../shell/runtime.mjs';
import {parseKitEntries} from '../core/kitentry.mjs';
import {NOTES_ID,readPresetFiles,buildMvuComponents} from '../core/mvupreset.mjs';
const parseYaml=createRequire(import.meta.url)('yaml').parse;
const set=(path,v)=>({type:'set',args:[path,JSON.stringify(v)]});
const insert=(path,key,v)=>({type:'insert',args:[path,JSON.stringify(key),JSON.stringify(v)]});
const remove=path=>({type:'remove',args:[path]});
const open='记事.未了结', item='物品';
const base=[{id:'未了结',path:open,uidPrefix:'open',nameField:'名称'},
  {id:item,path:item,uidPrefix:'item',nameField:'名称'}];
const norm=collections=>{const r=normalizeConfig({collections});assert.deepEqual(r.errors,[]);return r.config;};
const config=norm(base);
const state=()=>({记事:{未了结:{}},物品:{},元信息:{序号:{open:4,item:1}}});
const run=(commands,options={})=>prepareUpdate({commands,config,stat:state(),store:createStore(),atomic:true,meta:{fieldVersion:1},...options});
const values=commands=>commands.map(c=>JSON.parse(c.args.at(-1)));

test('四件套与自定义物品拒绝临时号残档、单删和增减，保留有效逐字段建档',async()=>{
  const name=NOTES_ID;
  const files=await readPresetFiles(name,path=>readFileSync(new URL('../'+path,import.meta.url),'utf8'));
  const raw=buildMvuComponents(name,files,{parseYaml}).adapterConfig;
  raw.collections.push(base[1]);
  const cfg=normalizeConfig(raw).config;
  for(const c of [set(open+'.新#1.进度','付清'),set(item+'.新#1.描述','备用'),remove(open+'.新#1'),
    {type:'delete',args:[open,'"新＃１"']},{type:'delta',args:[item+'.新#1.数量','2']}]){
    const stat=state(),commands=[structuredClone(c)];
    const ids=assignUids({config:cfg,stat,commands,store:createStore()});
    assert.deepEqual(ids.assigned,[]);assert.deepEqual(commands,[]);assert.deepEqual(stat,state());
    const r=run([c],{config:cfg});
    assert.equal(r.diagnostics.status,'rejected');assert.deepEqual(r.commands,[]);assert.deepEqual(r.stat,state());
    assert.equal(r.diagnostics.items[0].issues[0].code,'incomplete-creation');
    assert.match(r.diagnostics.items[0].issues[0].reason,/正式编号|原编号/);
  }
  const a=run([set(open+'.新#1.进度','一半'),set(open+'.新＃１.名称','租约')],{config:cfg});
  assert.equal(a.diagnostics.status,'accepted');assert.equal(a.counter.open,5);
  assert.deepEqual(a.commands.map(commandTarget).map(p=>p[2]),['open00005','open00005']);
});

test('空名称、错误类型、标量根、空根和随后删除均不能发号',()=>{
  for(const v of [{},{名称:'  '},{名称:12},{名称:'新#1'},[],false,'说明']){
    const r=run([insert(item,'新#1',v)],{atomic:false});
    assert.deepEqual(r.commands,[]);assert.deepEqual(r.counter,state().元信息.序号);
  }
  for(const path of ['物品.新#1','物品.新#1.名称']){
    const r=run([insert(item,'新#1',{名称:'笔'}),remove(path)],{atomic:false});
    assert.deepEqual(r.commands,[]);assert.equal(r.counter.item,1);
  }
});

test('前置更新与声明交换顺序，合法循环互引共用正式号，先落根再写子字段',()=>{
  const root=insert(open,'新#2',{名称:'租约',关键对象:['新#1']});
  const edit=set(open+'.新#2.进度','已付');
  const other=insert(item,'新#1',{名称:'笔',归属:['新#2']});
  for(const commands of [[edit,other,root],[root,other,edit]]){
    const r=run(commands,{meta:{}});
    assert.equal(r.diagnostics.status,'accepted');
    assert.deepEqual(values(r.commands),[{名称:'租约',关键对象:['item00002']},{名称:'笔',归属:['open00005']},'已付']);
    assert.deepEqual(r.diagnostics.items.map(i=>i.originalCommand),commands);
  }
});

test('拒收建档后移除同档子字段及引用链，独立对象重新连续发号',()=>{
  const commands=[insert(item,'新#1',{名称:'错误',活跃:'非布尔'}),set(item+'.新#1.名称','残留'),
    set(item+'.新#1.描述','遗留'),insert(item,'新#2',{名称:'依赖',归属:['新#1']}),
    set('其他.对象','新#2'),insert(item,'新#3',{名称:'保留'})];
  const r=run(commands,{atomic:false});
  assert.equal(r.commands.length,1);assert.deepEqual(commandTarget(r.commands[0]),[item,'item00002']);
  assert.equal(r.counter.item,2);assert.equal(r.diagnostics.items[0].issues[0].expected,'boolean');
  assert.equal(r.diagnostics.items[3].status,'rejected');
  assert.deepEqual(r.diagnostics.assigned.filter(a=>a.valid).map(a=>a.temp),['新#3']);
  assert.equal(r.diagnostics.assigned.find(a=>a.temp==='新#1').uid,null);
  const blocked=run(commands);
  assert.deepEqual(blocked.stat,state());assert.deepEqual(blocked.commands,[]);
});

test('冲突导致建档整条消失，后续依赖不占号，只有子路径不能通过存活复核',()=>{
  const commands=[insert(item,'新#1',{名称:'笔'}),insert(open,'新#1',{名称:'租约'}),
    insert(item,'新#2',{名称:'钥匙',归属:['新#1']}),set(item+'.新#2.描述','备注'),
    set('其他.对象','新#2'),insert(item,'新#3',{名称:'书'})];
  const stat=state(),ids=assignUids({config,stat,commands});
  assert.equal(ids.conflicts.length,1);assert.deepEqual(ids.assigned.map(a=>a.uid),['item00002']);
  assert.equal(commands.length,1);assert.equal(stat.元信息.序号.item,2);
  const incomplete=[set(item+'.item00002.描述','单独补写')];
  assert.deepEqual(survivingCreated({config,commands:incomplete,assigned:ids.assigned}),[]);
});

test('配置指定其他名称及附加字段，零和假有效，严格整档开关禁止拆开补必填',()=>{
  const spec={id:'账',path:'账',uidPrefix:'bill',nameField:'标题',requiredFields:['金额','已付']};
  const cfg=norm([spec]),args={config:cfg,meta:{}};
  const full={标题:'租金',金额:0,已付:false};
  const split=[set('账.新#1.金额',0),set('账.新#1.已付',false),set('账.新#1.标题','租金')];
  assert.equal(run(split,args).diagnostics.status,'accepted');
  const strict={...args,config:norm([{...spec,requireRoot:true}])};
  assert.equal(run(split,strict).diagnostics.status,'rejected');
  assert.equal(run([insert('账','新#1',{标题:'租金'}),...split],strict).diagnostics.status,'rejected');
  assert.equal(run([insert('账','新#1',full)],strict).diagnostics.status,'accepted');
  const missing=run([insert('账','新#1',{名称:'错名',金额:0})],args);
  assert.deepEqual(missing.diagnostics.items[0].issues[0].missing,['标题','已付']);
});

test('不同类型旧卡可用非空整档，无名集合的孤立描述不发号',()=>{
  const args={config:norm([{id:'表',path:'表',uidPrefix:'raw'}]),meta:{}};
  assert.equal(run([insert('表','新#1',{温度:0})],args).commands.length,1);
  assert.equal(run([set('表.新#1.描述','测试')],args).commands.length,0);
  assert.equal(run([set('表.新#1.姓名','乙')],args).commands.length,1);
});

test('必填引用被裁剪后再次核对建档，不能保留残档或让引用悬空',()=>{
  const cfg=norm([{...base[1],requiredFields:['归属']}]);
  const r=run([insert(item,'新#1',{名称:'笔',归属:['item99999']}),set('表.对象','新#1')],
    {config:cfg,atomic:false,meta:{}});
  assert.equal(r.commands.length,0);assert.equal(r.counter.item,1);
  assert.equal(r.diagnostics.items[0].issues[0].actual,'item99999');
});

test('明确旧档编号或唯一名称只提示核对，不猜测、不合并、不重复建档',()=>{
  const stat=state();stat.记事.未了结.open00001={名称:'租约'};
  const store=createStore();store.objects.未了结={open00002:{name:'租约',head:{名称:'租约'}},
    open00003:{name:'租约',nodes:[{floor:1,reason:'removed'}],head:{名称:'租约'}}};
  const cfg=norm([{...base[0],uniqueName:true}]);
  const r=run([insert(open,'新#1',{名称:'租约'})],{config:cfg,stat,store});
  assert.deepEqual(r.diagnostics.items[0].issues[0].candidates,['open00001','open00002']);
  assert.deepEqual(r.commands,[]);assert.deepEqual(r.stat,stat);
  const explicit=run([insert(open,'新#1',{名称:'更新',uid:'open00002'})],{stat,store});
  assert.equal(explicit.commands.length,0);
  const unknown=run([set(open+'.新#1.进度','已付')],{stat,store});
  assert.deepEqual(unknown.diagnostics.items[0].issues[0].candidates,[]);
  const same=run([insert(open,'新#1',{名称:'重复'}),insert(open,'新#2',{名称:'重复'})],{config:cfg});
  assert.equal(same.commands.length,0);
  assert.equal(run([set(open+'.open00001.进度','已付')],{stat,store}).commands.length,1);
});

test('不同表相同名称不串档，未声明唯一时允许有意同名，普通短名文字保持原样',()=>{
  const stat=state();stat.物品.item00001={名称:'笔'};
  const r=run([insert(item,'新#1',{名称:'笔',描述:'记号新@短名'}),set('表.备注','新@短名')],{stat,meta:{}});
  assert.equal(r.commands.length,2);assert.equal(values(r.commands)[1],'新@短名');
  assert.equal(run([insert(open,'新#2',{名称:'笔'})],{stat,config:norm([{...base[0],uniqueName:true}])}).commands.length,1);
});

test('显式根编号和临时号不撞号，不完整的显式根不让引用自证存在',()=>{
  const commands=[insert(item,'item00002',{名称:'甲'}),insert(item,'新#1',{名称:'乙'})];
  assert.equal(run(commands).diagnostics.assigned[0].uid,'item00003');
  const invalid=[insert(item,'item99999',{描述:'无名'}),set('表.对象','item99999')];
  assert.equal(checkReferences({config,stat:state(),commands:invalid}).dropped.length,1);
});

test('运行时整批拒收孤立进度，保留原变量，不发号也不归档',()=>{
  const stat=state(),row={mes:'核对',send_date:1,swipe_id:0,variables:[{stat_data:stat}]};
  const context={chat:[row],getCurrentChatId:()=>'test',characterId:0,characters:[{avatar:'test.png',
    data:{extensions:{mvk_archive:{fieldVersion:1},mvu_archive_policy:{atomicPreflight:true}}}}]};
  let saves=0;
  const rt=createRuntime({context:()=>context,getConfig:()=>config,getStat:()=>stat,getFloor:()=>0,
    readStore:createStore,writeStore(){saves++;},findFloorByText:()=>0,log(){},reviewFailed(){}});
  const vars={stat_data:state()},commands=[set(open+'.新#1.进度','待付'),insert(item,'新#2',{名称:'钥匙'})];
  rt.onCommandParsed(vars,commands,'核对');
  assert.deepEqual(commands,[]);assert.equal(rt.status().assigned,0);
  assert.equal(rt.inspectUpdate().items[0].issues[0].code,'incomplete-creation');
  assert.ok(rt.onUpdateEnded(vars,{stat_data:state()}).rejected);
  assert.deepEqual(vars.stat_data,state());assert.equal(saves,0);
});

test('未声明的字典键引用和跨表路径不能借自由字典兼容分支写入',()=>{
  const cfg=normalizeConfig({collections:base,fieldRules:{授权:{referenceKeys:true}}}).config;
  const r=run([set('授权.新#7','允许'),set('其他.对象','新#7')],{config:cfg,atomic:false,meta:{}});
  assert.deepEqual(r.commands,[]);assert.deepEqual(r.diagnostics.dangling,['新#7']);
  assert.equal(r.diagnostics.items[0].issues[0].code,'undeclared-temp');
});

test('中文作者参数、无效配置及静态契约与运行时一致',()=>{
  const parsed=parseKitEntries({entries:[{comment:'[mvu_kit]',content:'样本'}],
    parse:()=>({账:{编号前缀:'bill',名称字段:'标题',建档必填字段:['金额'],必须整档新建:'是',名称唯一:'是'}})});
  assert.deepEqual(parsed.errors,[]);
  const [col]=norm(parsed.config.collections).collections;
  assert.deepEqual([col.requiredFields,col.requireRoot,col.uniqueName],[['金额'],true,true]);
  for(const invalid of [{requiredFields:'名称'},{requiredFields:['']},{requireRoot:1},{uniqueName:'否'}])
    assert.ok(normalizeConfig({collections:[{...base[0],...invalid}]}).errors.length);
  const {plugin}=JSON.parse(readFileSync(new URL('../capability-contract.json',import.meta.url),'utf8'));
  assert.deepEqual(plugin.capabilities,UPDATE_CONTRACT.capabilities);
});
