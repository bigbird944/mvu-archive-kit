import {test} from 'node:test';
import assert from 'node:assert/strict';
import {browseHistory,compareSnapshots,sourcesAt} from '../ui/player-history.mjs';
const fixture=()=>({
 objects:{角色:{
  p:{nodes:[{floor:0,full:{名称:'林',身份:'旅人',精力:0}},{floor:2,patch:[{p:['身份'],v:'掌柜'}]},{floor:8,full:{名称:'未来'}}]},
  hidden:{nodes:[{floor:1,full:{名称:'隐藏'}}]},
  old:{snapshots:[{floor:2,data:{名称:'早期'}}]}
 }},named:{角色:{p:{floor:1,original:{名称:'初见'}},old:{floor:5,original:{名称:'未来'}}}}
});
const opt={floor:2,allow:['p','old'],project:(t,id,x)=>x,format:String};
test('A11 必须声明范围',()=>{for(const k of Object.keys(opt))assert.throws(()=>browseHistory(fixture(),{...opt,[k]:undefined}))});
test('A11 旧快照和增量均可见，未来楼层和未授权对象排除',()=>{
 const rows=browseHistory(fixture(),opt);assert.deepEqual(rows.map(x=>x.id),opt.allow);
 const [r,old]=rows;assert.deepEqual(r.floors,[2,0]);assert.equal(r.at(8),null);assert.equal(r.at(1),null);
 assert.equal(r.at(2).身份,'掌柜');assert.equal(r.at(0).精力,0);assert.equal(old.title,'早期');
 assert.equal(r.dex.名称,'初见');assert.equal(old.dex,null);
 assert.deepEqual(compareSnapshots(r.at(0),r.at(2),String),['身份　旅人 → 掌柜']);
});
test('A11 查阅、过滤和对比不得写入原档',()=>{
 const store=fixture(),backup=structuredClone(store);
 const [r]=browseHistory(store,{...opt,project:(t,k,x)=>{delete x.身份;return x}});
 r.dex.名称='改';r.at(2).精力=3;
 assert.equal(r.at(2).精力,0);assert.deepEqual(store,backup);
});
test('A11 切换候选后旧查询失效',()=>{
 let valid=true;const [r]=browseHistory(fixture(),{...opt,valid:()=>valid});valid=false;assert.equal(r.at(0),null);
});
test('A11 无可见内容不返回标题及图鉴',()=>{
 assert.deepEqual(browseHistory(fixture(),{...opt,project:()=>null}),[]);
 assert.deepEqual(browseHistory(fixture(),{...opt,allow:[]}),[]);
});
test('A12 旧查询隐藏标题、图鉴、索引和格式化结果，副本不能篡改楼层',()=>{
 let valid=true;const [r]=browseHistory(fixture(),{...opt,valid:()=>valid});
 r.floors.push(8);r.dex.名称='改';assert.equal(r.at(8),null);assert.equal(r.dex.名称,'初见');
 valid=false;assert.equal(r.dex,null);assert.deepEqual(r.floors,[]);assert.equal(r.format('p'),'');
 for(const key of ['id','table','title','sub','world','aliases'])assert.equal(r[key],'');
});
test('A11 初见尚未发生、超出授权楼层或记录损坏时不可见',()=>{
 const store=fixture(),[r]=browseHistory(store,opt);
 assert.equal(r.dexAt(0),null);assert.equal(r.dexAt(3),null);
 r.dexAt(1).名称='改';assert.equal(r.dexAt(2).名称,'初见');
 for(const floor of [null,-1,'1',1.2]){
   store.named.角色.p.floor=floor;
   assert.equal(browseHistory(store,opt)[0].dex,null);
 }
});
test('A11 按楼查关联，只用当时快照，排除未来、未授权和编号前缀',()=>{
 const store=fixture();
 store.objects.角色.p.nodes[0].full.来源引用='e10';
 const event=(floor,涉及,名称)=>({floor,full:{名称,涉及}});
 store.objects.事件={
  e1:{nodes:[event(0,'p10','错配')]},e10:{nodes:[event(0,null,'旧'),event(2,null,'新')]},
  e2:{nodes:[event(1,['p'],'未来')]},e3:{nodes:[event(0,{p:true},'异常')]},
  e4:{nodes:[event(0,'p','未授权')]}};
 store.objects.关系={rel:{nodes:[{floor:0,full:{客体:'p',名称:'友人'}}]}};
 const rows=browseHistory(store,{...opt,allow:['p','e1','e10','e2','e3','rel']});
 const names=n=>sourcesAt(rows,rows[0],n).map(x=>x.record.名称).sort();
 assert.deepEqual(names(0),['旧','友人'].sort());assert.deepEqual(names(2),['新','未来','友人'].sort());
 assert.deepEqual(names(8),[]);
});
test('A12 一次拒绝后整个查询永久失效，校验器异常也不恢复',()=>{
 for(const fail of [()=>false,()=>{throw Error('已切换')}]){
   let check=()=>true;const rows=browseHistory(fixture(),{...opt,valid:()=>check()});
   check=fail;assert.equal(rows[0].title,'');check=()=>true;
   assert.equal(rows[0].dexAt(2),null);assert.equal(rows[1].at(2),null);
   assert.equal(rows.valid(),false);assert.deepEqual(sourcesAt(rows,rows[0],2),[]);
 }
});
test('A12 空列表仍可检查视角有效性',()=>{
 let ok=true;const rows=browseHistory(fixture(),{...opt,allow:[],valid:()=>ok});
 assert.equal(rows.valid(),true);ok=false;assert.equal(rows.valid(),false);
});
