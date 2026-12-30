import {normalizeConfig,createStore,onUpdateEnded,applyEvictions,resolveReferences,rollback,recordObject} from '../core/core.mjs';
import {buildNotesBlock} from '../core/notes.mjs';import {vectorItems} from '../core/vector.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {alignToChat,reconcileFloors,periodicBackup,SUMMARY_BACKUP_KEY} from '../core/core.mjs';
import {resolveDupe,findDupes} from '../core/dupes.mjs';
import {inspectUpdate,extractBlock} from '../core/repair.mjs';
import {evolveTrigger,evolveKeysIn} from '../core/evolve.mjs';

function fixture(mirror=true) {
  const {config,errors}=normalizeConfig({collections:[
    {id:'人',path:'人',nameField:'姓名',aliasField:'别名',keepRounds:0,presence:{field:'活跃',absentValues:[false]},stubFields:['姓名']},
    {id:'物',path:'物',nameField:'名称',fieldRules:{型号:{reference:false},授权:{referenceKeys:true,reference:false}}},
    {id:'总结',path:'记事.总结',inbox:true,hiddenFields:['内容']}],sweep:'user',mirror,notes:{},backupInterval:4});
  assert.deepEqual(errors,[]);
  return {store:createStore(),config};
}

test('01 回退、删尾楼、分支恢复留桩，精简对象不能覆盖全档',()=>{
  for (const mirror of [true,false]) for (const mode of ['rollback','delete','branch']) {
    const base=fixture(mirror), {store,config}=base;
    const x={人:{char00001:{姓名:'张三',活跃:false,好感:99}}};
    applyEvictions(x,onUpdateEnded({...base,floor:1,sig:'a',isUser:true,before:x,after:x}).evict);
    const y=structuredClone(x);
    y.人.char00001.活跃=true;
    onUpdateEnded({...base,floor:2,sig:'b',before:x,after:y});
    if(mode==='rollback')rollback(store,2);
    if(mode==='delete')reconcileFloors(store,['','a'],2,config);
    if(mode==='branch')alignToChat(store,['','a'],2,config);
    assert.equal(store.stubs.人.char00001,1);
    onUpdateEnded({...base,floor:2,before:x,after:x});
    assert.equal(store.objects.人.char00001.head.好感,99);
    assert.equal(resolveReferences({...base,variables:x,paths:['人.char00001.活跃']}).restore[0].data.好感,99);
  }
});
test('02 合并前检查字典冲突，保护同形文字，引用列表双向去重',()=>{
  for(const keys of [['char00001','char00002'],['char00002','char00001']]){
    const base=fixture(),stat={人:{char00001:{姓名:'甲'},char00002:{姓名:'甲'}},
      物:{车:{名称:'车',型号:keys[1],归属:['char00002','char00001'],授权:{char00001:'读写',char00002:'只读'}}}};
    findDupes({...base,stat,floor:2});
    const pending=base.store.dupes.pending;
    const [keep,drop]=keys.map(key=>({key,collection:'人'}));
    const merge=()=>resolveDupe({...base,stat,id:pending[0].id,action:'merge',keep,drop});
    const old=structuredClone({stat,pending});
    assert.match(merge().reason,/授权/);
    assert.deepEqual({stat,pending:base.store.dupes.pending},old);
    delete stat.物.车.授权[keep.key];
    assert.equal(merge().ok,true);
    assert.equal(stat.物.车.型号,drop.key);
    assert.deepEqual(stat.物.车.归属,[keep.key]);
    assert.deepEqual(Object.keys(stat.物.车.授权),[keep.key]);
  }
});
test('03 总结隐藏内容不进记事或向量材料，原档保留',()=>{
  const base=fixture();
  recordObject(base.store,base.config,'总结','digest00001',{名称:'新篇',内容:'隐藏数据'},3);
  for(const body of [buildNotesBlock(base).text,JSON.stringify(vectorItems(base))]){
    assert.match(body,/新篇/);
    assert.doesNotMatch(body,/隐藏数据/);
  }
  assert.equal(base.store.objects.总结.digest00001.head.内容,'隐藏数据');
});
test('09 回退后名字和别名随快照恢复，向量不再沿用新名',()=>{
  const base=fixture(),{store,config}=base;
  recordObject(store,config,'人','char00001',{姓名:'张三',别名:['老张']},1,'absent');
  recordObject(store,config,'人','char00001',{姓名:'李四',别名:['小李']},2,'absent');
  rollback(store,2);
  const e=store.objects.人.char00001;
  assert.equal(e.name,'张三');assert.deepEqual(e.aliases,['老张']);
  assert.doesNotMatch(JSON.stringify(vectorItems(base)),/李四|小李/);
});
test('10 中间楼删除后备份内摘要与当前摘要同步对齐',()=>{
  const {store,config}=fixture();
  store.floorSigs={0:'a',1:'b',2:'c',3:'d',4:'e'};
  store.notes={summaries:[1,3].map(floor=>({id:'f'+floor,text:'test',floor,uids:[]}))};
  assert.ok(periodicBackup(store,config,4));
  reconcileFloors(store,['a','c','d','e'],4,config);
  const b=store.backups[0], notes=b.data[SUMMARY_BACKUP_KEY];
  assert.equal(b.floor,3);assert.equal(notes.f1.gone,true);
  assert.equal(notes.f1.floor,0);assert.equal(notes.f3.floor,2);
  assert.deepEqual(Object.values(notes),store.notes.summaries);
});
test('12 演变史按钮与触发词匹配中文、空格、长编号',()=>{
  const keys=['char00001','char100000','张三','王 小明','A%20B'];
  assert.deepEqual(evolveKeysIn(keys.map(k=>evolveTrigger(k,'名字')).join('')),keys);
});
test('15 忽略更新块内思考区，识别多段截断和完整补写',()=>{
  const wrap=s=>'<UpdateVariable>'+s+'</UpdateVariable>';
  assert.equal(inspectUpdate(wrap('<think><JSONPatch></think>')).broken,false);
  assert.equal(inspectUpdate(wrap('<think><think>测试</think><JSONPatch></think>')).broken,false);
  const part='<JSONPatch>[]</JSONPatch>';
  const broken=wrap(part+'<JSONPatch>[');
  assert.deepEqual(inspectUpdate(broken).missing,['JSONPatch']);
  assert.equal(extractBlock(broken),null);
  assert.equal(extractBlock(wrap(part+part)),wrap(part+part));
});
