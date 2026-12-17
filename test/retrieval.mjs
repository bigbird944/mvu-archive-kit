import test from 'node:test';
import assert from 'node:assert/strict';
import {createReadApi} from '../core/read.mjs';
import {createRuntime} from '../shell/runtime.mjs';
import {normalizeConfig,createStore,recordObject} from '../core/core.mjs';

const filter = {fields:{world:'区域.世界',place:'地区',kind:'类别',when:'年份',version:'版本'},
  where:{world:'甲',place:'港口',kind:['人物','线索'],when:0,version:'v2'},maxItemChars:260,maxChars:480};
function fixture(n=0) {
  const {config} = normalizeConfig({collections:[{id:'人',path:'人',nameField:'名',hiddenFields:['秘密']}]});
  const store = createStore();
  const person = {名:'林夏',区域:{世界:'甲'},地区:['港口'],类别:'人物',年份:0,版本:'v2',秘密:'禁发',$字段:'禁发',长文:'长'.repeat(40000),依据:'潮汐表'};
  for(let i=0;i<n;i++)recordObject(store,config,'人','u'+i,{名:'其他'+i,区域:{世界:'乙'}},1);
  recordObject(store,config,'人','p1',person,1);
  const variables = {人:{}};
  return {store,config,variables,person};
}

test('A02 先按映射过滤，再分页。字段有预算，空页、零预算和无效配置不回退全库',()=>{
  const f=fixture(8),api=createReadApi(()=>f);
  f.variables.人.p2={...f.person,名:'陆远',版本:'v1'};
  f.variables.人.p3={...f.person,名:'林风'};
  const before=structuredClone(f);
  const r=api.query({...filter,limit:1});
  assert.equal(r.total,2);assert.equal(r.next,1);assert.equal(r.omitted.reason,'limit');
  assert.ok(r.chars<=260);assert.equal(r.chars,r.text.length);
  assert.doesNotMatch(r.text,/禁发|长长/);assert.match(r.text,/潮汐表/);
  assert.deepEqual(r.omitted.clipped,['p3']);
  const page=api.query({...filter,offset:r.next});
  assert.equal(page.items[0].key,'p1');assert.equal(page.next,null);
  assert.equal(api.query({...filter,maxChars:260}).omitted.reason,'budget');
  assert.equal(api.query({...filter,maxChars:0}).omitted.tooLarge,2);
  assert.equal(api.query({...filter,where:{world:'丙'}}).status,'empty');
  assert.equal(api.query({...filter,where:{秘密:'禁发'}}).status,'empty');
  for (const v of [null,{limit:0},{offset:-1},{wher:{}},{where:{world:{}}}])assert.equal(api.query(v).status,'invalid');
  assert.deepEqual(api.query({ids:['p1','p1'],select:['依据']}).items[0].data,{依据:'潮汐表'});
  assert.deepEqual(f,before);
});

test('A02 对比 0、8、1000 个无关对象和 40000 字段的实际注入与序列化请求',()=>{
  const sizes=[];
  for (const n of [0,8,1000]) {
    const f=fixture(n);
    let prompt='';
    const runtime=createRuntime({readStore:()=>structuredClone(f.store),getStat:()=>f.variables,
      getConfig:()=>f.config,getMessages:()=>['林夏'],setPrompt:s=>prompt=s,log(){},
      writeStore(){throw Error('查阅触发写入');}});
    const request=()=>JSON.stringify({messages:[{role:'system',content:prompt},{role:'user',content:'林夏'}]});
    runtime.onGenerate();
    const original=request().length;
    assert.ok(original>40000);
    f.config.retrieval=filter;
    const start=performance.now();
    const result=runtime.onGenerate();
    const size=request().length;
    console.log({n,original,chars:prompt.length,size,ms:+(performance.now()-start).toFixed(2)});
    assert.equal(result.retrieval.matched,1);
    assert.equal(result.retrieval.shown,1);
    assert.match(prompt,/潮汐表/);assert.doesNotMatch(prompt,/禁发|长长/);
    assert.ok(prompt.length<=480);sizes.push(size);
    f.config.retrieval={maxChars:0};runtime.onGenerate();assert.equal(prompt,'');
    f.config.retrieval={...filter,limit:0};runtime.onGenerate();assert.equal(prompt,'');
  }
  assert.equal(new Set(sizes).size,1);
});

test('A01、A09 只读查询不对分支执行写入，切聊天读新仓库',()=>{
  const f=fixture(),empty=createStore();
  let snapshot=f.store,writes=0;
  f.store.floorSigs={0:'a',2:'b'};
  const api=createRuntime({getConfig:()=>f.config,getChatSigs:()=>['a'],getStat:()=>({}),
    readStore:()=>structuredClone(snapshot),writeStore:()=>writes++}).readApi();
  assert.equal(api.diagnose('p1').status,'hit');assert.equal(api.chainInfo('p1').status,'root');
  assert.equal(api.query({ids:['p1']}).status,'hit');assert.equal(api.chainInfo(' ').status,'invalid');
  snapshot=empty;
  assert.equal(api.diagnose('p1').status,'empty');assert.equal(api.chainInfo('p1').status,'missing');
  assert.equal(api.query().status,'empty');assert.equal(writes,0);
});
