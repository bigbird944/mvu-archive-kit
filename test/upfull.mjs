import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { readPresetFiles, buildMvuComponents } from '../core/mvupreset.mjs';
import { applyPhoneEdit, fullPhoneView } from '../core/upfull.mjs';
import { fullPhoneApps } from '../ui/upfull-apps.mjs';
import { adaptUpHost, adaptUpCharacters } from '../shell/upfull-host.mjs';

const require = createRequire(import.meta.url);
const z = require(process.env.MVK_TEST_ZOD || 'zod'), parseYaml = require('yaml').parse;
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
    手机补充:{现金:0,存款:0,积分:0,编队:{char00001:{分工:'治疗'}}},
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
  assert.equal(n.角色.char00001.关系.char00000.好感,42);
  assert.equal(n.角色.char00002.关系.char00000.好感,10);
  assert.equal(n.当前场景.时间,'第3天 13:01');
  assert.deepEqual(schema.parse(n),n);
  assert.throws(()=>applyPhoneEdit(n,[],v,{before}));
  v.近期事件.伪造={摘要:'事件'};
  assert.throws(()=>applyPhoneEdit(s,[],v,{before}));
  assert.equal(s.主角.名称,'青禾');
  assert.throws(()=>applyPhoneEdit(s,['user','__proto__'],{}));
  assert.throws(()=>applyPhoneEdit(s,['角色档案','林岚','好感度'],30));
  assert.throws(()=>applyPhoneEdit(s,['资料库','角色'],{}));
  assert.equal(applyPhoneEdit(s,['角色档案','林岚（医师）','好感度'],-100).角色.char00001.关系.char00000.好感,-100);
  assert.equal(applyPhoneEdit(s,['角色档案','林岚（医师）','好感度'],100).角色.char00001.关系.char00000.好感,100);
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
  assert.deepEqual(n.角色.char00003.关系.char00000,{称谓:'初识',态度:[],好感:3});
  assert.equal(n.角色.char00003.年龄或存在时长,'26');
  assert.equal(n.角色.char00003.好感,undefined);
  assert.equal(n.角色.char00003.生理性别,undefined);
  assert.equal(fullPhoneView(n).角色档案.小青.性别,'女');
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
function profile() {
  const s=sample();
  Object.assign(s.角色.char00001,{
    存在类型:'人类', 诞生时间:'1997年', 体态:{身高:'170 cm',体重:'60 kg',三围:'88/65/90 cm'},
    外貌:'灰眼', 妆容:'淡妆', 备注:'档案记录', 性别认同:'女', 社会地位:'平民',
    观念:[{类别:'职业伦理',名称:'先救伤者'}], 风格:[{类别:'语言',名称:'言简意赅'}],
    亲密与性:{两性观念:'平等',边界:['独处']},
    特异点:[{名称:'转生记忆',类型:'前世',触发条件:'入梦',活跃:false}],
    关系:{char00000:{称谓:'同事',态度:['依赖','恐惧','依赖'],好感:-12,信任:0,依赖:80,恐惧:35},
      char00002:{态度:['戒备'],敌意:150,说明:'不信任 char00002'}},
  });
  return schema.parse(s);
}
test('全面角色按需建档，保留零值、并存态度和角色之间的单向关系',async()=>{
  const s=profile(), c=s.角色.char00001;
  assert.deepEqual(schema.parse(s),s);
  assert.deepEqual(c.关系.char00000.态度,['依赖','恐惧']);
  assert.equal(c.关系.char00000.信任,0);
  assert.equal(c.关系.char00002.敌意,100);
  assert.equal(s.角色.char00002.关系.char00001,undefined);
  assert.equal(c.特异点[0].活跃,false);
  assert.equal(c.活跃,true);
  const bot=(await build(false,false)).schema.parse({角色:{char00003:{名称:'天枢',存在类型:'舰载智能'}}}).角色.char00003;
  for(const key of ['性格特征','亲密与性','体态','好感','性格','喜好','习惯','生理性别','特异点']) assert.ok(!(key in bot));
  assert.deepEqual(bot.关系,{});
  const v=fullPhoneView(s), x=v.角色档案['林岚（医师）'];
  assert.equal(x.好感度,-12);
  assert.equal(x.身高,'170 cm');
  assert.deepEqual(x.观念,c.观念);
  assert.deepEqual(x.亲密与性,c.亲密与性);
  assert.equal(x.关系['林岚（船长）'].敌意,100);
  assert.equal(x.关系.青禾.恐惧,35);
  assert.doesNotMatch(JSON.stringify(v),/char\d{5}|新#\d/);
  const path=['角色档案','林岚（医师）'];
  const edit=commit(s,[...path,'与user的关系'],'搭档');
  const next=commit(edit,[...path,'好感度'],0);
  const n=commit(next,[...path,'备注'],'手机备注');
  assert.deepEqual(n.角色.char00001.关系,{...c.关系,char00000:{...c.关系.char00000,称谓:'搭档',好感:0}});
  assert.equal(n.角色.char00001.备注,'档案记录');
  assert.equal(fullPhoneView(n).角色档案[path[1]].备注,'手机备注');
  assert.equal(n.角色.char00001.好感,undefined);
  assert.throws(()=>applyPhoneEdit(s,[...path,'关系','青禾','信任'],42));
  assert.throws(()=>applyPhoneEdit(s,[...path,'妆容'],'浓妆'));
  assert.throws(()=>applyPhoneEdit(n,['角色档案','林岚（船长）','姓名'],'周航',{renameFrom:'林岚（船长）'}),/其他联系人/);
  const unique=structuredClone(n);
  unique.角色.char00002.名称='船长';
  const renamed=commit(unique,['角色档案','船长','姓名'],'周航',{renameFrom:'船长'});
  assert.equal(fullPhoneView(renamed).角色档案.林岚.关系.周航.敌意,100);
  assert.deepEqual(renamed.角色.char00001.关系,n.角色.char00001.关系);
});
test('兼容旧卡顶层关系、字符串关系和喜好，旧版手机聊天继续按旧结构写回',()=>{
  const legacy=sample();
  delete legacy.手机补充.角色档案版;
  const old=legacy.角色.char00001={名称:'甲',与主角关系:'朋友',好感:15,性格:'谨慎',
    关系:{char00002:'姐姐'},喜好:{喜欢:'甜食',讨厌:'噪音',习惯:'早起'}};
  const before=structuredClone(old);
  assert.equal(fullPhoneView(legacy).角色档案.甲.与user的关系,'朋友');
  const changed=applyPhoneEdit(legacy,['角色档案','甲','好感度'],13);
  assert.equal(changed.角色.char00001.好感,13);
  assert.deepEqual(changed.角色.char00001.关系,{char00002:'姐姐'});
  const parsed=schema.parse(legacy), c=parsed.角色.char00001;
  assert.deepEqual(parsed,schema.parse(parsed));
  assert.deepEqual(old,before);
  assert.deepEqual(c.关系.char00002,{称谓:'姐姐',态度:[]});
  assert.deepEqual(c.关系.char00000,{称谓:'朋友',态度:[],好感:15});
  assert.equal(c.性格特征[0].说明,'谨慎');
  assert.deepEqual(c.偏好.map(x=>x.名称),['甜食','噪音']);
  assert.equal(c.习惯[0].名称,'早起');
  assert.equal(schema.parse({角色:{char00001:{...old,关系:{char00000:{好感:0}}}}}).角色.char00001.关系.char00000.好感,0);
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
  for(const s of [init,sample(),profile()]) host.parse(fullPhoneView(s,[{floor:1,text:'旧书'}]));
});
test('UP 原入口模拟楼层读写，未启用的卡沿用原数据', {skip:!up}, async()=>{
  const code=adaptUpHost(readFileSync(join(up,'index.js'),'utf8'));
  const meta={installed:true,upFull:true,mvuPreset:'全面向'};
  const ctx={chatMetadata:{},characters:[{data:{extensions:{mvk_archive:meta}}}],characterId:0,chatId:'chatA',
    chatMetadata:{variables:{mvk_archive_store:{notes:{summaries:[{floor:1,text:'到港'}]}}}}};
  let data={stat_data:sample()}, writes=0;
  const win={SillyTavern:{getContext:()=>ctx},Mvu:{getMvuData:()=>data,replaceMvuData:async n=>{data=n;writes++;}},dispatchEvent(){}};
  const boot=code.slice(0,code.lastIndexOf('jQuery(initOnce);'))+'installHostBridges();})();';
  new Function('window','document','CustomEvent',boot)(win,{getElementById:()=>null},class{});
  assert.equal(win.__isphStatBridge().近期事件.第1楼.摘要,'到港');
  await win.__isphVars.set(['角色档案','林岚（医师）','好感度'],45);
  assert.equal(data.stat_data.角色.char00001.关系.char00000.好感,45);
  assert.equal(data.stat_data.角色档案,undefined);
  await win.__isphRemove('编队/林岚（医师）');
  assert.deepEqual(data.stat_data.手机补充.编队,{});
  await win.__isphRemove('近期事件/第1楼');
  assert.deepEqual(win.__isphStatBridge().近期事件,{});
  assert.equal(ctx.chatMetadata.variables.mvk_archive_store.notes.summaries[0].text,'到港');
  await assert.rejects(win.__isphRemove('近期事件/第1楼'));
  assert.equal(writes,3);
  assert.equal(win.__mvkFullPhoneActive(),true);
  meta.upFull=false;
  assert.equal(win.__mvkFullPhoneActive(),false);
  data={stat_data:{user:{姓名:'另一张卡'}}};
  assert.equal(win.__isphStatBridge().user.姓名,'另一张卡');
});

test('UP 原生角色列表、花名册和详情显示真实好感，切回普通卡恢复千分表', {skip:!up},()=>{
  const raw=readFileSync(join(up,'payload/apps/ch.js'),'utf8');
  const {code,hash}=adaptUpCharacters(raw);
  assert.ok(code.includes(hash));
  assert.throws(()=>adaptUpCharacters(code));
  let app;
  const empty=()=>'', env={
    TW:{register(a){app=a;},ui:{glyph:empty}}, chSel:'', tabIdx:0, uiDraft:{},
    n:Number,keys:Object.keys,esc:String,displayValue:v=>typeof v==='object'?JSON.stringify(v):v,
    shouldRenderValue:v=>v!=null&&v!=='', htoRosterCharacter:()=>false, hd:empty, tabs:empty,
    characterPendingPanel:empty,mediaSrc:empty,mediaInitial:empty,chFavLv:()=> '普通卡评级',
    charBondBusyName:'',characterPortrait:empty,charTipName:'',isAppVisible:()=>true,
    phCharacterBusy:false,dhead:empty,phPortraitLarge:()=>false,
  };
  new Function('window',code)({__twUniPhoneAppRegister:(id,meta,fn)=>fn(env)});
  const S=fullPhoneView(profile());
  const list=app.view({S});
  assert.match(list,/<b>-12<\/b>/);
  assert.match(list,/width:44%/);
  assert.doesNotMatch(list,/普通卡评级/);
  env.tabIdx=2;
  assert.match(app.view({S}),/<b>-12<\/b>/);
  env.chSel='林岚（医师）';
  const detail=app.view({S});
  for(const word of ['-12','淡妆','依赖','恐惧','先救伤者','转生记忆','言简意赅','170 cm']) assert.ok(detail.includes(word),word);
  assert.doesNotMatch(detail,/char\d{5}/);
  env.chSel='';
  assert.match(app.view({S:{角色档案:{甲:{好感度:650}}}}),/650.*普通卡评级/);
});

test('UP 实际图标表和初始法则与 1.2.8 一致', {skip:!up}, () => {
  const shell = readFileSync(join(up,'payload/phone-shell.html'),'utf8');
  const apps = fullPhoneApps(sample,'test');
  const icons = ['archive', ...apps.map(a=>a.icon)];
  assert.equal(new Set(icons).size,10);
  for (const icon of icons) assert.ok(shell.includes('.ti-'+icon+'{--ph-icon:'),icon);
  const book = JSON.parse(readFileSync(join(up,'payload/suite-modules.json'),'utf8')).modules.varbar.worldbook;
  const catalog=JSON.parse(read('shell/up-powers.json'));
  assert.deepEqual(init.手机补充.ero_power,{});
  assert.deepEqual(catalog, JSON.parse(book.find(e=>/^\[initvar\]/i.test(e.comment)).content).ero_power);
  assert.equal(Object.keys(catalog).length,11);
  assert.ok(Object.values(catalog).every(x=>x.开启===false && x.效果));
});
test('联动说明给正文和更新共用，关闭检定也在，普通卡不带手机',async()=>{
  for (const upFull of [true,false]) {
    const files=await readPresetFiles(preset,read,{upFull});
    const {components:{entries}}=buildMvuComponents(preset,files,{withRules:false,parseYaml});
    const current=entries.find(x=>x.comment==='[存档插件]当前变量');
    assert.equal(current.content.includes('<UP手机>'),upFull);
    if(upFull) assert.match(current.content,/金手指[\s\S]*ero_power[\s\S]*积分/);
  }
});
test('世界演化、局部法则、民意按当前世界隔离',()=>{
  let s=sample();
  s.世界法则.law00001.局部=true;
  s=applyPhoneEdit(s,['世界演化','体系信任'],-47);
  s=applyPhoneEdit(s,['舆论新闻','民意值'],0);
  s=schema.parse(s);
  const v=fullPhoneView(s);
  assert.equal(v.世界演化.体系信任,-47);
  assert.equal(v.舆论新闻.民意值,0);
  assert.equal(v.规则变化.局部变化.冬禁.规则内容,'冬季封航');
  assert.deepEqual(v.规则变化.世界变化,{});
  assert.throws(()=>applyPhoneEdit(s,['世界演化','体系信任'],101));
  s.当前场景.当前世界='world00002';
  assert.equal(fullPhoneView(s).世界演化.体系信任,undefined);
  assert.equal(fullPhoneView(s).舆论新闻.民意值,undefined);
});
test('旧空法则表不影响整表写入，开关后保存，已有自定义法则保留', {skip:!up}, async()=>{
  const code=adaptUpHost(readFileSync(join(up,'index.js'),'utf8'));
  const ctx={chatMetadata:{},characters:[{data:{extensions:{mvk_archive:{installed:true,upFull:true,mvuPreset:preset}}}}],characterId:0};
  let data={stat_data:sample()};
  data.stat_data.手机补充.ero_power={};
  const win={SillyTavern:{getContext:()=>ctx},Mvu:{getMvuData:()=>data,replaceMvuData:async n=>{data=n;}},dispatchEvent(){}};
  new Function('window','document','CustomEvent',code.slice(0,code.lastIndexOf('jQuery(initOnce);'))+'installHostBridges();})();')(win,{getElementById:()=>null},class{});
  const before=win.__isphStatBridge();
  const initialData=data;
  await win.__isphVars.set(['法则图鉴'],{op:'edit',name:'微风',effect:'吹动树叶'});
  assert.equal(initialData,data);
  await win.__isphVars.set(['法则图鉴'],{op:'on',name:'微风'});
  assert.equal(data.stat_data.手机补充.ero_power.微风.效果,'吹动树叶');
  assert.deepEqual(initialData.stat_data.手机补充.ero_power,{});
  await win.__isphVars.set(['法则图鉴'],{op:'delete',name:'微风'});
  assert.equal(win.__mvkPowerDex().length,11);
  assert.deepEqual(before.ero_power,{});
  const next=structuredClone(before);
  next.系统.积分+=3;
  await win.__isphVars.set([],next,{before});
  assert.deepEqual(data.stat_data.手机补充.ero_power,{});
  await assert.rejects(win.__isphVars.set([],next,{before}));
  await win.__isphVars.set(['ero_power','周围声学屏障','开启'],true);
  assert.equal(schema.parse(data.stat_data).手机补充.ero_power.周围声学屏障.开启,true);
  await win.__isphVars.set(['ero_power'],before.ero_power);
  assert.deepEqual(win.__isphStatBridge().ero_power,{});
  data.stat_data.手机补充.ero_power={无风:{开启:false,效果:'海面无风'}};
  await win.__isphVars.set(['ero_power','无风','开启'],true);
  assert.deepEqual(win.__isphStatBridge().ero_power,{无风:{开启:true,效果:'海面无风'}});
  await assert.rejects(win.__isphVars.set(['ero_power','无风','效果'],'其他'));
});

import {phoneAiRequest, phoneAiReply} from '../core/up-ai.mjs';
import {powerBook, editPowers} from '../core/up-powers.mjs';
import {appEdits,adaptShell} from '../shell/up-apps.mjs';

test('独立接口与宿主回复只使用最后的正文，截断和空包须区别报告',()=>{
  const reply=(content,finish_reason='stop')=>({choices:[{message:{content},finish_reason}]});
  const s='<think>{"example":[]}</think>\n{"tasks":[]}';
  assert.equal(phoneAiReply(s,false).text,'{"tasks":[]}');
  assert.equal(phoneAiReply(reply([{type:'reasoning',text:'不要读'},{type:'text',text:s}]),true).text,'{"tasks":[]}');
  assert.throws(()=>phoneAiReply(reply('{"items":[]}','length'),true,'tw.summon.draw.1'),/长度上限/);
  assert.equal(phoneAiReply(reply('','length'),true,'tw.nr.card.1').finishReason,'length');
  assert.throws(()=>phoneAiReply(reply('<think>草稿'),true),/思考段/);
  assert.throws(()=>phoneAiReply(reply(null),true),/正文/);
  assert.throws(()=>phoneAiReply({},true),/聊天补全/);
  assert.throws(()=>phoneAiReply(reply('','content_filter'),true),/拒绝/);
});

test('旧版应用缓存只在全面向绕过，普通卡保留原更新策略',{skip:!up},()=>{
  const code=adaptUpHost(readFileSync(join(up,'index.js'),'utf8'));
  const plan=new Function('fullKit',code.slice(code.indexOf('function resolveAppModulePlan('),code.indexOf('async function mountModularApps('))+';return resolveAppModulePlan');
  const run=active=>plan({active:()=>active})({id:'ep',hash:'current'},{hash:'old',js:'legacy'},{enabled:false},{},2);
  assert.equal(run(true).useCached,false);
  assert.equal(run(true).preserveSnapshot,true);
  assert.equal(run(false).useCached,true);
});

test('生成版两条请求路径执行相同的回复校验，切换聊天不接收旧回复',{skip:!up},async()=>{
  const code=adaptUpHost(readFileSync(join(up,'index.js'),'utf8'));
  const ctx={characters:[],chatId:'a',mainApi:'openai',generateRaw(){throw Error('不应经过文本清理')}};
  const win={SillyTavern:{getContext:()=>ctx}};
  const mem=new Map();
  const storage={getItem:k=>mem.get(k),setItem:(k,v)=>mem.set(k,v)};
  const answer={choices:[{message:{content:'<think>{}</think>{"items":[]}'},finish_reason:'stop'}]};
  let body;
  const boot=code.slice(0,code.lastIndexOf('jQuery(initOnce);'))+'installHostBridges();})();';
  new Function('window','document','CustomEvent','localStorage','fetch',boot)(win,{getElementById:()=>null},class{},storage,
    async(url,opt)=>{body=JSON.parse(opt.body);return {ok:true,json:async()=>answer}});
  const api=win.__isphAi;
  const req={generationId:'tw.summon.draw.test',messages:[{role:'user',content:'{{user}}'}],maxTokens:1200};
  await api.save({mode:'direct',apiurl:'https://example.invalid',model:'lab',maxTokens:8192});
  assert.equal((await api.generate(req)).text,'{"items":[]}');
  assert.equal(body.max_tokens,8192);
  await api.save({mode:'host'});
  ctx.generateRawData=async({prompt})=>{assert.equal(prompt[0].content,'｛｛user}}');return answer};
  assert.equal((await api.generate(req)).text,'{"items":[]}');
  ctx.generateRawData=async()=>{ctx.chatId='b';return answer};
  await assert.rejects(api.generate(req),/切换了聊天/);
});

test('全面向空白开局与显式零值相互独立',()=>{
  for(const s of [schema.parse({}),init,schema.parse({角色:{char00001:{名称:'甲'}}})]) {
    for(const p of [s.主角,...Object.values(s.角色)]) {
      for(const k of ['等级','属性点','属性','经验','生理','资源']) assert.ok(!Object.hasOwn(p,k),k);
    }
    for(const k of ['现金','存款','积分']) assert.equal(s.手机补充[k],undefined);
  }
  const explicit=schema.parse({主角:{属性:{力量:0},生理:{精力:0}},手机补充:{积分:0}});
  assert.equal(explicit.主角.属性.力量,0);
  assert.equal(explicit.主角.生理.精力,0);
  assert.equal(explicit.手机补充.积分,0);
});
test('图鉴独立保存三百条，当前楼层只保留开启项，历史快照不被编辑覆盖',()=>{
  const defs=JSON.parse(read('shell/up-powers.json'));
  const name=Object.keys(defs)[0];
  let t={floor:{旧档:{开启:false,效果:'旧效果'}},saved:Object.fromEntries(Array.from({length:300},(_,i)=>['法则'+i,'效果'+i]))};
  const change=c=>t=editPowers(defs,t.saved,t.floor,c);
  change({op:'on',name:'法则1'});
  const earlier=t.floor;
  assert.deepEqual(Object.keys(t.floor),['法则1']);
  change({op:'edit',old:'法则1',name:'法则1',effect:'新效果'});
  assert.equal(t.floor.法则1.效果,'新效果');
  assert.equal(earlier.法则1.效果,'效果1');
  assert.throws(()=>change({op:'delete',name}));
  change({op:'edit',old:name,name,effect:'改写'});
  change({op:'restore',name});
  change({op:'clear'});
  assert.deepEqual(t.floor,{});
  assert.equal(powerBook(defs,t.saved,t.floor).length,312);
  assert.equal(t.saved.旧档,'旧效果');
});
test('星探分离草稿、入场、成长，拒绝同名和重复，联系人不默认填数',()=>{
  const cmd={source:'nr.1',name:'天枢',profile:{存在类型:'舰载智能',观念:['求知'],关系:{主角:{态度:['依赖','警惕']},幽灵:{好感:3}},属性:{力量:10}}};
  const n=commit(init,['星探建档'],cmd),c=n.角色.char00001;
  assert.deepEqual(c.关系,{char00000:{态度:['依赖','警惕']}});
  assert.equal(c.属性,undefined);
  assert.throws(()=>commit(n,['星探建档'],cmd));
  assert.throws(()=>commit(n,['星探建档'],{...cmd,source:'nr.2'}));
  const grown=commit(n,['星探建档'],{...cmd,growth:true,profile:{观念:['守信']}});
  assert.deepEqual(grown.角色.char00001.观念.map(x=>x.名称),['求知','守信']);
  const x=commit(grown,['角色档案','来客'],{在线:true,位置:'线上',角色类型:'普通角色',身份:'主播',状态:{当前状态:'在线'}});
  assert.deepEqual(x.角色.char00002.关系,{});
  assert.equal(x.角色.char00002.生理,undefined);
});
test('独立请求按功能读取当前世界，公开内容不附宿主、私密资料或法则目录',()=>{
  const s=sample();
  s.手机补充.ero_power={甲:{开启:false,效果:'旧效果'},乙:{开启:true,效果:'新效果'}};
  s.角色.char00001.心声='不公开';
  s.当前场景.天气='下雨';
  const v=fullPhoneView(s);
  for(const tag of ['tw.fm.posts.','tw.dn.contact.','tw.live.rooms.','ph.search.','ph.commerce.food.','tw.hx.moments.']){
    const {system}=phoneAiRequest({generationId:tag},v);
    assert.match(system,/下雨/);
    assert.doesNotMatch(system,/不公开|旧效果|新效果/);
  }
  for(const tag of ['tw.nr.card.','tw.summon.char.','tw.shop.search.','tw.quests.']){
    const {system}=phoneAiRequest({generationId:tag},v);
    assert.match(system,/新效果/);
    assert.doesNotMatch(system,/旧效果|不公开/);
  }
  const req={system:'原版',generationId:'tw.nr.card.'};
  assert.equal(phoneAiRequest(req,{}),req);
});
test('全面向只管理图标，普通卡保留原生提示词设置',{skip:!up},()=>{
  const source=appEdits.st(readFileSync(join(up,'payload/apps/st.js'),'utf8').replaceAll('\r',''));
  let managed=true,compiled=0;
  const empty=()=>'';
  const env={
    window:{__mvkFullPhoneActive:()=>managed},st:{appQuery:''},APPS:[{id:'me',n:'自身'}],
    isAppVisible:()=>true,activeLayout:()=>({}),uiDraft:{},esc:String,ic:empty,
    TW:{ui:{btn:label=>label,toggle:empty,glyph:empty},varRules:{
      compile(){compiled++;return {charCount:123};},isSyncEnabled:()=>true,
      getRuleSpec:()=>({hasRule:true,chars:123})}},
  };
  const render=new Function(...Object.keys(env),source.match(/  function appsTab\(ctx\)[\s\S]*?\n  }/)[0]+'\nreturn appsTab')(...Object.values(env));
  const html=render({act:empty});
  assert.match(html,/开关只改变图标显示/);
  assert.doesNotMatch(html,/提示词|补齐初始键/);
  assert.equal(compiled,0);
  managed=false;
  assert.match(render({act:empty}),/变量提示词约 123 字[\s\S]+补齐初始键/);
  assert.equal(compiled,1);
});
test('记忆归档仅接受有效摘要，一次保存，事件变化时拒绝覆盖',{skip:!up},async()=>{
  const source=appEdits.memory(readFileSync(join(up,'payload/apps/memory.js'),'utf8').replaceAll('\r',''));
  const notes=[{floor:1,text:'靠岸'},{floor:2,text:'清点'}], s=sample();
  const events=fullPhoneView(s,notes).近期事件;
  const plan={scope:'本卡',snapshot:JSON.stringify(events),toArchive:[{key:'第1楼'}],
    archiveId:'阶段归档-1',archiveObj:{事件id:'阶段归档-1',类型:'阶段归档',摘要:'本地摘要'}};
  let writes=0, result;
  const vars={set:async(path,fn)=>{
    const next=fn(structuredClone(events));
    result=applyPhoneEdit(s,path,next,{summaries:notes});
    writes++;
  }};
  const {parse,save}=new Function('phParseJsonFormat','hasContentControlTags','TW','chatScopeId','notifySync',
    source.slice(source.indexOf('  function parseArchive('),source.indexOf('  // ---- 事件流 ----'))+
    'return {parse:parseArchive,save:commitArchive}')(v=>({value:JSON.parse(v)}),v=>v.includes('<update>'),{vars},()=> '本卡',()=>{});
  for(const bad of [{},{摘要:'  '},{摘要:1},{摘要:'有效',影响:{}},{摘要:'<update>'},{摘要:'有效',后续钩子:[]}])
    assert.throws(()=>parse(JSON.stringify(bad)));
  await assert.rejects(save({...plan,scope:'别卡'},null),/事件已变化/);
  await assert.rejects(save({...plan,snapshot:'{}'},null),/事件已变化/);
  assert.equal(writes,0);
  await save(plan,parse('{"摘要":"  已到港  "}'));
  assert.equal(writes,1);
  const after=fullPhoneView(result,notes).近期事件;
  assert.equal(after['阶段归档-1'].摘要,'已到港');
  assert.equal(after.第1楼,undefined);
  assert.equal(after.第2楼.摘要,'清点');
  assert.equal(notes[0].text,'靠岸');
  assert.throws(()=>applyPhoneEdit(s,['近期事件'],{伪造:{事件id:'错误',摘要:'无效'}},{summaries:notes}));
  assert.deepEqual(fullPhoneView(s,notes).近期事件,events);
});
test('原生召唤解析和写回均不为无形智能创造衣物和生理', {skip:!up},()=>{
  const src=appEdits.summon(readFileSync(join(up,'payload/apps/summon.js'),'utf8').replaceAll('\r',''));
  const parse=new Function('phParseJsonFormat','hasContentControlTags',
    src.slice(src.indexOf('  function obj(v)'),src.indexOf('  function say('))+
    src.match(/  function parseSummonedChar[\s\S]*?\n  }/)[0]+'\nreturn parseSummonedChar')(v=>({value:JSON.parse(v)}),()=>false);
  const v=fullPhoneView(init);
  const char=parse(JSON.stringify({character:{name:'天枢',identity:'领航',location:'舰桥',profile:{存在类型:'舰载智能',观念:['求知']}}}),{},v);
  delete char.登场引子;
  v.角色档案.天枢=char;
  const c=commit(init,[],v).角色.char00001;
  assert.equal(c.存在类型,'舰载智能');
  assert.deepEqual(c.装扮,{});
  for(const k of ['生理','属性','资源']) assert.equal(c[k],undefined);
});
test('群聊保留成员关系，未记录好感不变成零，成员间不泄露心声',{skip:!up},()=>{
  const source=adaptShell(readFileSync(join(up,'payload/phone-shell.html'),'utf8').replaceAll('\r',''));
  const profile=new Function('contactName',source.match(/function chatProfile[\s\S]*?\n}/)[0]+'\nreturn chatProfile')(k=>k);
  const c={心声:'秘密',关系:{乙:{态度:['敬重']},丙:{态度:['警惕']}}};
  const r=profile('甲',{资料库:{手机补充:{}},角色档案:{甲:c}},['甲','乙']);
  assert.deepEqual(r.关系,{乙:{态度:['敬重']}});
  assert.equal(r.心声,undefined);
  assert.equal(r.好感度,undefined);
});

