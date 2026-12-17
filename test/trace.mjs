import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as core from '../core/core.mjs';
import {traceObject} from '../core/trace.mjs';
import {createReadApi,buildRecall} from '../core/read.mjs';
const edges={world:'世界',events:'事件',relations:'关系',sources:'来源',fields:['主体','客体','涉及'],refs:'来源引用'};
const setup=()=>{
  const config=core.normalizeConfig({collections:Object.entries({角色:'char',事件:'event',来源:'src',关系:'rel',地点:'loc'}).map(([id,uidPrefix])=>({id,path:id,uidPrefix,nameField:'名称',briefFields:['世界']}))}).config;
  const store=core.createStore(),variables={角色:{char00001:{名称:'林夏',世界:'w',来源引用:['src00001']}},关系:{rel00001:{名称:'同伴',世界:'w',主体:'char00001',客体:'char00002',来源引用:['src00001']}}};
  const put=(col,k,v)=>core.recordObject(store,config,col,k,v,1,'absent');
  put('角色','char00001',{名称:'旧名',世界:'w'});
  put('角色','char00002',{名称:'沈巡',世界:'w',所在地:'loc00001',私:'甲',$元:'秘密'});
  put('地点','loc00001',{名称:'码头',世界:'w',归属:['loc00002']});
  put('地点','loc00002',{名称:'街道',世界:'w',归属:['loc00001']});
  put('角色','char00003',{名称:'无关人',世界:'w'});
  put('来源','src00001',{名称:'旧报',世界:'w',$元:'秘密'});
  for(const [i,世界] of ['w','other'].entries())put('事件','event0000'+(i+1),{名称:'登船',世界,涉及:['char00001'],来源引用:['src00001']});
  return {config,store,variables};
};
test('单对象历史保留方向、来源去重、当前值优先、不串世界',()=>{
  const f=setup(),before=structuredClone(f.variables);
  const r=traceObject(f,'char00001',edges);
  assert.equal(r.target.name,'林夏');assert.deepEqual(r.rows.map(x=>x.key),['event00001','rel00001']);
  assert.equal(r.sources.length,1);assert.equal(r.sources[0].data.$元,undefined);
  r.target.data.名称='改名';assert.deepEqual(f.variables,before);
  assert.equal(traceObject(f,'char00001',edges,1).omitted,1);
});
test('A07 窗口独立报告事件与来源截断，撤回单条证词仍保留其他来源',()=>{
  const f=setup(),id='char00001',opt={...edges,revoked:'已撤回'};
  f.variables.来源={src00002:{世界:'w'},src00003:{世界:'w'}};
  f.variables.关系.rel00001.来源引用=['src00001','src00002','src00003'];
  const small=traceObject(f,id,opt,1);
  assert.equal(small.omitted,1);assert.equal(small.omittedSources,2);
  assert.ok(small.truncated && small.incomplete);
  f.variables.来源.src00002.已撤回=true;
  const full=traceObject(f,id,opt);
  assert.equal(full.revoked,1);assert.equal(full.missing,0);
  assert.deepEqual(full.sources.map(x=>x.key),['src00001','src00003']);
  assert.equal(full.truncated,false);
});

test('A10 同文不同摘要追溯到事件和总结，撤掉一条不连带删除，范围重叠不冒充来源',()=>{
  const f=setup(),opt={...edges,notes:true};
  const inbox=['总结','大总结'].map(id=>({id,path:'记事.'+id,inbox:true}));
  f.config=core.normalizeConfig({collections:[...f.config.collections.map(c=>({id:c.id,path:c.path})),...inbox],notes:{}}).config;
  const nc=f.config.notes;
  f.store.notes={summaries:['f00001','f00001-2'].map(id=>({id,floor:1,text:'同文',uids:['event00001']})),marks:[{floor:2,count:2}]};
  core.recordObject(f.store,f.config,nc.digest,'digest00001',{名称:'总结'},2);
  core.recordObject(f.store,f.config,nc.event,'big00001',{来自:'event00001'},3);
  core.recordObject(f.store,f.config,nc.event,'big00002',{起止:[1,3]},3);
  const read=()=>traceObject(f,'char00001',opt);
  const r=read();assert.deepEqual(r.notes.digests[0].summaries,['f00001','f00001-2']);
  assert.deepEqual(r.notes.events.map(x=>x.key),['big00001']);
  assert.deepEqual(read(),r);
  f.store.notes.summaries[0].gone=true;
  const next=read();assert.equal(next.notes.deleted,1);assert.ok(next.incomplete);
  assert.deepEqual(next.notes.digests[0].summaries,['f00001-2']);
});

test('未挂载、未命中、无效查询和上限',()=>{
  const f=setup();assert.equal(traceObject(null,'char00001',edges).status,'unavailable');
  assert.equal(traceObject(f,'char00004',edges).status,'miss');
  for(const n of [0,-1,101,1.5])assert.equal(traceObject(f,'char00001',edges,n).status,'invalid');
});
test('点名存档沈巡，单对象三档、循环归属与关联去重',()=>{
  const f=setup(),api=createReadApi(()=>f);
  assert.equal(api.get('char00002','anchor').data,undefined);
  assert.deepEqual(api.get('char00002','brief').data.私,undefined);
  assert.equal(api.get('char00002','full').data.私,'甲');
  assert.equal(api.chain('loc00001').length,2);
  for(const text of ['沈巡','沈巡 沈巡 码头']){
    const r=buildRecall({...f,text,latest:'沈巡'});
    assert.equal(r.items.filter(x=>x.key==='char00002').length,1);
    assert.ok(!r.items.some(x=>x.key==='char00003'));
  }
});

test('A07 同一来源的不同目标保留，重复事件只报告一次，旧接口不受影响',()=>{
  const f=setup(),id='char00001',item={人物:id,目标:'人物',经历:'event00001'};
  const opt={...edges,credits:{path:'扩展.奖励',owner:'人物',target:'目标',origin:'经历'}};
  const e={世界:'w',名称:'结算',涉及:[id],扩展:{奖励:[item,{...item,目标:'skill00001'},{...item,人物:'char00002'}]}};
  f.variables.事件={event00003:e,event00004:{...e,扩展:{奖励:[item]}},event00005:{...e,世界:'other'}};
  const result=traceObject(f,id,opt);
  assert.equal(result.credits.length,2);assert.deepEqual(result.duplicates,['event00004']);
  assert.equal(traceObject(f,id,edges).credits,undefined);
  assert.equal(traceObject(f,id,{...edges,credits:{}}).status,'invalid');
});
