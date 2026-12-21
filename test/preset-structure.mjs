import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {MVU_PRESETS, readPresetFiles, buildMvuComponents} from '../core/mvupreset.mjs';
import {inspectCard, planInjection} from '../core/cardkit.mjs';
import {normalizeConfig, createStore, onUpdateEnded, applyEvictions} from '../core/core.mjs';
import {experiences} from '../core/experience.mjs';
import {createReadApi} from '../core/read.mjs';
import {nextUid,checkReferences,assignUids} from '../core/uid.mjs';
import {onDemandPass} from '../core/ondemand.mjs';
import {buildViewModel} from '../ui/viewer-data.mjs';
import {buildNotesBlock, collectNotes, trackClosures, buildEventRequest, recordEvent} from '../core/notes.mjs';
import {exportCheckpoint,recoverCopy} from '../core/recovery.mjs';

const require = createRequire(import.meta.url);
const z = require(process.env.MVK_TEST_ZOD || 'zod'), parseYaml = require('yaml').parse;
z.ZodType.prototype.prefault ??= z.ZodType.prototype.default;
const filesFor = id => readPresetFiles(id, path => readFileSync(new URL('../'+path,import.meta.url),'utf8'));
function assemble(id, files, withRules, summaryMode) {
  const built = buildMvuComponents(id, files, {withRules,summaryMode,parseYaml});
  const {config,errors} = normalizeConfig(built.adapterConfig);
  assert.deepEqual(errors,[]);
  const {scripts,entries} = built.components;
  const body = scripts.find(s=>s.id==='mvk-mvu-schema').content
    .replace(/^const \{ registerMvuSchema \} = await \(async \(\) => \{[\s\S]*?\n\}\)\(\);\n/m,'');
  let schema;
  new Function('z','registerMvuSchema','$',body)(z,s=>{schema=s;},f=>f());
  const init = JSON.parse(entries.find(e=>e.comment.startsWith('[InitVar]')).content);
  assert.deepEqual(schema.parse(init),init);
  return {...built,config,schema,init};
}

for (const id of Object.keys(MVU_PRESETS)) for (const withRules of [false,true]) {
  test(id+' 通用规则 '+withRules+' 固定主角、资源、成长、三种摘要选择', async()=>{
    const files = await filesFor(id);
    const full = assemble(id,files,withRules,'merge');
    const keep = assemble(id,files,withRules,'keep-original');
    const card = {data:{extensions:{},character_book:{entries:[{id:1,comment:'原卡摘要',content:'原文',enabled:true}]}}};
    const plan = summaryMode => planInjection(card,{components:full.components,mvuPreset:id,summaryMode,inspection:inspectCard(card)}).card.data.character_book.entries;
    const kept = plan('keep-original');
    assert.ok(kept[0].enabled && plan('merge')[0].enabled);
    assert.equal(plan('replace-original')[0].enabled,false);
    assert.deepEqual(kept.slice(1).map(e=>e.content),keep.components.entries.map(e=>e.content));
    assert.ok(plan('merge').some(e=>e.content.includes('/记事/摘要/-')));
    assert.ok(!kept.some(e=>/\/记事\/(摘要|总结)|摘要追加了/.test(e.content)));
    assert.deepEqual(keep.init.记事,{未了结:{},经历:{}});
    assert.deepEqual(keep.panelLayout.sections.find(s=>s.path==='记事').fields,['经历']);
    assert.equal(keep.config.notes.eventAsk,0);
    assert.equal(keep.config.notes.mergeAt,0);
    assert.equal(keep.config.summary.mode,'keep-original');
    const store = createStore();
    const stat = {记事:{摘要:['旧档保留']}};
    assert.equal(collectNotes({store,config:keep.config,stat,floor:1}).added,0);
    assert.deepEqual(stat.记事.摘要,['旧档保留']);
    assert.equal(buildNotesBlock({store,config:keep.config}).text,'');
    assert.deepEqual(trackClosures({store,config:keep.config,floor:1}).added,[]);
    for (const {schema,config,init} of [full,keep]) {
      const variables = schema.parse({主角:{编号:'char00023',资源:{生命:{当前:-12,上限:100},能量:{当前:66,上限:50}}},
        角色:{char00001:{等级:3}},物品:{item00001:{载量:{当前:12,上限:6,单位:'发'}}}});
      assert.equal(variables.主角.编号,'char00000');
      assert.equal(nextUid({stat:init,config,store,collection:'角色'}),'char00001');
      assert.equal(schema.safeParse({角色:{char00000:{名称:'重号'}}}).success,false);
      const combat = MVU_PRESETS[id].sections.includes('战斗');
      assert.equal(variables.角色.char00001.等级,withRules||combat ? 3 : undefined);
      if (combat) {
        assert.equal(variables.主角.资源.生命.当前,0);
        assert.equal(variables.主角.资源.能量.当前,50);
        assert.deepEqual(variables.物品.item00001.载量,{当前:6,上限:6,单位:'发'});
        assert.equal(schema.parse(variables).主角.资源.生命.当前,0);
      }
      if (withRules) {
        const v = schema.parse({主角:{属性:{力量:11},属性点:0},技能:{skill00001:{经验:1}},势力:{fac00001:{声望:-1}}});
        assert.deepEqual([v.主角.属性.力量,v.主角.属性点,v.技能.skill00001.经验,v.势力.fac00001.声望],[11,0,1,-1]);
        assert.ok(full.components.entries.some(e=>e.content.includes('【首次写入】')));
      }
    }
  });
}

