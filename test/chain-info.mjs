import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeConfig,createStore} from '../core/core.mjs';
import {createReadApi} from '../core/read.mjs';
test('A09 保留列表格式，区分根、循环、缺号、歧义、跳过的上级和八层边界',()=>{
 const {config}=normalizeConfig({collections:[{id:'人',path:'人',nameField:'名',hiddenFields:['私']} ]});
 const people={a:{名:'林夏'},b:{名:'林夏'},c:{归属:'林夏'},d:{归属:'缺席'},e:{归属:'e'},
  f:{归属:'g'},g:{归属:'f'},h:{归属:['缺席','a']},i:{归属:['a','b']}};
 for(let i=1;i<=9;i++)people['n'+i]={名:'第'+i+'层',私:'不公开',归属:i===1?[]:['n'+(i-1)]};
 const source={config,store:createStore(),variables:{人:people}},before=structuredClone(source);
 const api=createReadApi(()=>source);
 for(const [id,status] of Object.entries({a:'root',c:'ambiguous',d:'unresolved',e:'cycle',f:'cycle',h:'root',i:'root',
    n8:'root',n9:'limit',absent:'missing'})){
  for(const tier of ['anchor','brief','full']){
   const result=api.chainInfo(id,tier);
   assert.equal(result.status,status,id);
   assert.equal(result.incomplete,status!=='root'||id==='h');
   assert.deepEqual(result.items,api.chain(id,tier));
   assert.doesNotMatch(JSON.stringify(result),/不公开/);
  }
 }
 assert.equal(createReadApi(()=>null).chainInfo('a').status,'unavailable');
 assert.deepEqual(source,before);
});