import {guardFullCommands} from '../core/uid.mjs';
test('全面向拒绝写错字段、错类型和无效关系，保留同轮合法更新和存档引用',()=>{
  const stat=sample();
  const commands=['妆荣','观念','关系.char99999.依赖','关系.char00000.信任','关系.char00009.好感','关系.char00000.恐惧','妆容']
    .map((key,i)=>({type:'set',args:['角色.char00001.'+key,JSON.stringify(['妆',{},10,'很高',0,10,'淡妆'][i])]}));
  commands.push({type:'set',args:['主角.编号','"char00099"']});
  const bad=guardFullCommands({stat,store:{objects:{角色:{char00009:{}}}},commands,meta:{upFull:true}});
  const retry=[{type:'insert',args:['角色','char00002','{"名称":"重算"}']}];
  assert.deepEqual(guardFullCommands({stat:init,store:{objects:{角色:{char00002:{}}}},created:['char00002'],commands:retry,meta:{upFull:true}}),[]);
  assert.equal(bad.length,5);
  assert.match(bad[0].reason,/妆容/);
  assert.equal(commands.length,3);
  for(const id of ['张三','item00001','char9','新#1'])assert.equal(schema.safeParse({角色:{[id]:{}}}).success,false);
});
test('联动宿主阻止直接改号、无效字段、失联和冻结群成员', {skip:!up},async()=>{
  const code=adaptUpHost(readFileSync(join(up,'index.js'),'utf8'));
  const ctx={chatMetadata:{},characters:[{data:{extensions:{mvk_archive:{installed:true,mvuPreset:'全面向',upFull:true}}}}],characterId:0,chatId:'test'};
  let data={stat_data:schema.parse({角色:{char00001:{名称:'甲',手机联系:{可联系:false}},char00002:{名称:'乙',手机联系:{变量冻结:true}}}})};
  const win={SillyTavern:{getContext:()=>ctx},Mvu:{getMvuData:()=>data,replaceMvuData:async n=>{data=n}},dispatchEvent(){}};
  new Function('window','document','CustomEvent',code.slice(0,code.lastIndexOf('jQuery(initOnce);'))+'installHostBridges();})();')(win,{getElementById:()=>null},class{});
  const before=structuredClone(data);
  await assert.rejects(win.__isphVars.set(['主角','编号'],'char00099'));
  await assert.rejects(win.__isphVars.set(['角色','char00001','妆荣'],'红'));
  assert.deepEqual(data,before);
  assert.equal(win.__isphCanSend('single','甲').ok,false);
  assert.equal(win.__isphCanSend('group','群',['乙']).ok,false);
  await win.__isphVars.set(['角色档案','甲','好感度'],0);
  assert.equal(data.stat_data.角色.char00001.关系.char00000.好感,0);
});
test('法则删除后旧快照不能重建目录，关闭项和错误效果不能写入',()=>{
  const floor={甲:{开启:true,效果:'旧'}};
  const {saved}=editPowers({},{甲:'旧'},floor,{op:'delete',name:'甲'});
  assert.equal(powerBook({},saved,floor).length,0);
  const next=editPowers({},saved,floor,{op:'off',name:'甲'});
  assert.deepEqual(next.floor,{});
  assert.equal(powerBook({},next.saved,next.floor).length,0);
  for(const x of [{开启:false,效果:'旧'},{开启:true,效果:123}])
    assert.equal(schema.safeParse({手机补充:{ero_power:{甲:x}}}).success,false);
});
test('星探成长保留同名异类特征，支持小传回退',()=>{
  const data={source:'nr.1',name:'林',profile:{职业:'医生',风格:[{名称:'克制',类别:'语言'},{名称:'克制',类别:'穿搭'}]}};
  let s=applyPhoneEdit(init,['星探建档'],data);
  const update=(before,profile)=>s=applyPhoneEdit(s,['星探建档'],{source:data.source,growth:true,before,profile});
  update(data.profile,{职业:'教师',风格:[{名称:'简短',类别:'语言'}]});
  assert.equal(s.角色.char00001.风格.length,3);
  assert.equal(s.角色.char00001.职业,'教师');
  update({职业:'教师'},{职业:'医生'});
  assert.equal(s.角色.char00001.职业,'医生');
});
test('星探识别无围栏的嵌套对象和纯档案', {skip:!up},()=>{
  const src=appEdits.nr(readFileSync(join(up,'payload/apps/nr.js'),'utf8').replaceAll('\r\n','\n'));
  const extract=(a,b)=>src.slice(src.indexOf(a),src.indexOf(b,src.indexOf(a)));
  const parse=new Function('obj','arr','str','body','normCard',extract('function firstObject','function syncStory')+extract('function parseCard(','// 回复里档案')+';return parseCard')(v=>v||{},v=>v||[],x=>String(x??''),x=>x,x=>x);
  const data={name:'甲',profile:{体态:{身高:'2m'},观念:[{名称:'求知'}]}};
  for(const tail of ['','<CharacterCard>姓名：甲</CharacterCard>'])assert.deepEqual(parse(JSON.stringify(data)+tail,'').profile,data.profile);
});
test('跨界隔离保留旧记录，局部法则随地点生效，精力零值可见',()=>{
  const s=sample(), foreign=['world00002'];
  s.主角.生理={精力:0};
  s.世界法则.law00001.局部=true;
  s.世界法则.law00001.生效范围='码头';
  for(const x of [s.角色.char00002,s.事项.task00001,s.载具.veh00001,s.传闻.rumor00001,s.据点.base00002])x.归属=foreign;
  const v=fullPhoneView(s);
  assert.equal(v.user.体力,0);
  assert.equal(v.角色档案['林岚（船长）'].可联系,false);
  for(const t of [v.系统.任务,v.居所,v.载具,v.舆论新闻.新闻流])assert.deepEqual(t,{});
  assert.match(phoneAiRequest({generationId:'tw.shop.search.1'},v).system,/冬禁/);
  s.当前场景.当前世界='world00002';
  assert.equal(fullPhoneView(s).系统.任务.T001.标题,'归还旧书');
});
