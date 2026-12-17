import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeConfig,onUpdateEnded,createStore} from '../core/core.mjs';
for(const [keep,expected] of [[undefined,['a','p']], [['行李'],['a']], [['同伴','行李'],[]]]){
 test('A08 离场保留 '+JSON.stringify(keep),()=>{
   const config=normalizeConfig({mirror:true,collections:[
     {id:'同伴',path:'同伴',nameField:'名称',presence:{field:'活跃',absentValues:[false]},keepRounds:0},
     {id:'行李',path:'行李',nameField:'名称',ownerField:'归属'}
   ]}).config;
   if(keep)config.retainOnAbsence=keep;
   const store=createStore(),before={同伴:{a:{名称:'闻川',活跃:true}},行李:{p:{名称:'罗盘',归属:['a']}}};
   const after=structuredClone(before);after.同伴.a.活跃=false;
   const r=onUpdateEnded({store,config,before,after,floor:1});
   assert.deepEqual(r.evict.map(e=>e.key),expected);
   if(!expected.length){
     assert.equal(store.objects.行李.p.head.名称,'罗盘');
     const removed=onUpdateEnded({store,config,before:after,after:{同伴:after.同伴,行李:{}},floor:2});
     assert.equal(removed.archived.find(x=>x.key==='p').reason,'removed');
   }
 });
}