test('全面向输出协议只保留 MVU 可执行的四种 JSONPatch 操作', async()=>{
  const files = await filesFor('全面向');
  assert.match(files.outputFormat, /replace/);
  assert.match(files.outputFormat, /delta/);
  assert.match(files.outputFormat, /insert/);
  assert.match(files.outputFormat, /remove/);
  assert.doesNotMatch(files.outputFormat, /不使用 `move`、`add` 或自定义操作/);
  assert.match(files.outputFormat, /`add` 只表示数字加法/);
  assert.match(files.outputFormat, /`move` 在当前固定版本里没有可执行的搬移分支/);
});

for (const mode of ['merge','keep-original']) test('主角经历、归属、事项关联与恢复 '+mode,async()=>{
  const {schema,config} = assemble('必装',await filesFor('必装'),true,mode);
  const store = createStore();
  const variables = schema.parse({主角:{名称:'小满'},角色:{char00001:{名称:'林舟'}},
    物品:{item00001:{名称:'灯',归属:['主角']},item00002:{名称:'剑',归属:['char00000']}},
    据点:{base00001:{名称:'家',归属:['char00000']}},事项:{task00001:{名称:'护送'}},
    记事:{未了结:{open00001:{名称:'失踪'}},经历:{
      exp00001:{对象:'char00000',名称:'学剑',来源:'初始',结果:'入门',关联事件:['task00001']},
      exp00002:{对象:'char00001',名称:'访友',来源:'剧情',经过:'同行',关联对象:['char00000'],关联事件:['open00001']},
      exp00003:{对象:'char00000',名称:'错误关联',来源:'剧情',结果:'未核对',关联事件:['item00001']},
    }}});
  const ctx = {variables,config,store};
  const result = onUpdateEnded({config,store,before:{},after:variables,floor:1});
  applyEvictions(variables,result.evict);
  assert.deepEqual(Object.keys(variables.记事.经历),['exp00003']);
  assert.deepEqual(result.invalid.map(i=>i.key),['exp00003']);
  assert.equal(experiences(ctx,'char00000',{event:'task00001'}).rows[0].data.名称,'学剑');
  assert.deepEqual(experiences(ctx,'char00001').rows[0].data.关联对象,['char00000']);
  const api = createReadApi(()=>ctx);
  assert.equal(api.get('char00000').name,'小满');
  assert.deepEqual(api.children('char00000').map(x=>x.key).sort(),['base00001','item00001','item00002']);
  assert.ok(onDemandPass({config,store,stat:variables,floor:2,dry:true}).kept.includes('base00001'));
  assert.equal(buildViewModel({store,config,player:variables.主角}).links.char00000.tab,'archive');
  assert.equal(experiences({...ctx,variables:{}},'char00000').status,'miss');
  const source = {...ctx,chat:[{mes:'开场'},{mes:'学剑'}],avatar:'测试.png'};
  store.backups = [{floor:1,data:{经历:{exp00001:store.objects.经历.exp00001.nodes[0].full}}}];
  const backup = exportCheckpoint(source,1);
  const recovered = recoverCopy(backup,{...source,store:createStore()});
  assert.equal(recovered.report.status,'ready',JSON.stringify(recovered.report));
  assert.equal(experiences({...ctx,store:recovered.copy},'char00000').matched,1);
});

