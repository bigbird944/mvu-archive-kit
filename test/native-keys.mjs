import test from 'node:test';
import assert from 'node:assert/strict';
import {createStore,normalizeConfig,onUpdateEnded,formatRecall} from '../core/core.mjs';
import {buildRecall,createReadApi} from '../core/read.mjs';

function fixture(live=false, order=['人物','情报']) {
  const {config}=normalizeConfig({collections:order.map(id=>({
    id,path:id,matchKey:true,hiddenFields:['秘密'],briefFields:['内容']
  }))});
  const before={人物:{旅客:{内容:'商人'}},情报:{旅客:{内容:'密信',秘密:'禁止展示'}},传闻:{旅客:{内容:'耳语',秘密:'第三份私密'}}};
  if (!order.includes('传闻')) delete before.传闻;
  const variables={};
  for (const [index,id] of order.entries()) variables[id]=live && index===0 && before[id] ? before[id] : {};
  const store=createStore();
  onUpdateEnded({store,config,before,after:variables,floor:1});
  return {store,config,variables,text:'旅客'};
}

test('跨集合重名分别召回，按各自字段规则展示',()=>{
  const x=fixture(), recalled=buildRecall(x);
  assert.deepEqual(recalled.items.map(o=>o.collection),['人物','情报']);
  const text=formatRecall(recalled,x.config);
  assert.match(text,/【人物】旅客/);
  assert.match(text,/【情报】旅客/);
  assert.match(text,/密信/);
  assert.doesNotMatch(text,/禁止展示/);
  assert.equal(text.match(/商人/g)?.length,1);
  const filtered=buildRecall({...x,filter:r=>r.collection==='情报'});
  assert.deepEqual(filtered.items.map(o=>o.collection),['情报']);
});

test('同名人物仍在变量中时，完整、索引和语义检索都返回已归档的情报',()=>{
  const x=fixture(true);
  for(const mode of ['full','index']){
    x.config.recall.mode=mode;
    for(const r of [buildRecall(x),buildRecall({...x,text:'未提名字',semantic:[{collection:'情报',key:'旅客'}]})]){
      assert.deepEqual(r.items.map(o=>[o.collection,o.source]),[['情报','archive']]);
    }
  }
});

test('按名称、集合和键查询及再排版不串档，保留旧的单键查询顺序',()=>{
  const x=fixture(true),api=createReadApi(()=>x);
  const rows=api.find('旅客');
  assert.deepEqual(rows.map(o=>o.collection),['人物','情报']);
  assert.equal(api.get('旅客').collection,'人物');
  const query=api.query({ids:['旅客'],collections:['情报']});
  assert.deepEqual(query.items.map(o=>o.collection),['情报']);
  assert.match(api.format(rows[1],'full'),/密信/);
  assert.doesNotMatch(api.format(rows[1],'full'),/商人|禁止展示/);
});

test('第三个同名集合、交换顺序和缺失集合都保持明确归属',()=>{
  const x=fixture(true,['情报','人物','传闻']),api=createReadApi(()=>x);
  assert.deepEqual(api.find('旅客').map(o=>o.collection),['情报','人物','传闻']);
  assert.equal(api.get('旅客').collection,'情报');
  assert.deepEqual(api.query({ids:['旅客'],collections:['传闻']}).items.map(o=>o.collection),['传闻']);
  assert.equal(api.query({ids:['旅客'],collections:['不存在']}).status,'empty');
  const semantic=buildRecall({...x,text:'没有名字',semantic:[{collection:'传闻',key:'旅客'}]});
  assert.deepEqual(semantic.items.map(o=>o.collection),['传闻']);
});

test('索引模式和旧格式对象保留集合路径与旧的首个匹配行为',()=>{
  const x=fixture(false),api=createReadApi(()=>x);
  x.config.recall.mode='index';
  const text=formatRecall(buildRecall(x),x.config);
  assert.match(text,/【人物】旅客｜已存档/);
  assert.match(text,/【情报】旅客｜已存档/);
  assert.equal(api.format({key:'旅客'},'anchor').split('\n')[0],'旅客｜已存档');
});

test('同名图鉴仍可查到，显式集合查询不会把图鉴或别的集合借过来',()=>{
  const x=fixture(false);x.card={templates:{dex00001:{name:'旅客',collection:'图鉴人物',data:{内容:'模板'}}}};
  const api=createReadApi(()=>x);
  assert.equal(api.find('旅客').filter(o=>o.source==='dex').length,1);
  assert.equal(api.query({ids:['旅客'],collections:['图鉴人物']}).status,'empty');
});
