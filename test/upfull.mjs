import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { readPresetFiles, buildMvuComponents } from '../core/mvupreset.mjs';
import { applyPhoneEdit, fullPhoneView } from '../core/upfull.mjs';
import { fullPhoneApps } from '../ui/upfull-apps.mjs';
import { adaptUpHost } from '../shell/upfull-host.mjs';

const require = createRequire(import.meta.url);
const z = require('zod'), parseYaml = require('yaml').parse;
z.ZodType.prototype.prefault ??= z.ZodType.prototype.default;
const read = path => readFileSync(new URL('../'+path,import.meta.url),'utf8');
const preset = '全面向';
async function build(upFull, withRules = true, summaryMode = '') {
  const files = await readPresetFiles(preset, read, { upFull });
  const {components:{scripts,entries}} = buildMvuComponents(preset, files, {withRules,summaryMode,parseYaml});
  const body = scripts.find(s=>s.id==='mvk-mvu-schema').content
    .replace(/^const \{ registerMvuSchema \} = await \(async \(\) => \{[\s\S]*?\n\}\)\(\);\n/m,'');
  let schema;
  new Function('z','registerMvuSchema','$',body)(z,s=>{schema=s;},f=>f());
  const init = JSON.parse(entries.find(e=>e.comment.startsWith('[InitVar]')).content);
  assert.deepEqual(schema.parse(init),init);
  assert.equal(entries.filter(e=>e.comment.includes('手机联动')).length, upFull ? 1 : 0);
  return {schema,init};
}
const {schema,init} = await build(true);
function sample() {
  return schema.parse({...init,
    主角:{名称:'青禾',当前载具:'veh00001'}, 当前场景:{当前世界:'world00001',当前地点:'loc00001',时间:'第3天 09:30'},
    世界:{world00001:{名称:'东陆',适用法则:['law00001']}}, 世界法则:{law00001:{名称:'冬禁',内容:'冬季封航'}},
    地点:{loc00001:{名称:'码头'}}, 角色:{
      char00001:{名称:'林岚',身份:'医师',所在地:'loc00001',好感:20,手机联系:{是否在场:false}},
      char00002:{名称:'林岚',身份:'船长',好感:10}},
    载具:{veh00001:{名称:'青舟',驾驶者:'char00002',外观:'白色',内饰:'木制'}},
    物品:{item00001:{名称:'包',归属:['char00000']},item00002:{名称:'书',归属:['item00001'],数量:3}},
    据点:{base00001:{名称:'工厂',类型:'工厂'},base00002:{名称:'小楼',类型:'住宅',房间:{卧室:'床'}}},
    事项:{task00001:{名称:'归还旧书',系统任务:{奖励:20}},task00002:{名称:'约会'}},
    传闻:{rumor00001:{名称:'开航',类型:'新闻',内容:'开航了'}},
    手机补充:{编队:{char00001:{分工:'治疗'}}},
  });
}
test('全面联动可选，通用规则与原卡摘要独立开关',async()=>{
  for(const rules of [true,false]) for(const mode of ['','keep-original','merge']) {
    assert.ok((await build(true,rules,mode)).init.手机补充);
    assert.equal((await build(false,rules,mode)).init.手机补充,undefined);
  }
  await assert.rejects(readPresetFiles('必装',read,{upFull:true}));
});
test('主角、场景、同名角色、载具、据点与法则',()=>{
  const v=fullPhoneView(sample());
  assert.equal(Object.keys(v).length,16);
  assert.equal(v.user.姓名,'青禾');
  assert.equal(v.环境.所在位置.具体地点,'码头');
  assert.equal(v.环境.时间,'09:30');
  assert.equal(v.角色档案['林岚（医师）'].是否在场,false);
  assert.equal(v.角色档案['林岚（船长）'].是否在场,undefined);
  assert.equal(v.载具.青舟.驾驶者,'林岚（船长）');
  assert.deepEqual(v.载具.青舟.当前乘员,['青禾']);
  assert.deepEqual(Object.keys(v.居所),['小楼']);
  assert.equal(v.规则变化.世界变化.冬禁.规则内容,'冬季封航');
  assert.equal(v.资料库.主角.编号,undefined);
  assert.equal(v.资料库.角色['char00001'],undefined);
  assert.equal(v.资料库.角色['林岚'],undefined);
  assert.deepEqual(v.资料库.技能,{});
  assert.equal(v.资料库.当前场景.当前世界,'东陆');
  assert.doesNotMatch(JSON.stringify(v),/char000|item000|loc000|veh000|task000|world000|law000/);
});
test('手机冻结独立于资料库活跃，冻结角色保留档案但退出当前编队',()=>{
  const s=sample();
  s.角色.char00001.手机联系={变量冻结:true,冻结原因:'暂时失联',冻结时间:'第3天 10:00',最后已知位置:'码头',羁绊标签:false,角色类型:'普通角色',备注:''};
  const frozen=fullPhoneView(s);
  const c=frozen.角色档案['林岚（医师）'];
  assert.equal(c.变量冻结,true);
  assert.equal(c.位置,'');
  assert.equal(c.最后已知位置,'码头');
  assert.equal(c.冻结原因,'暂时失联');
  assert.equal(frozen.编队['林岚（医师）'],undefined);
  assert.equal(s.角色.char00001.活跃,true);
  const thawed=applyPhoneEdit(s,['角色档案','林岚（医师）','变量冻结'],false);
  assert.equal(thawed.角色.char00001.活跃,true);
  assert.equal(thawed.角色.char00001.手机联系.变量冻结,false);
  const archived=structuredClone(s);
  archived.角色.char00002.活跃=false;
  assert.equal(fullPhoneView(archived).角色档案['林岚（船长）'],undefined);
  assert.deepEqual(schema.parse(thawed),thawed);
});
test('背包归属、系统任务和离场',()=>{
  const s=sample(),v=fullPhoneView(s);
  assert.deepEqual(v.资产库.容器.随身,['I001']);
  assert.deepEqual(v.资产库.容器.仓储.包,['I002']);
  assert.deepEqual(Object.keys(v.系统.任务),['T001']);
  const done=applyPhoneEdit(s,['系统','任务','T001','完成依据'],'归还了旧书。');
  assert.equal(done.事项.task00001.系统任务.完成依据,'归还了旧书。');
  assert.equal(done.手机补充.积分,0);
  const next=applyPhoneEdit(s,['资产库','物品','I002'],undefined,{remove:true});
  assert.equal(next.物品.item00002.活跃,false);
  assert.equal(fullPhoneView(next).资产库.物品.I002,undefined);
  assert.equal(s.物品.item00002.数量,3);
});
test('资产应用整表迁移、删除、流水和容器保护',()=>{
  const s=sample();
  assert.throws(()=>applyPhoneEdit(s,['资产库','物品','I001'],undefined,{remove:true}));
  const lib=fullPhoneView(s).资产库;
  lib.容器.随身.push('I002');
  lib.容器.仓储.包=[];
  lib.物品.I002.当前位置='随身';
  lib.流转记录.L001={时间:'09:30',操作:'迁移',物品:'书',去向:'随身'};
  const moved=applyPhoneEdit(s,['资产库'],lib);
  assert.deepEqual(moved.物品.item00002.归属,['char00000']);
  assert.deepEqual(schema.parse(moved),moved);
  const after=fullPhoneView(moved).资产库;
  after.容器.随身=['I001'];
  delete after.物品.I002;
  after.流转记录.L002={时间:'09:31',操作:'删除',物品:'书',去向:'已销毁'};
  const deleted=applyPhoneEdit(moved,['资产库'],after);
  assert.equal(deleted.物品.item00002.活跃,false);
  assert.equal(deleted.手机补充.流转记录.L002.去向,'已销毁');
  lib.容器.放置.码头=['I002'];
  assert.throws(()=>applyPhoneEdit(s,['资产库'],lib));
});
test('整表只改命中的字段，拒绝过期快照和夹带写入',()=>{
  const s=sample(),before=fullPhoneView(s),v=structuredClone(before);
  v.角色档案['林岚（医师）'].好感度=42;
  v.环境.时间='13:01';
  v.user.姓名='阿青';
  const n=applyPhoneEdit(s,[],v,{before});
  assert.equal(n.主角.编号,'char00000');
  assert.deepEqual(n.主角.公开名号,['青禾']);
  assert.equal(n.角色.char00001.好感,42);
  assert.equal(n.角色.char00002.好感,10);
  assert.equal(n.当前场景.时间,'第3天 13:01');
  assert.deepEqual(schema.parse(n),n);
  assert.throws(()=>applyPhoneEdit(n,[],v,{before}));
  v.近期事件.伪造={摘要:'事件'};
  assert.throws(()=>applyPhoneEdit(s,[],v,{before}));
  assert.equal(s.主角.名称,'青禾');
  assert.throws(()=>applyPhoneEdit(s,['user','__proto__'],{}));
  assert.throws(()=>applyPhoneEdit(s,['角色档案','林岚','好感度'],30));
  assert.throws(()=>applyPhoneEdit(s,['资料库','角色'],{}));
  assert.equal(applyPhoneEdit(s,['角色档案','林岚（医师）','好感度'],-100).角色.char00001.好感,-100);
  assert.equal(applyPhoneEdit(s,['角色档案','林岚（医师）','好感度'],100).角色.char00001.好感,100);
  assert.throws(()=>applyPhoneEdit(s,['角色档案','林岚（医师）','好感度'],101));
  assert.throws(()=>applyPhoneEdit(s,['资产库','物品','I002','数量'],-1));
});
test('退队不删除角色，摘要编辑、隐藏与阶段归档只影响手机，撤回重写不沿用旧批注',()=>{
  const s=applyPhoneEdit(sample(),['编队'],{});
  assert.deepEqual(s.手机补充.编队,{});
  assert.equal(s.角色.char00001.名称,'林岚');
  const notes=[{floor:1,text:'char00001 看见了 char00000'},{floor:2,text:'撤回',gone:true}];
  assert.equal(fullPhoneView(s,notes).近期事件.第1楼.摘要,'林岚（医师） 看见了 青禾');
  assert.equal(fullPhoneView(s,notes).近期事件.第2楼,undefined);
  const snapshot=structuredClone(notes), path=['近期事件','第1楼'], opts={summaries:notes};
  const edited=applyPhoneEdit(s,path,{事件id:'第1楼',摘要:'抵达'},opts);
  assert.equal(fullPhoneView(edited,notes).近期事件.第1楼.摘要,'抵达');
  const archived=applyPhoneEdit(edited,['近期事件','阶段归档-1'],{事件id:'阶段归档-1',类型:'阶段归档',重要度:85,摘要:'靠岸'},opts);
  const n=applyPhoneEdit(archived,path,undefined,{...opts,remove:true});
  assert.deepEqual(Object.keys(fullPhoneView(n,notes).近期事件),['阶段归档-1']);
  assert.equal(fullPhoneView(n,[{floor:1,text:'离港'}]).近期事件.第1楼.摘要,'离港');
  assert.deepEqual(notes,snapshot);
  assert.deepEqual(n.记事,s.记事);
  assert.deepEqual(schema.parse(n),n);
  assert.throws(()=>applyPhoneEdit(s,['近期事件','第9楼'],{事件id:'第9楼',摘要:'伪造'},opts));
  assert.throws(()=>applyPhoneEdit(s,path,{事件id:'别的楼',摘要:'伪造'},opts));
});
test('九个扩展按当前聊天判断，隐藏编号并转义富文本',()=>{
  let s=sample();
  s.技能.skill00001={名称:'<script>',归属:['char00001'],uid:'secret',编号:'secret'};
  const apps=fullPhoneApps(()=>s,'test'),ctx={ui:{head:x=>x}};
  assert.equal(new Set(apps.map(a=>a.id)).size,9);
  const html=apps.map(a=>a.view(ctx)).join('');
  assert.match(html,/&lt;script&gt;/);
  assert.doesNotMatch(html,/secret|char000|item000|loc000|veh000|task000|world000|law000|<script>/);
  s=null;
  for(const a of apps){assert.equal(a.shouldShow(),false);assert.equal(a.view(ctx),'');}
});
function commit(s,path,v,opts) {
  const n=applyPhoneEdit(s,path,v,opts);
  assert.deepEqual(schema.parse(n),n);
  return n;
}
test('系统任务按完整阶段和依据领奖，拒绝多领、重复领、孤儿和夹带改动',()=>{
  const s=sample(),sys=fullPhoneView(s).系统;
  Object.assign(sys.任务,{
    T002:{标题:'出港',基础:40,难度:'困难',阶段数:1,奖励:120,时限:'当天'},
    T003:{标题:'备货',所属:'T002',奖励:20},
  });
  const n=commit(s,['系统'],sys);
  assert.equal(n.事项.task00004.系统任务.所属,'task00003');
  const live=fullPhoneView(n).系统;
  const drop=structuredClone(live);
  delete drop.任务.T003;
  assert.throws(()=>applyPhoneEdit(n,['系统'],drop));
  delete drop.任务.T004;
  drop.积分=120;
  assert.throws(()=>applyPhoneEdit(n,['系统'],drop));
  const ready=commit(n,['系统','任务','T004','完成依据'],'装货完毕');
  assert.throws(()=>applyPhoneEdit(ready,['系统'],{...drop,积分:121}));
  const opts={before:fullPhoneView(ready)};
  const paid=commit(ready,['系统'],drop,opts);
  assert.equal(paid.手机补充.积分,120);
  assert.equal(paid.事项.task00004.阶段,'已完成');
  assert.throws(()=>applyPhoneEdit(paid,['系统'],drop,opts));
  const del=commit(n,['系统'],{...drop,积分:0});
  assert.equal(del.事项.task00003.阶段,'已取消');
});
test('网购在途短号不受历史编号影响，收货、退款互斥，原物品仍可定位',()=>{
  const s=sample();s.手机补充.现金=100;
  const v=fullPhoneView(s);
  v.user.现金=90;
  v.资产库.物品.I003={名称:'雨衣',类型:'衣物',数量:1,状态:'在途',归属:'玩家',当前位置:'配送中',标签:['网购','在途'],描述:'【在途·预计明天送达】蓝色'};
  const n=commit(s,[],v,{store:{objects:{物品:{item00010:{}}},seen:{物品:{item00012:2}}}});
  assert.equal(n.物品.item00013.手机短号,'I003');
  n.物品.item00003=structuredClone(s.物品.item00002);
  const order=fullPhoneView(n),bag=order.资产库;
  assert.equal(bag.物品.I003.名称,'雨衣');
  assert.equal(bag.容器.随身.includes('I003'),false);
  const refund=structuredClone(order);
  delete refund.资产库.物品.I003;
  assert.throws(()=>applyPhoneEdit(n,[],refund));
  refund.user.现金=100;
  const cancelled=commit(n,[],refund);
  assert.equal(cancelled.物品.item00013.活跃,false);
  assert.equal(cancelled.手机补充.现金,100);
  Object.assign(bag.物品.I003,{状态:'完好',当前位置:'随身',标签:['网购'],描述:'蓝色'});
  bag.容器.随身.push('I003');
  const done=commit(n,['资产库'],bag);
  assert.equal(done.物品.item00013.描述,'蓝色');
  assert.equal(done.物品.item00013.在途,undefined);
  assert.throws(()=>applyPhoneEdit(done,[],refund,{before:fullPhoneView(n)}));
});
test('商店实物和权益、祈愿地面物品与载具、部分退款、混合交付失败不改原表',()=>{
  const s=sample();s.手机补充.积分=200;
  s.手机补充.货架.S1={名称:'弓',价格:20,性质:'资产'};
  const v=fullPhoneView(s);
  delete v.系统.货架.S1;
  v.系统.积分=180;
  v.资产库.物品.I003={名称:'弓',类型:'武器',数量:1,归属:'玩家',状态:'完好',当前位置:'随身',标签:['系统商店','N']};
  v.资产库.容器.随身.push('I003');
  const n=commit(s,[],v);
  assert.equal(n.物品.item00003.商品类型,'武器');
  const batch=fullPhoneView(n);
  batch.系统.积分+=40;
  batch.系统.权益.B001={名称:'通行证',性质:'永久',来源:'抽卡祈愿'};
  batch.载具.新船={载具类型:'快艇',移动状态:'停放中',耐久:'完好',购入来源:'抽卡祈愿交付（R）',所在位置:'码头',备注:'蓝色'};
  batch.资产库.物品.I004={名称:'货箱',数量:3,归属:'玩家',状态:'完好',当前位置:'码头',标签:['祈愿抽卡','R']};
  batch.资产库.容器.放置.码头=['I004'];
  const delivered=commit(n,[],batch);
  assert.equal(delivered.载具.veh00002.所在地,'loc00001');
  assert.deepEqual(delivered.物品.item00004.归属,['loc00001']);
  assert.equal(delivered.手机补充.积分,220);
  batch.载具.新船.移动状态='虚构';
  assert.throws(()=>applyPhoneEdit(n,[],batch));
  assert.equal(n.手机补充.积分,180);
  assert.equal(n.物品.item00004,undefined);
});
test('衣柜换装、线上联系人、召唤、改名冲突与转账写回后可重读',()=>{
  const s=sample();s.手机补充.现金=30;
  const v=fullPhoneView(s);
  v.user.现金=25;
  v.资产库.流转记录['hx-test-1']={时间:'中午',操作:'幽讯转账',数量:'5元',来源:'user.现金',去向:'林岚（医师）',结果:'已到账'};
  v.角色档案.小青={姓名:'小青',角色类型:'当前互动',性别:'女',年龄:'26',身份:'旅客',与user的关系:'初识',同行状态:'同行',好感度:3,衣着:{上装:'外套'},位置:'码头',
    状态:{当前状态:'清醒',姿态与交互:'走路',体力值:90,饱腹值:85,水分值:85,洁净值:90}};
  const n=commit(s,[],v);
  assert.equal(n.角色.char00003.生理.精力,90);
  assert.equal(n.手机补充.现金,25);
  const online=commit(n,['角色档案','阿航'],{身份:'主播',角色类型:'普通角色',位置:'线上',好感度:0,状态:{当前状态:'直播中'},与user的关系:'直播间认识',在线:true});
  assert.equal(online.角色.char00004.所在地,'');
  const dressed=commit(online,['角色档案','小青','当前穿着'],{上装:'无',下装:'长裤'});
  assert.equal(dressed.角色.char00003.装扮.下装,'长裤');
  const who=commit(dressed,['user','当前穿着','鞋子'],'皮鞋');
  assert.equal(who.主角.装扮.鞋子,'皮鞋');
  assert.throws(()=>applyPhoneEdit(n,['角色档案','小青','姓名'],'林岚',{renameFrom:'小青'}));
  const renamed=commit(n,['角色档案','小青','姓名'],'青姐',{renameFrom:'小青'});
  assert.deepEqual(renamed.角色.char00003.公开名号,['小青']);
});
const up=process.env.UPNEW;
test('UP 1.2.8 原生结构校验及适配入口', {skip:!up},async()=>{
  const raw=readFileSync(join(up,'index.js'),'utf8');
  const code=adaptUpHost(raw);
  new Function(code);
  assert.throws(()=>adaptUpHost(raw+' '));
  const src=JSON.parse(readFileSync(join(up,'payload/th-scripts.json'),'utf8'))[0].content;
  const end=src.indexOf('\n  });',src.indexOf('var Schema = looseObj('));
  const win={};
  const host=await new Function('z','window','return '+src.slice(src.indexOf('(async function'),end+6)+'\nreturn Schema;})();')(z,win);
  for(const s of [init,sample()]) host.parse(fullPhoneView(s,[{floor:1,text:'旧书'}]));
});
test('UP 原入口模拟楼层读写，未启用的卡沿用原数据', {skip:!up}, async()=>{
  const code=adaptUpHost(readFileSync(join(up,'index.js'),'utf8'));
  const meta={installed:true,upFull:true,mvuPreset:'全面向'};
  const ctx={characters:[{data:{extensions:{mvk_archive:meta}}}],characterId:0,chatId:'chatA',
    chatMetadata:{variables:{mvk_archive_store:{notes:{summaries:[{floor:1,text:'到港'}]}}}}};
  let data={stat_data:sample()}, writes=0;
  const win={SillyTavern:{getContext:()=>ctx},Mvu:{getMvuData:()=>data,replaceMvuData:async n=>{data=n;writes++;}},dispatchEvent(){}};
  const boot=code.slice(0,code.lastIndexOf('jQuery(initOnce);'))+'installHostBridges();})();';
  new Function('window','document','CustomEvent',boot)(win,{getElementById:()=>null},class{});
  assert.equal(win.__isphStatBridge().近期事件.第1楼.摘要,'到港');
  await win.__isphVars.set(['角色档案','林岚（医师）','好感度'],45);
  assert.equal(data.stat_data.角色.char00001.好感,45);
  assert.equal(data.stat_data.角色档案,undefined);
  await win.__isphRemove('编队/林岚（医师）');
  assert.deepEqual(data.stat_data.手机补充.编队,{});
  await win.__isphRemove('近期事件/第1楼');
  assert.deepEqual(win.__isphStatBridge().近期事件,{});
  assert.equal(ctx.chatMetadata.variables.mvk_archive_store.notes.summaries[0].text,'到港');
  await assert.rejects(win.__isphRemove('近期事件/第1楼'));
  assert.equal(writes,3);
  meta.upFull=false;
  data={stat_data:{user:{姓名:'另一张卡'}}};
  assert.equal(win.__isphStatBridge().user.姓名,'另一张卡');
});
