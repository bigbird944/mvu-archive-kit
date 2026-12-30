import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeConfig,createStore,onUpdateEnded,presetPlayer} from '../core/core.mjs';
import {parseKitEntries} from '../core/kitentry.mjs';
import {prepareUpdate} from '../core/update.mjs';
import {assignUids,nextUid} from '../core/uid.mjs';
import {dupesOf,resolveDupe} from '../core/dupes.mjs';
const collections=[{id:'角色',path:'角色',uidPrefix:'char',presence:{field:'活跃'},keepRounds:0,nameField:'名称'},
  {id:'物品',path:'物品',uidPrefix:'item',nameField:'名称'}];
const player={collection:'角色',key:'char00000'};
const {config,errors}=normalizeConfig({collections,player});
const make=()=>({角色:{char00000:{名称:'甲',活跃:true,关系:{},装扮:{}}},物品:{}});
const set=(p,v)=>({type:'set',args:[p,JSON.stringify(v)]});
test('玩家由作者声明。默认卡、冲突和缺失不认领集合零号',()=>{
  assert.deepEqual(errors,[]);
  const stat=make(),legacy=normalizeConfig({collections}).config;
  assert.equal(presetPlayer(stat,legacy),null);
  assert.equal(presetPlayer(stat,config).编号,player.key);
  assert.ok(!Object.hasOwn(stat.角色.char00000,'编号'));
  assert.equal(presetPlayer({角色:{}},config),null);
  assert.equal(presetPlayer({...stat,主角:{编号:player.key}},config),null);
  assert.equal(presetPlayer({...stat,物品:{char00000:{}}},config),null);
  assert.equal(presetPlayer({主角:{编号:player.key}},legacy).编号,player.key);
  for(const p of [{},null,{...player,key:'item00001'},{...player,collection:'未知'}])
    assert.ok(normalizeConfig({collections,player:p}).errors.length);
});
test('玩家对象从条目按完整路径解析为集合编号，未登记集合报错',()=>{
  const read=集合=>parseKitEntries({parse:JSON.parse,entries:[{comment:'[mvu_kit]',disable:true,
    content:JSON.stringify({'人物.角色':{编号前缀:'char'},插件设置:{玩家对象:{集合,编号:'char00000'}}})}]});
  const result=read('人物.角色');
  assert.deepEqual(result.errors,[]);
  assert.deepEqual(normalizeConfig(result.config).config.player,player);
  assert.equal(read('未知').config,null);
});

test('普通更新、同轮新建、旧根、覆盖与双向移号分别核对',()=>{
  const commands=[set('/角色/char00000/名称','甲二'),set('角色.char00000.装扮.上身','青衣'),
    {type:'insert',args:['角色','"新#1"','{"名称":"乙","关系":{"char00000":{"态度":[]}}}']},
    set('主角.名称','错'),set('角色.char00000',{}),{type:'delete',args:['角色.char00000']},
    set('角色',{}),{type:'move',args:['角色.char00000','角色.char00002']},
    {type:'move',args:['角色.char00002','["角色"]["char00000"]']}];
  const r=prepareUpdate({config,commands,stat:make(),store:createStore(),meta:{fieldVersion:1,upFull:true}});
  assert.deepEqual(r.diagnostics.items.map(i=>i.status),[...Array(3).fill('accepted'),...Array(6).fill('rejected')]);
  assert.equal(r.diagnostics.assigned[0].uid,'char00001');
});
test('自定义固定编号保留给玩家，不占用其他卡的编号',()=>{
  const cfg=normalizeConfig({collections,player:{...player,key:'char00001'}}).config;
  const input={config:cfg,stat:{角色:{}},store:createStore(),collection:'角色'};
  assert.equal(nextUid(input),'char00002');
  assert.equal(assignUids({...input,commands:[{type:'insert',args:['角色','"新#1"','{"名称":"乙"}']}]}).assigned[0].uid,'char00002');
});
test('离场和同名处理不能移出、删除、合并玩家，普通人物照常离场',()=>{
  const stat=make(),store=createStore(),other={...player,key:'char00001'};
  stat.角色.char00000.活跃=false;
  stat.角色.char00001=structuredClone(stat.角色.char00000);
  const r=onUpdateEnded({config,store,before:{},after:stat,floor:1,isUser:true});
  assert.deepEqual(r.evict.map(x=>x.key),[other.key]);
  dupesOf(store).pending.push({id:'g',members:[player,other]});
  for(const args of [{action:'delete',target:player},{action:'merge',keep:player,drop:other},{action:'merge',drop:player,keep:other}]){
    assert.match(resolveDupe({config,store,stat,id:'g',...args}).reason,/玩家/);
  }
});
