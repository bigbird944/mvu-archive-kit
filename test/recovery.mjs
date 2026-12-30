import test from 'node:test';
import assert from 'node:assert/strict';
import {createStore,normalizeConfig,SUMMARY_BACKUP_KEY as notes} from '../core/core.mjs';
import {exportCheckpoint,recoverCopy} from '../core/recovery.mjs';
import {readStore,STORE_KEY} from '../shell/host.mjs';

function fixture(){
  const {config}=normalizeConfig({collections:[{id:'人',path:'人',nameField:'名'},{id:'物',path:'物'}],notes:{}});
  const store=createStore(), chat=[{}, {mes:'初遇',send_date:11}, {mes:'买书',send_date:12}];
  const data={人:{char00001:{名:'甲'}},物:{item00001:{归属:'char00001'}},
    [notes]:{f00001:{id:'f00001',floor:1,text:'初遇',uids:['char00001']}}};
  store.backups=[{floor:0,data:{}},{floor:2,data}];
  return {store,chat,config,avatar:'测试.png',variables:{}};
}
test('A06 独立恢复、原件不变、重复导入相同、多级分支仅认相同前缀',()=>{
  const f=fixture(), original=structuredClone(f);
  const input=JSON.parse(JSON.stringify(exportCheckpoint(f,2)));
  for(const suffix of [[],[{mes:'分支'}],[{mes:'分支'},{mes:'二级分支'}]]){
    const target={...f,chat:[...f.chat,...suffix]};
    const {report,copy}=recoverCopy(input,target);
    assert.equal(report.status,'ready');assert.equal(report.added,3);
    const twice=recoverCopy(input,{...target,store:copy});
    assert.equal(twice.report.status,'unchanged');assert.deepEqual(twice.copy,copy);
    copy.objects.人.char00001.head.名='改动';
    assert.equal(input.data.人.char00001.名,'甲');
  }
  assert.deepEqual(f,original);
});
test('A06 合法空首楼、旧备份原件、少楼、错卡、未知版本、损坏或候选不符',()=>{
  const f=fixture(),input=exportCheckpoint(f,2);
  assert.equal(recoverCopy(exportCheckpoint(f,0),f).report.status,'unchanged');
  assert.equal(recoverCopy(f.store.backups[1],f).report.status,'ready');
  for(const file of [null,{...input,version:2},{...input,avatar:'其他'}, {...input,data:[]},
    {...input,data:{人:{broken:null}}},{...input,data:{陌生:{}}},{floor:2,data:{}}]){
    assert.equal(recoverCopy(file,f).report.status,'blocked');
  }
  for (const alter of [x=>x.chat.pop(),x=>x.chat[1].mes='改',x=>x.chat[2].swipe_id=1,x=>x.store.version=1]){
    const target=structuredClone(f);alter(target);
    assert.equal(recoverCopy(input,target).copy,undefined);
  }
});
test('A06 无发送时间的助手回复可导出，重开后只认同一回复',()=>{
  const f=fixture(), key='mvk-'+'1'.repeat(32);
  f.chat[1]={mes:'初遇',extra:{mvk_archive_id:key}};
  f.store.floorSigs={1:key+'|a',2:'12|a'};
  const file=JSON.parse(JSON.stringify(exportCheckpoint(f,2)));
  assert.equal(file.prefix[1][0],key);
  assert.equal(recoverCopy(file,structuredClone(f)).report.status,'ready');
  for (const id of ['mvk-'+'2'.repeat(32),undefined,'invalid']) {
    const other=structuredClone(f);
    other.chat[1].extra.mvk_archive_id=id;
    assert.equal(recoverCopy(file,other).report.status,'blocked');
    assert.throws(()=>exportCheckpoint(other,2),/备份楼层/);
  }
});
test('A06 带发送时间的旧版备份沿用原标识和候选位置',()=>{
  const f=fixture();
  f.store.floorSigs={1:'11|a',2:'12|a'};
  const file=exportCheckpoint(f,2);
  f.chat[1].extra={mvk_archive_id:'mvk-'+'a'.repeat(32)};
  assert.deepEqual(exportCheckpoint(f,2),file);
  f.chat[1].swipe_id=1;
  assert.equal(recoverCopy(file,f).report.status,'blocked');
});
test('A06 预览同时列出编号冲突和缺失引用，拒绝部分恢复',()=>{
  const f=fixture(),file=exportCheckpoint(f,2);
  f.variables.人={char00001:{名:'乙'}};
  file.data.物.item00001.归属='char00999';
  const r=recoverCopy(file,f);
  assert.deepEqual(r.report.conflicts,['char00001']);
  assert.deepEqual(r.report.missing,[{from:'item00001',to:'char00999'}]);
  assert.equal(r.copy,undefined);assert.deepEqual(f.store.objects,{});
});

test('A06 文件意外改变、未知版本、缺失短编号和旧式仓库均有明确结果',()=>{
  const f=fixture(), file=exportCheckpoint(f,2);
  file.data.人.char00001.名='内容发生变化';
  assert.match(recoverCopy(file,f).report.errors.join(''),/导出时不一致/);
  const meta={variables:{[STORE_KEY]:{objects:{},version:3}}};
  assert.throws(()=>readStore(meta,{strict:true}),/版本/);
  delete meta.variables[STORE_KEY].version;
  assert.deepEqual(readStore(meta,{strict:true}),{objects:{}});
  f.store.backups[1].data.物.item00001.归属='p9';
  const broken=recoverCopy(exportCheckpoint(f,2),f);
  assert.deepEqual(broken.report.missing,[{from:'item00001',to:'p9'}]);
  assert.equal(broken.copy,undefined);
});

test('11 编号形状的文字字段按声明处理，归属、引用键仍核对',()=>{
  const f=fixture(),col=f.config.collections[1];
  col.fieldRules={型号:{reference:false},授权:{reference:false,referenceKeys:true}};
  col.textFields=['货号'];
  const data=f.store.backups[1].data.物.item00001;
  Object.assign(data,{型号:'AB12345',货号:'XY54321'});
  assert.equal(recoverCopy(exportCheckpoint(f,2),f).report.status,'ready');
  data.授权={char99999:'只读'};
  assert.equal(recoverCopy(exportCheckpoint(f,2),f).report.status,'blocked');
  delete data.授权;data.归属='char99999';
  assert.equal(recoverCopy(exportCheckpoint(f,2),f).report.status,'blocked');
});

test('10 删楼后再导出并预览到空仓，摘要不回到旧位置',async()=>{
  const {reconcileFloors}=await import('../core/core.mjs');
  const f=fixture();
  f.store.floorSigs={0:'10|a',1:'11|a',2:'12|a'};
  f.chat[0].send_date=10;
  f.chat.splice(1,1);
  reconcileFloors(f.store,['10|a','12|a'],2,f.config);
  const file=exportCheckpoint(f,1);
  const {copy,report}=recoverCopy(file,{...f,store:createStore()});
  assert.equal(report.status,'ready');
  assert.equal(copy.notes.summaries[0].floor,0);
  assert.equal(copy.notes.summaries[0].gone,true);
});