test('指令解析保留主角和新角色，旧档中的同号人物仍按旧资料读取',async()=>{
  const {config,init:stat} = assemble('必装',await filesFor('必装'),false,'merge');
  const store = createStore();
  const insert = (path,key,value)=>({type:'insert',args:[path,JSON.stringify(key),JSON.stringify(value)]});
  const commands = [insert('["角色"]','新#1',{名称:'林舟'}),
    insert('["记事"]["经历"]','新#2',{对象:'char00000',来源:'剧情',名称:'会合',结果:'同行',关联对象:['新#1']}),
    insert('["物品"]','新#3',{名称:'灯',归属:['char00000']})];
  const {assigned} = assignUids({store,config,stat,commands});
  const refs = checkReferences({store,config,stat,commands,created:assigned.map(a=>a.uid)});
  assert.deepEqual(refs,{pruned:[],dropped:[],unknownPaths:[]});
  assert.deepEqual(JSON.parse(commands[1].args[2]).关联对象,['char00001']);
  const old = {主角:{名称:'旧主角'},角色:{char00000:{名称:'原角色'}}};
  assert.equal(createReadApi(()=>({store,config,variables:old})).get('char00000').name,'原角色');
  old.主角.编号='char00000';
  assert.equal(createReadApi(()=>({store,config,variables:old})).get('char00000'),null);
  assert.equal(experiences({store,config,variables:old},'char00000').status,'miss');
});

test('大总结保留参与事件的主角，过滤无关编号',async()=>{
  const {schema,config} = assemble('必装',await filesFor('必装'),false,'merge');
  const store = createStore();
  const stat = schema.parse({记事:{未了结:{open00001:{名称:'过河',关键对象:['char00000'],活跃:false}}}});
  onUpdateEnded({store,config,before:{},after:stat,floor:1});
  const pending = {open:'open00001',name:'过河',from:1,to:1};
  store.notes = {summaries:[],pending:[pending]};
  assert.match(buildEventRequest({store,config,pending,stat}).prompt,/主角（char00000）/);
  const saved = recordEvent({store,config,pending,stat,data:{名称:'过河',关键对象:['char00000','char99999']}});
  assert.equal(saved.ok,true);
  assert.deepEqual(store.objects.大总结[saved.key].nodes[0].full.关键对象,['char00000']);
});

test('仅全面向使用详档，示例和旧版规则不串用，同轮两人的关系键跟随发号',async()=>{
  for(const id of Object.keys(MVU_PRESETS)){
    const files=await filesFor(id);
    const {schema,init,config,components,panelLayout}=assemble(id,files,false,'merge');
    const rules=components.entries.map(e=>e.content).join('\n');
    assert.doesNotMatch(rules+components.scripts[0].content,/@角色:/);
    const role=schema.parse({角色:{char00001:{名称:'甲'}}}).角色.char00001;
    const badge=panelLayout.sections.find(x=>x.path==='角色').badgeField;
    const brief=config.collections.find(x=>x.id==='角色').briefFields;
    if(id!=='全面向'){
      assert.equal(badge,'好感');
      assert.ok(brief.includes('与主角关系'));
      assert.equal(role.好感,0);
      assert.doesNotMatch(rules,/亲密与性|性格特征/);
      continue;
    }
    assert.equal(badge,'状态');
    assert.ok(!brief.includes('与主角关系'));
    assert.match(rules,/性格特征/);
    assert.doesNotMatch(rules,/关系类型和一句说明|好感默认从/);
    assert.deepEqual(init.角色,{});
    assert.equal(role.好感,undefined);
    const example=JSON.parse(rules.split('\n').find(l=>l.startsWith('{"op": "insert", "path": "/角色/新#1"')));
    const demo=schema.parse({角色:{char00001:example.value}}).角色.char00001;
    assert.deepEqual(demo.关系.char00000.态度,['依赖','恐惧']);
    const insert=(key,v)=>({type:'insert',args:['["角色"]',JSON.stringify(key),JSON.stringify(v)]});
    const commands=[insert('新#1',{名称:'甲',关系:{'新#2':{态度:['嫉妒']}}}),insert('新#2',{名称:'乙'})];
    const store=createStore();
    const {assigned}=assignUids({store,config,stat:init,commands});
    assert.equal(assigned.length,2);
    const refs=checkReferences({store,config,stat:init,commands,created:assigned.map(x=>x.uid)});
    assert.deepEqual(refs,{pruned:[],dropped:[],unknownPaths:[]});
    const state=schema.parse({角色:Object.fromEntries(commands.map(c=>c.args.slice(1).map(x=>JSON.parse(x))))});
    assert.deepEqual(state.角色.char00001.关系.char00002.态度,['嫉妒']);
    assert.deepEqual(state.角色.char00002.关系,{});
  }
});
