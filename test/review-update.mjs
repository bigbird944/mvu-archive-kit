import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeConfig, createStore, formatRecall} from '../core/core.mjs';
import {prepareUpdate} from '../core/update.mjs';

const configFor = (fields={}, top={})=>normalizeConfig({
  collections:[{path:'角色',uidPrefix:'char',nameField:'名称',uniqueName:true,fieldRules:fields},
    {path:'记录',matchKey:true}],fieldRules:top,recall:{mode:'full'}
}).config;
const insert=(key,data,parent='角色')=>({type:'insert',args:[parent,JSON.stringify(key),JSON.stringify(data)]});
const set=(path,val)=>({type:'set',args:['角色.char00001.'+path,JSON.stringify(val)]});
const run=(commands,options={})=>prepareUpdate({config:configFor(),stat:{角色:{},记录:{}},store:createStore(),
  meta:{fieldVersion:1},atomic:true,commands,...options});
const stat={角色:{char00001:{关系:{char00002:{好感:5}}},char00002:{}}};

test('05 内置关系只读时边和子项均不能写，其他字段仍可写',()=>{
  const config=configFor({关系:{writable:false}});
  for(const path of ['关系.char00002.好感','关系.char00002'])
    assert.equal(run([set(path,path.endsWith('好感')?50:{好感:50})],{config,stat}).commands.length,0);
  assert.equal(run([set('名称','甲')],{config,stat}).commands.length,1);
});
test('06 逐层检查字典键引用，明确声明文字键时不误拦',()=>{
  for (const referenceKeys of [true,false]){
    const config=configFor({个人授权:{type:'object',reference:false,referenceKeys}});
    const res=run([set('个人授权.char99999.等级',1)],{config,stat});
    assert.equal(res.commands.length,referenceKeys?0:1);
    if(referenceKeys)assert.equal(res.diagnostics.items[0].issues[0].actual,'char99999');
    assert.equal(run([set('个人授权.char00002.等级',1)],{config,stat}).commands.length,1);
  }
});
test('07 卡级规则隐藏完整召回中的自定义字段，不影响未选中对象',()=>{
  for (const key of ['*','char00001']){
    const config=configFor({},{['角色.'+key+'.内部标记']:{readable:false}});
    const read=id=>formatRecall([{key:id,collection:'角色',name:'甲',source:'variables',tier:'full',
      data:{名称:'甲',内部标记:'未公开剧情'}}],config);
    assert.doesNotMatch(read('char00001'),/未公开剧情/);
    assert.equal(read('char00002').includes('未公开剧情'),key!=='*');
  }
});
test('08 临时键归一或换号撞键时整条拒收，重新计算有效编号',()=>{
  for(const other of ['新＃１','char00001']){
    const commands=[insert('新#1',{名称:'甲'}),insert('新#2',{名称:'乙',关系:{[other]:{好感:5},'新#1':{信任:10}}}),
      insert('新#3',{名称:'丙'})];
    const r=run(commands,{atomic:false});
    assert.equal(r.commands.length,2);
    assert.equal(r.commands[1].args[1],'"char00002"');
    assert.ok(r.diagnostics.items[1].issues.some(x=>x.code==='key-collision'));
    assert.equal(run(commands).commands.length,0);
  }
});
test('13 无编号集合的文字键不借用同轮临时编号',()=>{
  const config=configFor({},{记录:{referenceKeys:false}});
  const r=run([insert('新＃１',{名称:'备忘'},'记录'),insert('新#1',{名称:'甲'})],{config,meta:{}});
  assert.equal(r.commands[0].args[1],'"新＃１"');
});
test('14 同轮正式号和临时号混用也检查名称唯一，既有对象更新不受影响',()=>{
  const a=insert('新#1',{名称:'甲'}),b=insert('char00002',{名称:'甲'});
  for (const commands of [[a,b],[b,a],[b,insert('char00003',{名称:'甲'})]]){
    const r=run(commands,{atomic:false});
    assert.equal(r.commands.length,0);
    assert.ok(r.diagnostics.items.every(x=>x.issues.some(i=>i.code==='duplicate-name')));
  }
  assert.equal(run([set('名称','甲')],{stat}).commands.length,1);
});

test('07 简要档、标题和别名都按对象区分可见性',()=>{
  const config=configFor({},Object.fromEntries(['名称','内部标记'].map(f=>['角色.char00001.'+f,{readable:false}])));
  config.collections[0].briefFields=['内部标记'];
  for (const tier of ['brief','anchor','full']) {
    const read=key=>formatRecall([{key,collection:'角色',name:'秘密姓名',aliases:['秘密别名'],tier,data:{内部标记:'秘密标记'}}],config);
    assert.doesNotMatch(read('char00001'),/秘密/);
    assert.match(read('char00002'),tier==='anchor'?/秘密别名/:/秘密标记/);
  }
});
test('13 旧卡无编号集合在其他集合发号时保留原始键',()=>{
  const r=run([insert('新＃１',{名称:'备忘'},'记录'),insert('新#1',{名称:'甲'})],{meta:{}});
  assert.equal(r.commands[0].args[1],'"新＃１"');
  const whole=run([{type:'set',args:['记录',JSON.stringify({'新＃１':{名称:'备忘'}})]},insert('新#1',{名称:'甲'})],{meta:{}});
  assert.deepEqual(JSON.parse(whole.commands[0].args[1]),{'新＃１':{名称:'备忘'}});
});

test('08 直接发号时碰撞的新档及其引用都撤掉，不消耗序号',async()=>{
  const {assignUids}=await import('../core/uid.mjs');
  const commands=[insert('新#1',{名称:'甲'}),insert('新#2',{名称:'乙',关系:{char00001:{},'新#1':{}}}),
    insert('新#3',{名称:'丙',归属:'新#2'}),insert('新#4',{名称:'丁'})];
  const stat={角色:{},元信息:{序号:{char:0}}};
  const ids=assignUids({config:configFor(),stat,store:createStore(),commands});
  assert.deepEqual(ids.assigned.map(x=>x.temp),['新#1','新#4']);
  assert.equal(stat.元信息.序号.char,2);
  assert.equal(commands.length,2);
  assert.ok(ids.rejected.some(x=>x.code==='key-collision'));
});
